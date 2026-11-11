// 快速提问框：按全局快捷键在屏幕上方弹出一个输入框，问完她的回答显示在框下面，按 Esc 或再按一次快捷键收起来。
// 和聊天窗是同一段对话（记进同一份记忆）。免打扰时也能用：她藏着，回答就只显示在这个框里。
const { BrowserWindow, screen } = require('electron');
const path = require('path');
const ctx = require('./ctx');

const W = 520, H0 = 60, HMAX = 420;
function openQuick() {
  const pet = ctx.main(); if (!pet) return;
  const old = ctx.quickWin;
  if (old && !old.isDestroyed()) {
    if (old.isFocused() && !old.busy) { old.close(); return null; }   // 开着又按一次快捷键：收起来
    old.show(); old.focus(); ctx.send(old, 'quick:focus', null); return old;
  }
  const d = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()), wa = d.workArea;
  const w = ctx.quickWin = new BrowserWindow({
    width: W, height: H0, x: Math.round(wa.x + (wa.width - W) / 2), y: Math.round(wa.y + wa.height * 0.22),
    frame: false, resizable: false, minimizable: false, maximizable: false, fullscreenable: false, skipTaskbar: true, alwaysOnTop: true, show: false,
    transparent: false, backgroundColor: '#fbf6ef', hasShadow: true, title: `问${pet.name()}`,
    webPreferences: ctx.preload(),
  });
  w.setAlwaysOnTop(true, 'screen-saver');
  if (process.platform === 'darwin') { try { w.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true }); } catch {} }   // Mac 全屏应用里按快捷键，不把你切回桌面
  const file = path.join(ctx.SRC, 'renderer', 'quick.html');
  ctx.track(pet, w, file);
  w.loadFile(file);
  w.once('ready-to-show', () => { w.show(); w.focus(); });
  // 点别处不收起来：要去资源管理器 / 访达里拖文件进来。按 Esc 或再按一次快捷键收起
  w.on('closed', () => { if (ctx.quickWin === w) ctx.quickWin = null; });
  return w;
}
function registerQuickIpc() {
  ctx.on('quick:resize', (e, h) => { const w = BrowserWindow.fromWebContents(e.sender); if (w && w === ctx.quickWin) w.setBounds({ ...w.getBounds(), width: W, height: Math.max(H0, Math.min(HMAX, Math.round(Number(h) || H0))) }); });
  ctx.on('quick:busy', (e, v) => { const w = BrowserWindow.fromWebContents(e.sender); if (w && w === ctx.quickWin) w.busy = !!v; });
  ctx.on('quick:close', e => { const w = BrowserWindow.fromWebContents(e.sender); if (w && w === ctx.quickWin) w.close(); });
}
module.exports = { openQuick, registerQuickIpc };
