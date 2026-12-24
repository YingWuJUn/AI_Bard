// 几个零散的回归测试（纯 Node，不开 Electron）。
// #8 工作室：有输出但退出码不是 0 的命令要算失败
// #3 看应用：等模型 / 截图期间关掉了开关或移出白名单，截图不能再发给模型
// #4 看应用：Codex 这种只能从文件看图的连接，用户没允许就不用；允许了用完马上删
// #13 看应用：截图期间同一个窗口的标题变成黑名单里的，截图不能发
// #15 工作室：停下旧工作马上开新的，旧工作的回调不能改新工作
// node scripts/test-misc.js
const fs = require('fs'), path = require('path'), os = require('os');
let failed = 0; const check = (name, ok) => { console.log((ok ? '通过 ' : '失败 ') + name); if (!ok) failed++; };
const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'xk-misc-'));
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function t8() {
  const H = require('../plugins/studio/harness');
  const worker = path.join(ROOT, 'worker.js');
  fs.writeFileSync(worker, "process.stdout.write('123'); process.exit(7);");
  const r = await H.run('dsh', { prompt: 'x', cwd: ROOT, overrides: { dsh: { command: process.execPath, args: { edit: `"${worker}"` } } } });
  check('#8 有输出但退出码 7：算失败，输出还留着', r.ok === false && /退出码 7/.test(r.error || '') && r.text === '123');
  fs.writeFileSync(worker, "process.stdout.write('done');");
  const ok = await H.run('dsh', { prompt: 'x', cwd: ROOT, overrides: { dsh: { command: process.execPath, args: { edit: `"${worker}"` } } } });
  check('#8 退出码 0 照常算成功', ok.ok === true && ok.text === 'done');
}

// 生活方式插件：假的 api 和桌宠，按真代码跑
function lifestyle({ judge, capture, title = '好看的视频', more = 0 }) {
  const dataDir = path.join(ROOT, 'life-' + Math.random().toString(36).slice(2)); fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(path.join(dataDir, 'config.json'), JSON.stringify({ level: '不动', watch: { enabled: true, apps: ['player.exe'], speak: false } }));
  const handlers = {}, observed = [];
  const win = { hwnd: 7, title, process: 'player.exe', rect: { x: 0, y: 0, width: 800, height: 600 } };
  const pet = { id: 'main', name: '小克', isMain: true, alive: true, visible: true, busy: false, chatOpen: false, state: 'idle', say() {}, setPos() {}, bounds: () => ({ x: 0, y: 0, width: 100, height: 100 }),
    models: { isSet: () => true, judge }, observe: async o => { observed.push(o); return { observation: '看了', say: '' }; } };
  const extra = Array.from({ length: more }, (_, i) => ({ ...pet, id: 'p' + (i + 1), name: '角色' + (i + 1), isMain: false, observe: async o => { observed.push({ ...o, by: 'p' + (i + 1) }); return { observation: '看了', say: '' }; } }));
  pet.observe = async o => { observed.push({ ...o, by: 'main' }); return { observation: '看了', say: '' }; };
  const api = { dataDir, log() {}, on() {}, emit() {}, handle: (k, f) => { handlers[k] = f; }, addMenuItem() {}, addSettingsPage() {}, refreshSettings() {}, idleTime: () => 0,
    pets: { list: () => [pet, ...extra], get: id => [pet, ...extra].find(p => p.id === id) || null }, window: () => ({ bounds: () => null, isOpen: () => false }),
    desktop: { available: () => true, foreground: () => ({ ...win }), windowInfo: () => win, workAreaAt: () => ({ x: 0, y: 0, width: 1920, height: 1080 }), cursor: () => ({ x: 0, y: 0 }), capture } };
  require('../plugins/lifestyle/index.js')(api);
  return { handlers, observed, win };
}

async function t3() {
  // 截图还没回来时把程序移出白名单 → 截好的图丢掉
  let release; const gate = new Promise(r => { release = r; });
  const L = lifestyle({ judge: async () => ({ look: 1 }), capture: async () => { await gate; return { mime: 'image/jpeg', data: 'AAAA' }; } });
  const p = L.handlers.lookNow();
  await sleep(3300);
  L.handlers.setConfig({ watch: { apps: [] } });
  release();
  const r = await p;
  check('#3 截图期间移出白名单：截图没发给模型', L.observed.length === 0 && r.ok === false);
  // 对照：不改设置时照常看
  const L2 = lifestyle({ judge: async () => ({ look: 1 }), capture: async () => ({ mime: 'image/jpeg', data: 'AAAA' }) });
  const r2 = await L2.handlers.lookNow();
  check('#3 对照：设置没变时照常看', L2.observed.length === 1 && r2.ok === true);
}

