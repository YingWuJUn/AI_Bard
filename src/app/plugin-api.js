// 给插件用的接口：桌宠句柄、AI大家族管理（api.pets）、插件窗口，以及每个插件拿到的 api 对象。
const { BrowserWindow, screen, powerMonitor, shell, dialog, Notification, desktopCapturer, nativeImage } = require('electron');
const path = require('path');
const fs = require('fs');
const { pathToFileURL } = require('url');
const ctx = require('./ctx');
const adapters = require('../core/adapters');
const desktop = require('../core/desktop');
const { movePet, cancelMove } = require('./move');
const { closePet, openChat, openSettings } = require('./windows');
const { send } = ctx;
const { safeId, safeJoin } = require('../core/safe');
const packs = require('../core/packs');
const { Characters } = require('../core/character');
const { app } = require('electron');
const packDirs = () => ({ builtinDir: path.join(ctx.ROOT, 'characters'), userDir: path.join(ctx.UD(), 'characters') });
// 设置页传来的文件内容可能是 Buffer、Uint8Array 或 base64 字符串
const toBuf = b => (Buffer.isBuffer(b) ? b : b instanceof Uint8Array ? Buffer.from(b) : typeof b === 'string' ? Buffer.from(b, 'base64') : (() => { throw new Error('没收到文件内容'); })());

// 插件拿到的桌宠句柄：只暴露安全、稳定的东西
function handleOf(pet) {
  return {
    id: pet.id, isMain: pet.isMain,
    get name() { return pet.name(); },
    get alive() { return ctx.pets.get(pet.id) === pet && pet.win && !pet.win.isDestroyed(); },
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
    // 按她的人设做一件事、回一段 JSON（跑团插件用，见 Brain.actAs）
    actAs: opts => pet.brain.actAs(opts),
    avatar: () => { try { const c = pet.characters.current; return pet.characters.view().moods[c.states.idle]; } catch { return null; } },
    // 待机那张图缩成小图（data URL，宽 width 像素）：联机时发给别的电脑当头像用，原图不出这台电脑
    avatarData: (width = 128) => {
      try {
        const c = pet.characters.current, img = nativeImage.createFromPath(c.moods[c.states.idle].file); if (img.isEmpty()) return null;
        const sz = img.getSize(), w = Math.min(width, sz.width);
        return 'data:image/png;base64,' + img.resize({ width: w, height: Math.round(sz.height * w / sz.width), quality: 'good' }).toPNG().toString('base64');
      } catch { return null; }
    },
    // 转身：'left' / 'right'，停下后也保持这个朝向
    face: dir => send(pet.win, 'pet:face', dir),
    // 在她身上挂一个状态牌（比如爬塔时「思考中」）：{ title, state, text, sub, lights: [{ key, label, on }] }；null 收起来
    activity: a => send(pet.win, 'pet:activity', a || null),
    // 藏起来 / 叫出来（不抢焦点），比如聊天室最小化时站在里面的她们一起藏
    hide: () => { if (pet.win && !pet.win.isDestroyed()) pet.win.hide(); },
    show: () => { if (pet.win && !pet.win.isDestroyed() && !pet.win.isVisible()) pet.win.showInactive(); },
  };
}

// 新建桌宠要用 pet.js，它又间接用到这里，所以用到时再取
const createPet = id => require('./pet').createPetInstance(id);

