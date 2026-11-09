const { app, BrowserWindow, ipcMain, Menu, Tray, nativeImage, screen, powerMonitor, shell, dialog, Notification } = require('electron');
const path = require('path');
const fs = require('fs');
const { Settings } = require('./core/settings');
const { ModelHub } = require('./core/models');
const { Characters } = require('./core/character');
const { Memory } = require('./core/memory');
const { Brain } = require('./core/brain');
const { Plugins } = require('./core/plugins');
const { Reflector } = require('./core/reflect');
const exporter = require('./core/export');
const adapters = require('./core/adapters');
const { getEnv, clearEnvCache, fixPath } = require('./core/env');
fixPath();
const { est } = require('./core/memory');
const { Sync } = require('./core/sync');

const ROOT = path.join(__dirname, '..');
const BASE_W = 240, BASE_H = 320;
const SCALES = { '小': 0.75, '中': 1, '大': 1.35 };

// 测试或同一台电脑开多份时：XIAOKE_PET_DATA 指定另一个用户数据文件夹
if (process.env.XIAOKE_PET_DATA) app.setPath('userData', path.resolve(process.env.XIAOKE_PET_DATA));
if (!app.requestSingleInstanceLock()) { app.quit(); }

const { Profiles, ScopedSettings } = require('./core/profiles');
const desktop = require('./core/desktop');

let settings, profiles, plugins, tray, sync;
const pets = new Map();   // 桌宠 id（主角色是 main，其他是档案 id）→ 桌宠
const byWC = new Map();   // 窗口 webContents.id → 桌宠
const UD = () => app.getPath('userData');
const send = (w, ch, d) => w && !w.isDestroyed() && w.webContents.send(ch, d);
const main = () => pets.get('main');
const petOf = e => byWC.get(e.sender.id) || main();
const track = (pet, w) => { const id = w.webContents.id; byWC.set(id, pet); w.on('closed', () => byWC.delete(id)); };
const allSettingsWins = () => [...pets.values()].map(p => p.settingsWin);

// ---------- 一个桌宠 ----------
function createPetInstance(id) {
  const isMain = id === 'main';
  const st = isMain ? settings : new ScopedSettings(settings, profiles, id);
  const pet = { id, isMain, settings: st };
  pet.profile = () => (isMain ? null : profiles.get(id));
  pet.models = new ModelHub(st, isMain ? path.join(UD(), 'work') : path.join(UD(), 'work', 'pets', id));
  // 用量：插件监听 usage 事件就能统计（每个桌宠、每个连接、每个模型）
  pet.models.on('usage', u => plugins.emit('usage', { ...u, pet: id, petName: pet.name() }));
  pet.characters = new Characters(path.join(ROOT, 'characters'), path.join(UD(), 'characters'), path.join(UD(), 'learned'));
  pet.characters.load(st.get('character'));
  pet.memory = new Memory(isMain ? path.join(UD(), 'memory') : path.join(UD(), 'memory', 'profiles', id)).load(pet.characters.current.id);
  pet.name = () => (!isMain && pet.profile() && pet.profile().name) || pet.characters.current.name;
  pet.brain = new Brain({ settings: st, models: pet.models, characters: pet.characters, memory: pet.memory, dataDir: UD(), displayName: isMain ? null : () => pet.profile() && pet.profile().name });
  pet.reflector = new Reflector({ settings: st, models: pet.models, memory: pet.memory, brain: pet.brain });
  pet.say = (text, mood, ms, action) => send(pet.win, 'pet:show', { text, mood, ms, action });
  pet.refreshSettings = () => send(pet.settingsWin, 'settings:changed', null);

  const { brain, reflector, memory, characters } = pet;
  brain.on('chatted', () => reflector.maybeRun());
  reflector.on('start', pet.refreshSettings);
  reflector.on('done', b => { pet.refreshSettings(); if (b.requests) pet.say('我最近好像变了一点，想跟你商量一下', undefined, 15000, 'growth'); });
  reflector.on('failed', pet.refreshSettings);
  brain.on('generating', name => pet.say(`我去给自己画一张「${name}」的表情`, undefined, 4000));
  brain.on('generated', ({ name, pending }) => {
    for (const p of pets.values()) if (p.characters.current.id === characters.current.id) { if (p !== pet) p.characters.load(p.characters.current.id); send(p.win, 'character', p.characters.view()); }
    pet.say(pending ? `「${name}」画好了，在设置里等你审核` : `「${name}」画好了`, pending ? undefined : name, 5000);
    pet.refreshSettings();
  });
  brain.on('generate-failed', ({ name }) => pet.say(`「${name}」没画成，下次再试`, undefined, 4000));
  brain.on('reply', d => plugins.emit('reply', { ...d, pet: id }));
  st.on('change', (s, changes) => {
    const paths = changes.map(c => c.path);
    if (!pet.win || pet.win.isDestroyed()) return;
    if (paths.every(p => p === 'x' || p === 'y')) return;  // 只是挪了位置，不用通知窗口
    if (paths.includes('scale')) setScale(pet, s.scale);
    if (paths.includes('alwaysOnTop')) pet.win.setAlwaysOnTop(s.alwaysOnTop, 'screen-saver');
    if (paths.includes('character')) { characters.load(s.character); memory.load(characters.current.id); send(pet.win, 'character', characters.view()); }
    send(pet.win, 'settings', s);
    pet.refreshSettings();
    if (pet.chatWin && !pet.chatWin.isDestroyed()) pet.chatWin.setTitle(`和${pet.name()}聊天`);
  });
  pet.daily = () => { try { memory.purgeArchive(st.get('memory').archiveDays); reflector.maybeRun(); } catch (e) { console.error(e); } };
  pets.set(id, pet);
  createPetWindow(pet);
  return pet;
}