async function tWho() {
  // 看应用：所有角色轮流看；排除的角色不看
  const L = lifestyle({ judge: async () => ({ look: 1 }), capture: async () => ({ mime: 'image/jpeg', data: 'AAAA' }), more: 1 });
  await L.handlers.lookNow(); await L.handlers.lookNow();
  check('看应用：两个角色轮流看', L.observed.map(o => o.by).sort().join() === 'main,p1');
  L.handlers.setConfig({ watch: { exclude: ['main'] } });
  await L.handlers.lookNow();
  check('看应用：排除的角色不看', L.observed.at(-1).by === 'p1');
  L.handlers.setConfig({ watch: { exclude: ['main', 'p1'] } });
  const r = await L.handlers.lookNow();
  check('看应用：都排除了就不看', r.ok === false && L.observed.length === 3);
}

async function t13() {
  let L;
  L = lifestyle({ title: '普通文档', judge: async () => ({ look: 1 }), capture: async () => { L.win.title = '银行登录'; return { mime: 'image/jpeg', data: 'AAAA', name: '银行登录' }; } });
  const r = await L.handlers.lookNow();
  check('#13 截图期间标题变成黑名单的：截图没发', L.observed.length === 0 && r.ok === false);
  let L2;
  L2 = lifestyle({ title: '普通文档', judge: async () => ({ look: 1 }), capture: async () => { L2.win.title = '另一个文档'; return { mime: 'image/jpeg', data: 'AAAA', name: '另一个文档' }; } });
  await L2.handlers.lookNow();
  check('#13 截图期间标题变了（不在黑名单）：也不发，免得标题和图对不上', L2.observed.length === 0);
}

async function t15() {
  // 慢一点的假调度者：等一会儿再按 fake-harness 的格式输出
  const slow = path.join(ROOT, 'slow-harness.js');
  fs.writeFileSync(slow, `setTimeout(() => require(${JSON.stringify(path.join(__dirname, 'fake-harness.js'))}), 1500);`);
  const proj = path.join(ROOT, 'proj'); fs.mkdirSync(proj, { recursive: true });
  const dataDir = path.join(ROOT, 'ud', 'plugin-data', 'studio'); fs.mkdirSync(dataDir, { recursive: true });   // 和真的一样放在数据文件夹里（项目文件夹不能在数据文件夹里）
  const args = `"${slow}" plan {prompt}`;
  fs.writeFileSync(path.join(dataDir, 'config.json'), JSON.stringify({ dispatcher: { harness: 'claude', model: '' }, overrides: { claude: { command: process.execPath, args: { plan: args, edit: args, auto: args } } }, projects: [{ id: 'px', name: 'p', type: 'local', path: proj, permission: 'plan' }], active: 'px' }));
  const handlers = {}, noop = () => {};
  const fx = { format: u => '$' + u, rates: () => ({ USD: 1 }), info: () => '', refresh: async () => {}, CURRENCIES: ['USD', 'CNY'] };
  const win = { isOpen: () => false, send: noop, bounds: () => null, focus: noop, close: noop };
  require('../plugins/studio/index.js')({ dataDir, fx, handle: (k, f) => { handlers[k] = f; }, on: noop, emit: noop, addMenuItem: noop, addSettingsPage: noop, openWindow: () => win, window: () => win, pets: { list: () => [], get: () => null }, costOf: () => null, notify: noop, openPath: noop, pickFile: noop });
  const A = handlers.plan({ request: '工作 A', projectId: 'px' });
  await sleep(300);
  handlers.stop();
  const B = handlers.plan({ request: '工作 B', projectId: 'px' });
  await A; await sleep(100);
  const s1 = handlers.state();
  check('#15 旧工作 A 结束后：新工作 B 还在拆任务，没被标成停止', s1.run.request === '工作 B' && s1.run.phase === 'planning');
  await B;
  const s2 = handlers.state();
  check('#15 新工作 B 正常拆好任务', s2.run.request === '工作 B' && s2.run.phase === 'review' && s2.run.tasks.length === 2);
  const runs = fs.readdirSync(path.join(dataDir, 'runs')).map(f => JSON.parse(fs.readFileSync(path.join(dataDir, 'runs', f), 'utf8')));
  check('#15 A 的记录是「停下了」，B 的记录没被 A 改', runs.some(r => r.request === '工作 A' && r.phase === 'stopped') && runs.some(r => r.request === '工作 B' && r.phase === 'review'));
}