const petsApi = {
  list: () => [...ctx.pets.values()].map(handleOf),
  get: id => (ctx.pets.get(id) ? handleOf(ctx.pets.get(id)) : null),
  profiles: () => ctx.profiles.list().map(p => ({ ...p, running: ctx.pets.has(p.id) })),
  characters: () => ctx.main().characters.list().map(({ id, name }) => ({ id, name })),
  // 新建档案并让它出现在桌面上
  create: ({ name, character } = {}) => {
    const p = ctx.profiles.add({ name, character: character || ctx.settings.get('character') });
    const pet = createPet(p.id); ctx.refreshAllSettings(); return handleOf(pet);
  },
  // 把已保存的档案都放到桌面上（插件启动时调用）
  startAll: () => { for (const p of ctx.profiles.list()) if (!ctx.pets.has(p.id)) createPet(p.id); },
  stopAll: () => { for (const pet of [...ctx.pets.values()]) if (!pet.isMain) closePet(pet); },
  rename: (id, name) => {
    const p = ctx.profiles.get(id); if (!p || !String(name || '').trim()) return false;
    p.name = String(name).trim(); ctx.profiles.save();
    const pet = ctx.pets.get(id); if (pet && pet.settingsWin && !pet.settingsWin.isDestroyed()) pet.settingsWin.setTitle(`设置 · ${p.name}`);
    ctx.refreshAllSettings(); return true;
  },
  setCharacter: (id, character) => { const pet = ctx.pets.get(id); if (pet && !pet.isMain) pet.settings.apply({ character }); ctx.refreshAllSettings(); },
  // 角色包管理：列表、导入导出 zip、删除，以及读一个包的全部内容（角色工坊微调用）
  packs: {
    list: () => {
      const used = new Map(), add = (id, who) => used.set(id, [...(used.get(id) || []), who]);
      add(ctx.settings.get('character'), ctx.main() ? ctx.main().name() : '主角色');
      for (const p of ctx.profiles.list()) add(p.character, p.name);
      return packs.list(packDirs()).map(x => ({ ...x, usedBy: used.get(x.id) || [] }));
    },
    preview: buf => packs.preview(toBuf(buf), packDirs()),
    import: (buf, mode) => { const r = packs.importZip(toBuf(buf), { ...packDirs(), mode }); ctx.refreshAllSettings(); return r; },
    // 让用户挑一个 zip 文件（返回内容，没选返回 null）
    pickZip: async () => {
      const r = await dialog.showOpenDialog({ title: '选一个角色包（zip）', filters: [{ name: '角色包', extensions: ['zip'] }], properties: ['openFile'] });
      if (r.canceled || !r.filePaths[0]) return null;
      if (fs.statSync(r.filePaths[0]).size > 200 * 1024 * 1024) throw new Error('文件太大了（超过 200MB）');
      return { name: path.basename(r.filePaths[0]), data: fs.readFileSync(r.filePaths[0]) };
    },
    // 导出成 zip：弹窗选保存位置，返回保存的路径（取消返回 null）
    exportZip: async id => {
      const x = packs.list(packDirs()).find(p => p.id === id); if (!x) throw new Error('没有这个角色包');
      const r = await dialog.showSaveDialog({ title: `导出「${x.name}」`, defaultPath: path.join(app.getPath('downloads'), `${x.id}${x.version ? '-' + x.version : ''}.zip`), filters: [{ name: '角色包', extensions: ['zip'] }] });
      if (r.canceled || !r.filePath) return null;
      fs.writeFileSync(r.filePath, packs.exportZip(x.dir)); shell.showItemInFolder(r.filePath); return r.filePath;
    },
    remove: id => {
      const x = petsApi.packs.list().find(p => p.id === id); if (!x) throw new Error('没有这个角色包');
      if (x.builtin) throw new Error('内置角色包不能删除');
      if (x.usedBy.length) throw new Error(`${x.usedBy.join('、')}正在用这个角色包，先给她们换一个`);
      packs.remove(packDirs().userDir, id); ctx.refreshAllSettings(); return true;
    },
    openFolder: id => { const x = packs.list(packDirs()).find(p => p.id === id); if (x) shell.openPath(x.dir); return !!x; },
    // 一个包的全部内容（立绘含「表情与台词」里换过的），给角色工坊拿来改成新角色包
    read: id => {
      const { builtinDir, userDir } = packDirs(), c = new Characters(builtinDir, userDir, path.join(ctx.UD(), 'learned'));
      const cur = c.load(id); if (cur.id !== id && path.basename(cur.dir) !== id) throw new Error('没有这个角色包');
      const meta = (() => { try { return JSON.parse(fs.readFileSync(path.join(cur.dir, 'character.json'), 'utf8')); } catch { return {}; } })();
      let lines = {}; try { const f = safeJoin(cur.dir, typeof meta.lines === 'string' ? meta.lines : 'lines.json'); if (f) lines = JSON.parse(fs.readFileSync(f, 'utf8')); } catch {}
      return {
        id: cur.id, name: cur.name, description: cur.description || '', author: cur.author || '', credits: typeof meta.credits === 'string' ? meta.credits : '', version: cur.version || '', style: typeof meta.style === 'string' ? meta.style : '',
        license: packs.licenseOf(cur.dir, meta), reference: Object.keys(cur.moods).find(k => cur.moods[k].file === cur.referencePath) || cur.states.idle,
        identity: cur.identityText, personality: cur.personalityText, memoryRules: cur.memoryRulesText, lines, states: { ...cur.states },
        moods: Object.fromEntries(Object.entries(cur.moods).map(([k, v]) => [k, v.file])),
      };
    },
  },
  // 删除档案；deleteMemory 为 true 时连记忆一起删
  remove: (id, { deleteMemory = false } = {}) => {
    // 只删真实存在的档案；id 要拼进路径，不像样的（比如带 ..）直接拒绝，删之前再确认目标确实在档案记忆文件夹里面
    if (id === 'main' || !safeId(id) || !ctx.profiles.get(id)) return false;
    const pet = ctx.pets.get(id); if (pet) closePet(pet);
    ctx.profiles.remove(id);
    const dir = deleteMemory ? safeJoin(path.join(ctx.UD(), 'memory', 'profiles'), id) : null;
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
    ctx.refreshAllSettings(); return true;
  },
};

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