function createPetWindow(pet) {
  const s = pet.settings.get(), w = Math.round(BASE_W * s.scale), h = Math.round(BASE_H * s.scale);
  const wa = screen.getPrimaryDisplay().workArea, n = [...pets.keys()].indexOf(pet.id);
  const win = pet.win = new BrowserWindow({
    width: w, height: h, ...(([x, y]) => ({ x, y }))(clampToScreen(s.x ?? Math.max(wa.x, wa.x + wa.width - (w + 20) * (n + 1) - 20), s.y ?? wa.y + wa.height - h, w, h)),
    transparent: true, frame: false, resizable: false, hasShadow: false, skipTaskbar: true, alwaysOnTop: s.alwaysOnTop,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true },
  });
  track(pet, win);
  win.setAlwaysOnTop(s.alwaysOnTop, 'screen-saver');
  win.setIgnoreMouseEvents(true, { forward: true });
  // Mac：切换桌面（Space）和全屏程序时也留在屏幕上
  if (process.platform === 'darwin') win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  // 拖动时 moved 一秒触发几十次，停下 400 毫秒后再存位置
  win.on('moved', () => {
    if (pet.moving) return;
    clearTimeout(pet.savePosTimer);
    pet.savePosTimer = setTimeout(() => { if (!win.isDestroyed()) { const [x, y] = win.getPosition(); pet.settings.apply({ x, y }, { record: false }); } }, 400);
  });
}

function closePet(pet) {
  cancelMove(pet); clearTimeout(pet.savePosTimer);
  for (const w of [pet.chatWin, pet.settingsWin, pet.win]) if (w && !w.isDestroyed()) w.destroy();
  pets.delete(pet.id);
  // 解开所有监听，否则全局设置一直拿着这个桌宠，删掉的角色占着内存
  if (pet.settings.dispose) pet.settings.dispose();
  for (const o of [pet.models, pet.brain, pet.reflector]) o && o.removeAllListeners && o.removeAllListeners();
}

// 存下来的位置可能已经不在任何屏幕上了（拔了显示器、改了分辨率），拉回最近的屏幕
function clampToScreen(x, y, w, h) {
  const wa = screen.getDisplayNearestPoint({ x: Math.round(x + w / 2), y: Math.round(y + h / 2) }).workArea;
  return [Math.round(Math.min(Math.max(x, wa.x), wa.x + wa.width - w)), Math.round(Math.min(Math.max(y, wa.y), wa.y + wa.height - h))];
}
function rescueAll() {
  for (const p of pets.values()) {
    if (!p.win || p.win.isDestroyed() || p.moving) continue;
    const b = p.win.getBounds(), [x, y] = clampToScreen(b.x, b.y, b.width, b.height);
    if (x !== b.x || y !== b.y) p.win.setPosition(x, y);
  }
}

function openChat(pet) {
  if (pet.chatWin && !pet.chatWin.isDestroyed()) { pet.chatWin.show(); pet.chatWin.focus(); return; }
  const [px, py] = pet.win.getPosition(), wa = screen.getDisplayNearestPoint({ x: px, y: py }).workArea;
  const W = 360, H = 480;
  pet.chatWin = new BrowserWindow({
    width: W, height: H, minWidth: 300, minHeight: 360, backgroundColor: '#fbf6ef', x: Math.max(wa.x, px - W - 8), y: Math.max(wa.y, Math.min(py, wa.y + wa.height - H)),
    title: `和${pet.name()}聊天`, autoHideMenuBar: true, alwaysOnTop: true, icon: path.join(ROOT, 'assets', 'icon.png'),
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true },
  });
  track(pet, pet.chatWin);
  pet.chatWin.loadFile(path.join(__dirname, 'renderer', 'chat.html'));
}

function openSettings(pet, page) {
  pet.settingsPage = typeof page === 'string' ? page : null;
  const sw = pet.settingsWin;
  if (sw && !sw.isDestroyed()) { if (pet.settingsPage) send(sw, 'settings:page', pet.settingsPage); sw.show(); sw.focus(); return; }
  pet.settingsWin = new BrowserWindow({
    width: 900, height: 700, minWidth: 760, minHeight: 480, title: pet.isMain ? '设置' : `设置 · ${pet.name()}`, backgroundColor: '#fbf6ef', autoHideMenuBar: true, icon: path.join(ROOT, 'assets', 'icon.png'),
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true },
  });
  track(pet, pet.settingsWin);
  pet.settingsWin.loadFile(path.join(__dirname, 'renderer', 'settings.html'));
}

function setScale(pet, s) {
  const win = pet.win, [x, y] = win.getPosition(), oldH = win.getSize()[1];
  const w = Math.round(BASE_W * s), h = Math.round(BASE_H * s);
  win.setBounds({ x, y: y + oldH - h, width: w, height: h });
  send(win, 'scale', s);
}

// ---------- 走动 ----------
// 把桌宠窗口平滑地移到 (x, y)（窗口左上角，DIP）。style: hop 蹦跳着走 / walk 用行走帧 / jump 抛物线跳上跳下 / fall 掉下去
function movePet(pet, x, y, { style = 'hop', speed = 110, arc } = {}) {
  cancelMove(pet);
  const win = pet.win; if (!win || win.isDestroyed()) return Promise.resolve(false);
  if (style === 'instant') { win.setPosition(Math.round(x), Math.round(y)); return Promise.resolve(true); }  // 跟着脚下的窗口挪
  const [x0, y0] = win.getPosition(), dx = Math.round(x) - x0, dy = Math.round(y) - y0, dist = Math.hypot(dx, dy);
  if (dist < 2) return Promise.resolve(true);
  const ms = style === 'jump' || style === 'fall' ? Math.min(900, 380 + dist * 0.9) : Math.max(300, dist / speed * 1000);
  const h = arc ?? (style === 'jump' ? Math.min(120, 40 + Math.abs(dy) * 0.25) : 0);
  pet.moving = true;
  send(win, 'pet:move', { state: 'start', style: style === 'fall' ? 'jump' : style, dir: dx < 0 ? 'left' : 'right' });
  return new Promise(resolve => {
    const t0 = Date.now();
    pet.moveTimer = setInterval(() => {
      if (!win || win.isDestroyed()) { cancelMove(pet); return resolve(false); }
      const t = Math.min(1, (Date.now() - t0) / ms);
      const e = style === 'fall' ? t * t : style === 'jump' ? t : t;  // 掉落加速，其余匀速
      win.setPosition(Math.round(x0 + dx * e), Math.round(y0 + dy * e - h * 4 * t * (1 - t)));
      if (t >= 1) { finishMove(pet); resolve(true); }
    }, 16);
    pet.moveResolve = resolve;
  });
}
function finishMove(pet) {
  clearInterval(pet.moveTimer); pet.moveTimer = null; pet.moving = false; pet.moveResolve = null;
  if (pet.win && !pet.win.isDestroyed()) { send(pet.win, 'pet:move', { state: 'stop' }); const [x, y] = pet.win.getPosition(); pet.settings.apply({ x, y }, { record: false }); }
}
function cancelMove(pet) { if (!pet.moveTimer) return; const r = pet.moveResolve; finishMove(pet); r && r(false); }