async function t4() {
  const { ModelHub } = require('../src/core/models');
  const adapters = require('../src/core/adapters');
  // 假的 codex：把 -i 的图片路径记下来，看它在不在
  const bin = path.join(ROOT, 'bin'); fs.mkdirSync(bin, { recursive: true });
  const log = path.join(ROOT, 'codex-args.json');
  const fake = path.join(bin, 'codex');
  fs.writeFileSync(fake, `#!/usr/bin/env node\nconst a = process.argv.slice(2); const fs = require('fs');\nconst imgs = a.filter((x, i) => a[i - 1] === '-i');\nfs.writeFileSync(${JSON.stringify(log)}, JSON.stringify({ imgs, existed: imgs.map(f => fs.existsSync(f)) }));\nconst o = a[a.indexOf('-o') + 1]; fs.writeFileSync(o, JSON.stringify({ observation: '看了', say: '', mood: '', worth_remembering: false }));\n`);
  fs.chmodSync(fake, 0o755);
  if (process.platform === 'win32') fs.writeFileSync(fake + '.cmd', `@node "%~dp0codex" %*\r\n`);
  process.env.PATH = bin + path.delimiter + process.env.PATH;
  const store = { providers: [{ id: 'cx', type: 'codex-cli', name: 'Codex', options: {} }], models: { idle: { adapter: 'cx', model: '' }, chat: { adapter: 'cx', model: '' }, judge: { adapter: '', model: '' }, image: { adapter: '', model: '' } } };
  const settings = { get: k => k ? store[k] : store };
  const hub = new ModelHub(settings, path.join(ROOT, 'work'));
  const img = { mime: 'image/jpeg', data: Buffer.from('fake-jpeg').toString('base64') };
  let err = null; try { await hub.llm('idle', { system: 's', messages: [{ role: 'user', content: 'x' }], images: [img] }); } catch (e) { err = e; }
  check('#4 Codex 看图：没允许存文件就不看', !!err && err.code === 'disk' && !fs.existsSync(log));
  await hub.llm('idle', { system: 's', messages: [{ role: 'user', content: 'x' }], images: [img], allowDisk: true });
  const a = JSON.parse(fs.readFileSync(log, 'utf8'));
  check('#4 允许后：临时图片调用时在，调用完就删了', a.imgs.length === 1 && a.existed[0] === true && !fs.existsSync(a.imgs[0]));
  check('#4 连接信息里标出了「只能从文件看图」', adapters.get('codex-cli').visionViaFile === true && !adapters.get('claude-api').visionViaFile);
}

