// 免打扰 / 老板键，和全局快捷键。
// 免打扰时：所有桌宠都藏起来，后台不再主动调用模型（自言自语、AI 闲聊、看应用、走动、朗读都停），聊天窗你自己打开的照常用。
//   - 手动：按「藏起来」快捷键、右键「动作」或托盘菜单里的「免打扰」。再按一次（或点托盘图标）回来。
//   - 自动：当前窗口铺满整个屏幕（全屏游戏、放幻灯片、全屏看视频、投屏）时自动藏起来，退出全屏自己回来。手动藏的不会被自动叫回来。
// 快捷键：「藏起来」默认 Ctrl+Alt+H（Mac 是 ⌃⌥H），「快速提问」默认 Ctrl+Alt+K（Mac 是 ⌃⌥K），设置 →「桌面」里能改。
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
    for (const p of petWins()) if (hidden.has(p.id)) p.win.showInactive();   // 只叫回免打扰藏起来的；你之前自己藏的继续藏着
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
const ownHwnd = h => require('electron').BrowserWindow.getAllWindows().some(w => { try { return w.getNativeWindowHandle().readUInt32LE(0) === (Number(h) >>> 0); } catch { return false; } });
// 返回 true / false；自己的窗口（快速提问框、聊天窗、设置）在前面时说不准，返回 null，免打扰保持原样
function fullscreenNow() {
  const f = desktop.foreground(); if (!f || !f.rect || f.minimized) return false;
  if (process.platform === 'darwin' ? f.ownPid : ownHwnd(f.hwnd)) return null;
  // 最大化的普通窗口不算：任务栏设成自动隐藏时，最大化的窗口也会铺满整个屏幕（真正的全屏游戏、F11、幻灯片都不是「最大化」状态）
  if (process.platform === 'win32' && f.maximized) return false;
  // Windows 的桌面、资源管理器、Alt+Tab、开始菜单、搜索、锁屏这些系统界面不算
  if (process.platform === 'win32' && /^(explorer|ShellExperienceHost|StartMenuExperienceHost|SearchHost|SearchApp|LockApp)\.exe$/i.test(f.process || '')) return false;
  let r = f.rect;
  if (process.platform === 'win32') { try { r = screen.screenToDipRect(null, r); } catch {} }
  const d = screen.getDisplayMatching(r);
  return !!d && covers(r, d.bounds);
}
let hot = 0;
function watchFullscreen() {
  setInterval(() => {
    const auto = (ctx.settings.get('dnd') || {}).autoFullscreen;
    if (!auto || !desktop.available()) { hot = 0; if (state.on && state.why === 'fullscreen') setQuiet(false); return; }
    let full = false; try { full = fullscreenNow(); } catch {}
    if (full === null) return;   // 自己的窗口在前面：不进也不出
    if (full) { calm = 0; if (!state.on && ++hot >= 2) { hot = 0; setQuiet(true, 'fullscreen'); } return; }   // 连着两次（约 4 秒）是全屏才藏，按住 Alt+Tab 之类不会误藏
    hot = 0;
    if (state.on && state.why === 'fullscreen' && ++calm >= 2) { calm = 0; setQuiet(false); }   // 连着两次不是全屏才回来，切窗口时不闪
  }, 2000);
}

// ---------- 全局快捷键 ----------
let mine = [];
function registerHotkeys() {
  for (const a of mine) { try { globalShortcut.unregister(a); } catch {} }   // 只注销自己注册过的
  mine = [];
  const keys = ctx.settings.get('hotkeys') || {};
  const actions = { hide: toggleQuiet, quick: () => require('./quick').openQuick() };
  for (const [name, fn] of Object.entries(actions)) {
    const acc = String(keys[name] || '').trim();
    hk[name] = { ok: null, error: null, key: acc };
    if (!acc) continue;
    if (name === 'quick' && hk.hide.key && hk.hide.key.toLowerCase() === acc.toLowerCase()) { hk[name].ok = false; hk[name].error = '和「藏起来」用了同一个组合键，换一个'; continue; }
    try { hk[name].ok = globalShortcut.register(acc, fn); if (hk[name].ok) mine.push(acc); else hk[name].error = '这个组合键已经被别的程序占用了，换一个'; }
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
