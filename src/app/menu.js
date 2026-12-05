// 右键菜单（常用的几项）和托盘图标 / Mac 菜单栏图标（完整菜单）。
const { app, Menu, Tray, nativeImage, screen } = require('electron');
const ctx = require('./ctx');
const { openChat, openSettings } = require('./windows');
const { handleOf } = require('./plugin-api');
const { send } = ctx;
const { APP_NAME_ZH } = require('../core/appname');
const { cancelMove } = require('./move');

function loginArgs() { return app.isPackaged ? [] : [ctx.ROOT]; }

// 插件菜单项：place 'top' 放在右键菜单第一组（和「聊天」一起），'quick' 放在右键菜单的插件组，'action' 放进右键菜单的「动作」子菜单；
// 不写的只出现在完整菜单里；order 小的排前面。
// toggle：右键菜单里显不显示看这个开关（「生活方式」页的「右键显示聊天室 / 工作室」）；完整菜单里一直都有
const inMode = m => !m.toggle || !ctx.menuToggles || ctx.menuToggles[m.toggle] !== false;
// 同一个插件里的几项（plugin.json 写了 menu，比如「游戏」里的爬塔、星露谷、跑团）收成一个子菜单；只剩一项时不收
function pluginItems(pet, filter, { full = false } = {}) {
  const G = ctx.plugins.menuGroup, out = [], subs = new Map();
  const items = ctx.plugins.menuItems.filter(m => (!m.mainOnly || pet.isMain) && (full || inMode(m)) && filter(m))
    .map((m, i) => [m, i]).sort(([a, i], [b, j]) => (a.order ?? 100) - (b.order ?? 100) || i - j).map(([m]) => m);
  for (const m of items) {
    const it = { label: m.label, click: () => { try { m.click(handleOf(pet)); } catch (e) { console.error(e); } } };
    const g = G && m.place !== 'top' && m.place !== 'action' ? G.get(m) : '';
    if (!g) { out.push(it); continue; }
    if (!subs.has(g)) { subs.set(g, { label: g, submenu: [] }); out.push(subs.get(g)); }
    subs.get(g).submenu.push(it);
  }
  return out.map(x => (x.submenu && x.submenu.length === 1 ? x.submenu[0] : x));
}
const group = arr => (arr.length ? [{ type: 'separator' }, ...arr] : []);

// 共用的几项：大小、总在最前、设置、其他角色
function common(pet, { full = false } = {}) {
  const s = pet.settings.get(), others = [...ctx.pets.values()].filter(p => p !== pet);
  return [
    { label: '大小', submenu: Object.entries(ctx.SCALES).map(([k, v]) => ({ label: k, type: 'radio', checked: s.scale === v, click: () => pet.settings.apply({ scale: v }) })) },
    { label: '总在最前', type: 'checkbox', checked: s.alwaysOnTop, click: m => pet.settings.apply({ alwaysOnTop: m.checked }) },
    ...(full && pet.isMain ? [{ label: '开机自启', type: 'checkbox', checked: app.getLoginItemSettings({ args: loginArgs() }).openAtLogin, click: m => app.setLoginItemSettings({ openAtLogin: m.checked, args: loginArgs() }) }] : []),
    { label: pet.isMain ? '设置…' : `${pet.name()}的设置…`, click: () => openSettings(pet) },
    ...(!pet.isMain ? [{ label: '主程序设置…', click: () => openSettings(ctx.main()) }] : []),
    ...(others.length ? [{ label: '其他角色', submenu: others.map(p => full
      ? { label: p.name(), submenu: [{ label: '显示', click: () => { p.win.show(); p.win.focus(); } }, { label: '聊天…', click: () => openChat(p) }, { label: `${p.name()}的设置…`, click: () => openSettings(p) }] }
      : { label: p.name(), click: () => { p.win.show(); p.win.focus(); } }) }] : []),
  ];
}

// 回到她现在所在屏幕（找不到就主屏）的正中间：拔掉显示器、位置跑到屏幕外时用。
// 和拖动她一样：先停下正在走的路、告诉插件（生活方式会放开蹲着的窗口、一会儿不乱跑），藏着的先显示出来
function center(pet) {
  const win = pet.win; if (!win || win.isDestroyed()) return;
  cancelMove(pet); ctx.plugins.emit('dragged', { pet: pet.id });
  const b = win.getBounds(), d = screen.getDisplayMatching(b) || screen.getPrimaryDisplay(), wa = d.workArea;
  win.setPosition(Math.round(wa.x + (wa.width - b.width) / 2), Math.round(wa.y + (wa.height - b.height) / 2));
  if (!win.isVisible()) win.show();
}
// 显示 / 隐藏全部：有谁藏着就全部显示，都在就全部藏起来。免打扰中就是退出免打扰
function toggleAll() {
  if (ctx.isQuiet && ctx.isQuiet()) return require('./quiet').setQuiet(false);
  const pets = [...ctx.pets.values()].filter(p => p.win && !p.win.isDestroyed()), show = pets.some(p => !p.win.isVisible());
  for (const p of pets) show ? p.win.show() : p.win.hide();
}

