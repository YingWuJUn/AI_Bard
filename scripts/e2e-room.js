// 端到端测试：用假模型（scripts/fake-llm.js）在聊天室里跑完一个话题，检查各自看聊天室、想说才说、收尾、日记、记录文件、最小化一起藏、聊天室开着时她们走到两边、话题栏和标签页靠近才出来。
// npm i --no-save playwright-core && node scripts/e2e-room.js [输出文件夹]
const { _electron: electron } = require('playwright-core');
const fs = require('fs'), path = require('path');
const os = require('os');
const APP = path.join(__dirname, '..'), OUT = path.resolve(process.argv[2] || path.join(os.tmpdir(), 'xiaoke-room')), DATA = path.join(OUT, 'data');
const FAKE = path.join(__dirname, 'fake-llm.js');
let failed = 0; const check = (name, ok) => { console.log((ok ? '通过 ' : '失败 ') + name); if (!ok) failed++; };
const sleep = ms => new Promise(r => setTimeout(r, ms));
require('./out-dir').prepare(OUT); fs.mkdirSync(DATA, { recursive: true });
// Windows 上不能直接执行 .js：用 node 跑，提示词从标准输入传
const prov = { id: 'fake', type: 'command', name: '假模型', options: { command: process.execPath, args: `"${FAKE}"`, promptVia: 'stdin' } };
const plain = { id: 'plain', type: 'command', name: '不按 JSON 回的假模型', options: { command: process.execPath, args: `"${FAKE}" --plain`, promptVia: 'stdin' } };
fs.writeFileSync(DATA + '/settings.json', JSON.stringify({ providers: [prov, plain], models: { idle: { adapter: 'fake', model: '' }, chat: { adapter: 'fake', model: '' }, judge: { adapter: '', model: '' }, image: { adapter: '', model: '' } }, moderation: { politics: false, r18: false } }));
fs.writeFileSync(DATA + '/profiles.json', JSON.stringify([{ id: 'p1', name: '大肥鱼', character: 'dafeiyu', models: { idle: { adapter: 'plain', model: '' } }, scale: null, x: null, y: null, created: Date.now() }]));
fs.mkdirSync(DATA + '/plugin-data/lifestyle', { recursive: true });
fs.writeFileSync(DATA + '/plugin-data/lifestyle/config.json', JSON.stringify({ nightQuiet: false, awaySeconds: 99999 }));
fs.mkdirSync(DATA + '/plugin-data/multi-pet', { recursive: true });
fs.writeFileSync(DATA + '/plugin-data/multi-pet/room.json', JSON.stringify({ perMinute: 60, maxTurns: 12, minTurns: 6, scanMin: 1, scanMax: 2 }));

