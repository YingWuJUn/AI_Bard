// 边界情况的回归测试（纯 Node）：2026-12 代码审查找到的几处问题，各留一个能复现的用例。
// 命令行输出的汉字被切开、审视失败后每句都重跑、长提示词放不进命令行、用量统计查单价太慢、
// 日记里有坏行时归档少挪、忘掉时关键词不是数组、数据文件夹搬家失败留下半份。
// 后面标着「审查」的是合并前 GPT-6.2 Sol 审查找到的问题。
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
    let err = ''; try { await run(process.execPath, ['-e', '1', 'x'.repeat(1200000)]); } catch (e) { err = e.message; }
    check('命令行太长起不来：报错说人话', /太长/.test(err), err);
    // 审查：发给它的内容它没读完就退了，退出码是 0 也不算成功（以前当它答完了）
    err = ''; try { await run(process.execPath, ['-e', 'process.exit(0)'], { input: '很长的提示词。'.repeat(500000) }); } catch (e) { err = e.message; }
    check('审查·没读完输入就退出：算失败', /没读完/.test(err), err);
    const read = await run(process.execPath, ['-e', 'let n = 0; process.stdin.on("data", d => { n += d.length; }).on("end", () => console.log("读完了", n))'], { input: 'x'.repeat(300000) });
    check('审查·读完了的照常', /读完了 300000/.test(read.out), read.out);
    // 审查：Windows 命令行长度按真正的引号规则算（以前反斜杠一律算两倍，放得下的也被改走标准输入）
    const { winArgLen, fits } = require('../src/core/proc');
    check('审查·Windows 命令行长度：只有引号前面和末尾的反斜杠翻倍', winArgLen('') === 2 && winArgLen('hello\\world') === 11 && winArgLen('hello world') === 13 && winArgLen('hello"world') === 14 && winArgLen('hello\\"world') === 16 && winArgLen('hello world\\') === 15 && winArgLen('a ' + '\\'.repeat(17000) + 'b') === 17005);
    if (process.platform !== 'win32') check('审查·Mac / Linux：环境变量也算进总量', fits('x', ['a']) === true && fits('x', ['a'], { BIG: 'x'.repeat(300000) }) === false && fits('x', ['a'.repeat(100000), 'b'.repeat(100000), 'c'.repeat(100000)]) === false);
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
    // 审查：等待从失败那一刻算；时间不像样的记录不能把自动审视一直挡住
    const { lastFailAt } = require('../src/core/reflect');
    memory.data.reviews = [{ t: now - 2 * H, failedAt: now - 60e3, error: '跑了两小时才失败' }];
    check('审查·审视跑了很久才失败：从失败那一刻算，不马上重跑', r.maybeRun() === false && runs === 2 && lastFailAt(memory.data.reviews, now) === now - 60e3);
    memory.data.reviews = [{ t: now + 365 * 24 * H, error: '系统时间被调到过明年' }];
    check('审查·失败时间比现在还晚：不挡住自动审视', lastFailAt(memory.data.reviews, now) === 0 && r.maybeRun() === true && runs === 3);
    memory.data.reviews = [{ t: 'Infinity', error: '同步来的坏记录' }];
    check('审查·失败时间不是数字：不挡住自动审视', lastFailAt(memory.data.reviews, now) === 0 && r.maybeRun() === true && runs === 4);
  }

  { // 长提示词：放不进命令行时改从标准输入传，系统提示写进临时文件，跑完删掉
    const fake = path.join(ROOT, 'fake-cc.js');
    fs.writeFileSync(fake, `const fs = require('fs'), a = process.argv.slice(2);
const stdin = fs.readFileSync(0, 'utf8'), i = a.indexOf('--system-prompt-file'), file = i >= 0 ? a[i + 1] : '';
const sysFromFile = file ? fs.readFileSync(file, 'utf8') : '';
const mode = f => (f ? fs.statSync(f).mode & 0o777 : 0);
process.stdout.write(JSON.stringify({ type: 'result', is_error: false, result: JSON.stringify({ argv: a.map(x => x.length > 200 ? 'LONG:' + x.length : x), stdin: stdin.length, file, sysFromFile: sysFromFile.length, sysInArgs: a.includes('--system-prompt'), fileMode: mode(file), dirMode: mode(file && require('path').dirname(file)) }), session_id: 's', usage: { input_tokens: 1, output_tokens: 1 } }));`);
    const cc = require('../src/core/adapters').get('cli-claude');
    const opt = { command: process.execPath, args: `"${fake}" -p {prompt} --model {model}` };
    const ask = (system, content) => cc.chat({ system, messages: [{ role: 'user', content }], model: 'opus', options: opt }).then(JSON.parse);
    const short = await ask('短的系统提示', '你好');
    check('短提示词：照旧放在参数里', short.stdin === 0 && short.argv.some(x => x.includes('你好')) && short.sysInArgs && !short.file, short);
    const big = '很长的文件内容。'.repeat(50000);   // 约 120 万字节：超过 Linux 单个参数的 128 KB，也超过 Mac 整条命令行的 1 MB
    const r1 = await ask('短的系统提示', big);
    check('长提示词：改从标准输入传，参数里没有它', r1.stdin > big.length && !r1.argv.some(x => x.startsWith('LONG:')) && r1.argv[0] === '-p' && r1.sysInArgs, r1);
    const r2 = await ask(big, '你好');
    check('长系统提示：写进临时文件交给 --system-prompt-file', r2.file && r2.sysFromFile >= big.length && !r2.sysInArgs && r2.stdin > 0, r2);
    check('临时文件跑完就删了，也不在命令行 AI 跑的那个空文件夹里', r2.file && !fs.existsSync(r2.file) && !r2.file.includes('xiaoke-pet-cli'));
    const custom = await cc.chat({ system: 's', messages: [{ role: 'user', content: big }], model: 'opus', options: { ...opt, args: `"${fake}" --model {model} {prompt}` } }).then(JSON.parse, e => ({ err: e.message }));
    check('参数里没有 -p 的自定义模板：不改走标准输入（它不会去读），报错说人话', /太长/.test(custom.err || ''), custom);
    // 审查：系统提示的临时文件——每次调用自己的文件夹（别的账号没法先占好位置换文件），跑完整个删掉
    const tmpDir = path.dirname(r2.file);
    check('审查·临时文件：每次调用自己建的文件夹，只有本人能进，跑完连文件夹删掉', path.basename(tmpDir).startsWith(`xiaoke-pet-sys-${process.pid}-`) && !fs.existsSync(tmpDir) && (process.platform === 'win32' || (r2.dirMode === 0o700 && r2.fileMode === 0o600)), r2);
    const cmdMod = require('../src/core/adapters/command'), w0 = fs.writeFileSync; let half = '';
    fs.writeFileSync = (f, ...a) => { if (!String(f).includes('xiaoke-pet-sys-')) return w0(f, ...a); half = path.dirname(String(f)); w0(f, '半份'); throw Object.assign(new Error('盘满了'), { code: 'ENOSPC' }); };
    let werr = ''; try { cmdMod.tempSystemFile('人设和记忆'); } catch (e) { werr = e.code; } finally { fs.writeFileSync = w0; }
    check('审查·临时文件写到一半出错：不留半份', werr === 'ENOSPC' && !!half && !fs.existsSync(half), { werr, half });
    // 审查：程序被强行结束时留下的，下次启动扫掉
    const tmpRoot = path.join(ROOT, 'tmp-sweep'); fs.mkdirSync(tmpRoot);
    const mk = (name, ageMs = 0) => { const d = path.join(tmpRoot, name); fs.mkdirSync(d); fs.writeFileSync(path.join(d, 'system.txt'), '人设'); if (ageMs) { const t = new Date(Date.now() - ageMs); fs.utimesSync(d, t, t); } return d; };
    const dead = mk('xiaoke-pet-sys-99999999-aaaaaa'), mine = mk(`xiaoke-pet-sys-${process.pid}-bbbbbb`), liveNew = mk(`xiaoke-pet-sys-${process.ppid}-cccccc`), liveOld = mk(`xiaoke-pet-sys-${process.ppid}-dddddd`, 2 * 3600e3), other = mk('别的文件夹');
    const plainFile = path.join(tmpRoot, 'xiaoke-pet-sys-99999999-file'); fs.writeFileSync(plainFile, '');
    const swept = cmdMod.sweepSystemTemp(tmpRoot);
    check('审查·启动时清扫：进程不在了的、放了一小时以上的删掉；这次的、别的进程刚建的、不相干的留着', swept === 2 && !fs.existsSync(dead) && !fs.existsSync(liveOld) && fs.existsSync(mine) && fs.existsSync(liveNew) && fs.existsSync(other) && fs.existsSync(plainFile), { swept, left: fs.readdirSync(tmpRoot) });
    // 审查：估计放得下、真启动时还是太长 → 自动改走标准输入再试（估计只是估计）
    const proc = require('../src/core/proc'), fits0 = proc.fits;
    proc.fits = () => true;
    const r3 = await ask('短的系统提示', big).then(x => x, e => ({ err: e.message })).finally(() => { proc.fits = fits0; });
    check('审查·估计错了、真启动时太长：自动改走标准输入再试一次', r3.stdin > big.length && r3.sysInArgs && !r3.argv.some(x => x.startsWith('LONG:')), r3);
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
    // 审查：长得离谱的模型名照样查价，但不记（64 个 256 KB 的名字会一直占着 16 MB）
    const n0 = P.cached(), huge = 'claude-opus-5-5-' + 'x'.repeat(256 * 1024);
    check('审查·单价：超长的模型名能查到价，不占着内存', JSON.stringify(P.priceOf(huge)) === '[4,20]' && P.cached() === n0 && P.priceOf('claude-opus-5-5-short-new-name') && P.cached() === n0 + 1, { n0, now: P.cached() });
    check('审查·单价：用户单价表里叫 __proto__ 的也只是普通的一项', JSON.stringify(P.priceOf('__proto__', JSON.parse('{"__proto__":[1,2]}'))) === '[1,2]' && P.priceOf('__proto__', {}) === null);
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
    // 审查：目标那边只动这次自己新建的东西
    const from2 = path.join(ROOT, 'data-from2'); fs.mkdirSync(path.join(from2, 'sub'), { recursive: true });
    fs.writeFileSync(path.join(from2, 'settings.json'), '{"新":1}'); fs.writeFileSync(path.join(from2, 'a.txt'), 'aaaa'); fs.writeFileSync(path.join(from2, 'sub', 'b.txt'), 'bbbb');
    const whole = () => fs.existsSync(path.join(from2, 'settings.json')) && fs.existsSync(path.join(from2, 'a.txt')) && fs.existsSync(path.join(from2, 'sub', 'b.txt'));
    const t2 = path.join(ROOT, 'target-has-file'); fs.mkdirSync(path.join(t2, 'sub'), { recursive: true }); fs.writeFileSync(path.join(t2, 'sub', 'b.txt'), '别人的');
    err = ''; try { D.move(from2, t2); } catch (e) { err = e.message; }
    check('审查·搬家：目标里已经有同名文件就停下，不覆盖；这次复制过去的删掉，旧数据还在', /已经有/.test(err) && fs.readFileSync(path.join(t2, 'sub', 'b.txt'), 'utf8') === '别人的' && fs.readdirSync(t2).length === 1 && whole(), { err, left: fs.readdirSync(t2) });
    if (process.platform !== 'win32') {
      const t3 = path.join(ROOT, 'target-link'); fs.mkdirSync(t3); fs.symlinkSync(path.join(ROOT, '不存在的文件'), path.join(t3, 'a.txt'));
      err = ''; try { D.move(from2, t3); } catch (e) { err = e.message; }
      check('审查·搬家：目标里同名的是个断掉的链接，也不删它', /已经有/.test(err) && fs.lstatSync(path.join(t3, 'a.txt')).isSymbolicLink() && fs.readdirSync(t3).length === 1 && whole(), { err, left: fs.readdirSync(t3) });
      const outside = path.join(ROOT, 'outside'); fs.mkdirSync(outside);
      const t4 = path.join(ROOT, 'target-dirlink'); fs.mkdirSync(t4); fs.symlinkSync(outside, path.join(t4, 'sub'));
      err = ''; try { D.move(from2, t4); } catch (e) { err = e.message; }
      check('审查·搬家：目标里的子文件夹是个链接，不往链接外面复制', /不是普通文件夹/.test(err) && !fs.readdirSync(outside).length && fs.readdirSync(t4).length === 1 && whole(), { err, outside: fs.readdirSync(outside), left: fs.readdirSync(t4) });
    }
    const t5 = path.join(ROOT, 'target-sync'), copy0 = fs.copyFileSync; let copies = 0;
    fs.copyFileSync = (...a) => { if (++copies === 1) fs.mkdirSync(path.join(t5, '同步程序建的')); return copy0(...a); };   // 搬到一半，别的程序在目标里建了个空文件夹
    fs.statSync = (p, ...a) => { const st = stat0(p, ...a); return String(p).startsWith(t5) && p.endsWith('b.txt') ? { ...st, size: 1 } : st; };
    try { D.move(from2, t5); } catch {} finally { fs.statSync = stat0; fs.copyFileSync = copy0; }
    check('审查·搬家失败：别的程序这时候在目标里建的空文件夹留着，只删自己建的', JSON.stringify(fs.readdirSync(t5)) === '["同步程序建的"]' && whole(), fs.readdirSync(t5));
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
      async judge(state, q) { if (judgeWait) await judgeWait; return q.match ? { match: { [judgeNone ? '都不合适' : other()]: 0.9 } } : {}; },
      async image() { drew++; } };
    let judgeNone = false, drew = 0;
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
    check('新表情名：挑好之后发 mood 事件换上', moods.length === 1 && moods[0].mood === other(), moods);
    // 审查：后补的表情要说清是给哪段话挑的（窗口里气泡已经换成别的话就不换）
    check('审查·后补的表情带着那段话的原文', moods[0].text === out.say.join('\n'), moods);
    // 审查：等判断模型的时候换了角色 → 不替新角色花钱画图
    st.apply({ 'autoGen.images': true }, { record: false }); judgeNone = true; reply = { mood: '啃西瓜', new_mood_desc: 'eating watermelon' };
    judgeWait = new Promise(r => { release = r; });
    await b.chat('吃西瓜吗'); chars.load('dafeiyu'); release(); await sleep(50);
    const drewAfterSwitch = drew;
    chars.load('xiaoke'); judgeWait = null; await b.chat('再来一块'); await sleep(50);
    check('审查·等判断时换了角色：不替新角色画图；没换角色的照常去画', drewAfterSwitch === 0 && drew === 1, { drewAfterSwitch, drew });
    judgeNone = false; reply = {};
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
    // 审查：用户自己设了这个环境变量的，以用户的为准
    process.env.FORCE_PROMPT_CACHING_5M = '0';
    const mine5 = await go('5m').finally(() => { delete process.env.FORCE_PROMPT_CACHING_5M; });
    check('审查·缓存时长：用户自己设了环境变量就不盖掉', mine5.m5 === '0', mine5);
    // 审查：让它只留 5 分钟、它又没报分项时，按 5 分钟记（以前全记成 1 小时，按 2 倍算）
    const bare = path.join(ROOT, 'fake-cc-bare.js');
    fs.writeFileSync(bare, `process.stdout.write(JSON.stringify({ type: 'result', is_error: false, result: 'ok', usage: { input_tokens: 2, cache_creation_input_tokens: 700, output_tokens: 9 } }));`);
    const used2 = [], go2 = cache => cc.chat({ system: 's', messages: [{ role: 'user', content: 'x' }], model: 'opus', options: { ...opt, args: `"${bare}" -p {prompt} --model {model}` }, onUsage: u => used2.push(u), ...(cache ? { cache } : {}) });
    await go2(); await go2('5m');
    check('审查·写缓存没有分项：默认按 1 小时记，要了 5 分钟的按 5 分钟记', used2[0].cacheWrite1h === 700 && used2[1].cacheWrite1h === 0, used2);
    // 审查：缓存用量里混进不是数字的值，不能把花费变成 NaN
    check('审查·算钱：write1h 是 NaN、比写入总量大、是负数都不出怪数', P.cachedInput(1000, { read: 100, write: 100, write1h: NaN }) === 800 + 10 + 200 && P.cachedInput(1000, { read: 100, write: 100, write1h: 500 }) === 800 + 10 + 200 && P.cachedInput(1000, { read: 100, write: 100, write1h: -5 }) === 800 + 10 + 125 && P.cachedInput(NaN, { read: NaN, write: Infinity }) === 0);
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
    // 审查：超长的那一行，后半截不能当成新消息（比如被当成「准备好了」）
    const got2 = [], over2 = [];
    const js2 = `process.stdout.write('x'.repeat(3000)); setTimeout(() => { process.stdout.write('{"ev":"ready"}\\n{"ev":"real"}\\n'); }, 80);`;
    const sc2 = startLineProcess(process.execPath, ['-e', js2], { maxLine: 1000, onMessage: m => got2.push(m), onOverflow: () => over2.push(1) });
    await new Promise(r => sc2.child.on('close', r));
    check('审查·子进程：超长行的后半截丢掉，下一行照常', JSON.stringify(got2) === '[{"ev":"real"}]' && over2.length === 1, { got2, over2 });
    // 审查：Mac / Linux 上结束它时，连它启动的进程一起结束
    if (process.platform !== 'win32') {
      const js3 = `const c = require('child_process').spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' }); console.log(JSON.stringify({ pid: c.pid })); setInterval(() => {}, 1000);`;
      let grand = 0; const sc3 = startLineProcess(process.execPath, ['-e', js3], { onMessage: m => { grand = m.pid; } });
      for (let i = 0; i < 40 && !grand; i++) await sleep(50);
      require('../src/core/proc').killTree(sc3.child);
      let alive = true; for (let i = 0; i < 40 && alive; i++) { await sleep(50); try { process.kill(grand, 0); } catch { alive = false; } }
      check('审查·子进程：结束时连它启动的进程一起结束', grand > 0 && !alive, { grand, alive });
    }
  }

  try { fs.rmSync(ROOT, { recursive: true, force: true }); } catch {}
  console.log(failed ? `\n${failed} 个失败` : '\n全部通过');
  process.exit(failed ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
