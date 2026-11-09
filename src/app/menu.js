// 右键菜单和托盘图标。
const { app, Menu, Tray, nativeImage, screen } = require('electron');
const ctx = require('./ctx');
const { openChat, openSettings } = require('./windows');
const { handleOf } = require('./plugin-api');
const { send } = ctx;

function loginArgs() { return app.isPackaged ? [] : [ctx.ROOT]; }

function buildMenu(pet) {
  const s = pet.settings.get(), win = pet.win, others = [...ctx.pets.values()].filter(p => p !== pet), items = ctx.plugins.menuItems;
  return Menu.buildFromTemplate([
    { label: '聊天…', click: () => openChat(pet) },
    { label: '说句话', click: () => send(win, 'cmd', 'talk') },
    { label: '睡觉 / 醒来', click: () => send(win, 'cmd', 'toggle-sleep') },
    ...(items.length ? [{ type: 'separator' }, ...items.filter(m => !m.mainOnly || pet.isMain).map(m => ({ label: m.label, click: () => { try { m.click(handleOf(pet)); } catch (e) { console.error(e); } } }))] : []),
    { type: 'separator' },
    { label: '大小', submenu: Object.entries(ctx.SCALES).map(([k, v]) => ({ label: k, type: 'radio', checked: s.scale === v, click: () => pet.settings.apply({ scale: v }) })) },
    { label: '总在最前', type: 'checkbox', checked: s.alwaysOnTop, click: m => pet.settings.apply({ alwaysOnTop: m.checked }) },
    ...(pet.isMain ? [{ label: '开机自启', type: 'checkbox', checked: app.getLoginItemSettings({ args: loginArgs() }).openAtLogin, click: m => app.setLoginItemSettings({ openAtLogin: m.checked, args: loginArgs() }) }] : []),
    { label: pet.isMain ? '设置…' : `${pet.name()}的设置…`, click: () => openSettings(pet) },
    ...(!pet.isMain ? [{ label: '主程序设置…', click: () => openSettings(ctx.main()) }] : []),
    { type: 'separator' },
    { label: '回到右下角', click: () => { const wa = screen.getPrimaryDisplay().workArea; const [w, h] = win.getSize(); win.setPosition(wa.x + wa.width - w - 40, wa.y + wa.height - h); } },
    { label: '显示 / 隐藏', click: () => (win.isVisible() ? win.hide() : win.show()) },
    ...(others.length ? [{ label: '其他角色', submenu: others.map(p => ({ label: p.name(), click: () => { p.win.show(); p.win.focus(); } })) }] : []),
    { label: '重新载入', click: () => { pet.characters.load(pet.settings.get('character')); win.reload(); } },
    { label: '退出', click: () => app.quit() },
  ]);
}

function setupTray() {
  const m = ctx.main(), trayIcon = nativeImage.createFromPath(ctx.icon());
  const tray = ctx.tray = new Tray(process.platform === 'darwin' ? trayIcon.resize({ height: 18 }) : trayIcon.resize({ width: 16, height: 16 }));
  tray.setToolTip(m.characters.current.fullName || m.characters.current.name);
  tray.on('click', () => { const show = !ctx.main().win.isVisible(); for (const p of ctx.pets.values()) show ? p.win.show() : p.win.hide(); });
  tray.on('right-click', () => tray.popUpContextMenu(buildMenu(ctx.main())));
}

module.exports = { buildMenu, setupTray };
