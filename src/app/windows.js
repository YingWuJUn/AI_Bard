// 桌宠自己的窗口：桌宠本体、聊天窗、设置窗；大小、拉回屏幕、关闭。
const { BrowserWindow, screen } = require('electron');
const path = require('path');
const ctx = require('./ctx');
const { cancelMove } = require('./move');
const { send } = ctx;

function createPetWindow(pet) {
  const s = pet.settings.get(), w = Math.round(ctx.BASE_W * s.scale), h = Math.round(ctx.BASE_H * s.scale);
  const wa = screen.getPrimaryDisplay().workArea, n = [...ctx.pets.keys()].indexOf(pet.id);
  const [x, y] = clampToScreen(s.x ?? Math.max(wa.x, wa.x + wa.width - (w + 20) * (n + 1) - 20), s.y ?? wa.y + wa.height - h, w, h);
  const win = pet.win = new BrowserWindow({
    width: w, height: h, x, y,
    transparent: true, frame: false, resizable: false, hasShadow: false, skipTaskbar: true, alwaysOnTop: s.alwaysOnTop,
    webPreferences: ctx.preload(),
  });
  const page = path.join(ctx.SRC, 'renderer', 'index.html');
  ctx.track(pet, win, page);
  win.setAlwaysOnTop(s.alwaysOnTop, 'screen-saver');
  win.setIgnoreMouseEvents(true, { forward: true });
  // Mac：切换桌面（Space）和全屏程序时也留在屏幕上
  if (process.platform === 'darwin') win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
  win.loadFile(page);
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
  ctx.pets.delete(pet.id);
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
  for (const p of ctx.pets.values()) {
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
    title: `和${pet.name()}聊天`, autoHideMenuBar: true, alwaysOnTop: true, icon: ctx.icon(),
    webPreferences: ctx.preload(),
  });
  const page = path.join(ctx.SRC, 'renderer', 'chat.html');
  ctx.track(pet, pet.chatWin, page);
  pet.chatWin.loadFile(page);
}

function openSettings(pet, page) {
  pet.settingsPage = typeof page === 'string' ? page : null;
  const sw = pet.settingsWin;
  if (sw && !sw.isDestroyed()) { if (pet.settingsPage) send(sw, 'settings:page', pet.settingsPage); sw.show(); sw.focus(); return; }
  pet.settingsWin = new BrowserWindow({
    width: 900, height: 700, minWidth: 760, minHeight: 480, title: pet.isMain ? '设置' : `设置 · ${pet.name()}`, backgroundColor: '#fbf6ef', autoHideMenuBar: true, icon: ctx.icon(),
    webPreferences: ctx.preload(),
  });
  const file = path.join(ctx.SRC, 'renderer', 'settings.html');
  ctx.track(pet, pet.settingsWin, file);
  pet.settingsWin.loadFile(file);
}

function setScale(pet, s) {
  const win = pet.win, [x, y] = win.getPosition(), oldH = win.getSize()[1];
  const w = Math.round(ctx.BASE_W * s), h = Math.round(ctx.BASE_H * s);
  win.setBounds({ x, y: y + oldH - h, width: w, height: h });
  send(win, 'scale', s);
}

module.exports = { createPetWindow, closePet, clampToScreen, rescueAll, openChat, openSettings, setScale };