// 努力度：各连接把选的努力度传给模型；不支持的努力度不传（用户 2026-11-11）
async function tEffort() {
  const adapters = require('../src/core/adapters'), { ModelHub } = require('../src/core/models');
  // Claude API：output_config.effort，输出上限放宽
  const bodies = [];
  const srv = require('http').createServer((q, res) => { let b = ''; q.on('data', d => (b += d)); q.on('end', () => { bodies.push(JSON.parse(b)); res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ content: [{ type: 'text', text: '好' }], usage: { input_tokens: 1, output_tokens: 1 }, stop_reason: 'end_turn' })); }); });
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  process.env.TEST_EFFORT_KEY = 'x';
  const st = { models: { chat: { adapter: 'c', model: 'claude-opus-5-5', effort: 'high' }, idle: { adapter: 'c', model: '', effort: 'bogus' } }, providers: [{ id: 'c', type: 'claude-api', options: { apiKeyEnv: 'TEST_EFFORT_KEY', baseUrl: `http://127.0.0.1:${srv.address().port}` } }] };
  const hub = new ModelHub({ get: k => st[k] }, ROOT);
  await hub.llm('chat', { system: 's', messages: [{ role: 'user', content: 'hi' }] });
  await hub.llm('idle', { system: 's', messages: [{ role: 'user', content: 'hi' }] });
  srv.close();
  check('努力度：Claude API 传 output_config.effort，放宽输出上限', bodies[0].output_config && bodies[0].output_config.effort === 'high' && bodies[0].max_tokens > 1024);
  check('努力度：不支持的努力度不传', !bodies[1].output_config && bodies[1].max_tokens === 1024);
  // 自定义命令：参数里写了 {effort} 才有努力度；Claude Code 旧模板自动加 --effort
  const echo = path.join(ROOT, 'echo.js'); fs.writeFileSync(echo, 'process.stdout.write(JSON.stringify(process.argv.slice(2)))');
  const cmd = adapters.get('command');
  check('努力度：自定义命令没写 {effort} 时没有努力度', cmd.effortsFor({ args: '{prompt}' }).length === 0 && cmd.effortsFor({ args: '--e {effort} {prompt}' }).includes('high'));
  const out = JSON.parse(await cmd.chat({ system: 's', messages: [], model: '', effort: 'low', options: { command: process.execPath, args: `"${echo}" --model {model} --e {effort}`, promptVia: 'stdin' } }));
  check('努力度：{effort} 换成选的努力度，没选模型时 --model 去掉', JSON.stringify(out) === JSON.stringify(['--e', 'low']) || (console.log(out), false));
  const cc = adapters.get('cli-claude');
  const out2 = JSON.parse(await cc.chat({ system: 's', messages: [], model: 'opus', effort: 'max', options: { command: process.execPath, args: `"${echo}" --model {model}` } }));
  check('努力度：Claude Code 旧模板自动加 --effort', JSON.stringify(out2.slice(0, 4)) === JSON.stringify(['--model', 'opus', '--effort', 'max']) && out2.includes('--strict-mcp-config') || (console.log(out2), false));
  // 精简模式：要 JSON 结果拿真实用量（含缓存）；有 session 时接着同一段对话（--resume），只发最后一句；接不上就开新的
  const fakeCC = path.join(ROOT, 'fake-cc.js');
  fs.writeFileSync(fakeCC, `const a = process.argv.slice(2), i = a.indexOf('--resume'), sid = i >= 0 ? a[i + 1] : '';
if (sid === 'gone') { process.stdout.write(JSON.stringify({ type: 'result', is_error: true, result: 'No conversation found' })); process.exit(0); }
process.stdout.write(JSON.stringify({ type: 'result', is_error: false, result: JSON.stringify({ argv: a }), session_id: sid || 'new-1', usage: { input_tokens: 5, cache_creation_input_tokens: 100, cache_read_input_tokens: 900, output_tokens: 20 } }));`);
  const ccOpt = { command: process.execPath, args: `"${fakeCC}" -p {prompt} --model {model}` };
  const sess = { id: '' }, used = [];
  const msgs = [{ role: 'user', content: '上一步' }, { role: 'assistant', content: '{}' }, { role: 'user', content: '这一步' }];
  const r1 = JSON.parse(await cc.chat({ system: 's', messages: msgs, model: 'opus', options: ccOpt, session: sess, onUsage: u => used.push(u) }));
  check('精简模式：带 --output-format json，开新对话，记下对话 id', r1.argv.includes('json') && !r1.argv.includes('--resume') && sess.id === 'new-1' && r1.argv[1].includes('上一步'));
  check('精简模式：用量含缓存读写', used[0] && used[0].input === 1005 && used[0].cacheRead === 900 && used[0].cacheWrite === 100 && used[0].output === 20 || (console.log(used), false));
  const r2 = JSON.parse(await cc.chat({ system: 's', messages: msgs, model: 'opus', options: ccOpt, session: sess }));
  check('精简模式：同一层接着那段对话，只发最后一句', r2.argv.includes('--resume') && r2.argv.includes('new-1') && r2.argv[1] === '这一步' || (console.log(r2.argv), false));
  const gone = { id: 'gone' };
  const r3 = JSON.parse(await cc.chat({ system: 's', messages: msgs, model: 'opus', options: ccOpt, session: gone }));
  check('精简模式：对话接不上时开新的，把前面的话带上', !r3.argv.includes('--resume') && gone.id === 'new-1' && r3.argv[1].includes('上一步'));
}

