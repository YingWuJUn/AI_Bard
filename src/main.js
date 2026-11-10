// 程序入口：启动顺序都在这里，具体的事分在 src/app/ 里：
//   ctx.js 共用状态 · pet.js 一个桌宠 · windows.js 窗口 · move.js 走动 · menu.js 菜单和托盘
//   ipc.js 窗口消息 · settings-payload.js 设置页数据 · plugin-api.js 给插件的接口
//   sync-setup.js 局域网同步接线 · migrate.js 旧设置升级 · welcome.js 新手向导
const { app, screen, powerMonitor, session } = require('electron');
const path = require('path');
const fs = require('fs');
const { fixPath } = require('./core/env');
fixPath();

// 测试或同一台电脑开多份时：XIAOKE_PET_DATA 指定另一个用户数据文件夹
if (process.env.XIAOKE_PET_DATA) app.setPath('userData', path.resolve(process.env.XIAOKE_PET_DATA));
if (!app.requestSingleInstanceLock()) { app.quit(); }

const ctx = require('./app/ctx');
const { Settings } = require('./core/settings');
const { Profiles } = require('./core/profiles');
const { Plugins } = require('./core/plugins');
const { migrateSettings } = require('./app/migrate');
const { createPetInstance } = require('./app/pet');
const { rescueAll } = require('./app/windows');
const { setupTray } = require('./app/menu');
const { registerIpc } = require('./app/ipc');
const { makePluginApi } = require('./app/plugin-api');
const { setupSync } = require('./app/sync-setup');
const { maybeWelcome, registerWelcomeIpc } = require('./app/welcome');

// 所有窗口：不许跳到别的页面、不许自己开新窗口、不许嵌 webview。窗口只显示程序开它时指定的那个本地页面
app.on('web-contents-created', (_e, wc) => {
  wc.setWindowOpenHandler(() => ({ action: 'deny' }));
  wc.on('will-navigate', e => e.preventDefault());
  wc.on('will-attach-webview', e => e.preventDefault());
});

app.whenReady().then(() => {
  // 页面要摄像头、麦克风、定位这些权限一律不给（程序用不到）；复制到剪贴板可以
  session.defaultSession.setPermissionRequestHandler((_wc, permission, cb) => cb(permission === 'clipboard-sanitized-write'));
  if (process.platform === 'darwin' && app.dock) app.dock.hide();  // 桌宠不占程序坞，从菜单栏图标操作
  const UD = ctx.UD();
  ctx.settings = new Settings(UD).load();
  migrateSettings(ctx.settings);
  ctx.profiles = new Profiles(UD).load();
  ctx.settings.setMaxListeners(50);
  fs.mkdirSync(path.join(UD, 'plugins'), { recursive: true });
  ctx.plugins = new Plugins({ dirs: [path.join(UD, 'plugins'), path.join(ctx.ROOT, 'plugins')], builtinDir: path.join(ctx.ROOT, 'plugins'), settings: ctx.settings, makeApi: makePluginApi, reviewsFile: path.join(UD, 'plugin-reviews.json') });
  registerIpc(); registerWelcomeIpc();

  createPetInstance('main');
  screen.on('display-removed', () => setTimeout(rescueAll, 500));
  screen.on('display-metrics-changed', () => setTimeout(rescueAll, 500));
  setupSync();
  ctx.plugins.loadAll();
  // 每天：清理过期归档，检查要不要兜底审视
  const daily = () => { for (const p of ctx.pets.values()) p.daily(); };
  setTimeout(daily, 60e3); setInterval(daily, 24 * 3600e3);
  setupTray();
  maybeWelcome();

  setInterval(() => ctx.plugins.emit('tick', { idle: powerMonitor.getSystemIdleTime() }), 60e3);
  ctx.plugins.emit('ready', {});
});
app.on('window-all-closed', () => {});
app.on('second-instance', () => { for (const p of ctx.pets.values()) p.win && p.win.show(); });
