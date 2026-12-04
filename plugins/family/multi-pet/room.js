// 聊天室：几个角色围绕一个话题互相聊。规则见 DECISIONS #65-67。
const fs = require('fs');
const { writeAtomic } = require('../../../src/core/safe');
const path = require('path');

// scanMin / scanMax：每个角色隔多少秒看一眼聊天室（0.1.7 起不再轮流发言，用户 2026-11-11）
const ROOM_DEFAULTS = { perMinute: 10, maxTurns: 90, minTurns: 24, model: 'idle', moderator: 'main', scene: null, absent: [], scanMin: 10, scanMax: 15 };

module.exports = function makeRoom(api) {
  const dir = api.syncDir('rooms');          // 话题记录（跟着同步）
  const cfgFile = path.join(api.dataDir, 'room.json');
  fs.mkdirSync(dir, { recursive: true }); fs.mkdirSync(api.dataDir, { recursive: true });
  let cfg = { ...ROOM_DEFAULTS };
  try { cfg = { ...ROOM_DEFAULTS, ...JSON.parse(fs.readFileSync(cfgFile, 'utf8')) }; } catch {}
  // 0.1.2：一个话题默认聊得更长（30 → 90 句，至少 8 → 24 句）。还停在旧默认值的跟着调
  if ((cfg.rev || 0) < 1) { if (cfg.maxTurns === 30) cfg.maxTurns = ROOM_DEFAULTS.maxTurns; if (cfg.minTurns === 8) cfg.minTurns = ROOM_DEFAULTS.minTurns; if (cfg.perMinute === 4) cfg.perMinute = ROOM_DEFAULTS.perMinute; cfg.rev = 1; }
  const saveCfg = () => { try { writeAtomic(cfgFile, JSON.stringify(cfg, null, 2)); } catch (e) { api.log('设置没存上', e.message); } };

  let drawing = false, topic = null, paused = false, endAsked = false, lastError = null, minimized = false;
  const aiTimes = [];
  // 每个角色各自一个计时器，隔 scanMin~scanMax 秒看一眼有没有新发言，想接话就说，不想说就不说（不再按顺序轮流）
  const timers = new Map(), thinking = new Map(), seen = new Map();   // thinking：正在想怎么说的角色 → 发起时的话题
  let lastSpoke = 0;   // 最近一次有人（包括用户）说话的时间，冷场了主持者出来带一下
  const win = () => api.window('room');
  const pets = () => api.pets.list().filter(p => p.alive);
  const petById = id => pets().find(p => p.id === id);
  const save0 = t => { try { writeAtomic(path.join(dir, t.id + '.json'), JSON.stringify(t, null, 1)); } catch (e) { api.log('话题没存上', e.message); } };
  const save = () => { if (topic) save0(topic); };
  const aiCount = () => topic ? topic.messages.filter(m => m.who !== 'user' && !m.system).length : 0;

  // 用量：她在替聊天室说话时产生的 token 算进这个话题
  // 算进发起这次调用的那个话题（等模型的时候可能已经换了新话题）
  api.on('usage', u => {
    const t = thinking.get(u.pet);
    if (!t) return;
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
      cfg, sceneUrl, paused, lastError, drawing, minimized,
      busy: thinking.size > 0, thinking: [...thinking.keys()].map(id => (live.find(p => p.id === id) || {}).name).filter(Boolean),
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
    endAsked = false; paused = false; lastError = null; seen.clear(); lastSpoke = Date.now();
    if (topic.title) topic.messages.push({ t: Date.now(), who: 'user', name: '你', text: `话题：${topic.title}` });
    save(); push();
    api.emit('peer-talk', { state: 'start', pets: ids, room: true });
    startScans();
    return { ok: true };
  }
  function finish() {
    api.emit('peer-talk', { state: 'stop', pets: topic ? topic.participants : [], room: true });
    stopScans();
  }

  function userSay(text) {
    text = String(text || '').trim(); if (!text) return { ok: false };
    if (!topic || topic.ended) return newTopic({ title: text });
    topic.messages.push({ t: Date.now(), who: 'user', name: '你', text });
    for (const id of topic.participants) { const p = petById(id); if (p) p.noteRoom({ topic: topic.title, name: null, content: text }); }
    lastSpoke = Date.now();
    save(); push();   // 不用叫谁：她们下次看聊天室时就看到了
    return { ok: true };
  }

  // ---------- 各自看聊天室 ----------
  const rand = () => { const lo = Math.max(1, cfg.scanMin), hi = Math.max(lo, cfg.scanMax); return (lo + Math.random() * (hi - lo)) * 1000; };
  const running = () => topic && !topic.ended && !paused && !minimized;
  function stopScans() { for (const t of timers.values()) clearTimeout(t); timers.clear(); }
  function scanLater(id, ms = rand()) { clearTimeout(timers.get(id)); if (running() && topic.participants.includes(id)) timers.set(id, setTimeout(() => scan(id), ms)); }
  function startScans() {
    stopScans(); if (!running()) return;
    // 还没人说话（没给话题，或者刚给了话题）：主持者马上开场；其他人照常隔一会儿再看
    const opening = aiCount() === 0;
    for (const id of topic.participants) scanLater(id, opening && id === topic.moderator ? 500 : rand());
  }

  async function scan(id) {
    timers.delete(id);
    if (!running() || thinking.has(id)) return scanLater(id);
    const pet = petById(id);
    if (!pet) { if (!pets().some(p => topic.participants.includes(p.id))) { lastError = '参加的角色都不在桌面上'; push(); } return scanLater(id, 15000); }
    const now = Date.now();
    while (aiTimes.length && now - aiTimes[0] > 60e3) aiTimes.shift();
    if (aiTimes.length >= cfg.perMinute) return scanLater(id);
    const n = aiCount(), isMod = id === topic.moderator, ending = endAsked || n >= cfg.maxTurns - 1;
    if (ending && !isMod) return scanLater(id);   // 要收尾了：只等主持者说最后一句
    // 上次看过以后别人（包括用户）新说的话
    const from = seen.get(id) || 0, fresh = topic.messages.slice(from).filter(m => !m.system && m.who !== id);
    const quiet = now - lastSpoke > Math.max(30, cfg.scanMax * 3) * 1000;
    let phase, must = false, revive = false;
    if (n === 0 && isMod) { phase = 'open'; must = true; }
    else if (isMod && ending) { phase = 'mustEnd'; must = true; }
    else {
      phase = isMod && n >= cfg.minTurns ? 'canEnd' : 'talk';
      if (!fresh.length) { if (!(isMod && quiet)) return scanLater(id); must = revive = true; }   // 没新内容就不花钱；冷场了主持者带一下
    }
    const nm = pet.name;
    // 被点名了（用户提到她、或者上一句点了她）就一定接话
    if (fresh.some(m => (m.who === 'user' && m.text.includes(nm)) || m.next === nm)) must = true;
    seen.set(id, topic.messages.length);
    const names = topic.participants.map(x => (petById(x) || {}).name).filter(Boolean);
    const transcript = topic.messages.filter(m => !m.system).map(m => ({ name: m.who === 'user' ? '用户' : m.name, text: m.text, me: m.who === id }));
    // 等她说话的时候可能开了新话题：这句话只能记到发起时的那个话题里
    const t0 = topic;
    thinking.set(id, t0); push();
    let r = null;
    try { r = await pet.roomTalk({ topic: t0.title, participants: names, transcript, moderator: isMod, phase, useChat: cfg.model === 'chat', canPass: !must, revive }); lastError = r ? null : `${nm}没说出话（模型没设好或者被审核拦下）`; }
    catch (e) { lastError = `${nm}：${e.message}`; }
    finally { thinking.delete(id); }
    if (topic !== t0 || t0.ended) { if (r && !r.pass) save0(t0); push(); return; }
    if (!r) { push(); return scanLater(id, 15000 + rand()); }
    if (r.pass) { push(); return scanLater(id); }
    if (phase === 'open' && !t0.title && r.topic) t0.title = r.topic;
    aiTimes.push(Date.now()); lastSpoke = Date.now();
    t0.messages.push({ t: Date.now(), who: id, name: nm, text: r.say, mood: r.mood, next: r.next || '' });
    seen.set(id, t0.messages.length);
    pet.say(r.say, r.mood, Math.min(9000, 2500 + r.say.length * 180));
    for (const pid of t0.participants) { const p = petById(pid); if (p) p.noteRoom({ topic: t0.title, name: nm, content: r.say, mine: pid === id }); }
    if (r.end) {
      t0.ended = true; t0.summary = r.summary || '';
      if (t0.summary) {
        t0.messages.push({ t: Date.now(), who: id, name: nm, system: true, text: `总结：${t0.summary}` });
        for (const pid of t0.participants) { const p = petById(pid); if (p) p.noteRoom({ topic: t0.title, content: t0.summary, summary: true }); }
      }
      save(); push(); finish(); return;
    }
    save(); push();
    // 被点名的人早一点看到
    if (r.next) { const hit = t0.participants.find(x => x !== id && (petById(x) || {}).name === r.next); if (hit && !thinking.has(hit)) scanLater(hit, Math.min(rand(), 4000)); }
    scanLater(id);
  }

  // ---------- 最小化聊天室：站在里面的她们一起藏起来，还原时再出来；最小化期间也不聊 ----------
  let roomBounds = null; const hiddenByRoom = new Set();
  const inside = (b, r) => b && r && b.x + b.width / 2 >= r.x && b.x + b.width / 2 <= r.x + r.width && b.y + b.height / 2 >= r.y && b.y + b.height / 2 <= r.y + r.height + 4;
  function showBack() { for (const id of hiddenByRoom) { const p = api.pets.get(id); if (p && p.alive) p.show(); } hiddenByRoom.clear(); }
  api.on('window', ({ plugin, id, event, bounds }) => {
    if (plugin !== api.id || id !== 'room') return;
    if (event === 'minimize') {
      minimized = true; stopScans();
      for (const p of pets()) if (p.visible && (inside(p.bounds(), roomBounds) || (topic && !topic.ended && topic.participants.includes(p.id)))) { hiddenByRoom.add(p.id); p.hide(); }
      return;
    }
    if (event === 'restore' || event === 'close') {
      const was = minimized; minimized = false; showBack();
      if (event === 'close') { roomBounds = null; return; }
      if (was) startScans();
    }
    if (bounds) roomBounds = bounds;
  });

  return {
    view, newTopic, userSay,
    open: () => { api.openWindow({ id: 'room', page: 'room.html', title: '聊天室', width: 1000, height: 1000, minWidth: 520, minHeight: 520 }); setTimeout(push, 300); },
    pause: on => { paused = !!on; if (paused) stopScans(); else startScans(); push(); return view(); },
    end: () => { if (topic && !topic.ended) { endAsked = true; paused = false; stopScans(); scanLater(topic.moderator, 200); } push(); return view(); },
    load: id => { try { return view(JSON.parse(fs.readFileSync(path.join(dir, String(id).replace(/[^\w]/g, '') + '.json'), 'utf8'))).topic; } catch { return null; } },
    setCfg: patch => {
      for (const k of ['perMinute', 'maxTurns', 'minTurns', 'scanMin', 'scanMax']) if (k in patch) cfg[k] = Math.max(1, Math.round(Number(patch[k]) || ROOM_DEFAULTS[k]));
      if (cfg.scanMax < cfg.scanMin) cfg.scanMax = cfg.scanMin;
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