function loginArgs() { return app.isPackaged ? [] : [ROOT]; }
function buildMenu(pet) {
  const s = pet.settings.get(), win = pet.win, others = [...pets.values()].filter(p => p !== pet);
  return Menu.buildFromTemplate([
    { label: '聊天…', click: () => openChat(pet) },
    { label: '说句话', click: () => send(win, 'cmd', 'talk') },
    { label: '睡觉 / 醒来', click: () => send(win, 'cmd', 'toggle-sleep') },
    ...(plugins.menuItems.length ? [{ type: 'separator' }, ...plugins.menuItems.filter(m => !m.mainOnly || pet.isMain).map(m => ({ label: m.label, click: () => { try { m.click(handleOf(pet)); } catch (e) { console.error(e); } } }))] : []),
    { type: 'separator' },
    { label: '大小', submenu: Object.entries(SCALES).map(([k, v]) => ({ label: k, type: 'radio', checked: s.scale === v, click: () => pet.settings.apply({ scale: v }) })) },
    { label: '总在最前', type: 'checkbox', checked: s.alwaysOnTop, click: m => pet.settings.apply({ alwaysOnTop: m.checked }) },
    ...(pet.isMain ? [{ label: '开机自启', type: 'checkbox', checked: app.getLoginItemSettings({ args: loginArgs() }).openAtLogin, click: m => app.setLoginItemSettings({ openAtLogin: m.checked, args: loginArgs() }) }] : []),
    { label: pet.isMain ? '设置…' : `${pet.name()}的设置…`, click: () => openSettings(pet) },
    ...(!pet.isMain ? [{ label: '主程序设置…', click: () => openSettings(main()) }] : []),
    { type: 'separator' },
    { label: '回到右下角', click: () => { const wa = screen.getPrimaryDisplay().workArea; const [w, h] = win.getSize(); win.setPosition(wa.x + wa.width - w - 40, wa.y + wa.height - h); } },
    { label: '显示 / 隐藏', click: () => (win.isVisible() ? win.hide() : win.show()) },
    ...(others.length ? [{ label: '其他角色', submenu: others.map(p => ({ label: p.name(), click: () => { p.win.show(); p.win.focus(); } })) }] : []),
    { label: '重新载入', click: () => { pet.characters.load(pet.settings.get('character')); win.reload(); } },
    { label: '退出', click: () => app.quit() },
  ]);
}

function settingsPayload(pet) {
  clearEnvCache();
  const { characters, memory, brain, reflector } = pet, st = pet.settings;
  const c = characters.current, rel = f => require('url').pathToFileURL(path.join(c.learnedDir, f)).href;
  const readJ = f => { try { return JSON.parse(fs.readFileSync(path.join(c.learnedDir, f), 'utf8')); } catch { return {}; } };
  const avail = (a, o) => { try { return !!a.available(o); } catch { return false; } };
  const types = [...adapters.registry.values()].map(a => ({
    id: a.id, name: a.name, group: a.group || '其他', description: a.description || '', setup: a.setup || [],
    kinds: a.kinds, vision: !!a.vision, visionViaFile: !!a.visionViaFile, models: a.models, fields: a.fields || [], cli: /命令行/.test(a.group || ''), available: avail(a, adapters.defaults(a)),
  })).sort((x, y) => adapters.groupRank(x.group) - adapters.groupRank(y.group));
  const rankOf = p => { const a = adapters.get(p.type); return a ? adapters.groupRank(a.group) : 99; };
  const providers = [...(settings.get('providers') || [])].sort((x, y) => rankOf(x) - rankOf(y)).map(p => {
    const a = adapters.get(p.type), o = a ? { ...adapters.defaults(a), ...p.options } : {};
    return { ...p, typeName: a ? a.name : p.type + '（类型已不存在）', kinds: a ? a.kinds : [], vision: !!(a && a.vision), visionViaFile: !!(a && a.visionViaFile), models: a ? (a.modelsFor ? a.modelsFor(o) : a.models) : [],
      available: a ? avail(a, o) : false, envMissing: a ? (a.fields || []).filter(f => f.env && o[f.key] && !getEnv(o[f.key], o.keyScope)).map(f => o[f.key]) : [] };
  });
  return {
    settings: st.get(), types, providers,
    scope: { petId: pet.id, isMain: pet.isMain, name: pet.name(), mainName: main().name(), mainModels: settings.get('models'), follows: pet.isMain ? {} : Object.fromEntries(Object.keys(settings.get('models')).map(r => [r, !st.overridden(r)])) },
    characters: characters.list().map(({ id, name }) => ({ id, name })),
    current: { name: pet.name(), avatar: characters.view().moods[c.states.idle] },
    plugins: plugins.loaded.map(({ id, name, version, description, enabled, status, builtin }) => ({ id, name, version, description, enabled, status, builtin })),
    pluginPages: pet.isMain ? plugins.pages.map(({ plugin, id, title, icon, url }) => ({ plugin, id, title, icon, url })) : [],
    learnedMoods: Object.entries(readJ('moods.json')).map(([name, f]) => ({ name, url: rel(f) })),
    pendingMoods: Object.entries(readJ('pending.json')).map(([name, f]) => ({ name, url: rel(f) })),
    learnedLines: c.learnedLines,
    imagesToday: brain.imagesToday().n,
    memoryInfo: {
      core: memory.data.core, coreTokens: memory.coreTokens(), compressed: memory.data.compressed, compressedTokens: est(memory.data.compressed),
      diaryTokens: memory.diaryTokens, lastReview: memory.data.lastReview, reviewing: reflector.running, archiveDays: memory.archiveDays().length,
    },
    growth: { patches: memory.data.patches, changes: memory.data.changes.slice(0, 100), reviews: memory.data.reviews.slice(0, 20), personality: c.personalityText },
    page: pet.settingsPage,
  };
}