(async () => {
  const app = await electron.launch({ executablePath: require('electron'), args: [APP, ...(process.platform === 'linux' ? ['--no-sandbox'] : [])], env: { ...process.env, XIAOKE_PET_DATA: DATA }, cwd: APP });
  app.process().stderr.on('data', d => fs.appendFileSync(OUT + '/app.log', d)); app.process().stdout.on('data', d => fs.appendFileSync(OUT + '/app.log', d));
  let pet = await app.firstWindow(); await sleep(4000);
  // 第一个出来的窗口不一定是主角色的（Mac 上有时是大肥鱼的）：按设置里的归属找主角色那个
  for (const w of app.windows()) { if (!w.url().includes('index.html')) continue; const sc = await w.evaluate(() => window.pet.settings.get().then(d => d.scope)).catch(() => null); if (sc && sc.isMain) pet = w; }
  const wins = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map(w => ({ title: w.getTitle(), b: w.getBounds() })));
  console.log('before', JSON.stringify(await wins()));
  await pet.evaluate(() => window.pet.plugin.call('multi-pet', 'room.open'));
  await sleep(2500);
  const room = app.windows().find(w => w.url().includes('room.html'));
  await room.screenshot({ path: OUT + '/room-empty.png' });
  // 话题栏、话题标签页平时藏着，鼠标靠近窗口上边 / 左边才出来（决策 87）
  const shown = sel => room.evaluate(s => { const r = document.querySelector(s).getBoundingClientRect(); return r.bottom > 2 && r.right > 2; }, sel);
  await room.mouse.move(500, 500); await sleep(600);
  check('鼠标在中间时话题栏和标签页都藏着', !(await shown('#top')) && !(await shown('#tabs')));
  check('背景图铺满整个窗口（对话区就是整个窗口）', await room.evaluate(() => { const r = document.getElementById('log').getBoundingClientRect(); return r.x === 0 && r.y === 0 && r.width === innerWidth && r.height === innerHeight; }));
  await room.mouse.move(8, 500); await sleep(400);
  check('鼠标靠近左边，话题标签页滑出来', await shown('#tabs'));
  await room.mouse.move(500, 500); await sleep(600);
  await room.mouse.move(500, 6); await sleep(400);
  check('鼠标靠近上边，话题栏滑出来', await shown('#top'));
  await room.mouse.move(500, 40); await sleep(200);  // 移到话题栏上（不再贴着边）也不收
  check('鼠标在话题栏上时不收回去', await shown('#top'));
  await room.screenshot({ path: OUT + '/room-top.png' });
  await room.mouse.move(500, 600); await sleep(700);
  check('鼠标离开后话题栏收回去', !(await shown('#top')));
  check('输入框一直在底下（不用拉出话题栏也能说话）', await room.evaluate(() => { const r = document.getElementById('input').getBoundingClientRect(); return r.height > 0 && r.bottom <= innerHeight && r.top > innerHeight * 0.8; }));
  await room.fill('#input', '周末去哪玩？'); await room.click('#send');
  await sleep(4000);
  // 她们走进聊天室窗口里面，站在左右大约 20% / 80% 的地方（决策 87）
  const mid = b => b.x + b.width / 2;
  const inRoom = (rb, pb) => pb.some(b => Math.abs(mid(b) - Math.max(rb.x + rb.width * 0.1, rb.x + b.width / 2)) < rb.width * 0.08) && pb.some(b => Math.abs(mid(b) - Math.min(rb.x + rb.width * 0.9, rb.x + rb.width - b.width / 2)) < rb.width * 0.08) && pb.every(b => Math.abs(b.y + b.height - (rb.y + rb.height)) < 8 || b.y + b.height <= rb.y + rb.height);
  let g, rb, pb;
  for (let i = 0; i < 15; i++) { g = await wins(); rb = g.find(w => w.title === '聊天室').b; pb = g.filter(w => w.title !== '聊天室').map(w => w.b); if (inRoom(rb, pb)) break; await sleep(1000); }
  console.log('凑过去之后', JSON.stringify(g));
  check('聊天室开着：桌宠站进聊天室窗口里，左右约 20% / 80%', inRoom(rb, pb));
  check('站在窗口里面（不在框外）', pb.every(b => b.x >= rb.x && b.x + b.width <= rb.x + rb.width && b.y >= rb.y));
  const wa = await app.evaluate(({ screen }) => screen.getPrimaryDisplay().workArea);
  check('聊天室默认 1000×1000（屏幕放不下就贴满）', rb.width === Math.min(1000, wa.width) && (rb.height === 1000 || rb.height >= Math.min(1000, wa.height) - 60));
  check('聊天室标题栏在屏幕里面', rb.y >= wa.y && rb.x >= wa.x);
  // 最小化聊天室：站在里面的她们一起藏起来；还原后出来，接着聊
  const petVis = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().filter(w => w.getTitle() !== '聊天室' && w.webContents.getURL().includes('index.html')).map(w => w.isVisible()));
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find(w => w.getTitle() === '聊天室').minimize()); await sleep(1500);
  // 没有窗口管理器的 Linux（xvfb）不能真的最小化：直接发 minimize / restore 事件
  const realMin = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find(w => w.getTitle() === '聊天室').isMinimized());
  if (!realMin) { console.log('这个环境不能最小化窗口，改成直接发 minimize 事件'); await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find(w => w.getTitle() === '聊天室').emit('minimize')); await sleep(1000); }
  {
    check('最小化聊天室：里面的角色一起藏起来', (await petVis()).every(v => !v));
    const n0 = (await room.evaluate(() => window.pet.plugin.call('multi-pet', 'room.state'))).topic.messages.length; await sleep(5000);
    check('最小化期间不聊（不花钱）', (await room.evaluate(() => window.pet.plugin.call('multi-pet', 'room.state'))).topic.messages.length === n0);
    await app.evaluate(({ BrowserWindow }, real) => { const w = BrowserWindow.getAllWindows().find(x => x.getTitle() === '聊天室'); if (real) w.restore(); else w.emit('restore'); }, realMin); await sleep(2500);
    check('还原聊天室：她们又出来了', (await petVis()).every(v => v));
  }
  await room.keyboard.type('大肥鱼你想去哪？'); await sleep(300);
  check('没点任何东西直接打字：字进了底下的输入框', (await room.inputValue('#input')) === '大肥鱼你想去哪？');
  await room.keyboard.press('Enter');
  let fishSaid = null;
  for (let i = 0; i < 20 && !fishSaid; i++) { await sleep(1000); const st = await room.evaluate(() => window.pet.plugin.call('multi-pet', 'room.state')); fishSaid = st.topic && st.topic.messages.find(m => m.who === 'p1'); }
  check('模型没按 JSON 回时，直接把那句话当发言（不报错）', fishSaid && fishSaid.text === '大白饭啊，这还用问，西瓜只能排饭后（）');
  check('对话在中间 60% 宽的一栏里', await room.evaluate(() => { const ms = [...document.querySelectorAll('.msg')].map(m => m.getBoundingClientRect()); return ms.length > 0 && ms.every(r => r.left >= innerWidth * 0.2 - 2 && r.right <= innerWidth * 0.8 + 2); }));
  check('左右两边：气泡分在两侧', await room.evaluate(() => document.querySelectorAll('.msg.left').length > 0 && document.querySelectorAll('.msg.right').length > 0));
  check('话题标签页在左边', await room.evaluate(() => document.querySelectorAll('#tabs .tab').length >= 1));
  for (let i = 0; i < 40; i++) { await sleep(1500); const st = await room.evaluate(() => window.pet.plugin.call('multi-pet', 'room.state')); if (st.topic && st.topic.ended) { console.log('结束时', st.topic.messages.length, '条，用量', JSON.stringify(st.topic.usage)); check('话题由主持者收尾并有总结', !!st.topic.summary); check('两个角色都发言了', new Set(st.topic.messages.filter(m => m.who !== 'user').map(m => m.who)).size === 2); break; } if (i === 39) { console.log('没结束', st.topic && st.topic.messages.length, st.lastError); check('话题结束', false); } }
  await sleep(800);
  await room.screenshot({ path: OUT + '/room-ended.png' });
  const diary = path.join(DATA, 'memory', 'xiaoke', 'diary'); const f = fs.readdirSync(diary)[0];
  const lines = fs.readFileSync(path.join(diary, f), 'utf8').trim().split('\n').map(l => JSON.parse(l)).filter(m => m.room !== undefined);
  check('小克的日记里记了聊天室的话和总结', lines.length >= 4 && lines.some(m => m.summary));
  check('话题记录存进了记忆文件夹', fs.readdirSync(path.join(DATA, 'memory', '_rooms')).length === 1);
  await room.screenshot({ path: OUT + '/room-with-pets.png' }).catch(() => {});
  // 关掉聊天室：她们跳回地面
  await room.close(); await sleep(3000);
  const wa2 = await app.evaluate(({ screen }) => screen.getPrimaryDisplay().workArea);
  const after = (await wins()).filter(w => w.title !== '聊天室').map(w => w.b);
  check('关掉聊天室后她们回到地面', after.every(b => Math.abs(b.y + b.height - (wa2.y + wa2.height)) < 6));
  // 生活方式设置页
  await pet.evaluate(() => window.pet.openSettings('lifestyle:life')); await sleep(2500);
  const sw = app.windows().find(w => w.url().includes('settings.html'));
  await sw.setViewportSize({ width: 900, height: 760 }); await sw.screenshot({ path: OUT + '/life-mode.png' });
  // AI大家族里的其他 AI 也有「表情与台词」（决策 91）：从大家族页的按钮打开大肥鱼自己的设置
  const opened = await pet.evaluate(() => window.pet.plugin.call('multi-pet', 'openSettings', { id: 'p1', page: 'look' }));
  // Windows 上新窗口出来得慢：最多等 15 秒，按标题认出大肥鱼的设置窗
  let fw = null;
  for (let i = 0; i < 30 && !fw; i++) {
    await sleep(500);
    for (const w of app.windows()) if (w !== sw && w.url().includes('settings.html') && (await w.title().catch(() => '')).includes('大肥鱼')) fw = w;
  }
  if (!fw) console.log('openSettings 返回', opened, '窗口', JSON.stringify(await wins()), await Promise.all(app.windows().map(async w => w.url() + ' ' + (await w.title().catch(e => e.message)) + ' ' + (w === sw))));
  if (!fw) check('大肥鱼的设置窗打开了', false); else {
    await fw.waitForSelector('#lookGallery figure', { timeout: 8000 }).catch(() => {});
    const info = await fw.evaluate(() => ({ nav: [...document.querySelectorAll('nav *, aside *')].some(e => e.textContent.trim() === '表情与台词'), cards: document.querySelectorAll('#lookGallery figure').length, h1: ((document.querySelector('h1') || {}).firstChild || {}).textContent }));   // 标题后面跟着「!」说明图标，只比标题自己的字
    check('大肥鱼的设置里有「表情与台词」页，并直接打开到表情那一段', info.nav && info.h1 === '表情与台词');
    const g = await fw.evaluate(() => window.pet.settings.get());
    check('列出的是大肥鱼自己角色包的表情', info.cards > 0 && info.cards === g.moodGallery.length && g.scope.petId === 'p1');
    await fw.screenshot({ path: OUT + '/look-dafeiyu.png' });
  }
  await app.close();
  console.log(failed ? `有 ${failed} 项失败` : '全部通过'); process.exit(failed ? 1 : 0);
})().catch(e => { console.error('FAIL', e); process.exit(1); });
