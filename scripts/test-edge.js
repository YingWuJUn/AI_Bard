// 边界情况的回归测试（纯 Node）：2026-12 代码审查找到的几处问题，各留一个能复现的用例。
// 命令行输出的汉字被切开、审视失败后每句都重跑、长提示词放不进命令行、用量统计查单价太慢、
// 日记里有坏行时归档少挪、忘掉时关键词不是数组、数据文件夹搬家失败留下半份。
// node scripts/test-edge.js
const fs = require('fs'), path = require('path'), os = require('os');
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

  try { fs.rmSync(ROOT, { recursive: true, force: true }); } catch {}
  console.log(failed ? `\n${failed} 个失败` : '\n全部通过');
  process.exit(failed ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