// ---------- 给插件用 ----------
// 插件拿到的桌宠句柄：只暴露安全、稳定的东西
function handleOf(pet) {
  return {
    id: pet.id, isMain: pet.isMain,
    get name() { return pet.name(); },
    get alive() { return pets.get(pet.id) === pet && pet.win && !pet.win.isDestroyed(); },
    get busy() { return !!pet.brain.busy; },
    get visible() { return !!(pet.win && !pet.win.isDestroyed() && pet.win.isVisible()); },
    character: () => pet.characters.current,
    profile: () => (pet.isMain ? null : { ...pet.profile() }),
    models: pet.models,
    say: (text, mood, ms) => pet.say(text, mood, ms),
    peerTalk: opts => pet.brain.peerTalk(opts),
    notePeer: entry => pet.memory.addPeer(entry),
    openSettings: page => openSettings(pet, page),
    openChat: () => openChat(pet),
    // 状态：idle / happy / talk / think / drag / sleep（渲染进程报上来的）
    get state() { return pet.rendererState || 'idle'; },
    get moving() { return !!pet.moving; },
    get chatOpen() { return !!(pet.chatWin && !pet.chatWin.isDestroyed() && pet.chatWin.isVisible()); },
    // 窗口位置和大小（DIP）；moveTo 返回 Promise，走完为 true，被打断为 false
    bounds: () => (pet.win && !pet.win.isDestroyed() ? pet.win.getBounds() : null),
    moveTo: (x, y, opts) => movePet(pet, x, y, opts),
    stop: () => cancelMove(pet),
    hwnd: () => (pet.win && !pet.win.isDestroyed() ? pet.win.getNativeWindowHandle().readUInt32LE(0) : 0),
    observe: opts => pet.brain.observe(opts),
    // 聊天室：围绕一个话题说一句；noteRoom 把一句记进她的日记（标明来自聊天室）
    roomTalk: opts => pet.brain.roomTalk(opts),
    noteRoom: entry => pet.memory.addRoom(entry),
    avatar: () => { try { const c = pet.characters.current; return pet.characters.view().moods[c.states.idle]; } catch { return null; } },
    // 转身：'left' / 'right'，停下后也保持这个朝向
    face: dir => send(pet.win, 'pet:face', dir),
  };
}
const petsApi = {
  list: () => [...pets.values()].map(handleOf),
  get: id => (pets.get(id) ? handleOf(pets.get(id)) : null),
  profiles: () => profiles.list().map(p => ({ ...p, running: pets.has(p.id) })),
  characters: () => main().characters.list().map(({ id, name }) => ({ id, name })),
  // 新建档案并让它出现在桌面上
  create: ({ name, character } = {}) => {
    const p = profiles.add({ name, character: character || settings.get('character') });
    const pet = createPetInstance(p.id); refreshAllSettings(); return handleOf(pet);
  },
  // 把已保存的档案都放到桌面上（插件启动时调用）
  startAll: () => { for (const p of profiles.list()) if (!pets.has(p.id)) createPetInstance(p.id); },
  stopAll: () => { for (const pet of [...pets.values()]) if (!pet.isMain) closePet(pet); },
  rename: (id, name) => {
    const p = profiles.get(id); if (!p || !String(name || '').trim()) return false;
    p.name = String(name).trim(); profiles.save();
    const pet = pets.get(id); if (pet && pet.settingsWin && !pet.settingsWin.isDestroyed()) pet.settingsWin.setTitle(`设置 · ${p.name}`);
    refreshAllSettings(); return true;
  },
  setCharacter: (id, character) => { const pet = pets.get(id); if (pet && !pet.isMain) pet.settings.apply({ character }); refreshAllSettings(); },
  // 删除档案；deleteMemory 为 true 时连记忆一起删
  remove: (id, { deleteMemory = false } = {}) => {
    if (id === 'main') return false;
    const pet = pets.get(id); if (pet) closePet(pet);
    profiles.remove(id);
    if (deleteMemory) fs.rmSync(path.join(UD(), 'memory', 'profiles', id), { recursive: true, force: true });
    refreshAllSettings(); return true;
  },
};
// ---------- 局域网同步 ----------
// 这几项只属于这台电脑（屏幕不一样、信任哪个外部插件是这台电脑自己的事），不同步
const LOCAL_KEYS = ['x', 'y', 'scale', 'alwaysOnTop'];
const PROFILE_LOCAL = ['x', 'y', 'scale'];
function setupSync() {
  sync = new Sync({ dir: UD(), virtual: {
    '@settings': {
      read: () => { const d = JSON.parse(JSON.stringify(settings.data)); for (const k of LOCAL_KEYS) delete d[k]; if (d.plugins) delete d.plugins.approved; return d; },
      write: obj => {
        const patch = {};
        for (const [k, v] of Object.entries(obj || {})) if (!LOCAL_KEYS.includes(k) && k !== 'plugins') patch[k] = v;
        if (obj && obj.plugins && Array.isArray(obj.plugins.disabled)) patch['plugins.disabled'] = obj.plugins.disabled;
        settings.apply(patch, { record: false });
      },
    },
    '@profiles': {
      read: () => profiles.list().map(p => { const c = { ...p }; for (const k of PROFILE_LOCAL) delete c[k]; return c; }),
      write: arr => {
        if (!Array.isArray(arr)) return;
        const mine = new Map(profiles.list().map(p => [p.id, p]));
        profiles.items = arr.filter(p => p && p.id).map(p => { const old = mine.get(p.id) || {}; const c = { ...p }; for (const k of PROFILE_LOCAL) c[k] = old[k] ?? null; return c; });
        profiles.save();
        // 对方删掉的档案，这边也关掉；还在的刷新一下
        for (const pet of [...pets.values()]) {
          if (pet.isMain) continue;
          if (!profiles.get(pet.id)) closePet(pet);
          else { pet.characters.load(pet.settings.get().character); pet.memory.load(pet.characters.current.id); send(pet.win, 'character', pet.characters.view()); send(pet.win, 'settings', pet.settings.get()); }
        }
      },
    },
  } });
  sync.on('changed', paths => {
    if (!paths.some(p => !p.startsWith('@'))) return refreshAllSettings();
    // 记忆、角色包、学会的表情变了：每个桌宠重新读一遍
    for (const pet of pets.values()) {
      try { pet.characters.load(pet.characters.current.id); pet.memory.load(pet.characters.current.id); send(pet.win, 'character', pet.characters.view()); } catch (e) { console.error('[sync] 重新加载失败', e.message); }
    }
    refreshAllSettings();
  });
  sync.on('status', refreshAllSettings);
  sync.on('paired', ({ name }) => main() && main().say(`和「${name}」上的我连上了，以后会自动同步记忆`, undefined, 6000));
  sync.start();
  plugins.pages.push({ plugin: 'core-sync', id: 'core-sync:main', title: '同步', icon: 'sync', url: require('url').pathToFileURL(path.join(__dirname, 'renderer', 'sync-page.js')).href });
  const wrap = fn => async a => { try { return await fn(a || {}); } catch (e) { return { error: e.message }; } };
  plugins.rpc['core-sync'] = {
    state: wrap(() => sync.status()),
    enable: wrap(({ on }) => { sync.setEnabled(on); return sync.status(); }),
    setName: wrap(({ name }) => { sync.setName(name); return sync.status(); }),
    code: wrap(() => sync.newCode()),
    pair: wrap(async ({ host, port, code, prefer }) => sync.pair(String(host || '').trim(), Number(port) || undefined, code, prefer)),
    unpair: wrap(({ id }) => { sync.unpair(id); return sync.status(); }),
    syncNow: wrap(({ id }) => sync.syncNow(id)),
  };
}