// 免打扰：全部藏起来，后台不主动调用模型。菜单里显示快捷键（只是提示，真正的快捷键是全局注册的）
const hotkey = k => { const v = (ctx.settings.get('hotkeys') || {})[k]; return v || undefined; };
const quietItem = () => ({ label: '免打扰（全部藏起来、暂停后台）', type: 'checkbox', checked: !!(ctx.isQuiet && ctx.isQuiet()), accelerator: hotkey('hide'), registerAccelerator: false, click: () => require('./quiet').toggleQuiet() });

// 「动作」子菜单：让她做点什么（用户 2026-11-11：别乱跑、睡觉、退出这些放回右键里）
function actions(pet) {
  const win = pet.win;
  return [
    { label: '说句话', click: () => send(win, 'cmd', 'talk') },
    { label: '睡觉 / 醒来', click: () => send(win, 'cmd', 'toggle-sleep') },
    ...pluginItems(pet, m => m.place === 'action'),
    { type: 'separator' },
    { label: '回到屏幕中间', click: () => center(pet) },
    { label: '藏起来', click: () => win.hide() },
    quietItem(),
    { label: '快速提问…', accelerator: hotkey('quick'), registerAccelerator: false, click: () => require('./quick').openQuick() },
    { type: 'separator' },
    { label: '退出程序', click: () => app.quit() },
  ];
}

// 右键她弹出的菜单：只放常用的（用户 2026-11-10）。完整的在托盘 / 菜单栏图标里
function buildMenu(pet) {
  return Menu.buildFromTemplate([
    { label: '聊天…', click: () => openChat(pet) },
    ...pluginItems(pet, m => m.place === 'top'),
    { label: '动作', submenu: actions(pet) },
    ...group(pluginItems(pet, m => m.place === 'quick')),
    { type: 'separator' },
    ...common(pet),
  ]);
}

// 完整菜单：托盘图标（Windows 右下角 / Mac 菜单栏）右键
function buildFullMenu(pet) {
  const win = pet.win;
  return Menu.buildFromTemplate([
    { label: '聊天…', click: () => openChat(pet) },
    { label: '说句话', click: () => send(win, 'cmd', 'talk') },
    { label: '睡觉 / 醒来', click: () => send(win, 'cmd', 'toggle-sleep') },
    ...group(pluginItems(pet, () => true, { full: true })),
    { type: 'separator' },
    ...common(pet, { full: true }),
    { type: 'separator' },
    { label: '回到屏幕中间', click: () => center(pet) },
    { label: '回到右下角', click: () => { const wa = screen.getPrimaryDisplay().workArea; const [w, h] = win.getSize(); win.setPosition(wa.x + wa.width - w - 40, wa.y + wa.height - h); } },
    { label: '显示 / 隐藏全部', click: toggleAll },
    quietItem(),
    { label: '快速提问…', accelerator: hotkey('quick'), registerAccelerator: false, click: () => require('./quick').openQuick() },
    { label: '重新载入', click: () => { pet.characters.load(pet.settings.get('character')); win.reload(); } },
    { label: '退出', click: () => app.quit() },
  ]);
}

function setupTray() {
  const m = ctx.main(), trayIcon = nativeImage.createFromPath(ctx.icon());
  const tray = ctx.tray = new Tray(process.platform === 'darwin' ? trayIcon.resize({ height: 18 }) : trayIcon.resize({ width: 16, height: 16 }));
  ctx.trayTip = () => { const c = ctx.main().characters.current; return `${APP_NAME_ZH} · ${c.fullName || c.name}` + (ctx.isQuiet && ctx.isQuiet() ? '（免打扰中，点图标回来）' : ''); };
  tray.setToolTip(ctx.trayTip());
  const full = () => tray.popUpContextMenu(buildFullMenu(ctx.main()));
  // Mac 菜单栏图标习惯点一下就出菜单；Windows 托盘左键显示 / 隐藏，右键出完整菜单
  if (process.platform === 'darwin') tray.on('click', full);
  else tray.on('click', toggleAll);
  tray.on('right-click', full);
}

module.exports = { buildMenu, buildFullMenu, setupTray, toggleAll };
