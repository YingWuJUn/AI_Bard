// 程序入口：启动顺序都在这里，具体的事分在 src/app/ 里：
//   ctx.js 共用状态 · pet.js 一个桌宠 · windows.js 窗口 · move.js 走动 · menu.js 菜单和托盘
//   ipc.js 窗口消息 · settings-payload.js 设置页数据 · plugin-api.js 给插件的接口
//   sync-setup.js 局域网同步接线 · migrate.js 旧设置升级 · welcome.js 新手向导
const { app, screen, powerMonitor, session, dialog } = require('electron');
const path = require('path');
const fs = require('fs');
const { fixPath } = require('./core/env');
const { problems, redact } = require('./core/safe');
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

// 启动到一半出错：弹窗说清楚再退出，不留一个看不见、也没反应的后台进程
function startupFailed(e) {
  const msg = redact((e && (e.stack || e.message)) || String(e), 1500);
  console.error('[启动] 失败：', msg);
  try { dialog.showErrorBox('小克没能启动', `启动时出错了，程序会退出。\n\n${msg}\n\n可以试试：删掉程序文件夹里的 node_modules 后重新双击启动脚本（会重新安装依赖）。还不行的话，把这段文字发到项目的 Issues 里。`); } catch {}
  app.exit(1);
}
// 启动时发现读不出来的数据文件：原文件已经另存了一份，告诉用户，不悄悄当成新用户
function reportProblems() {
  if (!problems.length) return;
  const list = problems.splice(0);
  ctx.warnings.push(...list.map(x => ({ t: Date.now(), text: `「${x.what}」的文件读不出来，这次先用了默认值。原文件另存为 ${x.keep}` })));
  const pet = ctx.main(); if (!pet) return;
  try { pet.say(`我有 ${list.length} 个数据文件读不出来（${list.map(x => x.what).slice(0, 3).join('、')}），这次先用默认的。坏掉的原文件我留着没动，在设置的数据文件夹里，名字带 corrupt`, undefined, 15000); } catch {}
}

app.whenReady().then(() => { try {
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
  ctx.settings.on('save-failed', e => { const pet = ctx.main(); try { pet && pet.say('设置没存上（' + redact(e.message, 80) + '）。检查一下磁盘是不是满了', undefined, 10000); } catch {} });
  setTimeout(reportProblems, 5000); setInterval(reportProblems, 60e3);
} catch (e) { startupFailed(e); } }).catch(startupFailed);
app.on('window-all-closed', () => {});
app.on('second-instance', () => { for (const p of ctx.pets.values()) p.win && p.win.show(); });