function refreshAllSettings() { for (const w of allSettingsWins()) send(w, 'settings:changed', null); }

// 插件开的窗口
const pluginWins = new Map();
function winHandle(key) {
  const get = () => { const w = pluginWins.get(key); return w && !w.isDestroyed() ? w : null; };
  return {
    get isOpen() { return !!get(); },
    send: (ch, data) => { const w = get(); if (w) w.webContents.send('plugin:' + ch, data); },
    bounds: () => { const w = get(); return w ? w.getBounds() : null; },
    focus: () => { const w = get(); if (w) { w.show(); w.focus(); } },
    close: () => { const w = get(); if (w) w.close(); },
  };
}

let fxInst = null;
const fxShared = () => { if (!fxInst) { fxInst = require('./core/fx')(UD()); fxInst.refresh(); } return fxInst; };

function makePluginApi(p, mgr) {
  return {
    id: p.id, dir: p.dir,
    registerAdapter: a => adapters.registerAdapter(a),
    // click 会收到点菜单的那个桌宠的句柄；mainOnly: true 时只在主角色的菜单里出现
    addMenuItem: item => mgr.menuItems.push(item),
    on: (ev, fn) => mgr.on(ev, fn),
    // 发一个事件给所有插件（插件之间打招呼用，比如 AI大家族聊天时让生活方式别乱走）
    emit: (ev, data) => mgr.emit(ev, data),
    say: (text, mood, ms) => main().say(text, mood, ms),
    settings: { get: k => settings.get(k) },
    get models() { return main().models; },
    character: () => main().characters.current,
    pets: petsApi,
    // 在主角色的设置窗口里加一页：script 是插件目录里的 JS，里面调用 window.registerSettingsPage(id, render)
    addSettingsPage: ({ id, title, icon = 'puzzle', script }) => !path.resolve(p.dir, String(script)).startsWith(path.resolve(p.dir) + path.sep) ? console.error(`[${p.id}] 设置页脚本必须在插件目录里`) : mgr.pages.push({ plugin: p.id, id: `${p.id}:${id}`, title, icon, url: require('url').pathToFileURL(path.join(p.dir, script)).href }),
    // 设置页里 window.pet.plugin.call(插件id, method, args) 会调到这里
    handle: (method, fn) => { (mgr.rpc[p.id] = mgr.rpc[p.id] || {})[method] = fn; },
    refreshSettings: refreshAllSettings,
    idleTime: () => powerMonitor.getSystemIdleTime(),
    // 桌面：当前窗口、屏幕工作区、鼠标位置、截某个窗口（只在 Windows 上能读窗口）
    desktop: {
      available: desktop.available,
      foreground: () => {
        const f = desktop.foreground(); if (!f) return null;
        const own = new Set(); for (const p of pets.values()) for (const w of [p.win, p.chatWin, p.settingsWin]) if (w && !w.isDestroyed()) own.add(w.getNativeWindowHandle().readUInt32LE(0));
        let rect = f.rect; if (process.platform === 'win32') try { rect = screen.screenToDipRect(null, f.rect); } catch {}
        return { ...f, rect, own: process.platform === 'darwin' ? !!f.ownPid : own.has(f.hwnd) };
      },
      // 某个窗口现在在哪（DIP）；关掉了返回 null
      windowInfo: hwnd => {
        const f = desktop.info(hwnd); if (!f) return null;
        let rect = f.rect; if (process.platform === 'win32') try { rect = screen.screenToDipRect(null, f.rect); } catch {}
        return { ...f, rect };
      },
      workAreaAt: (x, y) => screen.getDisplayNearestPoint({ x: Math.round(x), y: Math.round(y) }).workArea,
      displays: () => screen.getAllDisplays().map(d => d.workArea),
      cursor: () => screen.getCursorScreenPoint(),
      // 截一个窗口，返回 { mime, data(base64), width, height }；找不到返回 null。图片只在内存里，不落盘
      capture: async (hwnd, maxWidth = 1280) => {
        const { desktopCapturer } = require('electron');
        const src = (await desktopCapturer.getSources({ types: ['window'], thumbnailSize: { width: maxWidth, height: Math.round(maxWidth * 0.75) } })).find(x => x.id.startsWith(`window:${hwnd}:`));
        if (!src || src.thumbnail.isEmpty()) return null;
        const sz = src.thumbnail.getSize();
        return { mime: 'image/jpeg', data: src.thumbnail.toJPEG(80).toString('base64'), width: sz.width, height: sz.height, name: src.name };
      },
    },
    dataDir: path.join(UD(), 'plugin-data', p.id),
    // 要跟着局域网同步的数据放这里（在记忆文件夹里）
    syncDir: name => path.join(UD(), 'memory', '_' + String(name).replace(/[^\w-]/g, '')),
    // 插件自己的窗口：page 是插件目录里的 html。返回 { send, bounds, focus, close, isOpen, on }
    openWindow: ({ id, page, title, width = 720, height = 640, minWidth = 420, minHeight = 420 }) => {
      const key = `${p.id}:${id}`, file = path.resolve(p.dir, String(page));
      if (!file.startsWith(path.resolve(p.dir) + path.sep)) throw new Error('窗口页面必须在插件目录里');
      let w = pluginWins.get(key);
      if (w && !w.isDestroyed()) { w.show(); w.focus(); }
      else {
        const wa = screen.getPrimaryDisplay().workArea;
        w = new BrowserWindow({ width, height, minWidth, minHeight, x: wa.x + Math.round((wa.width - width) / 2), y: wa.y + Math.round((wa.height - height) / 3), title: title || p.name, backgroundColor: '#fbf6ef', autoHideMenuBar: true, icon: path.join(ROOT, 'assets', 'icon.png'),
          webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true } });
        pluginWins.set(key, w);
        w.loadFile(file);
        const fire = ev => () => mgr.emit('window', { plugin: p.id, id, event: ev, bounds: w.isDestroyed() ? null : w.getBounds() });
        w.on('show', fire('open')); w.webContents.once('did-finish-load', fire('open'));
        w.on('moved', fire('moved')); w.on('resized', fire('moved'));
        w.on('closed', () => { pluginWins.delete(key); mgr.emit('window', { plugin: p.id, id, event: 'close', bounds: null }); });
      }
      return winHandle(key);
    },
    window: id => winHandle(`${p.id}:${id}`),
    // 按模型单价估算花费（美元）；不知道单价返回 null
    costOf: (model, input, output, t) => require('./core/prices').costOf(model, input, output, settings.get('prices') || {}, t),
    // 单价表：list() 列出所有模型的价格和来源；set(模型, [输入, 输出]) 改价，set(模型, null) 恢复默认
    prices: {
      list: () => require('./core/prices').list(settings.get('prices') || {}),
      norm: m => require('./core/prices').norm(m),
      set: (model, price) => { const P = require('./core/prices'), m = P.norm(model); if (!m) return false; const cur = { ...(settings.get('prices') || {}) }; if (price == null) delete cur[m]; else if (P.valid(price)) cur[m] = price; else return false; settings.apply({ prices: cur }); return true; },
    },
    // 汇率（美元 → 人民币 / 欧元 / 日元），每天取一次：format(美元, 'CNY') → "¥1.23"
    get fx() { return fxShared(); },
    // 让用户选一个文件（比如场景图），返回路径或 null
    pickFile: async ({ title, filters, directory } = {}) => { const r = await dialog.showOpenDialog({ title, filters, properties: directory ? ['openDirectory', 'createDirectory'] : ['openFile'] }); return r.canceled ? null : r.filePaths[0]; },
    // 打开一个文件或文件夹（用系统默认程序）
    openPath: p => shell.openPath(String(p)),
    // 弹一条系统通知（Windows 右下角 / Mac 通知中心）；点通知会调用 onClick。系统不支持时返回 false
    notify: ({ title, body, onClick } = {}) => {
      if (!Notification.isSupported()) return false;
      const n = new Notification({ title: String(title || p.name), body: String(body || ''), icon: path.join(ROOT, 'assets', 'icon.png') });
      if (onClick) n.on('click', onClick);
      n.show(); mgr.emit('notify', { plugin: p.id, title, body }); return true;
    },
    log: (...a) => console.log(`[${p.id}]`, ...a),
  };
}

