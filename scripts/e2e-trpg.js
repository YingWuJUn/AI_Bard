// 端到端测试：用假模型（scripts/fake-llm.js）在跑团窗口里跑一局：小克当 KP，大肥鱼和用户当调查员。
// npm i --no-save playwright-core && node scripts/e2e-trpg.js [输出文件夹]
const { _electron: electron } = require('playwright-core');
const fs = require('fs'), path = require('path');
const os = require('os');
const APP = path.join(__dirname, '..'), OUT = path.resolve(process.argv[2] || path.join(os.tmpdir(), 'xiaoke-trpg')), DATA = path.join(OUT, 'data');
const FAKE = path.join(__dirname, 'fake-llm.js');
let failed = 0; const check = (name, ok) => { console.log((ok ? '通过 ' : '失败 ') + name); if (!ok) failed++; };
const sleep = ms => new Promise(r => setTimeout(r, ms));
require('./out-dir').prepare(OUT); fs.mkdirSync(DATA, { recursive: true });
const prov = { id: 'fake', type: 'command', name: '假模型', options: { command: process.execPath, args: `"${FAKE}"`, promptVia: 'stdin' } };
fs.writeFileSync(DATA + '/settings.json', JSON.stringify({ providers: [prov], models: { idle: { adapter: 'fake', model: '' }, chat: { adapter: 'fake', model: '' }, judge: { adapter: '', model: '' }, image: { adapter: '', model: '' } }, moderation: { politics: false, r18: false } }));
fs.writeFileSync(DATA + '/profiles.json', JSON.stringify([{ id: 'p1', name: '大肥鱼', character: 'dafeiyu', models: {}, scale: null, x: null, y: null, created: Date.now() }]));
fs.mkdirSync(DATA + '/plugin-data/lifestyle', { recursive: true });
fs.writeFileSync(DATA + '/plugin-data/lifestyle/config.json', JSON.stringify({ nightQuiet: false, awaySeconds: 99999 }));
fs.mkdirSync(DATA + '/plugin-data/multi-pet', { recursive: true });
fs.writeFileSync(DATA + '/plugin-data/multi-pet/config.json', JSON.stringify({ talkEvery: 0, rev: 1 }));
fs.mkdirSync(DATA + '/plugin-data/trpg', { recursive: true });
fs.writeFileSync(DATA + '/plugin-data/trpg/config.json', JSON.stringify({ perMinute: 60 }));

(async () => {
  const app = await electron.launch({ executablePath: require('electron'), args: [APP, ...(process.platform === 'linux' ? ['--no-sandbox'] : [])], env: { ...process.env, XIAOKE_PET_DATA: DATA }, cwd: APP });
  app.process().stderr.on('data', d => fs.appendFileSync(OUT + '/app.log', d)); app.process().stdout.on('data', d => fs.appendFileSync(OUT + '/app.log', d));
  let pet = await app.firstWindow(); await sleep(4000);
  for (const w of app.windows()) { if (!w.url().includes('index.html')) continue; const sc = await w.evaluate(() => window.pet.settings.get().then(d => d.scope)).catch(() => null); if (sc && sc.isMain) pet = w; }
  await pet.evaluate(() => window.pet.plugin.call('trpg', 'open'));
  await sleep(2500);
  const t = app.windows().find(w => w.url().includes('table.html'));
  check('跑团窗口打开了', !!t);
  await t.setViewportSize({ width: 1100, height: 820 }).catch(() => {});
  check('第一次打开直接弹出「新的一局」', await t.isVisible('#newSheet'));
  await t.selectOption('#kp', 'main');
  await t.fill('#userName', '阿梨');
  await t.selectOption('#userOcc', '记者');
  await t.fill('#theme', '雾港小镇的灯塔');
  await t.screenshot({ path: OUT + '/trpg-new.png' });
  await t.click('#newGo');
  const turn = () => t.textContent('#turn');
  let ok = false;
  for (let i = 0; i < 60 && !ok; i++) { await sleep(1000); ok = /轮到你/.test(await turn()); }
  check('KP 准备模组、大家车卡、开场后轮到用户', ok);
  check('开场背景显示出来', (await t.textContent('#side')).includes('灯塔看守失踪'));
  check('右边有三张卡里的两张调查员卡（阿梨、大肥鱼）', (await t.$$('#side .card .name')).length === 2);
  check('KP 让用户掷的检定在右边有按钮', (await t.$$('[data-roll]')).length === 1);
  check('大肥鱼的检定程序直接掷了', (await t.textContent('#log')).includes('大肥鱼的侦查检定'));
  check('看不到守秘人资料', !(await t.textContent('body')).includes('深潜者'));
  await t.screenshot({ path: OUT + '/trpg-turn.png' });
  await t.click('[data-roll]');
  await sleep(500);
  check('点按钮掷困难聆听', (await t.textContent('#log')).includes('阿梨的困难聆听检定'));
  await t.fill('#input', '.r 1d6+2 煤油灯');
  await t.press('#input', 'Enter'); await sleep(500);
  check('.r 指令', /阿梨掷骰（煤油灯）：1d6\[\d\]\+2 = \d/.test(await t.textContent('#log')));
  await t.fill('#input', '我举着煤油灯，小心地走下地下室的台阶。');
  await t.press('#input', 'Enter');
  ok = false;
  for (let i = 0; i < 40 && !ok; i++) { await sleep(1000); ok = (await t.textContent('#log')).includes('鳞片的手'); }
  check('用户行动后 KP 接着描述', ok);
  ok = false;
  for (let i = 0; i < 20 && !ok; i++) { await sleep(500); ok = (await t.textContent('#log')).includes('大肥鱼的理智'); }
  check('大肥鱼的理智检定程序掷了', ok);
  await t.screenshot({ path: OUT + '/trpg-san.png' });
  t.once('dialog', d => d.accept());
  await t.click('#end');
  ok = false;
  for (let i = 0; i < 40 && !ok; i++) { await sleep(1000); ok = (await t.textContent('#log')).includes('这局结束了'); }
  check('让 KP 收尾，这局结束', ok);
  check('结束后能看守秘人资料', (await t.textContent('body')).includes('深潜者'));
  await t.screenshot({ path: OUT + '/trpg-end.png' });
  const files = fs.readdirSync(path.join(DATA, 'memory', '_trpg')).filter(f => f.endsWith('.json'));
  check('记录存在同步文件夹 _trpg 里', files.length === 1);
  await app.close();
  console.log(failed ? `\n${failed} 项失败` : '\n全部通过');
  process.exit(failed ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
