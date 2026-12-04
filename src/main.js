// 程序入口：启动顺序都在这里，具体的事分在 src/app/ 里：
//   ctx.js 共用状态 · pet.js 一个桌宠 · windows.js 窗口 · move.js 走动 · menu.js 菜单和托盘
//   ipc.js 窗口消息 · settings-payload.js 设置页数据 · plugin-api.js 给插件的接口
//   sync-setup.js 局域网同步接线 · migrate.js 旧设置升级 · welcome.js 新手向导
const { app, screen, powerMonitor, session, dialog, safeStorage } = require('electron');
const path = require('path');
const fs = require('fs');
const { fixPath, setKeyStore } = require('./core/env');
const { KeyStore } = require('./core/keystore');
const { problems, redact } = require('./core/safe');
fixPath();

// 测试或同一台电脑开多份时：XIAOKE_PET_DATA 指定另一个用户数据文件夹
// 没指定的话：用户可以在向导或设置里把数据文件夹换到别的地方（默认位置里的 location.json 记着），要搬的话这时先搬好
// 程序名：AI Bard：Fantastic Journey（小克的奇幻之旅）。setName 会顺带改默认的数据文件夹，所以紧接着把它固定回 xiaoke-pet，旧数据原样能找到
const { APP_NAME, DATA_DIR_NAME } = require('./core/appname');
app.setName(APP_NAME);
app.setPath('userData', path.join(app.getPath('appData'), DATA_DIR_NAME));
const DEFAULT_UD = app.getPath('userData');
let dataLoc = { dir: DEFAULT_UD, custom: false, missing: false, notes: [], env: false };
if (process.env.XIAOKE_PET_DATA) { app.setPath('userData', path.resolve(process.env.XIAOKE_PET_DATA)); dataLoc = { ...dataLoc, dir: path.resolve(process.env.XIAOKE_PET_DATA), env: true }; }
else {
  try { dataLoc = { ...dataLoc, ...require('./core/datadir').startup(DEFAULT_UD) }; } catch (e) { console.error('[数据位置]', e.message); }
  if (dataLoc.custom && !dataLoc.missing) app.setPath('userData', dataLoc.dir);
}
if (!app.requestSingleInstanceLock()) { app.quit(); }
// 直接打开某个插件的窗口（比如 start-live.bat 带 --open=live）：桌宠藏着、后台闲聊停着，只开这个窗口；关掉它就退出。
// 桌宠已经开着时再这么启动：只把那个窗口打开，桌宠不动
const openArg = argv => { const a = (argv || []).find(x => /^--open=[\w-]+$/.test(String(x))); return a ? a.slice(7) : ''; };
let standalone = openArg(process.argv);
function openPlugin(id) {
  const fn = ctx.plugins && ctx.plugins.rpc[id] && Object.prototype.hasOwnProperty.call(ctx.plugins.rpc, id) ? ctx.plugins.rpc[id].open : null;
  if (typeof fn !== 'function') return false;
  try { fn({}); return true; } catch (e) { console.error('打不开插件窗口', id, e); return false; }
}