app.whenReady().then(() => {
  if (process.platform === 'darwin' && app.dock) app.dock.hide();  // 桌宠不占程序坞，从菜单栏图标操作
  settings = new Settings(UD()).load();
  // 旧版设置里模型直接写的是类型 id（比如 codex-cli、jev），自动转成连接
  { const provs = [...(settings.get('providers') || [])], patch = {};
    for (const [role, cfg] of Object.entries(settings.get('models'))) {
      if (!cfg.adapter || provs.some(p => p.id === cfg.adapter)) continue;
      const a = adapters.get(cfg.adapter);
      if (!a) { patch[`models.${role}`] = { adapter: '', model: '' }; continue; }
      let p = provs.find(x => x.type === a.id);
      if (!p) {
        const options = adapters.defaults(a);
        if (a.id === 'jev' && !getEnv(options.apiKeyEnv)) options.mode = 'cli';  // 以前用的是命令行登录
        p = { id: a.id + '-' + Math.random().toString(36).slice(2, 6), type: a.id, name: a.name, options }; provs.push(p);
      }
      patch[`models.${role}.adapter`] = p.id;
    }
    if (Object.keys(patch).length) settings.apply({ providers: provs, ...patch }, { record: false }); }
  profiles = new Profiles(UD()).load();
  settings.setMaxListeners(50);
  fs.mkdirSync(path.join(UD(), 'plugins'), { recursive: true });
  plugins = new Plugins({ dirs: [path.join(UD(), 'plugins'), path.join(ROOT, 'plugins')], builtinDir: path.join(ROOT, 'plugins'), settings, makeApi: makePluginApi });
  plugins.pages = []; plugins.rpc = {};

  const m = createPetInstance('main');
  screen.on('display-removed', () => setTimeout(rescueAll, 500));
  screen.on('display-metrics-changed', () => setTimeout(rescueAll, 500));
  setupSync();
  plugins.loadAll();
  // 每天：清理过期归档，检查要不要兜底审视
  const daily = () => { for (const p of pets.values()) p.daily(); };
  setTimeout(daily, 60e3); setInterval(daily, 24 * 3600e3);

  const trayIcon = nativeImage.createFromPath(path.join(ROOT, 'assets', 'icon.png'));
  tray = new Tray(process.platform === 'darwin' ? trayIcon.resize({ height: 18 }) : trayIcon.resize({ width: 16, height: 16 }));
  tray.setToolTip(m.characters.current.fullName || m.characters.current.name);
  tray.on('click', () => { const show = !main().win.isVisible(); for (const p of pets.values()) show ? p.win.show() : p.win.hide(); });
  tray.on('right-click', () => tray.popUpContextMenu(buildMenu(main())));

  setInterval(() => plugins.emit('tick', { idle: powerMonitor.getSystemIdleTime() }), 60e3);
  plugins.emit('ready', {});
});
app.on('window-all-closed', () => {});
app.on('second-instance', () => { for (const p of pets.values()) p.win && p.win.show(); });

