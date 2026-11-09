// CI 检查：读窗口的原生调用能不能加载、会不会崩。用 Electron 自带的 Node 跑：
//   ELECTRON_RUN_AS_NODE=1 <electron> scripts/ci-desktop.js
const d = require('../src/core/desktop');
const ok = d.available();
let fg = null, info = null;
try { fg = d.foreground(); if (fg && fg.hwnd) info = d.info(fg.hwnd); } catch (e) { console.log('foreground 出错', e.message); process.exit(1); }
console.log(JSON.stringify({ platform: process.platform, available: ok, foreground: fg && { ...fg, title: fg.title ? '(有标题)' : '' }, info }, null, 1));
if (!ok && (process.platform === 'win32' || process.platform === 'darwin')) process.exit(1);