const ctx = require('./app/ctx');
ctx.dataLoc = { ...dataLoc, default: DEFAULT_UD };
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
  // 换过的数据文件夹找不到（比如在移动硬盘上、硬盘没插）：问一下，不悄悄当成新用户
  if (dataLoc.missing) {
    const r = dialog.showMessageBoxSync({ type: 'warning', buttons: ['退出', '这次先用默认位置'], defaultId: 0, cancelId: 0, title: '找不到数据文件夹',
      message: `找不到小克的数据文件夹：\n${dataLoc.dir}`, detail: '如果它在移动硬盘或网络盘上，接好以后重新打开就行。\n选「这次先用默认位置」的话，会用默认位置里的数据（第一次用就是空的），以后接好盘再打开就会回到原来的数据。' });
    if (r === 0) { app.exit(0); return; }
  }
  for (const n of dataLoc.notes || []) ctx.warnings.push({ t: Date.now(), text: n.text });
  if (dataLoc.notes && dataLoc.notes.length) setTimeout(() => { const pet = ctx.main(); try { pet && pet.say(dataLoc.notes.map(n => n.text).join('\n'), undefined, 15000); } catch {} }, 4500);
  const UD = ctx.UD();
  ctx.keys = new KeyStore(UD, safeStorage); setKeyStore(ctx.keys);
  ctx.settings = new Settings(UD).load();
  ctx.profiles = new Profiles(UD).load();
  migrateSettings(ctx.settings, ctx.profiles);
  ctx.settings.setMaxListeners(50);
  fs.mkdirSync(path.join(UD, 'plugins'), { recursive: true });
  ctx.plugins = new Plugins({ dirs: [path.join(UD, 'plugins'), path.join(ctx.ROOT, 'plugins')], builtinDir: path.join(ctx.ROOT, 'plugins'), settings: ctx.settings, makeApi: makePluginApi, reviewsFile: path.join(UD, 'plugin-reviews.json') });
  registerIpc(); registerWelcomeIpc(); require('./app/quick').registerQuickIpc();

  createPetInstance('main');
  screen.on('display-removed', () => setTimeout(rescueAll, 500));
  screen.on('display-added', () => setTimeout(rescueAll, 500));
  screen.on('display-metrics-changed', () => setTimeout(rescueAll, 500));
  // 睡眠唤醒、解锁以后屏幕排列可能变了（扩展坞、投屏）；另外每分钟兜底查一次有没有跑到屏幕外面
  for (const ev of ['resume', 'unlock-screen']) powerMonitor.on(ev, () => setTimeout(rescueAll, 1500));
  setInterval(rescueAll, 60e3);
  setupSync();
  ctx.plugins.loadAll();
  // 每天：清理过期归档，检查要不要兜底审视
  const daily = () => { for (const p of ctx.pets.values()) p.daily(); };
  setTimeout(daily, 60e3); setInterval(daily, 24 * 3600e3);
  setupTray();
  require('./app/quiet').setupQuiet();
  require('./app/drop-watch').setupDropWatch();
  maybeWelcome();

  setInterval(() => ctx.plugins.emit('tick', { idle: powerMonitor.getSystemIdleTime(), quiet: !!(ctx.isQuiet && ctx.isQuiet()) }), 60e3);
  ctx.plugins.emit('ready', {});
  if (standalone) {
    const id = standalone;
    if (openPlugin(id)) {
      require('./app/quiet').setQuiet(true, 'standalone');
      ctx.plugins.on('window', e => { if (standalone && e && e.plugin === id && e.event === 'close') app.quit(); });
    } else { standalone = ''; console.error(`没有能单独打开的插件：${id}`); }
  }
  ctx.settings.on('save-failed', e => { const pet = ctx.main(); try { pet && pet.say('设置没存上（' + redact(e.message, 80) + '）。检查一下磁盘是不是满了', undefined, 10000); } catch {} });
  setTimeout(reportProblems, 5000); setInterval(reportProblems, 60e3);
} catch (e) { startupFailed(e); } }).catch(startupFailed);
app.on('window-all-closed', () => {});
// 退出时把还在跑的命令行 AI / harness 子进程一起结束，不留孤儿进程
app.on('will-quit', () => { try { require('./core/proc').killAll(); } catch {} });
app.on('second-instance', (_e, argv) => {
  const id = openArg(argv);
  if (id && openPlugin(id)) return;   // 只开那个插件的窗口
  standalone = '';                    // 正常再开一次：回到平常的桌宠，关插件窗口不再退出
  if (ctx.isQuiet && ctx.isQuiet()) require('./app/quiet').setQuiet(false);
  for (const p of ctx.pets.values()) p.win && p.win.show();
});
