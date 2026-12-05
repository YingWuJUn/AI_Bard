// 朗读插件的回归测试：拆句、本机模型（假的语音进程）、只排 1 句、声音生成好之前不想后面的话。
// node scripts/test-tts.js（不开 Electron，不出声）
const fs = require('fs'), path = require('path'), os = require('os');
let failed = 0; const check = (name, ok, extra) => { console.log((ok ? '通过 ' : '失败 ') + name + (ok || extra === undefined ? '' : `：${JSON.stringify(extra)}`)); if (!ok) failed++; };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// ---------- 拆句 ----------
const { sentences } = require('../plugins/speech/tts/engine');
check('按句号问号叹号拆开', eq(sentences('今天写了三个小时代码。要不要先存个档？休息五分钟吧！'), ['今天写了三个小时代码。', '要不要先存个档？', '休息五分钟吧！']));
check('两三个字的并到旁边那句', eq(sentences('好呀。那我们现在就出发去看看。'), ['好呀。那我们现在就出发去看看。']) && eq(sentences('那我们现在就出发去看看。好呀。'), ['那我们现在就出发去看看。好呀。']));
check('一句太长在逗号处断开', sentences('一二三四五六七八九，'.repeat(12)).every(x => x.length <= 60 && /，$/.test(x)), sentences('一二三四五六七八九，'.repeat(12)));
check('没有标点的长话也断得开', sentences('啊'.repeat(150)).every(x => x.length <= 60) && sentences('啊'.repeat(150)).join('').length === 150);
{ const { clip } = require('../plugins/speech/tts/engine'), cut = sentences('啊'.repeat(59) + '🙂好');
  check('断句不会把 emoji 切成两半', cut.every(x => x.isWellFormed() && x.length <= 60) && cut.join('') === '啊'.repeat(59) + '🙂好' && clip('啊'.repeat(399) + '🙂啊', 400) === '啊'.repeat(399), cut); }
check('空的不出句子', eq(sentences(''), []) && eq(sentences('  \n '), []));

