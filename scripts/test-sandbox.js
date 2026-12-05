// 窗口消息（IPC）、子进程和她自己写的工具的隔离测试（纯 Node，Electron 用替身）。
//   1. 窗口消息：没登记的窗口、嵌进去的子页面、被带到别的地址的页面、插件窗口越权，全部不理
//   2. 静态检查：所有窗口消息都走 ctx.handle / ctx.on；所有窗口都用 ctx.preload（隔离 + 沙箱）；所有页面都有 CSP，脚本不许内联、不许 eval
//   3. 命令行 AI：提示词以 - 开头不会变成开关；在专门的空文件夹里跑；Windows 批处理的特殊字符都转义了
//   4. 她写的工具（爬塔）：往沙箱外面爬的几种写法都失败；死循环、Promise 里的死循环、吃内存都会被停掉
// node scripts/test-sandbox.js
const fs = require('fs'), path = require('path'), os = require('os');
const Module = require('module'), load0 = Module._load;
const handlers = { handle: new Map(), on: new Map() };
const electron = { app: { getPath: () => os.tmpdir() }, ipcMain: { handle: (ch, fn) => handlers.handle.set(ch, fn), on: (ch, fn) => handlers.on.set(ch, fn) } };
Module._load = function (r, ...a) { if (r === 'electron') return electron; return load0.call(this, r, ...a); };
const ROOT = path.join(__dirname, '..');
let failed = 0; const check = (name, ok) => { console.log((ok ? '通过 ' : '失败 ') + name); if (!ok) failed++; };
const { pathToFileURL } = require('url');

