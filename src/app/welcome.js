// 新手向导（决策 #80）：第一次打开、还没接任何 AI 时弹出来。四步：数据放哪（决策 #94）→ 选角色 → 接 AI → 试聊一句。
// 接 AI 那步先自动找本机已有的：装了的命令行工具、设了的 key 环境变量（只看在不在，不读值）、开着的 Ollama。
const { BrowserWindow, screen, dialog, app } = require('electron');
const path = require('path');
const http = require('http');
const ctx = require('./ctx');
const adapters = require('../core/adapters');
const { clearEnvCache } = require('../core/env');
const { Characters } = require('../core/character');

let win = null;
function openWelcome() {
  if (win && !win.isDestroyed()) { win.show(); win.focus(); return; }
  const wa = screen.getPrimaryDisplay().workArea, W = 640, H = 600;
  win = new BrowserWindow({ width: W, height: H, minWidth: 520, minHeight: 480, x: wa.x + Math.round((wa.width - W) / 2), y: wa.y + Math.round((wa.height - H) / 3),
    title: '欢迎', backgroundColor: '#fbf6ef', autoHideMenuBar: true, icon: ctx.icon(), webPreferences: ctx.preload() });
  const page = path.join(ctx.SRC, 'renderer', 'welcome.html');
  ctx.track(ctx.main(), win, page);
  win.loadFile(page);
}

// Ollama 有没有开着（本机默认地址，0.8 秒没回就算没有）
function ollamaUp(host = 'http://127.0.0.1:11434') {
  return new Promise(resolve => {
    try {
      const req = http.get(host.replace(/\/$/, '') + '/api/tags', { timeout: 800 }, res => { res.resume(); resolve(res.statusCode === 200); });
      req.on('timeout', () => { req.destroy(); resolve(false); }); req.on('error', () => resolve(false));
    } catch { resolve(false); }
  });
}

// 找本机已有、能聊天的 AI。只看装没装、变量在不在，不调用模型、不花钱
async function detect() {
  clearEnvCache();
  const have = new Set((ctx.settings.get('providers') || []).map(p => p.type)), found = [];
  for (const a of adapters.registry.values()) {
    if (!a.kinds || !a.kinds.includes('llm') || a.id === 'command' || a.group === '其他') continue;
    const o = adapters.defaults(a), envField = (a.fields || []).find(f => f.env && o[f.key]);
    let ok = false, why = '';
    if (a.id === 'ollama') { ok = await ollamaUp(o.host); why = 'Ollama 正在运行'; }
    else { try { ok = !!a.available(o); } catch { ok = false; } why = envField ? `已设置环境变量 ${o[envField.key]}` : '已安装'; }
    if (ok) found.push({ type: a.id, name: a.name, group: a.group, why, description: a.description || '', added: have.has(a.id), image: a.kinds.includes('image') });
  }
  return found.sort((x, y) => adapters.groupRank(x.group) - adapters.groupRank(y.group));
}

function characters() {
  const UD = ctx.UD(), list = ctx.main().characters.list();
  return list.map(({ id, name }) => {
    let avatar = null, desc = '';
    try { const c = new Characters(path.join(ctx.ROOT, 'characters'), path.join(UD, 'characters'), path.join(UD, 'learned')); c.load(id); const v = c.view(); avatar = v.moods[c.current.states.idle]; desc = c.current.description || ''; } catch {}
    return { id, name, avatar, desc };
  });
}

function registerWelcomeIpc() {
  ctx.handle('welcome:state', () => ({ characters: characters(), current: ctx.settings.get('character'), providers: (ctx.settings.get('providers') || []).length, chatReady: ctx.main().models.isSet('chat') }));
  ctx.handle('welcome:detect', () => detect());
  ctx.handle('welcome:pick', (_e, id) => { ctx.settings.apply({ character: String(id) }); return ctx.settings.get('character'); });
  ctx.handle('welcome:done', () => { ctx.settings.apply({ welcomeDone: true }, { record: false }); if (win && !win.isDestroyed()) win.close(); return true; });
  ctx.on('welcome:open', () => openWelcome());
  // 数据文件夹位置：看现在在哪、挑一个新位置（先说清会怎么做）、确定后重启生效
  const L = () => ctx.dataLoc || { dir: ctx.UD(), default: ctx.UD(), env: false };
  ctx.handle('datadir:state', () => ({ dir: ctx.UD(), default: L().default, custom: !!L().custom, env: !!L().env }));
  ctx.handle('datadir:pick', async (e, which) => {
    if (L().env) throw new Error('启动时用 XIAOKE_PET_DATA 指定了数据文件夹，这里不能改');
    let target = L().default;
    if (which !== 'default') {
      const r = await dialog.showOpenDialog(BrowserWindow.fromWebContents(e.sender), { title: '选一个文件夹放小克的数据', properties: ['openDirectory', 'createDirectory'] });
      if (r.canceled || !r.filePaths[0]) return null;
      target = r.filePaths[0];
    }
    return require('../core/datadir').plan(target, ctx.UD());
  });
  ctx.handle('datadir:apply', (_e, p) => {
    if (L().env) throw new Error('启动时用 XIAOKE_PET_DATA 指定了数据文件夹，这里不能改');
    const DD = require('../core/datadir'), checked = DD.plan(p && p.dir, ctx.UD());   // 重新算一遍，不信窗口传来的
    DD.choose(L().default, ctx.UD(), checked);
    setTimeout(() => { app.relaunch(); app.quit(); }, 300);
    return true;
  });
}

// 启动时：没做过向导、也没接任何 AI 才弹；已经有连接的老用户直接记成做过了
function maybeWelcome() {
  const s = ctx.settings;
  if (s.get('welcomeDone')) return;
  if ((s.get('providers') || []).length) { s.apply({ welcomeDone: true }, { record: false }); return; }
  setTimeout(openWelcome, 1500);
}

module.exports = { openWelcome, maybeWelcome, registerWelcomeIpc, detect };
