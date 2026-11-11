// 右键菜单（常用的几项）和托盘图标 / Mac 菜单栏图标（完整菜单）。
const { app, Menu, Tray, nativeImage, screen } = require('electron');
const ctx = require('./ctx');
const { openChat, openSettings } = require('./windows');
const { handleOf } = require('./plugin-api');
const { send } = ctx;
const { APP_NAME_ZH } = require('../core/appname');

function loginArgs() { return app.isPackaged ? [] : [ctx.ROOT]; }

// 插件菜单项：place 'top' 放在右键菜单第一组（和「聊天」一起），'quick' 放在右键菜单的插件组，'action' 放进右键菜单的「动作」子菜单；
// 不写的只出现在完整菜单里；order 小的排前面
const pluginItems = (pet, filter) => ctx.plugins.menuItems.filter(m => (!m.mainOnly || pet.isMain) && filter(m))
  .map((m, i) => [m, i]).sort(([a, i], [b, j]) => (a.order ?? 100) - (b.order ?? 100) || i - j).map(([m]) => m)
  .map(m => ({ label: m.label, click: () => { try { m.click(handleOf(pet)); } catch (e) { console.error(e); } } }));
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

// 回到她现在所在屏幕（找不到就主屏）的正中间：拔掉显示器、位置跑到屏幕外时用
function center(win) {
  const b = win.getBounds(), d = screen.getDisplayMatching(b) || screen.getPrimaryDisplay(), wa = d.workArea;
  win.setPosition(Math.round(wa.x + (wa.width - b.width) / 2), Math.round(wa.y + (wa.height - b.height) / 2));
}

// 「动作」子菜单：让她做点什么（用户 2026-11-11：别乱跑、睡觉、退出这些放回右键里）
function actions(pet) {
  const win = pet.win;
  return [
    { label: '说句话', click: () => send(win, 'cmd', 'talk') },
    { label: '睡觉 / 醒来', click: () => send(win, 'cmd', 'toggle-sleep') },
    ...pluginItems(pet, m => m.place === 'action'),
    { type: 'separator' },
    { label: '回到屏幕中间', click: () => center(win) },
    { label: '藏起来（点托盘 / 菜单栏图标再出来）', click: () => win.hide() },
    { type: 'separator' },
    { label: '退出', click: () => app.quit() },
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
    ...group(pluginItems(pet, () => true)),
    { type: 'separator' },
    ...common(pet, { full: true }),
    { type: 'separator' },
    { label: '回到屏幕中间', click: () => center(win) },
    { label: '回到右下角', click: () => { const wa = screen.getPrimaryDisplay().workArea; const [w, h] = win.getSize(); win.setPosition(wa.x + wa.width - w - 40, wa.y + wa.height - h); } },
    { label: '显示 / 隐藏', click: () => (win.isVisible() ? win.hide() : win.show()) },
    { label: '重新载入', click: () => { pet.characters.load(pet.settings.get('character')); win.reload(); } },
    { label: '退出', click: () => app.quit() },
  ]);
}

function setupTray() {
  const m = ctx.main(), trayIcon = nativeImage.createFromPath(ctx.icon());
  const tray = ctx.tray = new Tray(process.platform === 'darwin' ? trayIcon.resize({ height: 18 }) : trayIcon.resize({ width: 16, height: 16 }));
  tray.setToolTip(`${APP_NAME_ZH} · ${m.characters.current.fullName || m.characters.current.name}`);
  const full = () => tray.popUpContextMenu(buildFullMenu(ctx.main()));
  // Mac 菜单栏图标习惯点一下就出菜单；Windows 托盘左键显示 / 隐藏，右键出完整菜单
  if (process.platform === 'darwin') tray.on('click', full);
  else tray.on('click', () => { const show = !ctx.main().win.isVisible(); for (const p of ctx.pets.values()) show ? p.win.show() : p.win.hide(); });
  tray.on('right-click', full);
}

module.exports = { buildMenu, buildFullMenu, setupTray };
