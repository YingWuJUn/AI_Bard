// 主进程里各模块共用的状态和小工具。启动时 main.js 把 settings、profiles、plugins、sync 填进来。
const { app, ipcMain } = require('electron');
const path = require('path');
const { fileURLToPath, pathToFileURL } = require('url');

const ctx = {
  ROOT: path.join(__dirname, '..', '..'),
  SRC: path.join(__dirname, '..'),
  BASE_W: 240, BASE_H: 245,   // 和 renderer/style.css 的 #stage 一致
  SCALES: { '小': 0.75, '中': 1, '大': 1.35 },
  settings: null, profiles: null, plugins: null, tray: null, sync: null,
  pets: new Map(),   // 桌宠 id（主角色是 main，其他是档案 id）→ 桌宠
  byWC: new Map(),   // 窗口 webContents.id → 桌宠
  wins: new Map(),   // 窗口 webContents.id → { kind: 'core' 程序自己的窗口 | 'plugin' 插件开的窗口, plugin, file: 这个窗口该显示的页面 }
  warnings: [],      // 启动时发现的问题（比如某个数据文件坏了），桌宠出来后说一声
};
ctx.UD = () => app.getPath('userData');
ctx.send = (w, ch, d) => w && !w.isDestroyed() && w.webContents.send(ch, d);
ctx.main = () => ctx.pets.get('main');
ctx.petOf = e => ctx.byWC.get(e.sender.id) || ctx.main();
// 登记一个窗口：它是哪一种、该显示哪个页面。没登记过的窗口发来的消息一律不理
ctx.register = (w, info) => { const id = w.webContents.id; ctx.wins.set(id, info); w.on('closed', () => ctx.wins.delete(id)); };
// 程序自己的窗口（桌宠、聊天、设置、向导）：file 是它加载的页面
ctx.track = (pet, w, file) => { const id = w.webContents.id; ctx.byWC.set(id, pet); w.on('closed', () => ctx.byWC.delete(id)); ctx.register(w, { kind: 'core', file }); };
// kind 也告诉 preload：插件窗口只拿到调用自己插件的接口
ctx.preload = (kind = 'core') => ({ preload: path.join(ctx.SRC, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true, webviewTag: false, additionalArguments: [`--xk-window=${kind}`, `--xk-ui=${pathToFileURL(path.join(ctx.SRC, 'renderer')).href}/`] });

// 窗口消息的统一检查：
//   1. 发消息的必须是登记过的窗口，而且是它的主页面（不是嵌进去的子页面）
//   2. 页面地址必须还是登记时的那个本地文件（被带到别的地址就不认了）
//   3. 插件窗口只能发 plugin:call，而且只能调自己那个插件
const samePath = (a, b) => (process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b);
ctx.senderInfo = (e, channel) => {
  const info = e && e.sender && ctx.wins.get(e.sender.id); if (!info) return null;
  const f = e.senderFrame; if (!f || f !== e.sender.mainFrame) return null;
  let file; try { const u = new URL(f.url); if (u.protocol !== 'file:') return null; file = fileURLToPath(u); } catch { return null; }
  if (!samePath(path.resolve(file), path.resolve(info.file))) return null;
  if (info.kind !== 'core' && channel !== 'plugin:call') return null;
  return info;
};
const DENIED = '这个窗口不能做这件事';
ctx.handle = (channel, fn) => ipcMain.handle(channel, (e, ...a) => { const info = ctx.senderInfo(e, channel); if (!info) throw new Error(DENIED); e.winInfo = info; return fn(e, ...a); });
ctx.on = (channel, fn) => ipcMain.on(channel, (e, ...a) => { const info = ctx.senderInfo(e, channel); if (info) { e.winInfo = info; fn(e, ...a); } });
ctx.icon = () => path.join(ctx.ROOT, 'assets', 'icon.png');
ctx.refreshAllSettings = () => { for (const p of ctx.pets.values()) ctx.send(p.settingsWin, 'settings:changed', null); };

module.exports = ctx;