// ---------- IPC ----------
// 每个窗口都属于某个桌宠，按发消息的窗口找到是谁
const P = fn => (e, ...a) => fn(petOf(e), ...a);
// 她画的表情、攒的台词按角色包存，同一个包的桌宠共用，改了要一起刷新
function reloadPack(charId) { for (const p of pets.values()) if (p.characters.current.id === charId) { p.characters.load(charId); send(p.win, 'character', p.characters.view()); } }

ipcMain.handle('init', P(pet => ({ character: pet.characters.view(), settings: pet.settings.get(), isMain: pet.isMain, name: pet.name() })));
ipcMain.on('set-ignore', P((pet, v) => pet.win && !pet.win.isDestroyed() && pet.win.setIgnoreMouseEvents(v, { forward: true })));
ipcMain.on('pet-state', P((pet, st) => { pet.rendererState = st; }));
ipcMain.on('drag', P((pet, { dx, dy }) => { cancelMove(pet); plugins.emit('dragged', { pet: pet.id }); const w = pet.win; if (!w || w.isDestroyed()) return; const [x, y] = w.getPosition(); w.setPosition(x + dx, y + dy); }));
ipcMain.on('menu', P(pet => buildMenu(pet).popup({ window: pet.win })));
ipcMain.on('open-chat', P(pet => openChat(pet)));
ipcMain.on('open-settings', P((pet, page) => openSettings(pet, page)));
ipcMain.on('bubble-action', P((pet, a) => { if (a === 'growth') openSettings(pet, 'growth'); if (a === 'conn') openSettings(pet, settings.get('providers').length ? 'models' : 'conn'); }));
ipcMain.handle('idle-time', () => powerMonitor.getSystemIdleTime());
ipcMain.handle('idle-talk', P((pet, ctx) => pet.brain.idleTalk(ctx)));

ipcMain.handle('chat:history', P(pet => { const c = pet.characters.current, v = pet.characters.view(); return { name: pet.name(), avatar: v.moods[c.states.idle], history: pet.memory.recent(40) }; }));
ipcMain.handle('chat:send', P(async (pet, text) => {
  plugins.emit('chat', { text, pet: pet.id });
  send(pet.win, 'pet:think', true);
  const r = await pet.brain.chat(text);
  send(pet.win, 'pet:think', false);
  pet.say(r.say.join('\n'), r.mood, Math.min(15000, 3000 + r.say.join('').length * 250));
  return r;
}));
ipcMain.handle('chat:confirm', P((pet, ok) => { const r = pet.brain.confirm(ok); pet.say(r.say.join('\n'), r.mood); return r; }));

