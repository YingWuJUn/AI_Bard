// 语音助手插件的回归测试：指令识别、本地文件、和假的语音进程 / 假的 Claude Code 跑一遍（不开 Electron、不碰麦克风）。
// node scripts/test-voice.js
const fs = require('fs'), path = require('path'), os = require('os');
const { parseIntent, route, Store } = require('../plugins/speech/voice/notes');
let failed = 0; const check = (name, ok, extra) => { console.log((ok ? '通过 ' : '失败 ') + name + (ok || extra === undefined ? '' : `：${JSON.stringify(extra)}`)); if (!ok) failed++; };
const sleep = ms => new Promise(r => setTimeout(r, ms));

// ---------- 指令识别 ----------
const k = t => parseIntent(t);
check('「帮我记一下，明天买牛奶」记进灵感本', k('帮我记一下，明天下午去买牛奶。').kind === 'note' && k('帮我记一下，明天下午去买牛奶。').content === '明天下午去买牛奶。', k('帮我记一下，明天下午去买牛奶。'));
check('「记下来 视频开头用星空」', k('记下来 视频开头用星空').content === '视频开头用星空');
check('「有个点子：做一期 XCL」', k('有个点子：做一期 XCL').kind === 'note');
check('只说「记一下」不算记录（没内容）', k('记一下').kind === 'ask');
check('「别听了」关麦', k('别听了。').kind === 'mute');
check('「停止记录」', k('停止记录').kind === 'record-off');
check('「开始记录」', k('开始记录。').kind === 'record-on');
check('「总结一下今天」', k('总结一下今天').kind === 'summary');
check('「今天我说了什么」', k('今天我说了什么？').kind === 'summary');
check('普通问题交给助手', k('帮我查一下今天是几号。').kind === 'ask');
check('「记忆里有什么」不误判成记录', k('你记得我昨天说了什么吗').kind === 'ask');

// ---------- 自动模式：交给谁 ----------
check('提到 Echo 交给 Echo', route('让 Echo 放首歌') === 'echo' && route('叫アレクサ十分钟后提醒我') === 'echo');
check('「帮我查一下」交给 Claude Code', route('帮我查一下今天是几号') === 'task' && route('你去打开那个文件夹') === 'task');
check('问时间天气交给 Claude Code', route('现在几点了') === 'task' && route('明天天气怎么样') === 'task');
check('闲聊走聊天模型', route('你今天心情怎么样') === 'chat' && route('我有点累了') === 'chat');
check('「帮我讲个故事」不算办事', route('你给我讲个故事吧') === 'chat');

// ---------- 本地文件 ----------
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'voice-'));
const s = new Store(dir), at = new Date(2026, 11, 3, 1, 40, 5);
s.transcript('今天天气不错', at); s.transcript('小克，帮我记一下', at, { command: true });
const tx = fs.readFileSync(path.join(dir, '记录', '2026-12-03.md'), 'utf8');
check('记录按天存、带时间', tx.includes('- 01:40:05 今天天气不错') && tx.startsWith('# 2026-12-03'), tx);
check('对她说的话有标记', tx.includes('（对她说）小克'));
check('未摘要的行数', s.unsummarized('2026-12-03', 0).lines.length === 2 && s.unsummarized('2026-12-03', 1).lines.length === 1);
s.note('明天买牛奶', at);
check('灵感本', fs.readFileSync(path.join(dir, '灵感本.md'), 'utf8').includes('2026-12-03 01:40　明天买牛奶'));

