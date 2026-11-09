// 主进程里各模块共用的状态和小工具。启动时 main.js 把 settings、profiles、plugins、sync 填进来。
const { app } = require('electron');
const path = require('path');

const ctx = {
  ROOT: path.join(__dirname, '..', '..'),
  SRC: path.join(__dirname, '..'),
  BASE_W: 240, BASE_H: 320,
  SCALES: { '小': 0.75, '中': 1, '大': 1.35 },
  settings: null, profiles: null, plugins: null, tray: null, sync: null,
  pets: new Map(),   // 桌宠 id（主角色是 main，其他是档案 id）→ 桌宠
  byWC: new Map(),   // 窗口 webContents.id → 桌宠
};
ctx.UD = () => app.getPath('userData');
ctx.send = (w, ch, d) => w && !w.isDestroyed() && w.webContents.send(ch, d);
ctx.main = () => ctx.pets.get('main');
ctx.petOf = e => ctx.byWC.get(e.sender.id) || ctx.main();
ctx.track = (pet, w) => { const id = w.webContents.id; ctx.byWC.set(id, pet); w.on('closed', () => ctx.byWC.delete(id)); };
ctx.preload = () => ({ preload: path.join(ctx.SRC, 'preload.js'), contextIsolation: true });
ctx.icon = () => path.join(ctx.ROOT, 'assets', 'icon.png');
ctx.refreshAllSettings = () => { for (const p of ctx.pets.values()) ctx.send(p.settingsWin, 'settings:changed', null); };

module.exports = ctx;
