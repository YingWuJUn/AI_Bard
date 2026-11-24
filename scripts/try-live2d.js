// 拿真的 Live2D 模型试直播画面：用浏览器打开画面网页，加载模型，放一段有起伏的声音，看嘴有没有跟着动，截两张图。
// node scripts/try-live2d.js <模型的 .model3.json> <live2dcubismcore.min.js> [输出文件夹] [表情名]
// 没有 Playwright 自带的 Chromium 时：BROWSER_CHANNEL=msedge（用系统的 Edge）
// （Cubism Core 是 Live2D 公司的，不随程序发：到 Live2D 官网下载 Cubism SDK for Web，Core 文件夹里有）
const path = require('path'), fs = require('fs'), os = require('os');
const APP = path.join(__dirname, '..');
const [MODEL, CORE, OUTARG, EXPR] = process.argv.slice(2);
if (!MODEL || !CORE) { console.log('用法：node scripts/try-live2d.js <模型的 .model3.json> <live2dcubismcore.min.js> [输出文件夹] [表情名]'); process.exit(1); }
const OUT = path.resolve(OUTARG || path.join(os.tmpdir(), 'xiaoke-live2d')); fs.mkdirSync(OUT, { recursive: true });
const { makeOverlay } = require(APP + '/plugins/live/overlay');
let chromium; try { ({ chromium } = require('playwright')); } catch { ({ chromium } = require('playwright-core')); }
// 1.5 秒的声音，一响一停（每秒三次），嘴应该跟着一张一合
function wav(sec = 1.5) { const sr = 24000, n = sr * sec, b = Buffer.alloc(44 + n * 2); b.write('RIFF', 0); b.writeUInt32LE(36 + n * 2, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(sr, 24); b.writeUInt32LE(sr * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(n * 2, 40); for (let i = 0; i < n; i++) b.writeInt16LE(Math.round(Math.sin(i / sr * 2 * Math.PI * 440) * 12000 * (Math.sin(i / sr * 2 * Math.PI * 3) > 0 ? 1 : 0.1)), 44 + i * 2); return b; }
(async () => {
  let endedSeq = null;
  const ov = makeOverlay({ moods: () => ({}), live2d: () => ({ dir: path.dirname(path.resolve(MODEL)), core: path.resolve(CORE) }), onEnded: s => { endedSeq = s; } });
  await ov.listen(0); const url = ov.url();
  const b = await chromium.launch({ ...(process.env.BROWSER_CHANNEL ? { channel: process.env.BROWSER_CHANNEL } : {}), args: ['--autoplay-policy=no-user-gesture-required', '--use-gl=swiftshader', '--enable-unsafe-swiftshader'] });
  const pg = await b.newPage({ viewport: { width: 1280, height: 720 } });
  const errs = []; pg.on('console', m => { if (m.type() === 'error') errs.push(m.text()); }); pg.on('pageerror', e => errs.push(String(e)));
  await pg.goto(url + '?preview=1');
  await new Promise(r => setTimeout(r, 800));
  ov.hello({ name: '小克', idle: '', live2d: { model: 'l2d/' + encodeURIComponent(path.basename(MODEL)), scale: 1, lip: 1 } });
  await pg.waitForFunction(() => window.__l2dReady || window.__l2dError, null, { timeout: 30000 }).catch(() => {});
  console.log('模型加载', await pg.evaluate(() => [window.__l2dReady, window.__l2dError]));
  await pg.screenshot({ path: path.join(OUT, 'live2d-idle.png') });
  ov.line({ seq: 1, text: '大家好，我是小克，今天来试试 Live2D', mood: 'x', expr: EXPR || '', reply: { name: '甲', text: '你好' }, audio: { mime: 'audio/wav', data: wav().toString('base64') }, speak: 'audio' });
  const samples = [];
  for (let i = 0; i < 10; i++) { await new Promise(r => setTimeout(r, 120)); samples.push(await pg.evaluate(() => Math.round((window.__l2dMouth || 0) * 100) / 100)); }
  await pg.screenshot({ path: path.join(OUT, 'live2d-talk.png') });
  await new Promise(r => setTimeout(r, 2500));
  console.log('嘴（0 合上 ~ 1 张开，声音一响一停）', samples.join(' '));
  console.log('念完回报', endedSeq === 1 ? '收到了' : '没收到', errs.filter(e => !/404/.test(e)).length ? '页面报错：' + errs.filter(e => !/404/.test(e)).slice(0, 5).join(' | ') : '页面没报错');
  console.log('截图在', OUT);
  await b.close(); ov.close();
})().catch(e => { console.error(e); process.exit(1); });
