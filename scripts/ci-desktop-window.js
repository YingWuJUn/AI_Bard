// CI 检查：开一个普通窗口，看读窗口的原生调用能不能读到它的位置。用 Electron 跑：<electron> scripts/ci-desktop-window.js
const { app, BrowserWindow } = require('electron');
const d = require('../src/core/desktop');
app.whenReady().then(async () => {
  const w = new BrowserWindow({ x: 120, y: 140, width: 420, height: 300, show: true, title: 'xiaoke-ci' });
  await w.loadURL('data:text/html,<h1>ci</h1>'); w.focus();
  await new Promise(r => setTimeout(r, 1500));
  const fg = d.foreground(), info = fg && fg.hwnd ? d.info(fg.hwnd) : null;
  console.log(JSON.stringify({ platform: process.platform, available: d.available(), foreground: fg && { ...fg, title: fg.title ? '(有标题)' : '' }, info, electronBounds: w.getBounds() }, null, 1));
  const ok = !!(fg && fg.rect && fg.rect.width > 100);
  console.log(ok ? '通过 读到了前台窗口' : '失败 没读到前台窗口');
  app.exit(ok || process.platform === 'linux' ? 0 : 1);
});
