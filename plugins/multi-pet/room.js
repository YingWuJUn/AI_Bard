// 聊天室：几个角色围绕一个话题互相聊（家庭组模式）。规则见 DECISIONS #65-67。
const fs = require('fs');
const { writeAtomic } = require('../../src/core/safe');
const path = require('path');

const ROOM_DEFAULTS = { perMinute: 10, maxTurns: 90, minTurns: 24, model: 'idle', moderator: 'main', scene: null, absent: [] };

module.exports = function makeRoom(api) {
  const dir = api.syncDir('rooms');          // 话题记录（跟着同步）
  const cfgFile = path.join(api.dataDir, 'room.json');
  fs.mkdirSync(dir, { recursive: true }); fs.mkdirSync(api.dataDir, { recursive: true });
  let cfg = { ...ROOM_DEFAULTS };
  try { cfg = { ...ROOM_DEFAULTS, ...JSON.parse(fs.readFileSync(cfgFile, 'utf8')) }; } catch {}
  // 0.1.2：一个话题默认聊得更长（30 → 90 句，至少 8 → 24 句）。还停在旧默认值的跟着调
  if ((cfg.rev || 0) < 1) { if (cfg.maxTurns === 30) cfg.maxTurns = ROOM_DEFAULTS.maxTurns; if (cfg.minTurns === 8) cfg.minTurns = ROOM_DEFAULTS.minTurns; if (cfg.perMinute === 4) cfg.perMinute = ROOM_DEFAULTS.perMinute; cfg.rev = 1; }
  const saveCfg = () => { try { writeAtomic(cfgFile, JSON.stringify(cfg, null, 2)); } catch (e) { api.log('设置没存上', e.message); } };

  let drawing = false, topic = null, timer = null, busy = false, paused = false, endAsked = false, calling = null, lastError = null;
  const aiTimes = [];
  const win = () => api.window('room');
  const pets = () => api.pets.list().filter(p => p.alive);
  const petById = id => pets().find(p => p.id === id);
  const save0 = t => { try { writeAtomic(path.join(dir, t.id + '.json'), JSON.stringify(t, null, 1)); } catch (e) { api.log('话题没存上', e.message); } };
  const save = () => { if (topic) save0(topic); };
  const aiCount = () => topic ? topic.messages.filter(m => m.who !== 'user' && !m.system).length : 0;

  // 用量：她在替聊天室说话时产生的 token 算进这个话题
  // 算进发起这次调用的那个话题（等模型的时候可能已经换了新话题）
  let callingTopic = null;
  api.on('usage', u => {
    const t = callingTopic;
    if (!t || !calling || u.pet !== calling) return;
    t.usage.input += u.input || 0; t.usage.output += u.output || 0;
    const c = api.costOf(u.model, u.input || 0, u.output || 0);
    if (c == null) t.usage.unknown = true; else t.usage.cost += c;
  });
  // 用户让某个角色忘掉一件事：聊天室的记录里带着这些词的发言也删掉（记录是大家共用的，还会同步到别的电脑）
  api.on('forget', ({ keywords = [] } = {}) => {
    const kws = keywords.filter(k => typeof k === 'string' && k.length >= 2); if (!kws.length) return;
    const has = v => typeof v === 'string' && kws.some(k => v.includes(k));
    const scrub = t => {
      const n = t.messages.length; let hit = false;
      t.messages = t.messages.filter(m => !has(m.text));
      if (has(t.title)) { t.title = '（已忘掉）'; hit = true; }
      if (has(t.summary)) { t.summary = ''; hit = true; }
      return hit || t.messages.length !== n;
    };
    let files = []; try { files = fs.readdirSync(dir).filter(f => f.endsWith('.json')); } catch {}
    for (const f of files) {
      if (topic && f === topic.id + '.json') continue;
      try { const t = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')); if (t && Array.isArray(t.messages) && scrub(t)) fs.writeFileSync(path.join(dir, f), JSON.stringify(t, null, 1)); } catch {}
    }
    if (topic && scrub(topic)) { save(); push(); }
  });

  function view(t = topic) {
    const live = pets();
    let sceneUrl = null; try { if (cfg.scene && fs.existsSync(cfg.scene)) sceneUrl = require('url').pathToFileURL(cfg.scene).href; } catch {}
    return {
      cfg, sceneUrl, paused, busy, lastError, drawing,
      pets: live.map((p, i) => ({ id: p.id, name: p.name, avatar: p.avatar(), isMain: p.isMain, side: sideOf(p, i) })),
      topic: t && { ...t, messages: t.messages.map(m => ({ ...m, avatar: m.who === 'user' ? null : (live.find(p => p.id === m.who) || { avatar: () => null }).avatar() })) },
      archive: list(),
    };
  }
  const push = () => win().send('room', view());
  // 她站在聊天室的哪一边：在窗口中线左边就是左，右边就是右；窗口没开时按顺序左右交替
  function sideOf(p, i) {
    const rb = win().bounds(), b = p.bounds();
    if (rb && b) return b.x + b.width / 2 < rb.x + rb.width / 2 ? 'left' : 'right';
    return i % 2 ? 'right' : 'left';
  }
  function list() {
    try {
      return fs.readdirSync(dir).filter(f => f.endsWith('.json')).map(f => { try { const t = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')); return { id: t.id, title: t.title || '（还没定题）', started: t.started, n: t.messages.length, ended: t.ended }; } catch { return null; } })
        .filter(Boolean).sort((a, b) => b.started - a.started).slice(0, 50);
    } catch { return []; }
  }

  // 开新话题（旧话题直接归档；没聊完的标记结束）
  function newTopic({ title = '', participants, moderator } = {}) {
    if (topic && !topic.ended) { topic.ended = true; topic.summary = topic.summary || '（换了个话题，没聊完）'; save(); }
    const live = pets();
    const ids = (participants && participants.length ? participants : live.map(p => p.id).filter(id => !cfg.absent.includes(id))).filter(id => live.some(p => p.id === id));
    if (ids.length < 2) return { ok: false, text: '聊天室至少要有两个角色。到「AI大家族」里再加一个角色吧' };
    let mod = moderator || cfg.moderator; if (!ids.includes(mod)) mod = ids.includes('main') ? 'main' : ids[0];
    topic = { id: Date.now().toString(36), title: String(title).trim().slice(0, 60), started: Date.now(), participants: ids, moderator: mod, messages: [], ended: false, summary: '', usage: { input: 0, output: 0, cost: 0, unknown: false } };
    endAsked = false; paused = false; lastError = null;
    if (topic.title) topic.messages.push({ t: Date.now(), who: 'user', name: '你', text: `话题：${topic.title}` });
    save(); push();
    api.emit('peer-talk', { state: 'start', pets: ids, room: true });
    schedule(500);
    return { ok: true };
  }
  function finish() {
    api.emit('peer-talk', { state: 'stop', pets: topic ? topic.participants : [], room: true });
    clearTimeout(timer); timer = null;
  }

  function userSay(text) {
    text = String(text || '').trim(); if (!text) return { ok: false };
    if (!topic || topic.ended) return newTopic({ title: text });
    topic.messages.push({ t: Date.now(), who: 'user', name: '你', text });
    for (const id of topic.participants) { const p = petById(id); if (p) p.noteRoom({ topic: topic.title, name: null, content: text }); }
    save(); push(); if (!paused) schedule(800);
    return { ok: true };
  }

  // 下一个说话的人
  function pickSpeaker() {
    const ids = topic.participants.filter(id => petById(id));
    if (!ids.length) return null;
    const n = aiCount(), last = topic.messages.filter(m => !m.system).at(-1);
    if (n === 0) return topic.moderator;
    if (endAsked || n >= cfg.maxTurns - 1) return ids.includes(topic.moderator) ? topic.moderator : ids[0];
    const nameOf = id => (petById(id) || {}).name || '';
    const others = ids.filter(id => !last || id !== last.who);
    if (last && last.who === 'user') { const hit = others.find(id => last.text.includes(nameOf(id))); if (hit) return hit; }
    if (last && last.next) { const hit = others.find(id => nameOf(id) === last.next); if (hit) return hit; }
    const spoke = id => topic.messages.filter(m => m.who === id).length;
    const pool = others.length ? others : ids, min = Math.min(...pool.map(spoke));
    const least = pool.filter(id => spoke(id) === min);
    return least[Math.floor(Math.random() * least.length)];
  }

  function schedule(ms) { clearTimeout(timer); timer = setTimeout(step, ms); }
  async function step() {
    if (!topic || topic.ended || paused || busy) return;
    const now = Date.now();
    while (aiTimes.length && now - aiTimes[0] > 60e3) aiTimes.shift();
    if (aiTimes.length >= cfg.perMinute) return schedule(aiTimes[0] + 60e3 - now + 200);
    const id = pickSpeaker(), pet = id && petById(id);
    if (!pet) { lastError = '参加的角色都不在桌面上'; push(); return; }
    const n = aiCount(), isMod = id === topic.moderator;
    const phase = n === 0 && isMod ? 'open' : !isMod ? 'talk' : (endAsked || n >= cfg.maxTurns - 1) ? 'mustEnd' : n >= cfg.minTurns ? 'canEnd' : 'talk';
    const names = topic.participants.map(x => (petById(x) || {}).name).filter(Boolean);
    const transcript = topic.messages.filter(m => !m.system).map(m => ({ name: m.who === 'user' ? '用户' : m.name, text: m.text, me: m.who === id }));
    // 等她说话的时候可能开了新话题：这句话只能记到发起时的那个话题里
    const t0 = topic;
    busy = true; calling = id; callingTopic = t0; push();
    let r = null;
    try { r = await pet.roomTalk({ topic: topic.title, participants: names, transcript, moderator: isMod, phase, useChat: cfg.model === 'chat' }); lastError = r ? null : `${pet.name}没说出话（模型没设好或者被审核拦下）`; }
    catch (e) { lastError = `${pet.name}：${e.message}`; }
    finally { busy = false; calling = null; callingTopic = null; }
    if (topic !== t0) { if (r && t0) save0(t0); if (topic && !topic.ended && !paused) schedule(500); return; }
    if (!topic || topic.ended) return;
    if (!r) { push(); return schedule(15000); }
    if (phase === 'open' && !topic.title && r.topic) topic.title = r.topic;
    aiTimes.push(Date.now());
    topic.messages.push({ t: Date.now(), who: id, name: pet.name, text: r.say, mood: r.mood, next: r.next || '' });
    pet.say(r.say, r.mood, Math.min(9000, 2500 + r.say.length * 180));
    for (const pid of topic.participants) { const p = petById(pid); if (p) p.noteRoom({ topic: topic.title, name: pet.name, content: r.say, mine: pid === id }); }
    if (r.end) {
      topic.ended = true; topic.summary = r.summary || '';
      if (topic.summary) {
        topic.messages.push({ t: Date.now(), who: id, name: pet.name, system: true, text: `总结：${topic.summary}` });
        for (const pid of topic.participants) { const p = petById(pid); if (p) p.noteRoom({ topic: topic.title, content: topic.summary, summary: true }); }
      }
      save(); push(); finish(); return;
    }
    save(); push();
    schedule(Math.max(2500, 1200 + r.say.length * 120));
  }

  return {
    view, newTopic, userSay,
    open: () => { api.openWindow({ id: 'room', page: 'room.html', title: '聊天室', width: 1000, height: 1000, minWidth: 520, minHeight: 520 }); setTimeout(push, 300); },
    pause: on => { paused = !!on; if (!paused) schedule(300); push(); return view(); },
    end: () => { if (topic && !topic.ended) { endAsked = true; paused = false; schedule(200); } push(); return view(); },
    load: id => { try { return view(JSON.parse(fs.readFileSync(path.join(dir, String(id).replace(/[^\w]/g, '') + '.json'), 'utf8'))).topic; } catch { return null; } },
    setCfg: patch => {
      for (const k of ['perMinute', 'maxTurns', 'minTurns']) if (k in patch) cfg[k] = Math.max(1, Math.round(Number(patch[k]) || ROOM_DEFAULTS[k]));
      if (cfg.minTurns >= cfg.maxTurns) cfg.minTurns = Math.max(1, cfg.maxTurns - 1);
      if ('model' in patch) cfg.model = patch.model === 'chat' ? 'chat' : 'idle';
      if ('moderator' in patch) { cfg.moderator = String(patch.moderator); if (topic && !topic.ended && topic.participants.includes(cfg.moderator)) topic.moderator = cfg.moderator; }
      if ('absent' in patch && Array.isArray(patch.absent)) cfg.absent = patch.absent.map(String);
      if ('scene' in patch) cfg.scene = patch.scene || null;
      saveCfg(); push(); return view();
    },
    // 让主角色用画图模型画一张场景图
    drawScene: async () => {
      const m = api.pets.get('main'); if (!m) return { ok: false, text: '主角色不在' };
      if (!m.models.isSet('image')) return { ok: false, text: '还没设置画图模型（设置 → 模型 → 画图）' };
      drawing = true; push();
      try {
        const out = path.join(api.dataDir, `scene-${Date.now()}.png`);
        const r = await m.models.image({ prompt: '一张正方形场景插画，铺满整个聊天窗口当背景：温馨的 Q 版水彩风客厅，有沙发、茶几、窗外的天空和植物，暖色调，柔和光线，颜色偏淡，画面里没有人物、没有文字，中间大片留白方便放对话。宽高比 1:1。', outPath: out });
        const file = typeof r === 'string' && fs.existsSync(r) ? r : fs.existsSync(out) ? out : (r && r.path) || null;
        if (!file) return { ok: false, text: '没画出来' };
        cfg.scene = file; saveCfg(); return { ok: true };
      } catch (e) { return { ok: false, text: e.message }; }
      finally { drawing = false; push(); }
    },
    get active() { return !!(topic && !topic.ended); },
  };
};
