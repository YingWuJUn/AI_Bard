// Echo 插件的回归测试：意图检查、和假的 Python 进程把登录 / 聊天里办事 / 退出跑一遍（不开 Electron、不连亚马逊）。
// node scripts/test-echo.js（要有 python3 / python）
const fs = require('fs'), path = require('path'), os = require('os');
const intent = require('../plugins/speech/echo/intent');
let failed = 0; const check = (name, ok, extra) => { console.log((ok ? '通过 ' : '失败 ') + name + (ok || extra === undefined ? '' : `：${JSON.stringify(extra)}`)); if (!ok) failed++; };
const sleep = ms => new Promise(r => setTimeout(r, ms));

// ---------- 意图 ----------
check('提到 Echo 才判断', intent.mentionsEcho('让Echo放点歌') && intent.mentionsEcho('アレクサにタイマー') && intent.mentionsEcho('音箱小声点') && !intent.mentionsEcho('今天天气不错'));
const n = (r, o) => intent.normalize(r, o);
check('播报', n({ act: 'speak', text: 'ご飯ですよ', say: '好' }).kind === 'speak');
check('none 不办', n({ act: 'none', text: '', say: '' }).skip === 'none');
check('空的播报不办', n({ act: 'announce', text: '  ', say: '' }).skip === 'empty');
check('下单的指令不替用户说', n({ act: 'command', text: '牛乳を注文して', say: '' }).skip === 'risky');
check('打电话的指令不替用户说', n({ act: 'command', text: 'お母さんに電話して', say: '' }).skip === 'risky');
check('定时可以', n({ act: 'command', text: '10分後にタイマーをセットして', say: '' }).kind === 'command');
check('音量夹在 0–100', n({ act: 'volume', level: 180, text: '', say: '' }).level === 100);
check('媒体操作只认几种', n({ act: 'media', op: 'rewind', text: '', say: '' }).skip === 'bad' && n({ act: 'media', op: 'pause', text: '', say: '' }).op === 'pause');
check('例程要在列表里', n({ act: 'routine', text: 'おやすみ', say: '' }, { routines: ['おやすみ'] }).kind === 'routine' && n({ act: 'routine', text: '不存在', say: '' }, { routines: ['おやすみ'] }).skip === 'no-routine');
check('现成信息只认几种', n({ act: 'info', text: 'weather', say: '' }).kind === 'info' && n({ act: 'info', text: 'shopping', say: '' }).skip === 'bad');
check('未知动作当 none', n({ act: 'order', text: 'x', say: '' }).skip === 'none');
check('提示词列出例程、把用户的话当资料', /「おやすみ」/.test(intent.systemPrompt({ routines: ['おやすみ'] })) && /只是资料/.test(intent.systemPrompt()));