(async () => {
  { // Claude API：可以要更长的输出；被长度上限截断时说清楚（角色工坊写角色时 1024 不够）
    const A = require('../src/core/adapters/claude-api'); process.env.TEST_CLAUDE_KEY = 'k';
    const o = { apiKeyEnv: 'TEST_CLAUDE_KEY', baseUrl: 'http://x' }; let sent = null;
    const realFetch = global.fetch;
    global.fetch = async (u, r) => { sent = JSON.parse(r.body); return { ok: true, json: async () => ({ content: [{ type: 'text', text: '{"a":"半' }], stop_reason: 'max_tokens', usage: { input_tokens: 1, output_tokens: 16000 } }) }; };
    let err = ''; try { await A.chat({ system: 's', messages: [{ role: 'user', content: 'x' }], schema: { type: 'object' }, maxTokens: 16000, options: o }); } catch (e) { err = e.message; }
    check('角色工坊能要 16000 token 的输出', sent.max_tokens === 16000);
    check('被截断时报「回答太长」，不是「不是有效的 JSON」', /太长.*截断/.test(err));
    await A.chat({ system: 's', messages: [{ role: 'user', content: 'x' }], options: o }).catch(() => {});
    check('不指定时还是 1024', sent.max_tokens === 1024);
    check('开了提示缓存：人设那段标了断点，只有一条消息时消息上不标', !sent.cache_control && Array.isArray(sent.system) && sent.system[0].text.startsWith('s') && sent.system[0].cache_control.type === 'ephemeral' && sent.messages[0].content === 'x');
    await A.chat({ system: 's', messages: [{ role: 'user', content: '前情' }, { role: 'assistant', content: '记住了' }, { role: 'user', content: '这次的局面' }], options: o }).catch(() => {});
    check('多轮：断点标在新问的那条前面一条上（下次接着读），最后一条不标', Array.isArray(sent.messages[1].content) && sent.messages[1].content[0].text === '记住了' && sent.messages[1].content[0].cache_control.type === 'ephemeral' && sent.messages[2].content === '这次的局面' && sent.messages[0].content === '前情');
    const bodies = [];
    global.fetch = async (u, r) => { const b = JSON.parse(r.body); bodies.push(b); return Array.isArray(b.system) ? { ok: false, status: 400, json: async () => ({ error: { message: 'cache_control: Extra inputs are not permitted' } }) } : { ok: true, status: 200, json: async () => ({ content: [{ type: 'text', text: 'hi' }], stop_reason: 'end_turn', usage: { input_tokens: 1, output_tokens: 1 } }) }; };
    const t = await A.chat({ system: 's', messages: [{ role: 'user', content: 'x' }], options: o });
    check('中转不认缓存参数：去掉重发一次', t === 'hi' && bodies.length === 2 && bodies[1].system === 's');
    global.fetch = realFetch;
  }
  { // Gemini API 画图：选了 Nano Banana（名字里没有 image）也要真的用它；存着聊天模型名时才用连接里的画图模型
    const G = require('../src/core/adapters/gemini-api'), urls = [], realFetch = global.fetch; process.env.TEST_GEMINI_KEY = 'k';
    const out = path.join(os.tmpdir(), `gem-img-${process.pid}.png`), body = { candidates: [{ content: { parts: [{ inlineData: { mimeType: 'image/png', data: 'aGk=' } }] } }] };
    global.fetch = async u => { urls.push(String(u)); return { ok: true, status: 200, json: async () => body, text: async () => JSON.stringify(body) }; };
    try { for (const model of ['gemini-nano-banana-3', 'gemini-4-carbon']) await G.generateImage({ prompt: 'x', outPath: out, model, options: { apiKeyEnv: 'TEST_GEMINI_KEY', imageModel: 'gemini-3-pro-image' } }); }
    finally { global.fetch = realFetch; fs.rmSync(out, { force: true }); }
    check('Gemini 画图用选的模型', /\/gemini-nano-banana-3:/.test(urls[0]) && /\/gemini-3-pro-image:/.test(urls[1]), urls);
  }
  { // 调度者的模型和努力度：空的连同前面的开关一起去掉
    const H = require('../plugins/studio/harness');
    const c = H.HARNESSES.claude.args.plan, x = H.HARNESSES.codex.args.plan;
    const j = a => JSON.stringify(a);
    check('Claude Code 带模型和努力度', j(H.buildArgs(c, 'P', 'claude-sonnet-5-5', 'high')).includes('"--model","claude-sonnet-5-5","--effort","high"'));
    check('不填就不带开关', !H.buildArgs(c, 'P', '', '').some(a => a === '--model' || a === '--effort'));
    check('Codex 努力度用 -c model_reasoning_effort', j(H.buildArgs(x, 'P', '', 'xhigh')).includes('"-c","model_reasoning_effort=xhigh"') && !H.buildArgs(x, 'P', '', '').includes('-c'));
    check('各家列出了可选模型', H.detect({}).claude.models.length >= 3 && H.detect({}).codex.efforts.includes('high') && !H.detect({}).agy.efforts.length);
  }
  { // 填了完整路径的命令：得是能运行的文件才算找到（文件夹、没有执行权限的文件、Windows 上不是程序的文件都不算）
    const { which } = require('../src/core/proc'), win = process.platform === 'win32';
    const good = path.join(ROOT, win ? 'tool-ok.exe' : 'tool-ok'), bad = path.join(ROOT, win ? 'tool-bad.txt' : 'tool-bad'), dir = path.join(ROOT, 'tool-dir');
    fs.writeFileSync(good, '', { mode: 0o755 }); fs.writeFileSync(bad, '', { mode: 0o644 }); fs.mkdirSync(dir, { recursive: true });
    check('完整路径的命令：能运行的才算找到', which(good) === good && which(bad) === null && which(dir) === null && which(path.join(ROOT, 'no-such-tool')) === null, [which(good), which(bad), which(dir)]);
  }
  { // 联机工作室接活前要看：语言模型是不是「只出文字」的（别的电脑写的提示词交给它，碰不碰得到这台电脑的文件）
    const { ModelHub } = require('../src/core/models');
    const provs = [{ id: 'api', type: 'claude-api' }, { id: 'ds', type: 'deepseek-api' }, { id: 'oa', type: 'openai-api' }, { id: 'gm', type: 'gemini-api' }, { id: 'ol', type: 'ollama' }, { id: 'cc', type: 'cli-claude' },
      { id: 'cc2', type: 'cli-claude', options: { args: '-p {prompt} --model {model} --tools Read' } }, { id: 'cc3', type: 'cli-claude', options: { command: 'my-wrapper' } }, { id: 'cc4', type: 'cli-claude', options: { command: 'C:\\Tools\\Claude.EXE' } }, { id: 'cx', type: 'codex-cli' }, { id: 'agy', type: 'cli-agy' }, { id: 'gc', type: 'cli-gemini' }, { id: 'cmd', type: 'command', options: { command: 'x' } }];
    const only = (id, list = provs, extra = {}) => new ModelHub({ get: k => (k === 'providers' ? list : k === 'models' ? { chat: { adapter: id } } : extra[k]) }, ROOT).textOnly('chat');
    check('只出文字的连接：各家 API、Ollama、不加载工具的 Claude Code', ['api', 'ds', 'oa', 'gm', 'ol', 'cc', 'cc4'].every(id => only(id) === true), ['api', 'ds', 'oa', 'gm', 'ol', 'cc', 'cc4'].map(id => only(id)));
    check('不算只出文字：Codex、反重力、Gemini CLI、自定义命令、自己改过参数或把命令换成别的程序的 Claude Code、没设模型、连接不在了', ['cx', 'agy', 'gc', 'cmd', 'cc2', 'cc3', '', 'gone'].every(id => only(id) === false), ['cx', 'agy', 'gc', 'cmd', 'cc2', 'cc3', '', 'gone'].map(id => only(id)));
    check('Claude API 额度用完会换成 Claude Code：那个连接改过参数（会加载工具）的话也不算', (() => { const fake = path.join(ROOT, process.platform === 'win32' ? 'claude.exe' : 'claude'); fs.writeFileSync(fake, '', { mode: 0o755 }); const node = o => ({ ...o, options: { ...o.options, command: fake } });   // 命令指到一个一定在的文件，测试机上不一定装了 claude
      return only('api', [provs[0], node(provs[6])]) === false && only('api', [provs[0], node(provs[6])], { quotaFallback: false }) === true && only('api', [provs[0], node(provs[5])]) === true; })());
  }
  { // 0.1.5：判断模型没设时用待机模型，待机也没设才用语言模型；一键套用预设（用户 2026-11-11）
    const { ModelHub } = require('../src/core/models');
    const hub = models => new ModelHub({ get: k => (k === 'providers' ? [{ id: 'a', type: 'claude-api' }] : k === 'models' ? models : undefined) }, ROOT);
    check('判断模型没设时用待机模型', hub({ chat: { adapter: 'a' }, idle: { adapter: 'a' } }).judgeRole() === 'idle');
    check('待机也没设才用语言模型', hub({ chat: { adapter: 'a' } }).judgeRole() === 'chat' && hub({ judge: { adapter: 'a' }, idle: { adapter: 'a' } }).judgeRole() === 'judge');
    check('什么都没设时不能判断', !hub({}).canJudge());
    { // strong：插件复核、导出检查选了主力模型时用语言模型判断
      const h1 = hub({ chat: { adapter: 'a', model: 'big' }, idle: { adapter: 'a', model: 'small' } }); const used = [];
      h1.adapter = role => { used.push(role); return { a: { judge: async () => ({ ok: 1 }) }, c: h1.cfg(role), options: {}, provider: { name: 'x' } }; };
      h1.track = () => ({ onUsage() {}, done() {} });
      await h1.judge('s', { ok: { type: 'noul', instructions: '?' } }); await h1.judge('s', { ok: { type: 'noul', instructions: '?' } }, { strong: true });
      check('平时用待机模型判断，选了主力模型就用语言模型', used.join() === 'idle,chat');
    }
    const { plans } = require('../src/core/presets');
    const P = [{ id: 'c', type: 'claude-api', kinds: ['llm'], models: ['claude-sonnet-5-5', 'claude-haiku-5-5', 'claude-opus-5-5'] },
      { id: 'x', type: 'codex-cli', kinds: ['llm', 'image'], models: ['gpt-6.1-terra', 'gpt-6-luna'], imageModels: [] }];
    const by = k => plans(P).find(p => p.key === k).models;
    check('均衡：聊天 Opus，待机和判断用便宜的（同档次先用订阅的 Codex luna）', by('balanced').chat.model === 'claude-opus-5-5' && by('balanced').idle.model === 'gpt-6-luna' && by('balanced').judge.model === 'gpt-6-luna');
    const only = plans([P[0]]).find(p => p.key === 'balanced').models;
    check('只有 Claude API 时：聊天 Opus，待机和判断 Haiku', only.chat.model === 'claude-opus-5-5' && only.idle.model === 'claude-haiku-5-5' && only.judge.model === 'claude-haiku-5-5');
    check('绘图选能画的连接', by('best').image.adapter === 'x');
    check('有 JEV 时判断用 JEV', plans([...P, { id: 'j', type: 'jev', kinds: ['judge'], models: ['typesafe/jev'] }]).every(p => p.models.judge.adapter === 'j'));
    check('key 没配好的 JEV 不选', plans([...P, { id: 'j', type: 'jev', kinds: ['judge'], models: ['typesafe/jev'], available: false }]).every(p => p.models.judge.adapter !== 'j'));
    const Q = [{ id: 'q', type: 'openai-api', kinds: ['llm', 'image'], models: ['qwen-plus'], imageModels: [] }];
    check('没有画图模型的 OpenAI 兼容连接不当绘图模型', !plans(Q)[0].models.image && plans([...Q, { id: 'g', type: 'gemini-api', kinds: ['llm', 'image'], models: ['gemini-3.8-flash'], imageModels: ['gemini-3.1-flash-image'] }])[0].models.image.adapter === 'g');
    const X = [{ id: 'x', type: 'codex-cli', kinds: ['llm', 'image'], models: ['gpt-6.1-terra', 'gpt-6-luna', 'gpt-6.2-sol', 'gpt-6.2-astra', 'gpt-6.1-sol'], imageModels: [] }];
    const xb = k => plans(X).find(p => p.key === k).models;
    check('Codex 按档次选，不选 astra', xb('balanced').chat.model === 'gpt-6.2-sol' && xb('balanced').idle.model === 'gpt-6-luna' && xb('save').chat.model === 'gpt-6.1-terra' && !plans(X).some(p => Object.values(p.models).some(m => /astra/.test(m.model))));
    const O = { id: 'o', type: 'ollama', kinds: ['llm'], models: ['qwen3:8b', 'llama3.2'] };
    check('有别的连接时不选本机 Ollama，只有它时才用', plans([...P, O]).every(p => p.models.chat.adapter !== 'o' && p.models.idle.adapter !== 'o') && plans([O])[0].models.chat.adapter === 'o');
    check('没有能聊天的连接时不出方案', !plans([{ id: 'j', type: 'jev', kinds: ['judge'], models: [] }]).some(p => p.models.chat));
  }
  {
    // 工作室：Command Code 命令行的输出（2026-11-11 在用户 Windows 上实测的格式）
    const H = require('../plugins/studio/harness');
    const out = ['{"type":"run_start"}', '{"type":"text_delta","text":"O"}', '{"type":"result","subtype":"success","sessionId":"x","stopReason":"end_turn","usage":{"inputTokens":14615,"outputTokens":2,"cacheReadTokens":4096,"cacheWriteTokens":0},"durationMs":4126,"finalText":"OK"}'].join('\n');
    const r = H.parseOutput('cmdcode', out);
    check('工作室：读得懂 Command Code 的输出和用量', r.text === 'OK' && r.usage.input === 18711 && r.usage.output === 2 && !r.error && !r.usage.estimated);
    const a = H.buildArgs(H.HARNESSES.cmdcode.args.edit, '写个文件', 'deepseek/deepseek-v4.1-flash', '');
    check('工作室：Command Code 改文件档用 accept-edits，没填努力度就不带 --effort', a[0] === '-p' && a[1] === '写个文件' && a.includes('accept-edits') && !a.includes('--effort') && a.includes('deepseek/deepseek-v4.1-flash'));
  }
  {
    // Carbon 审查工作室后的修复（2026-11-11）
    const H = require('../plugins/studio/harness'), { firstJson } = require('../plugins/studio/index');
    check('工作室：--model={model} 没填时不误删前一个开关', JSON.stringify(H.buildArgs('-p {prompt} --json --model={model}', 'P', '', '')) === '["-p","P","--json"]');
    const cx = ['{"type":"x","info":{"total_token_usage":{"input_tokens":100,"output_tokens":10}}}', '{"type":"x","info":{"total_token_usage":{"input_tokens":250,"output_tokens":30}}}', '{"type":"item.completed","item":{"type":"agent_message","text":"好"}}'].join('\n');
    const cr = H.parseOutput('codex', cx);
    check('工作室：Codex 的累计用量取最后一次，不重复加', cr.usage.input === 250 && cr.usage.output === 30 && cr.text === '好');
    check('工作室：JSON 前面有说明文字、说明里还有花括号也能解析', (firstJson('我先说明一下 {这个} 情况：\n{"tasks":[{"id":"t1","title":"a}b"}],"notes":"x"}') || {}).notes === 'x');
    check('工作室：优先读 ```json 代码块', (firstJson('参考 {"a":1}\n```json\n{"done":true}\n```\n后面 {"b":2}') || {}).done === true);
    check('工作室：解析不了就是 null', firstJson('没有 JSON {也不是') === null);
    const st = ['{"type":"system","subtype":"init"}', '{"type":"assistant","message":{"content":[{"type":"text","text":"在做"}]}}', '{"type":"result","subtype":"success","is_error":false,"result":"做完了","total_cost_usd":0.5,"usage":{"input_tokens":10,"output_tokens":5},"permission_denials":[]}'].join('\n');
    const sr = H.parseOutput('claude', st);
    check('工作室：读得懂 Claude Code 的 stream-json（边做边输出，不会被当成卡住）', sr.text === '做完了' && sr.costUsd === 0.5 && sr.usage.output === 5 && /stream-json --verbose/.test(H.HARNESSES.claude.args.edit));
    check('工作室：Command Code 的努力度只给它认的几档', JSON.stringify(H.HARNESSES.cmdcode.efforts) === '["off","low","high","max"]' && H.HARNESSES.cmdcode.effortMap.xhigh === 'max');
  }
  // Claude API 额度用完 → 换 Claude Code 订阅接着用（用户 2026-11-26）
  async function tQuota() {
    const adapters = require('../src/core/adapters');
    const { ModelHub } = require('../src/core/models');
    const api = adapters.get('claude-api'), cli = adapters.get('cli-claude');
    const oa = api.chat, oc = cli.chat, ov = cli.available;
    let apiCalls = 0, cliCalls = 0, broke = true;
    api.chat = async () => { apiCalls++; if (broke) throw Object.assign(new Error('Claude API 额度用完了（400）：Your credit balance is too low'), { code: 'quota' }); return 'api'; };
    cli.chat = async ({ model }) => { cliCalls++; return 'cli:' + model; };
    cli.available = () => true;
    const store = { models: { chat: { adapter: 'a1', model: 'claude-opus-5-5' } }, providers: [{ id: 'a1', type: 'claude-api', name: 'Claude API', options: {} }, { id: 'c1', type: 'cli-claude', name: 'Claude Code', options: {} }] };
    const hub = new ModelHub({ get: k => store[k] }, ROOT);
    const seen = []; hub.on('fallback', f => seen.push(f)); const used = []; hub.on('usage', u => used.push(u.provider));
    try {
      const r1 = await hub.llm('chat', { system: 's', messages: [{ role: 'user', content: 'x' }] });
      const r2 = await hub.llm('chat', { system: 's', messages: [{ role: 'user', content: 'x' }] });
      check('额度：API 额度用完换成 Claude Code，同一个模型', r1 === 'cli:claude-opus-5-5' && seen.length === 1 && seen[0].to === 'Claude Code');
      check('额度：之后一小时直接走 Claude Code，不再先试 API', r2 === 'cli:claude-opus-5-5' && apiCalls === 1 && cliCalls === 2 && used.join() === 'a1,c1,c1');
      hub.quotaOut.a1 = Date.now() - 61 * 60 * 1000; broke = false;
      const r3 = await hub.llm('chat', { system: 's', messages: [{ role: 'user', content: 'x' }] });
      check('额度：过了一小时再试 API，能用就换回来', r3 === 'api' && !hub.quotaOut.a1);
      store.quotaFallback = false; broke = true; hub.quotaOut = {};
      let err = ''; try { await hub.llm('chat', { system: 's', messages: [{ role: 'user', content: 'x' }] }); } catch (e) { err = e.code; }
      check('额度：关掉 quotaFallback 就照常报错', err === 'quota');
    } finally { api.chat = oa; cli.chat = oc; cli.available = ov; }
  }
  await tQuota(); await t8(); await t3(); await tWho(); await t13(); await t15(); await tEffort();
  if (process.platform !== 'win32') await t4(); else console.log('跳过 #4（Windows 上假 codex 要另写）');
  fs.rmSync(ROOT, { recursive: true, force: true });
  console.log(failed ? `有 ${failed} 项失败` : '全部通过'); process.exit(failed ? 1 : 0);
})().catch(e => { console.error('出错', e); process.exit(1); });