(async () => {
  // ---------- 本机模型：假的语音进程 ----------
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'tts-data-')), log = path.join(data, 'sidecar.json');
  const repo = path.join(data, 'CosyVoice'); fs.mkdirSync(path.join(repo, 'cosyvoice'), { recursive: true });
  const ref = path.join(data, 'ref.wav'); fs.writeFileSync(ref, 'x');
  process.env.XIAOKE_TTS_SIDECAR = path.join(__dirname, 'fake-tts-sidecar.js');
  process.env.FAKE_TTS_LOG = log; process.env.FAKE_TTS_DELAY = '80';
  process.env.XIAOKE_TTS_LOAD_MS = '1500';
  const Local = require('../plugins/speech/tts/local');
  check('没填 CosyVoice 文件夹会说', Local.problems({}).join().includes('还没填') && Local.problems({ repo: data }).join().includes('不是 CosyVoice') && !Local.problems({ repo }).length);
  fs.writeFileSync(path.join(data, 'config.json'), JSON.stringify({ enabled: true, engine: 'local', what: 'all', local: { repo, python: process.execPath, ref_audio: ref, instruct: '温柔一点', seed: 42 } }));

  const handlers = {}, ev = {}, sent = [], hush = [];
  let quiet = false;
  const api = {
    dataDir: data, log: () => {}, quiet: () => quiet, refreshSettings: () => {}, addSettingsPage: () => {},
    on: (e, f) => { (ev[e] = ev[e] || []).push(f); }, emit: (e, d) => (ev[e] || []).forEach(f => f(d)), handle: (m, f) => { handlers[m] = f; },
    setHush: on => { if (hush[hush.length - 1] !== on) hush.push(on); }, pets: { list: () => [] },
    // 假的放声音窗口：收到一句，过一会儿回报读完了（PLAY 毫秒）
    openWindow: () => { setTimeout(() => handlers.voices([]), 10); return win; },
  };
  const win = { isOpen: true, send: (ch, d) => { if (ch !== 'speak') return; sent.push({ text: d.text, at: Date.now(), audio: d.audio }); setTimeout(() => handlers.ended(d.seq), PLAY); } };
  let PLAY = 200;
  require('../plugins/speech/tts/index.js')(api);
  handlers.state();      // 设置页一开，放声音的窗口就开了
  await sleep(400);
  check('打开桌宠就把模型加载好了', Local.status().ready && handlers.state().local.ready, Local.status());
  const seen = () => { try { return JSON.parse(fs.readFileSync(log, 'utf8')); } catch { return { argv: [], seen: [] }; } };
  check('进程带着 CosyVoice 文件夹和预热用的参考音', seen().argv.includes('--repo') && seen().argv.includes(repo) && seen().argv.includes('--warm-ref') && seen().argv.includes(ref), seen().argv);

  // 一段三句：第一句好了就读，后面的边读边生成
  const t0 = Date.now();
  ev.said.forEach(f => f({ text: '今天写了三个小时代码。要不要先存个档？休息五分钟吧！', pet: 'main' }));
  await sleep(1200);
  check('三句分开读，顺序对', eq(sent.map(x => x.text), ['今天写了三个小时代码。', '要不要先存个档？', '休息五分钟吧！']), sent.map(x => x.text));
  check('第一句不等后两句（第一句开读时只合成了一句）', sent[0].at - t0 < 80 * 2 + 120, sent[0].at - t0);
  check('第二句在第一句读的时候就生成了', seen().seen[1].at < sent[0].at + PLAY, { gen: seen().seen[1].at - t0, read0: sent[0].at - t0 });
  check('交给窗口的是 wav', sent[0].audio.mime === 'audio/wav' && Buffer.from(sent[0].audio.data, 'base64').slice(0, 4).toString() === 'RIFF' && Buffer.from(sent[0].audio.data, 'base64').length === 44 + 2400 * 11);
  check('音色参数传给了模型', seen().seen[0].ref_audio === ref && seen().seen[0].instruct === '温柔一点' && seen().seen[0].seed === 42, seen().seen[0]);
  check('声音没生成好时让她先别想后面的话，都生成好了才放开', eq(hush, [true, false]), hush);

  // 只排 1 句：正在读的时候又来三句，只留最后一句
  sent.length = 0; hush.length = 0; PLAY = 400;
  const say = t => ev.said.forEach(f => f({ text: t, pet: 'main' }));
  say('第一句话在这里。'); await sleep(150);
  say('第二句话会被挤掉。'); say('第三句话也会被挤掉。'); say('第四句话留下来。');
  await sleep(1500);
  check('默认只排 1 句，新的挤掉旧的', eq(sent.map(x => x.text), ['第一句话在这里。', '第四句话留下来。']), sent.map(x => x.text));
  check('第一句生成好就放开；后面又排上了再拦住，排着的那句生成好才放开', eq(hush, [true, false, true, false]), hush);
  handlers.setConfig({ queue: 3, waitGen: false }); sent.length = 0; hush.length = 0; PLAY = 100;
  say('第一句话在这里。'); await sleep(20); say('第二句话排着。'); say('第三句话排着。'); say('第四句话排着。'); say('第五句话排着。');
  await sleep(1500);
  check('改成排 3 句', eq(sent.map(x => x.text), ['第一句话在这里。', '第三句话排着。', '第四句话排着。', '第五句话排着。']), sent.map(x => x.text));
  check('关掉「生成好之前不想后面的话」就不拦', !hush.includes(true), hush);

  // 合成出错：这句不读，后面的照常
  sent.length = 0;
  say('这句会出错。'); await sleep(300); say('这句没问题的。'); await sleep(600);
  check('一句出错不影响下一句，错误记下来', eq(sent.map(x => x.text), ['这句没问题的。']) , sent.map(x => x.text));
  // 免打扰：不读
  quiet = true; sent.length = 0; say('免打扰的时候不读。'); await sleep(300); quiet = false;
  check('免打扰时不读', !sent.length);
  // 别的插件点名要读（语音助手、主播）：朗读关着也读
  handlers.setConfig({ enabled: false }); sent.length = 0;
  ev['tts:speak'].forEach(f => f({ text: '语音助手的回答。', pet: 'main' })); await sleep(500);
  check('朗读关着时，语音助手点名要读的照读', eq(sent.map(x => x.text), ['语音助手的回答。']));

  // 等声音的时候进了免打扰：马上放开，晚到的声音不读
  handlers.setConfig({ enabled: true, waitGen: true, queue: 1 }); sent.length = 0; hush.length = 0;
  say('这句话生成到一半就进了免打扰。'); await sleep(20);
  quiet = true; ev.quiet.forEach(f => f({ on: true })); await sleep(10);
  check('等声音时进了免打扰，马上放开', eq(hush, [true, false]), hush);
  await sleep(300); quiet = false;
  check('晚到的声音不读', !sent.length, sent.map(x => x.text));
  say('之后的话照常读。'); await sleep(500);
  check('免打扰过后照常读', eq(sent.map(x => x.text), ['之后的话照常读。']), sent.map(x => x.text));

  // 模型进程本身：加载卡住、读失败后的空闲回收、乱写输出
  const lc = { repo, python: process.execPath };
  Local.stop(); await sleep(100);
  process.env.FAKE_TTS_HANG = '1';
  let t1 = Date.now(), err = await Local.synth(lc, '加载卡住了。').then(() => '', e => e.message);
  check('加载卡住：到点就停掉那个进程', /加载太久/.test(err) && !Local.status().running && Date.now() - t1 < 3000, { err, st: Local.status() });
  delete process.env.FAKE_TTS_HANG;
  check('停掉之后下一句会重新起一个', (await Local.synth(lc, '这次好了。').then(r => r.mime, e => e.message)) === 'audio/wav');
  Local.stop(); await sleep(100);
  const idle = { ...lc, idleMinutes: 0.005 };
  await Local.synth(idle, '先读成一句。'); await Local.synth(idle, '这句会出错。').catch(() => {});
  check('读失败了也照样数空闲时间', Local.status().running); await sleep(600);
  check('空闲到点把模型放掉', !Local.status().running, Local.status());
  process.env.FAKE_TTS_FLOOD = '1'; process.env.FAKE_TTS_HANG = '1';
  err = await Local.synth(lc, '乱写的进程。').then(() => '', e => e.message);
  check('进程一直写不换行的东西：停掉它，不无限攒着', /不换行/.test(err) && !Local.status().running, err);
  delete process.env.FAKE_TTS_FLOOD; delete process.env.FAKE_TTS_HANG;
  handlers.setConfig({ engine: 'local' }); await sleep(400);

  // ---------- 不只 CosyVoice：换一种本机模型 ----------
  {
    const idx = path.join(data, 'index-tts'); fs.mkdirSync(path.join(idx, 'indextts'), { recursive: true });
    check('每种模型各查各的文件夹', Local.problems({ kind: 'indextts' }).join().includes('还没填 IndexTTS 文件夹') && Local.problems({ kind: 'indextts', repo }).join().includes('不是 IndexTTS') && !Local.problems({ kind: 'indextts', repo: idx }).length
      && !Local.problems({ kind: 'voxcpm' }).length && !Local.problems({ kind: 'voxcpm', model: 'openbmb/VoxCPM2' }).length && Local.problems({ kind: 'voxcpm', model: path.join(data, 'nope') }).join().includes('找不到模型文件夹')
      && Local.problems({ kind: 'custom' }).join().includes('还没填脚本') && Local.kindOf({ kind: 'whatever' }) === 'cosyvoice');
    check('设置页拿得到有哪几种', eq(handlers.state().local.kinds.map(k => k.id), ['cosyvoice', 'indextts', 'voxcpm', 'custom']));
    let c = handlers.setConfig({ local: { kind: 'indextts' } }); await sleep(150);
    check('换一种模型：文件夹换成那一种的（没填过是空的），原来那种的记着，音色不动', c.local.kind === 'indextts' && c.local.repo === '' && c.local.python === '' && c.local.saved.cosyvoice.repo === repo && c.local.ref_audio === ref, c.local);
    check('新的那种还没填好：原来的进程先停掉', !Local.status().running, Local.status());
    c = handlers.setConfig({ local: { repo: idx, python: process.execPath } }); await sleep(400);
    check('进程带着 --kind indextts 和它的文件夹', Local.status().ready && seen().argv[seen().argv.indexOf('--kind') + 1] === 'indextts' && seen().argv.includes(idx), seen().argv);
    c = handlers.setConfig({ local: { kind: 'cosyvoice' } }); await sleep(400);
    check('换回来：原来填的文件夹还在', c.local.kind === 'cosyvoice' && c.local.repo === repo && c.local.saved.indextts.repo === idx && Local.status().ready && seen().argv[seen().argv.indexOf('--kind') + 1] === 'cosyvoice', seen().argv);
    c = handlers.setConfig({ local: { kind: 'nope', saved: { cosyvoice: { repo: 'x' } } } });
    check('不认识的种类不收，记着的那份也不让外面改', c.local.kind === 'cosyvoice' && c.local.saved.indextts.repo === idx && (c.local.saved.cosyvoice || {}).repo !== 'x', c.local);
    // 自己的脚本：直接跑那个脚本（不带 --kind），说的是同一套协议
    c = handlers.setConfig({ local: { kind: 'custom', script: path.join(__dirname, 'fake-tts-sidecar.js'), python: process.execPath } }); await sleep(400);
    check('自己的脚本：直接跑它，不带 --kind', Local.status().ready && !seen().argv.includes('--kind'), seen().argv);
    check('自己的脚本读得出来', (await Local.synth(c.local, '用自己的脚本读。').then(r => r.mime, e => e.message)) === 'audio/wav');
    handlers.setConfig({ local: { kind: 'cosyvoice' } }); await sleep(300);
  }

  // 换成别的方式：模型进程停掉
  handlers.setConfig({ engine: 'system' }); await sleep(100);
  check('换成系统语音后模型进程停了', !Local.status().running);
  Local.stop();
  console.log(failed ? `\n${failed} 项失败` : '\n全部通过');
  setTimeout(() => process.exit(failed ? 1 : 0), 1700);   // 等进程收尾
})();
