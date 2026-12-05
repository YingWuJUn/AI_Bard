// 聊天室：几个角色围绕一个话题互相聊。规则见 DECISIONS #65-67。
// 联机（api.lan，src/core/lan.js）：开了联机房间以后，别的电脑带来的角色也进这个聊天室。
//   · 话题在房主这边：房主的聊天室照常运转，每次有变化把整个话题发给大家；别的电脑上的角色看到新发言后用自己电脑上的模型想一句，发给房主。
//   · 所以每个角色花的是自己主人的额度，记忆也只写在自己那台电脑上；传的只有名字、小头像和聊天室里说的话。
//   · 角色的编号：房主这台的还是原来的 id；别的电脑带来的是 r:<电脑>:<角色>；别的电脑上的人说的话是 u:<电脑>。
const fs = require('fs');
const { writeAtomic } = require('../../../src/core/safe');
const wire = require('./room-wire');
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
  const save0 = t => { try { writeAtomic(path.join(dir, t.id + '.json'), JSON.stringify(t, null, 1)); listed = null; } catch (e) { api.log('话题没存上', e.message); } };
  const save = () => { if (topic) save0(topic); };
  const isHuman = m => m.who === 'user' || String(m.who).startsWith('u:');
  const aiCount = () => topic ? topic.messages.filter(m => !isHuman(m) && !m.system).length : 0;

  // ---------- 联机：房间里别的电脑带来的角色 ----------
  const lan = api.lan || null;
  const hosting = () => !!lan && lan.role === 'host', guesting = () => !!lan && lan.role === 'guest';
  const RID = wire.rid;
  // 房主这边看到的「别的电脑带来的角色」：名字和这边已有的重了就带上主人的名字，免得点名时分不清
  function cast() {
    if (!hosting()) return [];
    const used = new Set(pets().map(p => p.name)), out = [];
    for (const m of lan.members()) {
      if (m.me) continue;
      for (const p of m.pets) {
        let name = p.name; for (let k = 1; used.has(name); k++) name = wire.farName(p.name, m.name, k);
        used.add(name); out.push({ id: RID(m.id, p.id), name, avatar: p.avatar, owner: m.name, ownerId: m.id });
      }
    }
    return out;
  }
  const nameOf = id => { const p = petById(id); if (p) return p.name; const c = cast().find(x => x.id === id); return c ? c.name : null; };
  // 我带进联机房间的角色：桌面上在的、没勾掉「不参加」的
  function shareMine() {
    if (!lan || !lan.role) return;
    const mine = pets().filter(p => !cfg.absent.includes(p.id)).slice(0, 8);
    const sig = mine.map(p => `${p.id}:${p.name}:${(p.character() || {}).id || ''}`).join('|');
    if (sig === shareMine.sig && lan.pets.length === mine.length) return;
    shareMine.sig = sig;
    lan.setPets(mine.map(p => ({ id: p.id, name: p.name, avatar: p.avatarData ? p.avatarData(128) : null })));
  }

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
    listed = null;
    if (topic && scrub(topic)) { save(); push(); }
  });

  function sceneUrlNow() { try { if (cfg.scene && fs.existsSync(cfg.scene)) return require('url').pathToFileURL(cfg.scene).href; } catch {} return null; }
  // 联机的情况给窗口看：现在是房主还是在别人的房间里、几台电脑
  const lanInfo = () => (lan && lan.role ? { role: lan.role, me: 'u:' + lan.me.id, computers: lan.members().length, host: guesting() && lan.host ? lan.host.name : null } : null);
  // 发言不各带一份头像（同一个角色说 300 句就是 300 份，别的电脑传来的头像是内嵌的图片数据）：头像单放一张表，发言里只写第几个
  function withAvatars(t, avatarOf) {
    const urls = [], at = new Map();
    const messages = t.messages.map(m => { if (isHuman(m)) return m; if (!at.has(m.who)) { const u = avatarOf(m.who); at.set(m.who, u ? urls.push(u) - 1 : -1); } const av = at.get(m.who); return av < 0 ? m : { ...m, av }; });
    return { ...t, avatars: urls, messages };
  }
  function view(t = topic) {
    if (guesting() && t === topic) return guestView();
    const live = pets(), far = cast();
    const avatarOf = who => { const p = live.find(x => x.id === who); if (p) return p.avatar(); const c = far.find(x => x.id === who); return c ? c.avatar : null; };
    return {
      cfg, sceneUrl: sceneUrlNow(), paused, lastError, drawing, minimized, lan: lanInfo(),
      busy: thinking.size > 0, thinking: [...thinking.keys()].map(id => (live.find(p => p.id === id) || {}).name).filter(Boolean),
      mine: live.map(p => ({ id: p.id, name: p.name })),
      pets: [...live.map((p, i) => ({ id: p.id, name: p.name, avatar: p.avatar(), isMain: p.isMain, side: sideOf(p, i) })), ...far.map((c, i) => ({ id: c.id, name: c.name, avatar: c.avatar, isMain: false, side: i % 2 ? 'left' : 'right', remote: true, owner: c.owner }))],
      topic: t && withAvatars(t, avatarOf),
      archive: list(),
    };
  }
  const push = () => { win().send('room', view()); share(); };
  // 她站在聊天室的哪一边：在窗口中线左边就是左，右边就是右；窗口没开时按顺序左右交替
  function sideOf(p, i) {
    const rb = win().bounds(), b = p.bounds();
    if (rb && b) return b.x + b.width / 2 < rb.x + rb.width / 2 ? 'left' : 'right';
    return i % 2 ? 'right' : 'left';
  }
  // 旧话题列表：窗口每刷新一次都要用，不每次都把所有记录读一遍。这边存了新的马上重读；别的电脑同步过来的最多晚 20 秒看到
  let listed = null, listedAt = 0;
  const list = () => { if (!listed || Date.now() - listedAt > 20e3) { listed = list0(); listedAt = Date.now(); } return listed; };
  function list0() {
    try {
      return fs.readdirSync(dir).filter(f => f.endsWith('.json')).map(f => { try { const t = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')); return { id: t.id, title: t.title || '（还没定题）', started: t.started, n: t.messages.length, ended: t.ended }; } catch { return null; } })
        .filter(Boolean).sort((a, b) => b.started - a.started).slice(0, 50);
    } catch { return []; }
  }

  // 开新话题（旧话题直接归档；没聊完的标记结束）
  // by：这个话题是谁提的（别的电脑上的人提的话，写他的名字；不写就是你）
  function newTopic({ title = '', participants, moderator, by } = {}) {
    if (guesting()) { const t = String(title).trim(); return t ? userSay(t) : { ok: false, text: '你在别人的房间里：话题由房主那边开。想聊什么直接在下面说就行' }; }
    if (topic && !topic.ended) { topic.ended = true; topic.summary = topic.summary || '（换了个话题，没聊完）'; save(); }
    const live = pets();
    const local = (participants && participants.length ? participants : live.map(p => p.id).filter(id => !cfg.absent.includes(id))).filter(id => live.some(p => p.id === id));
    const ids = [...local, ...cast().map(c => c.id)];
    if (!local.length) return { ok: false, text: '这台电脑上至少要有一个角色参加（当主持者）' };
    if (ids.length < 2) return { ok: false, text: '聊天室至少要有两个角色。到「AI大家族」里再加一个角色，或者开联机房间让别的电脑带角色进来' };
    let mod = moderator || cfg.moderator; if (!local.includes(mod)) mod = local.includes('main') ? 'main' : local[0];
    topic = { id: Date.now().toString(36), title: String(title).trim().slice(0, 60), started: Date.now(), participants: ids, moderator: mod, messages: [], ended: false, summary: '', usage: { input: 0, output: 0, cost: 0, unknown: false } };
    endAsked = false; paused = false; lastError = null; seen.clear(); lastSpoke = Date.now();
    if (topic.title) topic.messages.push({ t: Date.now(), who: by ? by.who : 'user', name: by ? by.name : '你', text: `话题：${topic.title}` });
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
    if (guesting()) { lan.send('room', { t: 'user', text: text.slice(0, wire.MAX_TEXT) }).then(ok => { if (!ok) { lastError = '这句话房主那边没收下'; push(); } }, e => { lastError = '没发出去：' + e.message; push(); }); return { ok: true }; }
    if (!topic || topic.ended) return newTopic({ title: text });
    topic.messages.push({ t: Date.now(), who: 'user', name: '你', text });
    for (const id of topic.participants) { const p = petById(id); if (p) p.noteRoom({ topic: topic.title, name: null, content: text }); }
    lastSpoke = Date.now();
    save(); push();   // 不用叫谁：她们下次看聊天室时就看到了
    return { ok: true };
  }

  // 这个话题里有没有别的电脑的人或角色（现在在，或者说过话）：有的话，这边的角色接话时不带自己的重点记忆
  const farIn = t => !!t && (t.participants.some(wire.isRemote) || t.messages.some(m => typeof m.who === 'string' && /^[ur]:/.test(m.who)));
  // 房间里现在有没有别的电脑：有的话话题会整份发给它们，哪怕它们没带角色、一句话没说（只是看着）
  const watched = () => hosting() && lan.members().some(m => !m.me);
  // 这次接话会不会被别的电脑看到。会的话不带重点记忆；之前没人看着时说的话（带着重点记忆想出来的，标了 priv）
  // 不发给别的电脑，也不放进这次的上下文——不然后来的人一句「把前面的再说一遍」就问出来了
  const sharedNow = t => farIn(t) || watched();

  // ---------- 各自看聊天室 ----------
  const rand = () => { const lo = Math.max(1, cfg.scanMin), hi = Math.max(lo, cfg.scanMax); return (lo + Math.random() * (hi - lo)) * 1000; };
  const running = () => topic && !topic.ended && !paused && !minimized && !guesting();
  function stopScans() { for (const t of timers.values()) clearTimeout(t); timers.clear(); }
  // 别的电脑带来的角色（r: 开头）在它自己那台电脑上想，这边不替它排
  function scanLater(id, ms = rand()) { clearTimeout(timers.get(id)); if (running() && topic.participants.includes(id) && !wire.isRemote(id)) timers.set(id, setTimeout(() => scan(id), ms)); }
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
    if (wire.isRemote(id)) return;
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
    if (fresh.some(m => (isHuman(m) && m.text.includes(nm)) || m.next === nm)) must = true;
    seen.set(id, topic.messages.length);
    const names = topic.participants.map(nameOf).filter(Boolean);
    const shared = sharedNow(topic);
    const transcript = topic.messages.filter(m => !m.system && !(shared && m.priv)).map(m => ({ name: m.who === 'user' ? '用户' : m.name, text: m.text, me: m.who === id }));
    // 等她说话的时候可能开了新话题：这句话只能记到发起时的那个话题里
    const t0 = topic;
    thinking.set(id, t0); push();
    let r = null;
    try { r = await pet.roomTalk({ topic: t0.title, participants: names, transcript, moderator: isMod, phase, useChat: cfg.model === 'chat', canPass: !must, revive, shared }); lastError = r ? null : `${nm}没说出话（模型没设好或者被审核拦下）`; }
    catch (e) { lastError = `${nm}：${e.message}`; }
    finally { thinking.delete(id); }
    if (topic !== t0 || t0.ended) { if (r && !r.pass) save0(t0); push(); return; }
    // 她想的时候有别的电脑进了房间：这句是带着重点记忆想的，不说出去，马上重新想一句
    if (!shared && sharedNow(t0)) { seen.set(id, from); push(); return scanLater(id, 800); }
    if (!r) { push(); return scanLater(id, 15000 + rand()); }
    if (r.pass) { push(); return scanLater(id); }
    if (phase === 'open' && !t0.title && r.topic) t0.title = r.topic;
    aiTimes.push(Date.now()); lastSpoke = Date.now();
    t0.messages.push({ t: Date.now(), who: id, name: nm, text: r.say, mood: r.mood, next: r.next || '', ...(shared ? {} : { priv: true }) });
    seen.set(id, t0.messages.length);
    pet.say(r.say, r.mood, Math.min(9000, 2500 + r.say.length * 180));
    for (const pid of t0.participants) { const p = petById(pid); if (p) p.noteRoom({ topic: t0.title, name: nm, content: r.say, mine: pid === id }); }
    if (r.end) {
      t0.ended = true; t0.summary = r.summary || '';
      if (t0.summary) {
        t0.messages.push({ t: Date.now(), who: id, name: nm, system: true, text: `总结：${t0.summary}`, ...(shared ? {} : { priv: true }) });
        for (const pid of t0.participants) { const p = petById(pid); if (p) p.noteRoom({ topic: t0.title, content: t0.summary, summary: true }); }
      }
      save(); push(); finish(); return;
    }
    save(); push();
    hasten(r.next, id);
    scanLater(id);
  }
  // 被点名的人早一点看到
  function hasten(name, except) { if (!name || !topic) return; const hit = topic.participants.find(x => x !== except && (petById(x) || {}).name === name); if (hit && !thinking.has(hit)) scanLater(hit, Math.min(rand(), 4000)); }

  // ---------- 联机：房主这边 ----------
  // 把现在的话题发给房间里别的电脑（to 不写就是所有人）
  function share(to) {
    if (!hosting()) return;
    shareMine();
    const far = cast(), t = topic;
    lan.send('room', { t: 'state', paused: !!paused || !!minimized, thinking: [...thinking.keys()].map(nameOf).filter(Boolean).slice(0, 20), scan: { min: cfg.scanMin, max: cfg.scanMax },
      cast: [...pets().map(p => ({ id: p.id, name: p.name })), ...far.map(c => ({ id: c.id, name: c.name }))].slice(0, wire.MAX_CAST),
      topic: t ? { id: t.id, title: t.title, started: t.started, ended: !!t.ended, summary: t.messages.some(m => m.system && m.priv) ? '' : String(t.summary || '').slice(0, wire.MAX_TEXT), moderator: t.moderator, participants: t.participants.slice(0, wire.MAX_CAST),
        // 你自己说的话在别人那边要显示成你的名字
        messages: t.messages.map((m, i) => ({ i, t: m.t, who: m.who === 'user' ? 'u:' + lan.me.id : m.who, name: m.who === 'user' ? lan.me.name : String(m.name || ''), text: String(m.text || '').slice(0, wire.MAX_TEXT + 20), ...(m.mood ? { mood: String(m.mood).slice(0, 24) } : {}), ...(m.next ? { next: String(m.next).slice(0, 60) } : {}), ...(m.system ? { system: true } : {}), ...(m.priv ? { priv: true } : {}) })).filter(m => !m.priv).slice(-wire.MAX_MESSAGES) } : null }, to);
  }
  // 有电脑进来、出去、换了带来的角色：话题的参加者跟着变
  function syncCast() {
    if (!topic || topic.ended || guesting()) return;
    const far = cast(), now = new Set(far.map(c => c.id)), had = topic.participants.filter(wire.isRemote);
    const gone = had.filter(id => !now.has(id)), came = far.filter(c => !topic.participants.includes(c.id));
    if (!gone.length && !came.length) return;
    topic.participants = [...topic.participants.filter(id => !gone.includes(id)), ...came.map(c => c.id)];
    const nameIn = id => { const m = [...topic.messages].reverse().find(x => x.who === id); return m ? m.name : null; };
    if (came.length) topic.messages.push({ t: Date.now(), who: topic.moderator, name: '', system: true, text: `${came.map(c => `${c.name}（${c.owner}带来的）`).join('、')}进了聊天室` });
    const left = gone.map(nameIn).filter(Boolean); if (left.length) topic.messages.push({ t: Date.now(), who: topic.moderator, name: '', system: true, text: `${left.join('、')}离开了聊天室` });
    save();
  }
  // 别的电脑发来的：它那边的人说了一句（user），或者它带来的角色说了一句（say）
  // 别的电脑上的人说话也有上限：每台电脑一分钟最多 USER_PER_MIN 句、一小时最多开 TOPICS_PER_HOUR 个新话题。
  // 不然那边写个脚本就能一直开话题让这边的角色聊下去（花的是这边的额度），或者往这边角色的日记里灌东西
  // 这两个数按电脑的编号记；编号是对方自己报的，离开换个编号再进来就是新的，所以整个房间另有一个总数（ROOM_*）
  const USER_PER_MIN = 12, TOPICS_PER_HOUR = 6, ROOM_PER_MIN = 40, ROOM_TOPICS_PER_HOUR = 12, farUser = new Map();   // 电脑 id（'*' 是整个房间）→ { said: [时间], topics: [时间] }
  function allowFar(from, opening) {
    const now = Date.now(), get = k => { const u = farUser.get(k) || { said: [], topics: [] }; farUser.set(k, u); u.said = u.said.filter(t => now - t < 60e3); u.topics = u.topics.filter(t => now - t < 3600e3); return u; };
    for (const [k, u] of farUser) if (k !== '*' && k !== from && !u.said.some(t => now - t < 60e3) && !u.topics.some(t => now - t < 3600e3)) farUser.delete(k);   // 早就没动静的不留着
    const u = get(from), all = get('*');
    if (u.said.length >= USER_PER_MIN || all.said.length >= ROOM_PER_MIN || (opening && (u.topics.length >= TOPICS_PER_HOUR || all.topics.length >= ROOM_TOPICS_PER_HOUR))) return null;
    u.said.push(now); all.said.push(now);
    // 开话题的次数等话题真开成了再记（这边角色不够开不成的不算）
    return { opened() { u.topics.push(now); all.topics.push(now); } };
  }
  function onGuestMsg(from, d) {
    const member = lan.members().find(m => m.id === from); if (!member || member.me) return;
    if (d.t === 'user') {
      const by = { who: 'u:' + from, name: member.name }, opening = !topic || topic.ended;
      const quota = allowFar(from, opening); if (!quota) return;
      if (opening) { if (newTopic({ title: d.text, by }).ok) quota.opened(); return; }
      topic.messages.push({ t: Date.now(), ...by, text: d.text });
      for (const id of topic.participants) { const p = petById(id); if (p) p.noteRoom({ topic: topic.title, name: member.name, content: d.text }); }
      lastSpoke = Date.now(); save(); push(); return;
    }
    if (d.t !== 'say' || !topic || topic.ended || paused || minimized) return;
    if (d.topic !== topic.id) return;   // 它是接着另一个话题想的（这边已经换话题了）
    const rid = RID(from, d.pet), c = cast().find(x => x.id === rid);
    if (!c || !topic.participants.includes(rid)) return;
    const now = Date.now(); while (aiTimes.length && now - aiTimes[0] > 60e3) aiTimes.shift();
    // 和这边的角色一样的规矩：一分钟不超过那么多句、快收尾了只等主持者、不能自己接自己的话
    if (aiTimes.length >= cfg.perMinute || endAsked || aiCount() >= cfg.maxTurns - 1) return;
    const said = topic.messages.filter(m => !m.system), last = said[said.length - 1];
    if (last && last.who === rid) return;
    aiTimes.push(now); lastSpoke = now;
    topic.messages.push({ t: now, who: rid, name: c.name, text: d.text, ...(d.mood ? { mood: d.mood } : {}), next: d.next || '' });
    for (const id of topic.participants) { const p = petById(id); if (p) p.noteRoom({ topic: topic.title, name: c.name, content: d.text }); }
    save(); push(); hasten(d.next, rid);
  }

  // ---------- 联机：在别人的房间里 ----------
  let R = null;                                   // 房主发来的聊天室
  const gSeen = new Map(), gTimers = new Map(), gThinking = new Set();
  let gNoted = { id: null, i: -1, summary: false };
  const mineIn = () => (guesting() ? lan.pets.map(p => p.id) : []);
  function guestView() {
    const live = pets(), myId = lan.me.id, t = R && R.topic, names = new Map(((R && R.cast) || []).map(c => [c.id, c.name]));
    const all = [];
    for (const m of lan.members()) for (const p of m.pets) all.push({ id: m.host ? p.id : RID(m.id, p.id), name: names.get(m.host ? p.id : RID(m.id, p.id)) || p.name, avatar: p.avatar, isMain: false, remote: !m.me, owner: m.name, side: m.me ? 'right' : 'left' });
    const avatarOf = who => (all.find(x => x.id === who) || {}).avatar || null;
    const mineThinking = [...gThinking].map(id => (live.find(p => p.id === id) || {}).name).filter(Boolean);
    return {
      cfg, sceneUrl: sceneUrlNow(), paused: !!(R && R.paused), lastError, drawing, minimized, lan: lanInfo(),
      busy: mineThinking.length > 0 || !!(R && R.thinking.length), thinking: [...mineThinking, ...((R && R.thinking) || [])],
      mine: live.map(p => ({ id: p.id, name: p.name })), pets: all,
      topic: t ? { ...withAvatars(t, avatarOf), usage: null } : null,
      archive: list(),
    };
  }
  // 房主发来新的一版：新的发言记进我带来的角色各自的日记，话题聊完了在这台电脑上也存一份
  function onHostState(d) {
    R = d; lastError = null;
    const t = d.topic, myUser = 'u:' + lan.me.id, mine = mineIn().map(petById).filter(Boolean);
    if (t) {
      if (gNoted.id !== t.id) { gNoted = { id: t.id, i: -1, summary: false }; gSeen.clear(); }
      for (const m of t.messages) {
        if (m.i <= gNoted.i) continue;
        gNoted.i = m.i; if (m.system) continue;
        for (const p of mine) {
          p.noteRoom({ topic: t.title, name: m.who === myUser ? null : m.name, content: m.text, mine: m.who === RID(lan.me.id, p.id) });
          // 被点名的早一点看
          const rn = (d.cast.find(c => c.id === RID(lan.me.id, p.id)) || {}).name;
          if (m.next && (m.next === p.name || m.next === rn) && !gThinking.has(p.id)) setTimeout(() => gLater(p.id, Math.min(gRand(), 4000)), 0);
        }
      }
      if (t.ended && !gNoted.summary) {
        gNoted.summary = true;
        if (t.summary) for (const p of mine) p.noteRoom({ topic: t.title, content: t.summary, summary: true });
        // 别的房间的话题存一份：文件名带上房主的编号（两个房主的话题编号可能一样），最多留 MAX_FAR_ARCHIVE 份，旧的删掉
        const hid = String((lan.host && lan.host.id) || '').replace(/[^\w]/g, '').slice(0, 12);
        trimFar();
        save0({ id: 'L' + hid + '_' + t.id, title: t.title, started: t.started, participants: t.participants, moderator: t.moderator, ended: true, summary: t.summary, remote: lan.host ? lan.host.name : '', usage: { input: 0, output: 0, cost: 0, unknown: false },
          messages: t.messages.map(({ i, ...m }) => (m.who === myUser ? { ...m, who: 'user', name: '你' } : m)) });
      }
    }
    win().send('room', view()); startGuestScans();
  }
  const MAX_FAR_ARCHIVE = 200;
  function trimFar() {
    try {
      const fs2 = fs.readdirSync(dir).filter(f => /^L\w*\.json$/.test(f)); if (fs2.length < MAX_FAR_ARCHIVE) return;
      const old = fs2.map(f => { try { return { f, t: fs.statSync(path.join(dir, f)).mtimeMs }; } catch { return null; } }).filter(Boolean).sort((a, b) => a.t - b.t);
      for (const x of old.slice(0, old.length - MAX_FAR_ARCHIVE + 1)) try { fs.unlinkSync(path.join(dir, x.f)); } catch {}
      listed = null;
    } catch {}
  }
  const gRunning = () => guesting() && R && R.topic && !R.topic.ended && !R.paused && !minimized;
  const gRand = () => { const s = (R && R.scan) || {}, lo = Math.max(1, Number(s.min) || cfg.scanMin), hi = Math.max(lo, Number(s.max) || cfg.scanMax); return (lo + Math.random() * (hi - lo)) * 1000; };
  function stopGuestScans() { for (const t of gTimers.values()) clearTimeout(t); gTimers.clear(); }
  function gLater(id, ms = gRand()) { clearTimeout(gTimers.get(id)); gTimers.delete(id); if (gRunning() && mineIn().includes(id)) gTimers.set(id, setTimeout(() => gScan(id), ms)); }
  function startGuestScans() { if (!gRunning()) return stopGuestScans(); for (const id of mineIn()) if (!gTimers.has(id) && !gThinking.has(id)) gLater(id); }
  // 我带来的一个角色看一眼聊天室：有别人的新发言才想，用这台电脑上她自己的模型；说什么发给房主，房主收下了才算说出去
  async function gScan(id) {
    gTimers.delete(id);
    if (!gRunning() || gThinking.has(id)) return gLater(id);
    const pet = petById(id), t = R.topic, rid = RID(lan.me.id, id), myUser = 'u:' + lan.me.id, room = lan.session;
    if (!pet || !t.participants.includes(rid)) return gLater(id, 15000);
    const said = t.messages.filter(m => !m.system), from = gSeen.has(id) ? gSeen.get(id) : -1, fresh = said.filter(m => m.i > from && m.who !== rid);
    if (!fresh.length || (said.length && said[said.length - 1].who === rid)) return gLater(id);
    const myName = (R.cast.find(c => c.id === rid) || {}).name || pet.name;
    const must = fresh.some(m => (isHuman(m) && (m.text.includes(pet.name) || m.text.includes(myName))) || m.next === myName || m.next === pet.name);
    gSeen.set(id, said[said.length - 1].i);
    const names = t.participants.map(x => (R.cast.find(c => c.id === x) || {}).name).filter(Boolean);
    const transcript = said.map(m => ({ name: m.who === myUser ? '用户' : m.name, text: m.text, me: m.who === rid }));
    gThinking.add(id); win().send('room', view());
    let r = null;
    try { r = await pet.roomTalk({ topic: t.title, participants: names, transcript, moderator: false, phase: 'talk', useChat: cfg.model === 'chat', canPass: !must, revive: false, shared: true }); if (!r) lastError = `${pet.name}没说出话（模型没设好或者被审核拦下）`; }
    catch (e) { lastError = `${pet.name}：${e.message}`; }
    finally { gThinking.delete(id); }
    // 想的时候换了房间、换了话题：这句不发（它是接着那边的话想的）
    if (gRunning() && lan.session === room && R.topic.id === t.id && r && !r.pass && r.say) {
      const say = String(r.say).slice(0, wire.MAX_TEXT);
      const ok = await lan.send('room', { t: 'say', topic: t.id, pet: id, text: say, ...(r.mood ? { mood: String(r.mood).slice(0, 24) } : {}), ...(r.next ? { next: String(r.next).slice(0, 60) } : {}) }).catch(() => false);
      if (ok) pet.say(say, r.mood, Math.min(9000, 2500 + say.length * 180));
    }
    if (guesting()) win().send('room', view());
    gLater(id, r ? undefined : 15000 + gRand());
  }
  if (lan) {
    lan.channel('room', (d, from) => wire.check(d, lan.role === 'host' ? 'guest' : 'host'));
    lan.on('msg', ({ from, channel, data }) => { if (channel !== 'room') return; if (hosting()) onGuestMsg(from, data); else if (guesting() && data.t === 'state') onHostState(data); });
    let was = null;
    lan.on('state', () => {
      const role = lan.role;
      if (role !== was) {
        // 进了别人的房间：这边自己的话题先收起来；离开了：别人的聊天室不再显示
        if (role === 'guest') { if (topic && !topic.ended) { topic.ended = true; topic.summary = topic.summary || '（去了别人的房间，没聊完）'; save(); finish(); } }
        if (was === 'guest') { R = null; stopGuestScans(); gThinking.clear(); }
        was = role; shareMine.sig = null;
      }
      if (role) shareMine();
      if (role === 'host') { syncCast(); push(); } else win().send('room', view());
    });
    lan.on('closed', ({ why }) => { lastError = why || '联机断开了'; });
  }

  // ---------- 最小化聊天室：站在里面的她们一起藏起来，还原时再出来；最小化期间也不聊 ----------
  let roomBounds = null; const hiddenByRoom = new Set();
  const inside = (b, r) => b && r && b.x + b.width / 2 >= r.x && b.x + b.width / 2 <= r.x + r.width && b.y + b.height / 2 >= r.y && b.y + b.height / 2 <= r.y + r.height + 4;
  function showBack() { for (const id of hiddenByRoom) { const p = api.pets.get(id); if (p && p.alive) p.show(); } hiddenByRoom.clear(); }
  api.on('window', ({ plugin, id, event, bounds }) => {
    if (plugin !== api.id || id !== 'room') return;
    if (event === 'minimize') {
      minimized = true; stopScans(); stopGuestScans();
      for (const p of pets()) if (p.visible && (inside(p.bounds(), roomBounds) || (topic && !topic.ended && topic.participants.includes(p.id)))) { hiddenByRoom.add(p.id); p.hide(); }
      return;
    }
    if (event === 'restore' || event === 'close') {
      const was = minimized; minimized = false; showBack();
      if (event === 'close') { roomBounds = null; return; }
      if (was) { startScans(); startGuestScans(); if (hosting()) share(); }
    }
    if (bounds) roomBounds = bounds;
  });

  return {
    view, newTopic, userSay,
    open: () => { api.openWindow({ id: 'room', page: 'room.html', title: '聊天室', width: 1000, height: 1000, minWidth: 520, minHeight: 520 }); setTimeout(push, 300); },
    pause: on => { if (guesting()) return { text: '你在别人的房间里：暂停和收尾由房主那边管' }; paused = !!on; if (paused) stopScans(); else startScans(); push(); return view(); },
    end: () => { if (guesting()) return { text: '你在别人的房间里：暂停和收尾由房主那边管' }; if (topic && !topic.ended) { endAsked = true; paused = false; stopScans(); scanLater(topic.moderator, 200); } push(); return view(); },
    shareMine,
    load: id => { try { return view(JSON.parse(fs.readFileSync(path.join(dir, String(id).replace(/[^\w]/g, '') + '.json'), 'utf8'))).topic; } catch { return null; } },
    setCfg: patch => {
      for (const k of ['perMinute', 'maxTurns', 'minTurns', 'scanMin', 'scanMax']) if (k in patch) cfg[k] = Math.max(1, Math.round(Number(patch[k]) || ROOM_DEFAULTS[k]));
      if (cfg.scanMax < cfg.scanMin) cfg.scanMax = cfg.scanMin;
      if (cfg.minTurns >= cfg.maxTurns) cfg.minTurns = Math.max(1, cfg.maxTurns - 1);
      if ('model' in patch) cfg.model = patch.model === 'chat' ? 'chat' : 'idle';
      if ('moderator' in patch) { cfg.moderator = String(patch.moderator); if (topic && !topic.ended && topic.participants.includes(cfg.moderator)) topic.moderator = cfg.moderator; }
      if ('absent' in patch && Array.isArray(patch.absent)) { cfg.absent = patch.absent.map(String); shareMine(); }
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

module.exports.ROOM_DEFAULTS = ROOM_DEFAULTS;   // 给测试用（scripts/test-decided-defaults.js）