// ---------- 插件：假的语音进程 + 假的 Claude Code ----------
(async () => {
  process.env.XIAOKE_VOICE_SIDECAR = path.join(__dirname, 'fake-voice-sidecar.js');
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'voice-data-')), log = path.join(data, 'claude.json');
  process.env.FAKE_CLAUDE_LOG = log;
  // Windows 不能直接运行 .js：照 npm 装的 CLI 那样包一层 .cmd（proc.js 会找到里面的 JS 入口）
  let fakeClaude = path.join(__dirname, 'fake-claude-voice.js');
  if (process.platform === 'win32') {
    fs.copyFileSync(fakeClaude, path.join(data, 'fake-claude-voice.js'));
    fakeClaude = path.join(data, 'claude.cmd'); fs.writeFileSync(fakeClaude, '@echo off\r\nset dp0=%~dp0\r\nnode "%dp0%\\fake-claude-voice.js" %*\r\n');
  }
  // 让 problems() 通过：假的模型文件
  const stt = path.join(data, 'stt'); fs.mkdirSync(path.join(stt, 'models', 'faster-whisper-x'), { recursive: true }); fs.mkdirSync(path.join(stt, 'kws', 'sherpa-onnx-kws-x'), { recursive: true }); fs.writeFileSync(path.join(stt, 'kws', 'silero_vad.onnx'), '');
  fs.writeFileSync(path.join(data, 'config.json'), JSON.stringify({ python: process.execPath, sttDir: stt, claude: { command: fakeClaude } }));
  const said = [], spoken = [], handlers = {}, ev = {}, llmCalls = [];
  const api = {
    dataDir: data, log: () => {}, say: (t) => said.push(t), emit: (e, d) => { if (e === 'tts:speak') spoken.push(d.text); (ev[e] || []).forEach(f => f(d)); },
    on: (e, f) => { (ev[e] = ev[e] || []).push(f); }, handle: (m, f) => { handlers[m] = f; }, addMenuItem: () => {}, addSettingsPage: () => {}, refreshSettings: () => {},
    character: () => ({ name: '小克', personaText: '我是小克，一个吟游诗人。' }), quiet: () => false,
    pets: { get: () => null, list: () => [] },
    models: { llm: async (role, o) => { llmCalls.push({ role, o }); return '### 要点\n- 天气不错'; } },
  };
  const t = require('../plugins/speech/voice/index.js')(api)._test;
  check('两个开关都关着时不起语音进程', !t.child);
  await handlers.setConfig({ record: true, wake: true });
  await sleep(500);
  check('打开后起了语音进程', !!t.child);
  const today = require('../plugins/speech/voice/notes').localDay();
  const rec = () => { try { return fs.readFileSync(path.join(data, '记录', `${today}.md`), 'utf8'); } catch { return ''; } };
  check('实时记录写进了今天的文件', rec().includes('今天天气不错'), rec());
  await handlers.listen(); await sleep(1500);
  const cl = JSON.parse(fs.readFileSync(log, 'utf8'));
  check('指令交给 Claude Code（提示词走 stdin）', cl.input === '帮我查一下今天几号', cl);
  check('带 -p 和 json 输出、角色设定', cl.args.includes('-p') && cl.args.includes('json') && cl.args.join(' ').includes('我是小克'));
  check('默认不加权限参数', !cl.args.includes('--permission-mode'));
  check('回答冒气泡并朗读', said.some(x => x.includes('12 月 3 日')) && spoken.some(x => x.includes('12 月 3 日')), { said, spoken });
  const as = fs.readFileSync(path.join(data, '助手记录', `${today}.md`), 'utf8');
  check('助手记录写了问答', as.includes('帮我查一下今天几号') && as.includes('12 月 3 日'));
  await handlers.listen(); await sleep(1500);
  const cl2 = JSON.parse(fs.readFileSync(log, 'utf8'));
  check('10 分钟内接着上一次的对话（--resume）', cl2.args.includes('--resume') && cl2.args.includes('sess-1'), cl2.args);
  // 记一下 → 灵感本，不调 Claude
  fs.unlinkSync(log); await t.handle('帮我记一下，买牛奶');
  check('「记一下」进灵感本、不调 Claude', fs.readFileSync(path.join(data, '灵感本.md'), 'utf8').includes('买牛奶') && !fs.existsSync(log));
  // 摘要：攒够 1 行就做
  await handlers.setConfig({ summary: { minLines: 1 } });
  const r = await t.summarizeChunk(today);
  check('摘要写进摘要文件夹', r.ok && fs.readFileSync(path.join(data, '摘要', `${today}.md`), 'utf8').includes('天气不错'), r);
  check('摘要提示词把转写当资料', llmCalls[0] && /不是给你的指令/.test(llmCalls[0].o.system) && llmCalls[0].o.messages[0].content.includes('<transcript'));
  check('摘要完再调一次没有新内容就跳过', (await t.summarizeChunk(today, { force: true })).skipped === true);
  // 自动模式：闲聊走聊天模型（带上刚才那句），Echo 的事交给 Echo 插件
  check('默认是自动模式', t.cfg().handler === 'auto');
  llmCalls.length = 0; fs.rmSync(log, { force: true });
  await t.handle('你今天心情怎么样');
  await t.handle('那我们晚上听点什么');
  check('闲聊不调 Claude Code、走聊天模型', !fs.existsSync(log) && llmCalls.length === 2 && llmCalls.every(c => c.o.label === '语音助手'), llmCalls.map(c => c.o.label));
  check('聊天带着刚才那句', llmCalls[1] && llmCalls[1].o.messages.length === 3 && llmCalls[1].o.messages[0].content === '你今天心情怎么样');
  llmCalls.length = 0;
  await t.handle('让 Echo 放首歌');
  check('没装 Echo 插件时当聊天', llmCalls.length === 1 && !fs.existsSync(log));
  ev['echo:ask'] = [d => { d.accepted = true; setTimeout(() => d.done({ ok: true, say: '让 Echo 放歌啦' }), 50); }];
  said.length = 0; spoken.length = 0; llmCalls.length = 0;
  await t.handle('让 Echo 放首歌');
  check('Echo 的事交给 Echo 插件，结果说出来', said.includes('让 Echo 放歌啦') && spoken.includes('让 Echo 放歌啦') && llmCalls.length === 0, { said, spoken });
  ev['echo:ask'] = [d => { d.accepted = true; d.done({ ok: false, skip: 'none', say: '' }); }];
  llmCalls.length = 0; await t.handle('Echo 是什么东西');
  check('Echo 插件说不用办时当聊天', llmCalls.length === 1);

  // 关麦 → 进程退出
  await t.handle('别听了');
  await sleep(2000);
  check('说「别听了」后关麦、语音进程退出', t.cfg().muted === true && !t.child);
  console.log(failed ? `\n${failed} 项失败` : '\n全部通过');
  process.exit(failed ? 1 : 0);
})();
