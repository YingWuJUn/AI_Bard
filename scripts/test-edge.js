// 边界情况的回归测试（纯 Node）：2026-12 代码审查找到的几处问题，各留一个能复现的用例。
// 命令行输出的汉字被切开、审视失败后每句都重跑、长提示词放不进命令行、用量统计查单价太慢、
// 日记里有坏行时归档少挪、忘掉时关键词不是数组、数据文件夹搬家失败留下半份。
// node scripts/test-edge.js
const fs = require('fs'), path = require('path'), os = require('os');
const sleep = ms => new Promise(r => setTimeout(r, ms));
let failed = 0; const check = (name, ok, extra) => { console.log((ok ? '通过 ' : '失败 ') + name + (ok || extra === undefined ? '' : `：${JSON.stringify(extra)}`)); if (!ok) failed++; };
const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'xk-edge-'));
// Brain 会引用 Electron 的图片处理，这里用不到，换成空的
const Module = require('module'), load0 = Module._load;
Module._load = function (r, ...a) { if (/imagetools$/.test(r) || r === 'electron') return {}; return load0.call(this, r, ...a); };

(async () => {
  { // 命令行输出：一个汉字的三个字节分两次到，拼起来还是那个字（以前按块解码，变成 �）
    const { run } = require('../src/core/proc');
    const js = 'const b = Buffer.from("小克说话", "utf8"); process.stdout.write(b.subarray(0, 4)); setTimeout(() => process.stdout.write(b.subarray(4)), 80);';
    const { out } = await run(process.execPath, ['-e', js]);
    check('命令行输出：切在汉字中间也不乱码', out === '小克说话', out);
    let err = ''; try { await run(process.execPath, ['-e', '1', 'x'.repeat(300000)]); } catch (e) { err = e.message; }
    check('命令行太长起不来：报错说人话', /太长/.test(err), err);
  }

  { // 审视失败后不能每聊一句就整套重跑：连着失败 n 次等 2^(n-1) 小时，最多一天
    const { Reflector, retryWait } = require('../src/core/reflect');
    const H = 3600e3, now = Date.now();
    check('没失败过不用等', retryWait([]) === 0 && retryWait([{ t: now }]) === 0);
    check('失败一次等 1 小时，三次等 4 小时', retryWait([{ error: 'x' }]) === H && retryWait([{ error: 'x' }, { error: 'x' }, { error: 'x' }, {}]) === 4 * H);
    check('最多等一天', retryWait(Array(20).fill({ error: 'x' })) === 24 * H);
    const memory = { diaryTokens: 999999, data: { reviews: [], lastReview: 0 } };
    const r = new Reflector({ settings: { get: () => ({ autoReview: true, reviewAt: 1000 }) }, models: { isSet: () => true }, memory, brain: {} });
    let runs = 0; r.run = async () => { runs++; };
    memory.data.reviews = [{ t: now - 60e3, error: '额度用完了' }];
    const a = [1, 2, 3, 4, 5].map(() => r.maybeRun());
    check('刚失败过：接着聊 5 句一次也不重跑', runs === 0 && a.every(x => x === false), { runs, a });
    memory.data.reviews = [{ t: now - 2 * H, error: '额度用完了' }];
    check('等够了再自动试一次', r.maybeRun() === true && runs === 1);
    memory.data.reviews = [{ t: now - 2 * H, error: 'x' }, { t: now - 3 * H, error: 'x' }, { t: now - 4 * H, error: 'x' }];
    check('连着失败三次：两小时后还不试', r.maybeRun() === false && runs === 1);
    memory.data.reviews = [{ t: now - 60e3, brief: '成功了' }, { t: now - H, error: 'x' }];
    check('上次成功了：照常', r.maybeRun() === true && runs === 2);
  }

  { // 长提示词：放不进命令行时改从标准输入传，系统提示写进临时文件，跑完删掉
    const fake = path.join(ROOT, 'fake-cc.js');
    fs.writeFileSync(fake, `const fs = require('fs'), a = process.argv.slice(2);
const stdin = fs.readFileSync(0, 'utf8'), i = a.indexOf('--system-prompt-file'), file = i >= 0 ? a[i + 1] : '';
const sysFromFile = file ? fs.readFileSync(file, 'utf8') : '';
process.stdout.write(JSON.stringify({ type: 'result', is_error: false, result: JSON.stringify({ argv: a.map(x => x.length > 200 ? 'LONG:' + x.length : x), stdin: stdin.length, file, sysFromFile: sysFromFile.length, sysInArgs: a.includes('--system-prompt') }), session_id: 's', usage: { input_tokens: 1, output_tokens: 1 } }));`);
    const cc = require('../src/core/adapters').get('cli-claude');
    const opt = { command: process.execPath, args: `"${fake}" -p {prompt} --model {model}` };
    const ask = (system, content) => cc.chat({ system, messages: [{ role: 'user', content }], model: 'opus', options: opt }).then(JSON.parse);
    const short = await ask('短的系统提示', '你好');
    check('短提示词：照旧放在参数里', short.stdin === 0 && short.argv.some(x => x.includes('你好')) && short.sysInArgs && !short.file, short);
    const big = '很长的文件内容。'.repeat(30000);   // 约 72 万字节，超过 Linux 单个参数 128 KB 的上限
    const r1 = await ask('短的系统提示', big);
    check('长提示词：改从标准输入传，参数里没有它', r1.stdin > big.length && !r1.argv.some(x => x.startsWith('LONG:')) && r1.argv[0] === '-p' && r1.sysInArgs, r1);
    const r2 = await ask(big, '你好');
    check('长系统提示：写进临时文件交给 --system-prompt-file', r2.file && r2.sysFromFile >= big.length && !r2.sysInArgs && r2.stdin > 0, r2);
    check('临时文件跑完就删了，也不在命令行 AI 跑的那个空文件夹里', r2.file && !fs.existsSync(r2.file) && !r2.file.includes('xiaoke-pet-cli'));
    const custom = await cc.chat({ system: 's', messages: [{ role: 'user', content: big }], model: 'opus', options: { ...opt, args: `"${fake}" --model {model} {prompt}` } }).then(JSON.parse, e => ({ err: e.message }));
    check('参数里没有 -p 的自定义模板：不改走标准输入（它不会去读），报错说人话', /太长/.test(custom.err || ''), custom);
  }

  { // 单价：记住查找结果；用户改了单价、或者改的是同一个对象，都要马上生效
    const P = require('../src/core/prices');
    check('单价：完全一样和最长前缀', JSON.stringify(P.priceOf('claude-opus-5-5')) === '[4,20]' && JSON.stringify(P.priceOf('gemini-4-neon-high')) === '[3,15]');
    check('单价：用户填的优先，删掉后恢复内置价', JSON.stringify(P.priceOf('claude-opus-5-5', { 'claude-opus-5-5': [1, 2] })) === '[1,2]' && JSON.stringify(P.priceOf('claude-opus-5-5', {})) === '[4,20]');
    const extra = {}; const before = P.priceOf('my-model-x', extra); extra['my-model'] = [7, 8];
    check('单价：同一个对象里新加的单价也生效', before === null && JSON.stringify(P.priceOf('my-model-x', extra)) === '[7,8]');
    check('单价：constructor、toString 这种名字不会查到奇怪的东西', P.priceOf('constructor') === null && P.priceOf('toString') === null && P.costOf('__proto__', 10, 10) === null);
    check('单价：按调用时间选调价前后', JSON.stringify(P.priceOf('gemini-4-carbon', {}, Date.UTC(2026, 10, 1))) === '[2,10]' && JSON.stringify(P.priceOf('gemini-4-carbon', {}, Date.UTC(2026, 11, 5))) === '[4,20]');
    const models = ['claude-opus-5-5', 'gemini-4-neon-high', 'jev-latest', 'sonnet'];
    const t = Date.now(); for (let i = 0; i < 200000; i++) P.costOf(models[i % 4], 3000, 200, {}, t);
    check('单价：20 万次查价 1 秒内', Date.now() - t < 1000, Date.now() - t);
  }

  { // 日记里夹着坏行：审视读到几条好行，就挪走几条好行（坏行一起挪），不能少挪、下次重复审视
    const { Memory } = require('../src/core/memory');
    const m = new Memory(path.join(ROOT, 'mem')).load('A');
    const day = '2026-12-01', f = path.join(m.diaryDir, day + '.jsonl'), line = s => JSON.stringify({ t: 1, role: 'user', content: s });
    fs.writeFileSync(f, [line('第一句'), '{坏了的一行', line('第二句'), line('第三句'), line('审视时新写的')].join('\n') + '\n');
    m.archiveDiary([{ day, count: 3 }]);
    const left = m.readDiary(day).map(x => x.content), arch = fs.readFileSync(path.join(m.archiveDir, day + '.jsonl'), 'utf8').split('\n').filter(Boolean);
    check('坏行：读到的 3 句都归档了，只留审视时新写的', JSON.stringify(left) === '["审视时新写的"]' && arch.length === 4, { left, arch: arch.length });
  }

  { // 忘掉：模型给的关键词不是数组时不能出错
    const { Brain } = require('../src/core/brain');
    const calls = [];
    const self = { emit() {}, models: { isSet: () => false, llm: async (role, o) => { calls.push(o.system); return o.schema.required.includes('ids') ? { ids: 'x', keywords: '猫猫' } : { cleaned: '' }; } },
      memory: { gen: 1, data: { core: [], compressed: '用户喜欢猫猫' }, forget: () => ({}), save() {} } };
    let err = ''; try { await Brain.prototype.forget.call(self, '猫'); } catch (e) { err = e.message; }
    check('忘掉：关键词是字符串也不报错', !err && calls.length === 1, err);
  }

  { // 数据文件夹搬家：复制出错时把这次复制过去的半份删掉（不然以后选这个文件夹会被当成已经有数据）
    const D = require('../src/core/datadir');
    const from = path.join(ROOT, 'data-from'), to = path.join(ROOT, 'data-to', 'xiaoke-pet');
    fs.mkdirSync(path.join(from, 'sub'), { recursive: true });
    fs.writeFileSync(path.join(from, 'settings.json'), '{}'); fs.writeFileSync(path.join(from, 'a.txt'), 'aaaa'); fs.writeFileSync(path.join(from, 'sub', 'b.txt'), 'bbbb');
    const stat0 = fs.statSync;
    fs.statSync = (p, ...a) => { const s = stat0(p, ...a); return String(p).startsWith(to) && p.endsWith('b.txt') ? { ...s, size: 1 } : s; };   // 核对时 b.txt 大小不对
    let err = ''; try { D.move(from, to); } catch (e) { err = e.message; } finally { fs.statSync = stat0; }
    check('搬家失败：报错，旧数据一点没少', /大小不对/.test(err) && fs.existsSync(path.join(from, 'settings.json')) && fs.existsSync(path.join(from, 'sub', 'b.txt')), err);
    check('搬家失败：这次建的文件夹和复制过去的文件都删了', !fs.existsSync(path.join(ROOT, 'data-to')) && !D.isData(to));
    const empty = path.join(ROOT, 'empty-target'); fs.mkdirSync(empty); fs.writeFileSync(path.join(empty, '.keep'), '');
    fs.statSync = (p, ...a) => { const s = stat0(p, ...a); return String(p).startsWith(empty) && p.endsWith('b.txt') ? { ...s, size: 1 } : s; };
    try { D.move(from, empty); } catch {} finally { fs.statSync = stat0; }
    check('搬家失败：用户选的文件夹本来就有，留着，里面原有的东西也不动', fs.existsSync(path.join(empty, '.keep')) && fs.readdirSync(empty).length === 1, fs.readdirSync(empty));
    D.move(from, path.join(ROOT, 'data-ok'));
    check('搬家成功照旧', D.isData(path.join(ROOT, 'data-ok')) && fs.readFileSync(path.join(ROOT, 'data-ok', 'sub', 'b.txt'), 'utf8') === 'bbbb');
  }

  { // 省额度：系统提示里不放每次都变的时间（不然提示缓存一次也命中不了），时间写在最后一条消息末尾
    const { Brain } = require('../src/core/brain'), { Characters } = require('../src/core/character'), { Settings } = require('../src/core/settings'), { Memory } = require('../src/core/memory');
    const UD = path.join(ROOT, 'cache'); fs.mkdirSync(UD, { recursive: true });
    const st = new Settings(UD).load(); st.apply({ moderation: { politics: false, r18: false } }, { record: false });
    const chars = new Characters(path.join(__dirname, '..', 'characters'), path.join(UD, 'characters'), path.join(UD, 'learned')); chars.load('xiaoke');
    const mem = new Memory(path.join(UD, 'memory')).load('A');
    const calls = []; let reply = {}, judgeWait = null;
    const models = { isSet: () => true, canJudge: () => true,
      async llm(role, o) { calls.push(o); return { say: ['嗯'], mood: '', new_mood_desc: '', settings: [], remember: [], forget: '', pass: false, end: false, summary: '', topic: '', next: '', ...reply }; },
      async judge(state, q) { if (judgeWait) await judgeWait; return q.match ? { match: { [other()]: 0.9 } } : {}; } };
    const other = () => chars.moodNames().find(n => n !== chars.current.states.talk);
    const b = new Brain({ settings: st, models, characters: chars, memory: mem, dataDir: UD });
    await b.chat('你好'); await sleep(1100); await b.chat('在吗');
    const [c1, c2] = calls.slice(-2), last = c2.messages.at(-1).content;
    check('聊天：隔了一秒，系统提示一字不差（能命中缓存）', c1.system === c2.system);
    check('聊天：现在几点写在最后一条消息末尾，不记进对话记录', /系统附注：现在是 .*星期/.test(last) && last.startsWith('在吗') && !mem.recent().some(m => /系统附注/.test(m.content)));
    calls.length = 0;
    await b.roomTalk({ topic: '猫', participants: ['小克', '别人'], transcript: [{ name: '别人', text: '喵' }] }); await sleep(1100);
    await b.roomTalk({ topic: '猫', participants: ['小克', '别人'], transcript: [{ name: '别人', text: '喵' }, { name: '小克', text: '嗯', me: true }] });
    check('聊天室：系统提示不变，缓存只留 5 分钟（一分钟一句）', calls[0].system === calls[1].system && calls.every(c => c.cache === '5m') && /系统附注/.test(calls[1].messages.at(-1).content));
    calls.length = 0;
    await b.actAs({ task: '走一步', content: '局面', schema: { type: 'object', required: [] }, lite: true, cache: '5m' });
    await b.actAs({ task: '当 KP', content: '剧情', schema: { type: 'object', required: [] } });
    check('actAs：lite 不加时间（系统提示和消息都不变）、cache 传到模型；不是 lite 的时间在消息里', calls[0].cache === '5m' && calls[0].messages.at(-1).content === '局面' && /系统附注/.test(calls[1].messages.at(-1).content) && !/\d{4}\/\d{1,2}\/\d{1,2} \d/.test(calls[1].system) && !calls[1].cache);

    // 起了个新表情名：先回话，挑好表情再换（以前回话要等判断模型）
    let release; judgeWait = new Promise(r => { release = r; }); reply = { mood: '超级无敌开心' };
    const moods = []; b.on('mood', m => moods.push(m));
    const t0 = Date.now(), out = await b.chat('讲个笑话');
    check('新表情名：不等判断模型就回话，先用说话的表情', out.mood === chars.current.states.talk && Date.now() - t0 < 500 && !moods.length, out.mood);
    release(); await sleep(50);
    check('新表情名：挑好之后发 mood 事件换上', moods.length === 1 && moods[0] === other(), moods);
    judgeWait = null; reply = {};
  }

  { // Claude Code 的缓存时长：cache '5m' / 'off' 换成它认的环境变量；写缓存分开记 1 小时和 5 分钟的
    const fake = path.join(ROOT, 'fake-cc-env.js');
    fs.writeFileSync(fake, `process.stdout.write(JSON.stringify({ type: 'result', is_error: false, result: JSON.stringify({ m5: process.env.FORCE_PROMPT_CACHING_5M || '', off: process.env.DISABLE_PROMPT_CACHING || '' }), usage: { input_tokens: 2, cache_creation_input_tokens: 700, cache_read_input_tokens: 5000, output_tokens: 9, cache_creation: { ephemeral_1h_input_tokens: 0, ephemeral_5m_input_tokens: 700 } } }));`);
    const cc = require('../src/core/adapters').get('cli-claude');
    const opt = { command: process.execPath, args: `"${fake}" -p {prompt} --model {model}` };
    const used = [];
    const go = cache => cc.chat({ system: 's', messages: [{ role: 'user', content: 'x' }], model: 'opus', options: opt, onUsage: u => used.push(u), ...(cache ? { cache } : {}) }).then(JSON.parse);
    const [d, m5, off] = [await go(), await go('5m'), await go('off')];
    check('缓存时长：默认不加，5m 加 FORCE_PROMPT_CACHING_5M，off 加 DISABLE_PROMPT_CACHING', !d.m5 && !d.off && m5.m5 === '1' && !m5.off && off.off === '1', { d, m5, off });
    check('写缓存：记下其中 1 小时的有多少', used[0].cacheWrite === 700 && used[0].cacheWrite1h === 0, used[0]);
    const P = require('../src/core/prices');
    check('算钱：读 1/10，写 5 分钟 1.25 倍、1 小时 2 倍，旧记录全按 1 小时', P.cachedInput(10000, { read: 5000, write: 1000, write1h: 0 }) === 4000 + 500 + 1250 && P.cachedInput(10000, { read: 5000, write: 1000 }) === 4000 + 500 + 2000 && P.cachedInput(10000) === 10000);
  }

  { // 常驻小进程（语音助手、Echo、本机朗读共用）：一行一条 JSON
    const { startLineProcess } = require('../src/core/sidecar');
    const js = `const b = Buffer.from(JSON.stringify({ ev: 'say', text: '小克说话' }) + '\\n', 'utf8');
process.stdout.write(b.subarray(0, 20)); setTimeout(() => { process.stdout.write(b.subarray(20)); process.stdout.write('不是 JSON\\n42\\n{"ev":"boom"}\\n'); process.stderr.write('出错了'); }, 60);
process.stdin.on('data', d => { process.stdout.write(JSON.stringify({ ev: 'echo', got: JSON.parse(d) }) + '\\n' + 'x'.repeat(5000)); setTimeout(() => process.exit(3), 50); });`;
    const got = [], over = [];
    const sc = startLineProcess(process.execPath, ['-e', js], { maxLine: 1000, onMessage: m => { got.push(m); if (m.ev === 'boom') throw new Error('处理时出错'); }, onOverflow: () => over.push(1) });
    await sleep(300);
    check('子进程：切在汉字中间的一行照样解析，不是 JSON 的行和数字跳过', got.length === 2 && got[0].text === '小克说话' && got[1].ev === 'boom', got);
    check('子进程：处理消息时抛的错不会弄崩主进程', true);
    check('子进程：写进去一条，收到回话', sc.send({ hi: '你好' }) === true);
    const code = await new Promise(r => sc.child.on('close', r));
    check('子进程：回话收到了，一直不换行的输出触发 onOverflow，错误输出留着', got.some(m => m.ev === 'echo' && m.got.hi === '你好') && over.length === 1 && sc.errTail() === '出错了' && code === 3, { got, over, err: sc.errTail() });
    check('子进程：退了以后再写，返回 false、不抛错', sc.send({ x: 1 }) === false);
  }

  try { fs.rmSync(ROOT, { recursive: true, force: true }); } catch {}
  console.log(failed ? `\n${failed} 个失败` : '\n全部通过');
  process.exit(failed ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