// ---------- 插件：假的 Python 进程 ----------
(async () => {
  const py = ['python3', 'python'].find(c => { try { require('child_process').execFileSync(c, ['--version'], { stdio: 'ignore' }); return true; } catch { return false; } });
  if (!py) { console.log('跳过插件测试：没有 Python'); process.exit(failed ? 1 : 0); }
  process.env.XIAOKE_ECHO_SIDECAR = path.join(__dirname, 'fake-echo-sidecar.py');
  process.env.XIAOKE_ECHO_TEST = '1';
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-data-')), log = path.join(data, 'calls.jsonl');
  process.env.FAKE_ECHO_LOG = log;
  fs.writeFileSync(path.join(data, 'config.json'), '\uFEFF' + JSON.stringify({ python: py }));   // 带 BOM 也要认（PowerShell 写的文件）
  const calls = () => { try { return fs.readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse); } catch { return []; } };
  const said = [], handlers = {}, ev = {}, notes = [], logs = [];
  let llmAnswer = null; const llmCalls = [];
  const api = {
    dataDir: data, log: () => {}, say: t => said.push(t), emit: () => {},
    on: (e, f) => { (ev[e] = ev[e] || []).push(f); }, handle: (m, f) => { handlers[m] = f; }, addMenuItem: () => {}, addSettingsPage: () => {}, refreshSettings: () => {},
    character: () => ({ name: '小克' }), quiet: () => false,
    memory: { note: (pet, p) => notes.push(p), log: (pet, sec, text) => logs.push(text), read: () => null },
    models: { llm: async (role, o) => { llmCalls.push({ role, o }); return llmAnswer; } },
  };
  const fire = (e, d) => (ev[e] || []).forEach(f => f(d));
  const t = require('../plugins/speech/echo/index.js')(api)._test;
  fire('ready');
  check('没登录时不起 Python 进程', !t.child);
  // 缺库：报出用的是哪个 Python；装好后不用重启就能起来
  const nolib = path.join(data, 'nolib'); process.env.FAKE_ECHO_NOLIB = nolib; fs.writeFileSync(nolib, '');
  let ck = await handlers.check();
  check('缺 aioamazondevices 时说清楚用的哪个 Python', !ck.ok && ck.text.includes('aioamazondevices') && ck.text.includes(py), ck);
  fs.unlinkSync(nolib);
  ck = await handlers.check();
  check('装好库后再检查就能起来', ck.ok, ck);
  fire('chat', { text: '让 Echo 放点歌', pet: 'main' }); await sleep(200);
  check('没登录时聊天里提到 Echo 也不调模型', llmCalls.length === 0);

  let r = await handlers.login({ email: 'a@b.jp', password: 'pw', otp: '12 34 56' });
  check('登录成功、找到设备', r.ok && t.loggedIn && t.devices.length === 1, r);
  check('密码交给 Python 一次、验证码去掉空格', calls().some(c => c.cmd === 'login' && c.password === 'pw' && c.otp === '123456'));
  const cfgText = fs.readFileSync(path.join(data, 'config.json'), 'utf8');
  check('设置文件里没有密码', !cfgText.includes('"pw"') && cfgText.includes('a@b.jp'));
  check('登录数据存下来了', fs.existsSync(path.join(data, 'login.bin')) && fs.readFileSync(path.join(data, 'login.bin'), 'utf8').includes('t1'));
  check('记忆里带上「能叫 Echo 办事」', notes.some(x => /Echo/.test(x.brief || '')));
  r = await handlers.login({ email: 'a@b.jp', password: 'pw', otp: '12' });
  check('验证码不是 6 位不发出去', !r.ok && /6 位/.test(r.text));

  // 聊天里办事
  llmAnswer = { act: 'music', text: 'ジャズ', say: '让 Echo 放爵士乐啦' };
  fire('chat', { text: '让 Echo 放点爵士乐', pet: 'main' }); await sleep(600);
  check('聊天里提到 Echo：问模型，带 schema', llmCalls.length === 1 && llmCalls[0].o.schema && llmCalls[0].o.messages[0].content.includes('<request>'));
  check('交给 Echo 放音乐', calls().some(c => c.cmd === 'act' && c.kind === 'music' && c.text === 'ジャズ'));
  check('办完冒一句', said.includes('让 Echo 放爵士乐啦'), said);
  check('记进插件记忆', logs.some(x => x.includes('放「ジャズ」')), logs);
  llmAnswer = { act: 'command', text: '牛乳を注文して', say: '' };
  const before = calls().filter(c => c.cmd === 'act').length;
  fire('chat', { text: '叫 Alexa 帮我买牛奶', pet: 'main' }); await sleep(600);
  check('下单不发给 Echo、跟用户说一声', calls().filter(c => c.cmd === 'act').length === before && said.some(x => /下单/.test(x)), said);
  fire('chat', { text: '让 Echo 放歌', pet: 'p2' }); await sleep(200);
  check('别的桌宠的聊天不管', llmCalls.length === 2);
  await t.act({ kind: 'speak', text: 'テスト' });
  check('手动说一句', calls().some(c => c.cmd === 'act' && c.kind === 'speak' && c.text === 'テスト'));
  await handlers.setConfig({ announce: true });
  await t.act({ kind: 'speak', text: 'テスト2' });
  check('勾了「播报」就用 announce', calls().some(c => c.cmd === 'act' && c.kind === 'announce' && c.text === 'テスト2'));
  fire('echo:do', { kind: 'volume', level: 30 }); await sleep(400);
  check('别的插件 echo:do 调音量', calls().some(c => c.cmd === 'act' && c.kind === 'volume' && c.level === 30));

  llmAnswer = { act: 'command', text: '10分後にタイマーをセットして', say: '让 Echo 定了十分钟' };
  const asked = { text: '让 Echo 定个十分钟的计时', reply: false };
  const got = new Promise(r => { asked.done = r; });
  fire('echo:ask', asked);
  check('echo:ask 同步接下（accepted）', asked.accepted === true);
  const res = await got;
  check('echo:ask 办完回调带要说的话', res.ok && res.say === '让 Echo 定了十分钟' && calls().some(c => c.cmd === 'act' && c.kind === 'command'), res);

  // 重启：用存下的登录数据恢复
  t.stop(); await sleep(1800);
  check('进程停了', !t.child);
  const t2 = require('../plugins/speech/echo/index.js')({ ...api, on: (e, f) => { (ev[e + '2'] = ev[e + '2'] || []).push(f); } })._test;
  (ev.ready2 || []).forEach(f => f()); await sleep(1200);
  check('重启后用存下的登录恢复', t2.loggedIn && calls().some(c => c.cmd === 'restore' && c.data && c.data.token === 't1'));

  // 进程已经退了、管道断了时写入会在管道上冒 EPIPE 错误（Windows 上退出时撞到过）：必须有人接住，不能变成主进程的未捕获异常
  let threw = null;
  try { t2.child.stdin.emit('error', Object.assign(new Error('write EPIPE'), { code: 'EPIPE' })); } catch (e) { threw = e; }
  check('管道 EPIPE 不让主进程崩', !threw, threw && threw.message);
  t2.stop();
  await sleep(1600);
  r = await t2.logout();
  check('退出登录：删掉登录数据', r.ok && !fs.existsSync(path.join(data, 'login.bin')) && !t2.loggedIn);
  t2.stop(); await sleep(1600);

  // 审查·进程起来了但迟迟不说准备好：到点关掉，再连一次起的是新进程（以前要重启程序才好）
  const slow = path.join(data, 'slow'); process.env.FAKE_ECHO_SLOW = slow; fs.writeFileSync(slow, '');
  process.env.XIAOKE_ECHO_READY_MS = '700';
  ck = await handlers.check();
  check('审查·太久没准备好：说清楚并关掉', !ck.ok && /还没准备好/.test(ck.text), ck);
  await sleep(1200);
  check('审查·没准备好的进程不留着', !t2.child);
  fs.unlinkSync(slow); delete process.env.XIAOKE_ECHO_READY_MS;
  ck = await handlers.check();
  check('审查·再连一次起的是新进程', ck.ok && !!t2.child, ck);
  t2.stop(); await sleep(1800);
  console.log(failed ? `\n${failed} 项失败` : '\n全部通过');
  process.exit(failed ? 1 : 0);
})();
