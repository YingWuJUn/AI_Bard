// 免打扰 / 老板键，和全局快捷键。
// 免打扰时：所有桌宠都藏起来，后台不再主动调用模型（自言自语、AI 闲聊、看应用、走动、朗读都停），聊天窗你自己打开的照常用。
//   - 手动：按「藏起来」快捷键、右键「动作」或托盘菜单里的「免打扰」。再按一次（或点托盘图标）回来。
//   - 自动：当前窗口铺满整个屏幕（全屏游戏、放幻灯片、全屏看视频、投屏）时自动藏起来，退出全屏自己回来。手动藏的不会被自动叫回来。
// 快捷键：「藏起来」默认 Ctrl+Alt+H（Mac 是 ⌘⌥H），「快速提问」默认 Ctrl+Alt+Space（Mac 是 ⌘⌥Space），设置 →「桌面」里能改。
const { globalShortcut, screen } = require('electron');
const ctx = require('./ctx');
const desktop = require('../core/desktop');

let state = { on: false, why: null, since: 0 }, hidden = new Set(), calm = 0;
const hk = { hide: { ok: null, error: null }, quick: { ok: null, error: null } };

ctx.isQuiet = () => state.on;
ctx.quietState = () => ({ ...state, hotkeys: JSON.parse(JSON.stringify(hk)) });

function petWins() { return [...ctx.pets.values()].filter(p => p.win && !p.win.isDestroyed()); }

// why：manual 手动（快捷键、菜单）/ fullscreen 全屏时自动
function setQuiet(on, why = 'manual') {
  if (on === state.on) { if (on && why === 'manual') state.why = 'manual'; return state; }
  if (on) {
    hidden = new Set();
    for (const p of petWins()) if (p.win.isVisible()) { hidden.add(p.id); p.win.hide(); }
    state = { on: true, why, since: Date.now() };
  } else {
    for (const p of petWins()) if (hidden.has(p.id) || !p.win.isVisible()) p.win.showInactive();
    hidden.clear(); state = { on: false, why: null, since: Date.now() };
  }
  try { ctx.plugins && ctx.plugins.emit('quiet', { on: state.on, why: state.why }); } catch {}
  try { ctx.tray && ctx.tray.setToolTip(ctx.trayTip ? ctx.trayTip() : ''); } catch {}
  ctx.refreshAllSettings();
  return state;
}
const toggleQuiet = () => setQuiet(!state.on, 'manual');

// 当前窗口是不是铺满了它所在的整个屏幕（比工作区还大，连任务栏 / 菜单栏都盖住）
const covers = (r, b) => r.x <= b.x + 2 && r.y <= b.y + 2 && r.x + r.width >= b.x + b.width - 2 && r.y + r.height >= b.y + b.height - 2;
function fullscreenNow() {
  const f = desktop.foreground(); if (!f || !f.rect || f.minimized) return false;
  if (process.platform === 'darwin' ? f.ownPid : petWins().some(p => p.win.getNativeWindowHandle().readUInt32LE(0) === f.hwnd)) return false;
  for (const w of require('electron').BrowserWindow.getAllWindows()) { try { if (w.getNativeWindowHandle().readUInt32LE(0) === f.hwnd) return false; } catch {} }
  // Windows 桌面本身（点了桌面空白处）也是铺满屏幕的，不算
  if (process.platform === 'win32' && /^explorer\.exe$/i.test(f.process || '') && (!f.title || f.title === 'Program Manager')) return false;
  let r = f.rect;
  if (process.platform === 'win32') { try { r = screen.screenToDipRect(null, r); } catch {} }
  const d = screen.getDisplayMatching(r);
  return !!d && covers(r, d.bounds);
}
function watchFullscreen() {
  setInterval(() => {
    const auto = (ctx.settings.get('dnd') || {}).autoFullscreen;
    if (!auto || !desktop.available()) { if (state.on && state.why === 'fullscreen') setQuiet(false); return; }
    let full = false; try { full = fullscreenNow(); } catch {}
    if (full) { calm = 0; if (!state.on) setQuiet(true, 'fullscreen'); }
    else if (state.on && state.why === 'fullscreen' && ++calm >= 2) { calm = 0; setQuiet(false); }   // 连着两次（约 4 秒）不是全屏才回来，切窗口时不闪
  }, 2000);
}

// ---------- 全局快捷键 ----------
function registerHotkeys() {
  globalShortcut.unregisterAll();
  const keys = ctx.settings.get('hotkeys') || {};
  const actions = { hide: toggleQuiet, quick: () => require('./quick').openQuick() };
  for (const [name, fn] of Object.entries(actions)) {
    const acc = String(keys[name] || '').trim();
    hk[name] = { ok: null, error: null, key: acc };
    if (!acc) continue;
    try { hk[name].ok = globalShortcut.register(acc, fn); if (!hk[name].ok) hk[name].error = '这个组合键已经被别的程序占用了，换一个'; }
    catch (e) { hk[name].ok = false; hk[name].error = '这个组合键写法不对'; }
  }
  return hk;
}

function setupQuiet() {
  registerHotkeys();
  ctx.settings.on('change', (_s, changes) => { if (changes.some(c => c.path.startsWith('hotkeys'))) registerHotkeys(); if (changes.some(c => c.path.startsWith('dnd')) && !(ctx.settings.get('dnd') || {}).autoFullscreen && state.why === 'fullscreen') setQuiet(false); });
  watchFullscreen();
  require('electron').app.on('will-quit', () => globalShortcut.unregisterAll());
}

module.exports = { setupQuiet, setQuiet, toggleQuiet, registerHotkeys, fullscreenNow, covers };