// 联机房间（src/core/lan.js）：整个程序共用一个，用到时才建；退出时关掉
let lanInst = null;
const lanShared = () => {
  if (!lanInst) {
    const { Lan } = require('../core/lan');
    lanInst = ctx.lan = new Lan({ file: path.join(ctx.UD(), 'lan.json'), name: (() => { try { return require('os').userInfo().username; } catch { return ''; } })() });
    app.on('will-quit', () => { try { lanInst.close(); } catch {} });
  }
  return lanInst;
};
let fxInst = null;
const fxShared = () => { if (!fxInst) { fxInst = require('../core/fx')(ctx.UD()); fxInst.refresh(); } return fxInst; };
const prices = () => require('../core/prices');
const inside = (dir, f) => !!safeJoin(dir, String(f));
const toDip = rect => { if (process.platform === 'win32') try { return screen.screenToDipRect(null, rect); } catch {} return rect; };

function makePluginApi(p, mgr) {
  const settings = ctx.settings;
  return {
    id: p.id, dir: p.dir,
    registerAdapter: a => adapters.registerAdapter(a),
    // click 会收到点菜单的那个桌宠的句柄；mainOnly: true 时只在主角色的菜单里出现
    addMenuItem: item => { mgr.menuItems.push(item); if (p.menu && mgr.menuGroup) mgr.menuGroup.set(item, p.menu); },
    on: (ev, fn) => mgr.on(ev, fn),
    // 发一个事件给所有插件（插件之间打招呼用，比如 AI大家族聊天时让生活方式别乱走）
    emit: (ev, data) => mgr.emit(ev, data),
    say: (text, mood, ms) => ctx.main().say(text, mood, ms),
    settings: { get: k => settings.get(k) },
    get models() { return ctx.main().models; },
    character: () => ctx.main().characters.current,
    pets: petsApi,
    // 在主角色的设置窗口里加一页：script 是插件目录里的 JS，里面调用 window.registerSettingsPage(id, render)
    addSettingsPage: ({ id, title, icon = 'puzzle', script }) => !inside(p.dir, script) ? console.error(`[${p.id}] 设置页脚本必须在插件目录里`) : mgr.pages.push({ plugin: p.id, id: `${p.id}:${id}`, title, icon, group: p.group || null, url: pathToFileURL(path.join(p.dir, script)).href }),
    // 设置页里 window.pet.plugin.call(插件id, method, args) 会调到这里
    handle: (method, fn) => { (mgr.rpc[p.id] = mgr.rpc[p.id] || {})[method] = fn; },
    refreshSettings: ctx.refreshAllSettings,
    idleTime: () => powerMonitor.getSystemIdleTime(),
    // 免打扰中（用户按了老板键，或者正在全屏玩游戏、放幻灯片）：插件别主动调用模型、别走动、别出声。切换时还会收到 'quiet' 事件 { on, why }
    quiet: () => !!(ctx.isQuiet && ctx.isQuiet()),
    // 免打扰是怎么来的：'manual'（你按的）/ 'fullscreen'（全屏时自动）/ 'plugin:插件id'（插件开的）/ null（没开）
    quietWhy: () => (ctx.isQuiet && ctx.isQuiet() && ctx.quietState ? ctx.quietState().why : null),
    // 插件自己开免打扰（比如直播时把桌宠藏起来、停掉朗读和她自己的闲聊）：why 写插件 id。
    // 只能关掉自己开的：别人开的（你按的、全屏自动的）不动
    setQuiet: on => {
      const q = require('./quiet'), why = `plugin:${p.id}`, cur = ctx.isQuiet && ctx.isQuiet() ? ctx.quietState().why : null;
      if (on) { if (!cur) q.setQuiet(true, why); return true; }
      if (cur === why) q.setQuiet(false); return true;
    },
    // 先别主动说话（番茄钟专注时、朗读还在生成上一句时）：桌宠不藏，只是不自己找话说、角色之间不闲聊；你找她聊天照常回。
    // 每个插件各管各的：几个插件都开着时，全关掉才恢复。切换时所有插件会收到 'hush' 事件 { on }
    setHush: on => {
      const set = ctx.hush || (ctx.hush = new Set()), was = set.size > 0;
      if (on) set.add(p.id); else set.delete(p.id);
      const now = set.size > 0;
      if (now !== was) { for (const x of ctx.pets.values()) send(x.win, 'pet:hush', now); mgr.emit('hush', { on: now }); }
      return now;
    },
    hushed: () => !!(ctx.hush && ctx.hush.size),
    // 右键菜单开关（生活方式插件设置）：菜单项写 toggle: 'room'，开关是 false 时不在右键菜单里显示（完整菜单里一直有）
    setMenuToggles: t => { ctx.menuToggles = t && typeof t === 'object' ? { ...t } : null; },
    menuToggles: () => ({ ...(ctx.menuToggles || {}) }),
    // 桌面：当前窗口、屏幕工作区、鼠标位置、截某个窗口
    desktop: {
      available: desktop.available,
      foreground: () => {
        const f = desktop.foreground(); if (!f) return null;
        const own = new Set(); for (const q of ctx.pets.values()) for (const w of [q.win, q.chatWin, q.settingsWin]) if (w && !w.isDestroyed()) own.add(w.getNativeWindowHandle().readUInt32LE(0));
        return { ...f, rect: toDip(f.rect), own: process.platform === 'darwin' ? !!f.ownPid : own.has(f.hwnd) };
      },
      // 某个窗口现在在哪（DIP）；关掉了返回 null
      windowInfo: hwnd => { const f = desktop.info(hwnd); return f ? { ...f, rect: toDip(f.rect) } : null; },
      workAreaAt: (x, y) => screen.getDisplayNearestPoint({ x: Math.round(x), y: Math.round(y) }).workArea,
      displays: () => screen.getAllDisplays().map(d => d.workArea),
      cursor: () => screen.getCursorScreenPoint(),
      // 截一个窗口，返回 { mime, data(base64), width, height }；找不到返回 null。图片只在内存里，不落盘
      capture: async (hwnd, maxWidth = 1280) => {
        const src = (await desktopCapturer.getSources({ types: ['window'], thumbnailSize: { width: maxWidth, height: Math.round(maxWidth * 0.75) } })).find(x => x.id.startsWith(`window:${hwnd}:`));
        if (!src || src.thumbnail.isEmpty()) return null;
        const sz = src.thumbnail.getSize();
        return { mime: 'image/jpeg', data: src.thumbnail.toJPEG(80).toString('base64'), width: sz.width, height: sz.height, name: src.name };
      },
    },
    dataDir: path.join(ctx.UD(), 'plugin-data', p.id),
    // 插件记忆：把她在这个插件里的经历（心得、复盘、日记、结局）写进她自己的记忆文件夹 memory/…/plugins/<插件id>.json。
    //   设置「角色与成长」→「插件记忆」里能看能删；聊天时每次带上 brief（没写就带第一栏最新一条），用户提到 title 或 keywords 时整页带上。
    //   pet：桌宠 id 或 api.pets 给的句柄。note(pet, { brief, keywords, sections: [{ title, items }] }) 按栏目替换；
    //   log(pet, 栏目, 一句话, { max }) 往这一栏最前面加一条；read(pet) 读回来。找不到这个桌宠返回 null
    memory: (() => {
      const mem = pet => { const q = ctx.pets.get(pet && typeof pet === 'object' ? pet.id : String(pet || 'main')); return q && q.memory ? q.memory : null; };
      return {
        note: (pet, patch = {}) => { const m = mem(pet); return m ? m.setPluginNote(p.id, { title: p.name, ...(patch || {}) }) : null; },
        log: (pet, section, text, opts = {}) => { const m = mem(pet); return m ? m.logPluginNote(p.id, section, text, { ...(opts || {}), title: p.name }) : null; },
        read: pet => { const m = mem(pet); return m ? m.pluginNote(p.id) : null; },
      };
    })(),
    // 用户自己的角色包放在这里（characters/<id>/），放进来就会出现在角色包列表里
    charactersDir: path.join(ctx.UD(), 'characters'),
    // 工坊（决策 #82，先留接口）：enabled() 设置里填了投稿页才为 true；submit 打开投稿页（预填）并打开 file 所在文件夹
    workshop: {
      enabled: () => !!require('../core/workshop').enabled(settings),
      submit: info => { const W = require('../core/workshop'), base = W.enabled(settings); if (!base) return false; shell.openExternal(W.submitLink(base, info)); if (info && info.file) shell.showItemInFolder(String(info.file)); return true; },
    },
    // 联机房间（要声明 network）：同一个局域网 / 虚拟局域网里几台电脑的 AI 进同一个房间。见 docs/PLUGINS.md「联机」
    get lan() { return lanShared(); },
    // 要跟着局域网同步的数据放这里（在记忆文件夹里）
    syncDir: name => path.join(ctx.UD(), 'memory', '_' + String(name).replace(/[^\w-]/g, '')),
    // 插件自己的窗口：page 是插件目录里的 html。返回 { send, bounds, focus, close, isOpen }
    // show: false 开一个看不见的窗口（比如朗读插件用来放声音），不会出现在屏幕和任务栏上
    openWindow: ({ id, page, title, width = 720, height = 640, minWidth = 420, minHeight = 420, show = true }) => {
      const key = `${p.id}:${id}`;
      if (!inside(p.dir, page)) throw new Error('窗口页面必须在插件目录里');
      let w = pluginWins.get(key);
      if (w && !w.isDestroyed()) { if (show) { w.show(); w.focus(); } }
      else {
        // 屏幕放不下就缩到工作区大小，标题栏不能跑到屏幕外面
        const wa = screen.getPrimaryDisplay().workArea;
        width = Math.min(width, wa.width); height = Math.min(height, wa.height); minWidth = Math.min(minWidth, width); minHeight = Math.min(minHeight, height);
        w = new BrowserWindow({ width, height, minWidth, minHeight, x: wa.x + Math.round((wa.width - width) / 2), y: wa.y + Math.round((wa.height - height) / 3), title: title || p.name, backgroundColor: '#fbf6ef', autoHideMenuBar: true, icon: ctx.icon(), show: !!show, skipTaskbar: !show,
          webPreferences: { ...ctx.preload('plugin'), backgroundThrottling: show } });
        pluginWins.set(key, w);
        // 登记成插件窗口：它只能调自己这个插件的接口，碰不到设置、连接、记忆和别的插件
        const file = path.resolve(p.dir, String(page));
        ctx.register(w, { kind: 'plugin', plugin: p.id, file });
        w.loadFile(file);
        const fire = ev => () => mgr.emit('window', { plugin: p.id, id, event: ev, bounds: w.isDestroyed() ? null : w.getBounds() });
        w.on('show', fire('open')); w.webContents.once('did-finish-load', fire('open'));
        // 最小化时不发 moved（Windows 上最小化的窗口坐标是 -32000）；最小化 / 还原单独发 minimize / restore
        const moved = fire('moved'); w.on('moved', () => { if (!w.isMinimized()) moved(); }); w.on('resized', () => { if (!w.isMinimized()) moved(); });
        w.on('minimize', fire('minimize')); w.on('restore', fire('restore'));
        w.on('closed', () => { pluginWins.delete(key); mgr.emit('window', { plugin: p.id, id, event: 'close', bounds: null }); });
      }
      return winHandle(key);
    },
    window: id => winHandle(`${p.id}:${id}`),
    // 按模型单价估算花费（美元）；不知道单价返回 null。cache：{ read, write }，input 里有多少是从缓存读的、写进缓存的
    //   （读按输入价的 1/10，写按 2 倍：Claude Code 写的是 1 小时缓存）
    costOf: (model, input, output, t, cache) => prices().costOf(model, cacheIn(input, cache), output, settings.get('prices') || {}, t),
    // 单价表：list() 列出所有模型的价格和来源；set(模型, [输入, 输出]) 改价，set(模型, null) 恢复默认
    prices: {
      list: () => prices().list(settings.get('prices') || {}),
      norm: m => prices().norm(m),
      vendorOf: m => prices().vendorOf(m),
      set: (model, price) => { const P = prices(), m = P.norm(model); if (!m) return false; const cur = { ...(settings.get('prices') || {}) }; if (price == null) delete cur[m]; else if (P.valid(price)) cur[m] = price; else return false; settings.apply({ prices: cur }); return true; },
    },
    // 汇率（美元 → 人民币 / 欧元 / 日元），每天取一次：format(美元, 'CNY') → "¥1.23"
    get fx() { return fxShared(); },
    // 让用户选一个文件（比如场景图），返回路径或 null
    pickFile: async ({ title, filters, directory } = {}) => { const r = await dialog.showOpenDialog({ title, filters, properties: directory ? ['openDirectory', 'createDirectory'] : ['openFile'] }); return r.canceled ? null : r.filePaths[0]; },
    // 打开一个文件或文件夹（用系统默认程序）
    openPath: f => shell.openPath(String(f)),
    // 弹一条系统通知（Windows 右下角 / Mac 通知中心）；点通知会调用 onClick。系统不支持时返回 false
    notify: ({ title, body, onClick } = {}) => {
      if (!Notification.isSupported()) return false;
      const n = new Notification({ title: String(title || p.name), body: String(body || ''), icon: ctx.icon() });
      if (onClick) n.on('click', onClick);
      n.show(); mgr.emit('notify', { plugin: p.id, title, body }); return true;
    },
    log: (...a) => console.log(`[${p.id}]`, ...a),
  };
}

const cacheIn = (input, c) => { const r = (c && c.read) || 0, w = (c && c.write) || 0; return Math.max(0, (input || 0) - r - w) + r * 0.1 + w * 2; };
module.exports = { handleOf, petsApi, makePluginApi };