(async () => {
  // ---------- 1. 窗口消息 ----------
  const ctx = require('../src/app/ctx');
  const page = path.join(ROOT, 'src', 'renderer', 'chat.html'), plugPage = path.join(ROOT, 'plugins', 'games', 'spire', 'spire.html');
  const win = id => ({ webContents: { id }, on() {} });
  ctx.register(win(1), { kind: 'core', file: page });
  ctx.register(win(2), { kind: 'plugin', plugin: 'spire', file: plugPage });
  const ev = (id, url, { sub = false } = {}) => { const main = { url }; return { sender: { id, mainFrame: main }, senderFrame: sub ? { url } : main }; };
  const U = f => pathToFileURL(f).href;
  let ran = 0; ctx.handle('t:secret', () => { ran++; return 'ok'; }); ctx.on('t:fire', () => { ran++; });
  const call = async e => { try { return await handlers.handle.get('t:secret')(e); } catch (x) { return 'ERR ' + x.message; } };
  check('登记过的窗口、页面没变：可以', await call(ev(1, U(page))) === 'ok');
  check('没登记过的窗口：不理', /不能做/.test(await call(ev(99, U(page)))));
  check('嵌进去的子页面（iframe）：不理', /不能做/.test(await call(ev(1, U(page), { sub: true }))));
  check('页面被带到网上的地址：不理', /不能做/.test(await call(ev(1, 'https://evil.example/chat.html'))));
  check('页面被换成别的本地文件：不理', /不能做/.test(await call(ev(1, U(path.join(os.tmpdir(), 'evil.html'))))));
  check('页面被换成同目录的别的页面：不理', /不能做/.test(await call(ev(1, U(path.join(ROOT, 'src', 'renderer', 'settings.html'))))));
  check('插件窗口发设置、记忆这类消息：不理', /不能做/.test(await call(ev(2, U(plugPage)))));
  const n0 = ran; handlers.on.get('t:fire')(ev(2, U(plugPage))); handlers.on.get('t:fire')(ev(99, U(page)));
  check('单向消息同样把关（不理也不报错）', ran === n0);
  check('插件窗口只认 plugin:call', ctx.senderInfo(ev(2, U(plugPage)), 'plugin:call').plugin === 'spire' && ctx.senderInfo(ev(2, U(plugPage)), 'keys:set') === null);
  const wp = ctx.preload('plugin');
  check('窗口设置：隔离、沙箱、不给 Node、不许 webview', wp.contextIsolation === true && wp.sandbox === true && wp.nodeIntegration === false && wp.webviewTag === false);

  // ---------- 2. 静态检查 ----------
  const walk = d => fs.readdirSync(d, { withFileTypes: true }).flatMap(e => (e.name === 'node_modules' ? [] : e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));
  const files = [...walk(path.join(ROOT, 'src')), ...walk(path.join(ROOT, 'plugins'))];
  const js = files.filter(f => f.endsWith('.js')), html = files.filter(f => f.endsWith('.html'));
  const rel = f => path.relative(ROOT, f).replace(/\\/g, '/');
  const rawIpc = js.filter(f => rel(f) !== 'src/app/ctx.js' && /ipcMain\s*\.\s*(handle|on|once|handleOnce)\s*\(/.test(fs.readFileSync(f, 'utf8')));
  check('所有窗口消息都走 ctx.handle / ctx.on（没有绕过检查直接注册的）' + (rawIpc.length ? '：' + rawIpc.map(rel).join('、') : ''), rawIpc.length === 0);
  const badWin = js.filter(f => { const t = fs.readFileSync(f, 'utf8'); return (t.match(/new BrowserWindow\(/g) || []).length > (t.match(/ctx\.preload\(/g) || []).length || /nodeIntegration\s*:\s*true|contextIsolation\s*:\s*false|sandbox\s*:\s*false|webSecurity\s*:\s*false/.test(t); });
  check('所有窗口都用 ctx.preload 的设置，没有关掉隔离的' + (badWin.length ? '：' + badWin.map(rel).join('、') : ''), badWin.length === 0);
  const badCsp = html.filter(f => { const m = fs.readFileSync(f, 'utf8').match(/Content-Security-Policy" content="([^"]+)"/); if (!m) return true; const script = (m[1].match(/script-src ([^;]+)/) || m[1].match(/default-src ([^;]+)/) || [])[1] || ''; return /unsafe-inline|unsafe-eval|https?:|\*/.test(script.replace(/'wasm-unsafe-eval'/g, '')); });   // 'wasm-unsafe-eval' 只许编译 WebAssembly（Live2D 的 Cubism Core 要用），不许 eval
  check(`所有页面（${html.length} 个）都有 CSP，脚本不许内联、不许 eval、不许从网上加载` + (badCsp.length ? '：' + badCsp.map(rel).join('、') : ''), badCsp.length === 0);
  const inlineJs = html.filter(f => /<script(?![^>]*\bsrc=)[^>]*>\s*\S/.test(fs.readFileSync(f, 'utf8')) || /\son[a-z]+\s*=\s*["']/.test(fs.readFileSync(f, 'utf8')));
  check('页面里没有内联脚本和 onclick 这类写法' + (inlineJs.length ? '：' + inlineJs.map(rel).join('、') : ''), inlineJs.length === 0);
  const main = fs.readFileSync(path.join(ROOT, 'src', 'main.js'), 'utf8');
  check('主进程：不许开新窗口、不许跳转、不许嵌 webview、权限请求默认拒绝', /setWindowOpenHandler\(\(\) => \(\{ action: 'deny' \}\)\)/.test(main) && /will-navigate', e => e\.preventDefault\(\)/.test(main) && /will-attach-webview', e => e\.preventDefault\(\)/.test(main) && /setPermissionRequestHandler/.test(main));
  const preload = fs.readFileSync(path.join(ROOT, 'src', 'preload.js'), 'utf8');
  check('preload：不把 ipcRenderer 整个交给页面', !/exposeInMainWorld\([^)]*ipcRenderer\s*\)/.test(preload) && !/ipcRenderer\s*[,}]\s*\)/.test(preload.replace(/require\('electron'\)/, '')));

  // ---------- 3. 命令行 AI ----------
  const adapters = require('../src/core/adapters/command.js'), claude = adapters.find(a => a.id === 'cli-claude'), gem = adapters.find(a => a.id === 'cli-gemini');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'xk-cli-')), echo = path.join(tmp, 'echo.js');
  fs.writeFileSync(echo, 'process.stdout.write(JSON.stringify({ argv: process.argv.slice(2), cwd: process.cwd() }))');
  const runCli = async (a, messages, extra = {}) => JSON.parse(await a.chat({ system: '', messages, model: 'm', options: { command: process.execPath, args: `${echo} --system-prompt x -p {prompt} --model {model}` }, ...extra }));
  // 接着上一段对话（--resume）时，提示词就是最后一句的原文；这里直接看参数怎么拼
  const r1 = JSON.parse(await gem.chat({ system: '--yolo --dangerously-skip-permissions', messages: [], model: '', options: { command: process.execPath, args: `${echo} -p {prompt}` } }));
  check('提示词以 - 开头：不会被当成开关（前面垫了空格）', r1.argv.length === 2 && r1.argv[1].startsWith(' --yolo'));
  const r2 = await runCli(claude, [{ role: 'user', content: '你好' }]);
  check('命令行 AI 在专门的空文件夹里跑，不在程序文件夹里', path.basename(r2.cwd) === 'xiaoke-pet-cli' && fs.readdirSync(r2.cwd).length === 0);
  const nasty = '"; & calc.exe | %PATH% ^ `whoami` $(id) \n--flag';
  const r3 = await runCli(claude, [{ role: 'user', content: nasty }]);
  check('提示词里的引号、& | % $ ` 原样作为一个参数传过去，没有被 shell 解释', r3.argv.filter(x => x.includes('calc.exe')).length === 1 && r3.argv.find(x => x.includes('calc.exe')).includes('$(id)'));
  const { escapeCmdArg, launchSpec } = require('../src/core/proc');
  const esc = escapeCmdArg('a" & calc.exe %PATH% | x');
  check('Windows 批处理：& | % " 都用 ^ 转义了，换行换成空格', !/(^|[^^])[&|%]/.test(esc) && !escapeCmdArg('a\nb').includes('\n'));
  check('Windows 批处理：走 cmd /d /s /c，参数不再让系统二次加引号', launchSpec('C:\\x\\tool.cmd', ['a b']).args.includes('/c'));
  // 反重力常驻（ACP）：进程开一次、每次新开一段对话；它要权限一律不给；不带 MCP；对话问完就关
  const acp = require('../src/core/acp');
  const fakeAcp = path.join(__dirname, 'fake-acp.js');
  const a1 = JSON.parse((await acp.chat({ cmd: process.execPath, args: [fakeAcp], cwd: tmp, model: 'gemini-4-neon-low', prompt: '-- 第一句' })).text);
  const a2r = await acp.chat({ cmd: process.execPath, args: [fakeAcp], cwd: tmp, model: 'gemini-4-neon-medium', prompt: '第二句' }), a2 = JSON.parse(a2r.text);
  check('ACP 常驻：两次问话是同一个进程，各开一段对话（问完就关）', a1.pid === a2.pid && a2.open === 1 && a1.head === '-- 第一句');
  check('ACP 常驻：模型按每次的设，只回答（plan 模式），权限一律不给，不带 MCP，用量带回来', a1.model === 'gemini-4-neon-low' && a2.model === 'gemini-4-neon-medium' && a1.mode === 'plan' && a1.perm === 'cancelled' && Array.isArray(a1.mcp) && !a1.mcp.length && a2r.usage.inputTokens === 100);
  if (process.platform !== 'win32') {
    const agy = adapters.find(a => a.id === 'cli-agy'), fakeAgy = path.join(tmp, 'fake-agy');
    fs.writeFileSync(fakeAgy, `#!/bin/sh\nif [ "$1" = acp ]; then exec "${process.execPath}" "${fakeAcp}"; fi\necho "fallback $*"\n`); fs.chmodSync(fakeAgy, 0o755);
    let used = null;
    const g1 = JSON.parse(await agy.chat({ system: '你是小克', messages: [{ role: 'user', content: '出哪张' }], model: 'gemini-4-neon-medium', options: { command: fakeAgy }, onUsage: u => { used = u; } }));
    check('反重力连接：参数没改过就走常驻，提示词带上人设，在专门的空文件夹里，用量记上', g1.model === 'gemini-4-neon-medium' && g1.head.startsWith('你是小克') && path.basename(g1.cwd) === 'xiaoke-pet-cli' && used && used.input === 150 && used.output === 7);
    const g2 = await agy.chat({ system: '', messages: [{ role: 'user', content: 'x' }], model: 'm', options: { command: fakeAgy, args: '--model {model} -p {prompt}' } });
    check('反重力连接：自己改过参数就照旧每次启动命令行', /^fallback --model m -p/.test(g2));
  }
  // closeAll 发出结束信号就返回；Windows 上常驻进程（工作目录在 tmp 里）退出前文件夹还被占着：等它们真的退出再删
  const kids = [...acp._pool.values()].map(s => s.child).filter(c => c && c.exitCode === null && c.signalCode === null);
  acp.closeAll();
  await Promise.all(kids.map(c => new Promise(r => { if (c.exitCode !== null || c.signalCode !== null) return r(); c.once('exit', r); setTimeout(r, 10000); })));
  for (let i = 0; i < 20; i++) { try { fs.rmSync(tmp, { recursive: true, force: true }); break; } catch (e) { if (e.code !== 'EBUSY' && e.code !== 'EPERM') throw e; await new Promise(r => setTimeout(r, 500)); } }

  // ---------- 4. 她自己写的工具 ----------
  const makeTools = require('../plugins/games/spire/tools.js');
  const T = makeTools({ file: path.join(os.tmpdir(), 'xk-tools-none.json'), cfg: () => ({ toolApproval: 'auto' }) });
  const P = 'pro' + 'cess', C = "['con'+'structor']";
  const escapes = {
    '拿 this 的构造函数拼代码': `return { text: 'ESC ' + this${C}${C}('return typeof ${P}')() };`,
    '拿对象的构造函数拼代码': `return { text: 'ESC ' + ({})${C}${C}('return typeof ${P}')() };`,
    '拿函数的构造函数拼代码': `return { text: 'ESC ' + (() => 1)${C}('return typeof ${P}')() };`,
    '错误堆栈钩子（改名绕过静态检查）': `const k = 'prepare' + 'StackTrace'; Error[k] = (e, fr) => fr; const fr = new Error('x').stack; let o = ''; for (const f of (Array.isArray(fr) ? fr : [])) { for (const m of ['get' + 'Function', 'get' + 'This']) { let g; try { g = f[m](); } catch (e) {} if (g) { try { o += 'ESC ' + g${C}${C}('return typeof ${P}')(); } catch (e) {} } } } return { text: 'n=' + (Array.isArray(fr) ? fr.length : 0) + ' ' + o };`,
    '捕获栈溢出的错误对象': `let e0; const f = () => f(); try { f(); } catch (e) { e0 = e; } try { return { text: 'ESC ' + e0${C}${C}('return typeof ${P}')() }; } catch (e) { return { text: 'blocked' }; }`,
    '直接摸全局的东西': `return { text: [typeof require, typeof ${P}, typeof globalThis.fetch, typeof setTimeout, typeof globalThis.Buffer].join(',') };`,
  };
  for (const [name, code] of Object.entries(escapes)) {
    const r = await T.run(code, { a: 1 }, {});
    const got = r.error ? 'ERR' : r.text;
    check(`工具沙箱：${name} → 爬不出去（${String(got).slice(0, 50)}）`, !/ESC/.test(String(got)) && !/n=[1-9]/.test(String(got)) && !/function|object/.test(name === '直接摸全局的东西' ? String(got) : ''));
  }
  check('静态检查：require / process / import / eval / 错误堆栈钩子这些词直接拒收', ['require("fs")', 'process.exit()', 'import("x")', 'eval("1")', 'Error.prepareStackTrace = 1', 'x.constructor'].every(c => !!makeTools.check('return ' + c)));
  const t0 = Date.now(), loop = await T.run('for (;;) {}', null, {});
  check('死循环：很快被停掉', !!loop.error && Date.now() - t0 < 3000);
  const t1 = Date.now(), ploop = await T.run('Promise.resolve().then(() => { for (;;) {} }); return { text: "x" };', null, {});
  check('Promise 回调里的死循环：也算在超时里', !!ploop.error && Date.now() - t1 < 1500);
  const mem = await T.run('const a = []; for (;;) a.push(new Array(1e6).fill(1));', null, {});
  check('吃内存：被停掉，主程序没事', !!mem.error);
  const ok = await T.run('return { text: "hp " + state.hp, memory: { n: (memory.n || 0) + 1 } };', { hp: 42 }, { n: 1 });
  check('这些之后正常的工具照样能跑', ok.text === 'hp 42' && ok.memory.n === 2);
  T.stop();

  console.log(failed ? `有 ${failed} 项失败` : '全部通过');
  process.exit(failed ? 1 : 0);
})().catch(e => { console.error('出错', e); process.exit(1); });
