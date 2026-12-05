// AI大家族插件：档案管理 + 角色之间闲聊。档案本身由程序保存（profiles.json），这里只存闲聊的设置。
const fs = require('fs');
const { writeAtomic } = require('../../../src/core/safe');
const path = require('path');

// 0.1.2 起默认聊得更勤、更长（用户 2026-11-10：10 分钟一次、每次 10 句）；showTime 是每句气泡显示时间的倍数（0.1.4 起默认 2 倍，用户 2026-11-10）
const DEFAULTS = { talkEvery: 10, turns: 10, showTime: 2, pauseWhenAway: true };
const SHOW = { min: 0.5, max: 5 };
const showMs = (text, k) => Math.round(Math.min(25000, 2500 + text.length * 220) * Math.min(SHOW.max, Math.max(SHOW.min, Number(k) || 1)));
const sleep = ms => new Promise(r => setTimeout(r, ms));

const makeRoom = require('./room');

module.exports = function activate(api) {
  fs.mkdirSync(api.dataDir, { recursive: true });
  const file = path.join(api.dataDir, 'config.json');
  let cfg = { ...DEFAULTS };
  try { cfg = { ...DEFAULTS, ...JSON.parse(fs.readFileSync(file, 'utf8')) }; } catch {}
  // 旧版存下的还是旧默认值（30 分钟、4 句）就跟着调到新默认，自己改过的不动
  if ((cfg.rev || 0) < 1) { if (cfg.talkEvery === 30) cfg.talkEvery = DEFAULTS.talkEvery; if (cfg.turns === 4) cfg.turns = DEFAULTS.turns; cfg.rev = 1; }
  const save = () => { try { writeAtomic(file, JSON.stringify(cfg, null, 2)); } catch (e) { api.log('设置没存上', e.message); } };

  let next = 0, talking = false, last = null;
  const schedule = () => { next = cfg.talkEvery > 0 ? Date.now() + cfg.talkEvery * 60e3 * (0.7 + Math.random() * 0.6) : 0; };

  // 挑两个在桌面上、没在忙的角色，轮流说 cfg.turns 句
  async function converse() {
    if (talking) return { ok: false, text: '她们正在聊' };
    const live = api.pets.list().filter(p => p.alive && p.visible && !p.busy);
    api.log('闲聊：可用角色', live.map(p => p.name).join('、') || '无');
    if (live.length < 2) return { ok: false, text: '桌面上至少要有两个角色才能聊' };
    const [a, b] = live.sort(() => Math.random() - 0.5);
    talking = true;
    api.emit('peer-talk', { state: 'start', pets: [a.id, b.id] });
    await walkNear(a, b);
    // 面对面
    try { const ba = a.bounds(), bb = b.bounds(); if (ba && bb) { a.face(ba.x < bb.x ? 'right' : 'left'); b.face(ba.x < bb.x ? 'left' : 'right'); } } catch {}
    const hist = { [a.id]: [], [b.id]: [] }, lines = [];
    try {
      for (let i = 0; i < cfg.turns; i++) {
        const me = i % 2 ? b : a, other = i % 2 ? a : b;
        if (!me.alive || me.busy || (api.quiet && api.quiet())) break;   // 聊到一半进了免打扰就停
        let r = null;
        try { r = await me.peerTalk({ partner: other.name, history: hist[me.id] }); } catch (e) { api.log('闲聊失败', e.message); }
        if (!r) { api.log('闲聊：', me.name, '没说出话（待机模型不可用或被审核拦下）'); break; }
        const ms = showMs(r.say, cfg.showTime);
        me.say(r.say, r.mood, ms);
        hist[me.id].push({ mine: true, text: r.say }); hist[other.id].push({ mine: false, text: r.say });
        me.notePeer({ partner: other.name, content: r.say, mine: true });
        other.notePeer({ partner: me.name, content: r.say, mine: false });
        lines.push({ who: me.name, text: r.say });
        await sleep(ms + 600);
      }
      last = { t: Date.now(), between: [a.name, b.name], lines };
      return lines.length ? { ok: true, text: `${a.name}和${b.name}聊了 ${lines.length} 句` } : { ok: false, text: '没聊起来：检查一下她们的待机模型能不能用' };
    } finally { talking = false; api.emit('peer-talk', { state: 'stop', pets: [a.id, b.id] }); schedule(); api.refreshSettings(); }
  }

  // 聊之前先走到对方旁边（同一块屏幕上才走，离得近就不动）
  async function walkNear(a, b) {
    try {
      const ba = a.bounds(), bb = b.bounds(); if (!ba || !bb || a.moving) return;
      const wa = api.desktop.workAreaAt(bb.x + bb.width / 2, bb.y + bb.height / 2), wa2 = api.desktop.workAreaAt(ba.x + ba.width / 2, ba.y + ba.height / 2);
      if (wa.x !== wa2.x || wa.y !== wa2.y) return;
      const gap = Math.round(bb.width * 0.75), side = ba.x < bb.x ? -1 : 1;
      let x = bb.x + side * gap; if (x < wa.x || x > wa.x + wa.width - ba.width) x = bb.x - side * gap;
      const bottom = wa.y + wa.height, onFloor = r => Math.abs(r.y + r.height - bottom) < 6;
      if (!onFloor(ba) || !onFloor(bb) || Math.abs(x - ba.x) < 60) return;  // 有人站在窗口上就不凑了
      await a.moveTo(x, bottom - ba.height, { style: 'hop', speed: 160 });
      await sleep(400);
    } catch (e) { api.log('走过去失败', e.message); }
  }

  api.on('ready', () => { api.pets.startAll(); schedule(); });
  api.on('tick', ({ idle }) => {
    if (!next || Date.now() < next || talking || busyRoom()) return;
    if ((api.quiet && api.quiet()) || (api.hushed && api.hushed())) { schedule(); return; }   // 免打扰、番茄钟专注、朗读还没跟上：不闲聊
    if (cfg.pauseWhenAway && idle > 600) { schedule(); return; }  // 没人看就不聊，省点额度
    converse().then(r => api.log('闲聊结果', r.text)).catch(e => api.log(e.message));
  });
  // ---------- 聊天室 ----------
  const room = makeRoom(api);
  api.addMenuItem({ label: '打开聊天室', place: 'quick', order: 2, toggle: 'room', click: () => room.open() });   // 「生活方式」页打开「右键显示聊天室」才在右键菜单里（用户 2026-11-11）
  api.handle('room.open', () => { room.open(); return true; });
  api.handle('room.state', () => room.view());
  api.handle('room.say', ({ text }) => room.userSay(text));
  api.handle('room.new', opts => room.newTopic(opts || {}));
  api.handle('room.pause', ({ on }) => room.pause(on));
  api.handle('room.end', () => room.end());
  api.handle('room.load', ({ id }) => room.load(id));
  api.handle('room.cfg', patch => room.setCfg(patch || {}));
  api.handle('room.drawScene', () => room.drawScene());
  api.handle('room.pickScene', async () => { const f = await api.pickFile({ title: '选一张场景图', filters: [{ name: '图片', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif'] }] }); return f ? room.setCfg({ scene: f }) : room.view(); });
  // ---------- 联机（src/core/lan.js）：开房间 / 加入别人的房间。进了房间，聊天室就是大家共用的 ----------
  const lan = api.lan;
  if (lan) {
    api.handle('lan.state', () => lan.state());
    api.handle('lan.open', async () => { await lan.open(); return lan.state(); });
    api.handle('lan.close', () => { lan.close(); return lan.state(); });
    api.handle('lan.join', async ({ address, code } = {}) => { await lan.join({ address, code }); return lan.state(); });
    api.handle('lan.kick', ({ id } = {}) => { lan.kick(String(id)); return lan.state(); });
    api.handle('lan.code', () => { lan.refreshCode(); return lan.state(); });
    api.handle('lan.name', ({ name } = {}) => { lan.setName(name); return lan.state(); });
    api.handle('lan.scan', () => lan.scan());
    // 有人进出时设置页跟着刷新；有电脑进来时她说一声
    let t = null; lan.on('state', () => { clearTimeout(t); t = setTimeout(() => api.refreshSettings(), 300); });
    lan.on('join', ({ name }) => api.say(`${name}进房间了`, undefined, 4000));
    lan.on('leave', ({ name, why }) => api.say(`${name}${why || '离开了'}`, undefined, 4000));
    lan.on('closed', ({ why }) => api.say(why || '联机断开了', undefined, 5000));
  }
  // 聊天室开着的时候，桌面上的随机闲聊先停
  const busyRoom = () => room.active;

  api.addMenuItem({ label: '让大家聊几句', place: 'top', click: pet => converse().then(r => { if (!r.ok && pet) pet.say(r.text, undefined, 4000); }) });
  api.addSettingsPage({ id: 'pets', title: 'AI大家族', icon: 'users', script: 'page.js' });

  // ---------- 设置页调用的方法 ----------
  api.handle('state', () => ({
    pets: api.pets.list().map(p => ({ id: p.id, name: p.name, isMain: p.isMain, character: p.character().id })),
    profiles: api.pets.profiles(), characters: api.pets.characters(), cfg, last, talking,
  }));
  api.handle('create', ({ name, character }) => { api.pets.create({ name, character }); return true; });
  api.handle('rename', ({ id, name }) => api.pets.rename(id, name));
  api.handle('setCharacter', ({ id, character }) => { api.pets.setCharacter(id, character); return true; });
  api.handle('remove', ({ id, deleteMemory }) => api.pets.remove(id, { deleteMemory }));
  api.handle('openSettings', ({ id, page }) => { const p = api.pets.get(id); if (p) p.openSettings(typeof page === 'string' ? page : undefined); return !!p; });
  api.handle('setConfig', patch => {
    for (const k of Object.keys(DEFAULTS)) if (k in patch) cfg[k] = typeof DEFAULTS[k] === 'number' ? Math.max(0, Number(patch[k]) || 0) : !!patch[k];
    cfg.turns = Math.min(60, Math.max(2, cfg.turns || 2));
    cfg.showTime = Math.min(SHOW.max, Math.max(SHOW.min, cfg.showTime || 1));
    save(); schedule(); return cfg;
  });
  api.handle('talkNow', () => converse());

  // ---------- 角色包管理（决策 #94）：导入 zip 先看一眼（重名的话问替换还是另存），再真正导入 ----------
  const staged = new Map();   // 看过还没导入的 zip：token → 内容（只留最近几个）
  const stage = (name, data) => {
    const preview = api.pets.packs.preview(data), token = Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
    staged.set(token, data); while (staged.size > 3) staged.delete(staged.keys().next().value);
    return { token, file: String(name || ''), ...preview };
  };
  api.handle('packs.list', () => api.pets.packs.list().map(({ dir, ...x }) => x));
  api.handle('packs.preview', ({ name, data } = {}) => stage(name, data));
  api.handle('packs.pick', async () => { const f = await api.pets.packs.pickZip(); return f ? stage(f.name, f.data) : null; });
  api.handle('packs.import', ({ token, mode } = {}) => {
    const data = staged.get(token); if (!data) throw new Error('找不到刚才选的文件了，再拖一次');
    const r = api.pets.packs.import(data, mode === 'replace' ? 'replace' : 'new'); staged.delete(token); return r;
  });
  api.handle('packs.export', ({ id } = {}) => api.pets.packs.exportZip(id));
  api.handle('packs.remove', ({ id } = {}) => api.pets.packs.remove(id));
  api.handle('packs.open', ({ id } = {}) => api.pets.packs.openFolder(id));
};

module.exports.DEFAULTS = DEFAULTS;   // 给测试用（scripts/test-decided-defaults.js）