ipcMain.handle('settings:get', P(pet => settingsPayload(pet)));
ipcMain.handle('settings:set', P((pet, patch) => pet.settings.apply(patch)));
ipcMain.handle('settings:undo', P(pet => pet.settings.undo()));
ipcMain.handle('settings:test', P(async (pet, role) => { clearEnvCache(); try { return { ok: true, text: await pet.models.test(role) }; } catch (e) { return { ok: false, text: e.message }; } }));
ipcMain.handle('providers:add', P((pet, type) => {
  const a = adapters.get(type); if (!a) return settingsPayload(pet);
  const list = settings.get('providers') || [], id = type + '-' + Date.now().toString(36).slice(-4);
  const options = adapters.defaults(a), preset = a.PRESETS && a.PRESETS[options.preset];
  const patch = { providers: [...list, { id, type, name: preset ? preset.label : a.name, options }] };
  // 第一个能聊天/画图的连接：自动用上，新用户加完连接就能说话
  const first = a.modelsFor ? a.modelsFor(options) : (a.models || []), mdl = { adapter: id, model: first[0] || '' };
  const cur = settings.get('models'), has = r => cur[r].adapter && list.some(p => p.id === cur[r].adapter);
  if (a.kinds.includes('llm')) for (const r of ['chat', 'idle']) if (!has(r)) patch[`models.${r}`] = mdl;
  if (a.kinds.includes('image') && !has('image')) patch['models.image'] = mdl;
  if (a.kinds.includes('judge') && !has('judge')) patch['models.judge'] = mdl;
  settings.apply(patch);
  return settingsPayload(pet);
}));
ipcMain.handle('providers:update', P((pet, { id, name, options }) => {
  const list = (settings.get('providers') || []).map(p => p.id === id ? { ...p, ...(name != null ? { name } : {}), options: { ...p.options, ...(options || {}) } } : p);
  settings.apply({ providers: list }); return settingsPayload(pet);
}));
ipcMain.handle('providers:remove', P((pet, id) => {
  const patch = { providers: (settings.get('providers') || []).filter(p => p.id !== id) };
  for (const [role, cfg] of Object.entries(settings.get('models'))) if (cfg.adapter === id) patch[`models.${role}`] = { adapter: '', model: '' };
  settings.apply(patch);
  // 档案里用到这个连接的模型改回跟随主角色
  let dirty = false;
  for (const pr of profiles.list()) for (const [r, c] of Object.entries(pr.models || {})) if (c && c.adapter === id) { delete pr.models[r]; dirty = true; }
  if (dirty) { profiles.save(); refreshAllSettings(); }
  return settingsPayload(pet);
}));
ipcMain.handle('providers:test', P(async (pet, id) => {
  clearEnvCache();
  try {
    const { a, options } = pet.models.resolve(id);
    if (a.judge) { const r = await a.judge({ state: '用户说：早上好', questions: { greet: { type: 'noul', instructions: '这是问候吗？' } }, options }); return { ok: true, text: `能用。"早上好"是问候的概率：${Math.round(Number(r.greet) * 100)}%` }; }
    if (!a.chat) return { ok: true, text: '这个连接只能画图，画图会消耗额度，请从「自动生成」里手动生成一张来测试' };
    const model = (a.modelsFor ? a.modelsFor(options) : a.models)[0];
    return { ok: true, text: await a.chat({ system: '用一句很短的中文打个招呼。', messages: [{ role: 'user', content: '你好' }], model, options, workDir: path.join(UD(), 'work', 'test') }) };
  } catch (e) { return { ok: false, text: e.message }; }
}));
ipcMain.handle('providers:models', P(async (pet, id) => { clearEnvCache(); try { return await pet.models.listModels(id); } catch { return { suggested: [], live: [] }; } }));
ipcMain.handle('settings:approve', P((pet, name) => { pet.characters.approvePending(name); reloadPack(pet.characters.current.id); return settingsPayload(pet); }));
ipcMain.handle('settings:remove-mood', P((pet, { name, pending }) => { pet.characters.removeMood(name, { pending }); reloadPack(pet.characters.current.id); return settingsPayload(pet); }));
ipcMain.handle('settings:remove-line', P((pet, { category, text }) => { pet.characters.removeLine(category, text); reloadPack(pet.characters.current.id); return settingsPayload(pet); }));
ipcMain.handle('settings:gen-mood', P(async (pet, { name, desc }) => pet.brain.generateMood(name, desc, { manual: true })));
ipcMain.handle('memory:clear', P(pet => { pet.memory.clear(); return settingsPayload(pet); }));
ipcMain.handle('memory:core-add', P((pet, { section, text }) => { pet.memory.addCore(section, text, { by: 'user' }); return settingsPayload(pet); }));
ipcMain.handle('memory:core-edit', P((pet, { id, text, section }) => { pet.memory.updateCore(id, text, { by: 'user', section }); return settingsPayload(pet); }));
ipcMain.handle('memory:core-remove', P((pet, id) => { pet.memory.removeCore(id, { by: 'user' }); return settingsPayload(pet); }));
ipcMain.handle('memory:undo', P((pet, id) => { pet.memory.undoChange(id); return settingsPayload(pet); }));
ipcMain.handle('memory:review', P(async pet => { try { const b = await pet.reflector.run({ manual: true }); return { ok: true, brief: b }; } catch (e) { return { ok: false, text: e.message }; } }));
ipcMain.handle('memory:archive', P((pet, { day, q }) => q ? pet.memory.searchArchive(q) : day ? pet.memory.readArchive(day) : pet.memory.archiveDays()));
ipcMain.handle('growth:decide', P((pet, { id, status, to }) => { pet.memory.decide(id, status, to); return settingsPayload(pet); }));
ipcMain.handle('growth:restore', P(pet => { pet.memory.restoreOriginal(); return settingsPayload(pet); }));
ipcMain.handle('export:scan', P(pet => exporter.scan({ characters: pet.characters, models: pet.models })));
ipcMain.handle('export:run', P(async (pet, { selected, version }) => {
  const r = await dialog.showOpenDialog(pet.settingsWin, { title: '选择导出到哪个文件夹', properties: ['openDirectory', 'createDirectory'] });
  if (r.canceled || !r.filePaths[0]) return null;
  const out = await exporter.run({ characters: pet.characters, patches: pet.memory.approvedPatches(), outDir: r.filePaths[0], selected, version });
  shell.showItemInFolder(out.zip || out.dir);
  return out;
}));
ipcMain.handle('plugin:toggle', (_e, { id, enabled }) => {
  const d = new Set(settings.get('plugins').disabled), ok = new Set(settings.get('plugins').approved || []);
  enabled ? d.delete(id) : d.add(id);
  const p = plugins.loaded.find(x => x.id === id); if (enabled && p && !p.builtin) ok.add(id);
  settings.apply({ 'plugins.disabled': [...d], 'plugins.approved': [...ok] }); return '重启后生效';
});
// 插件设置页调用插件自己的方法
ipcMain.handle('plugin:call', async (_e, { plugin, method, args }) => {
  const fn = plugins.rpc[plugin] && plugins.rpc[plugin][method];
  if (!fn) throw new Error(`插件 ${plugin} 没有 ${method}`);
  return await fn(args);
});
ipcMain.on('open-folder', P((pet, which) => {
  const map = { plugins: path.join(UD(), 'plugins'), characters: path.join(UD(), 'characters'), learned: pet.characters.current.learnedDir, data: UD() };
  fs.mkdirSync(map[which], { recursive: true }); shell.openPath(map[which]);
}));
