// 端到端测试：用假模型（scripts/fake-llm.js）在跑团窗口里跑一局：导入模组，小克当 KP，大肥鱼、早苗和用户当调查员。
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
fs.writeFileSync(DATA + '/profiles.json', JSON.stringify([{ id: 'p1', name: '大肥鱼', character: 'dafeiyu', models: {}, scale: null, x: null, y: null, created: Date.now() }, { id: 'p2', name: '早苗', character: 'xiaoke', models: {}, scale: null, x: 200, y: null, created: Date.now() + 1 }]));
const FIX = path.join(__dirname, 'fixtures', 'trpg', 'module.zip');
fs.mkdirSync(DATA + '/plugin-data/lifestyle', { recursive: true });
fs.writeFileSync(DATA + '/plugin-data/lifestyle/config.json', JSON.stringify({ nightQuiet: false, awaySeconds: 99999 }));
fs.mkdirSync(DATA + '/plugin-data/multi-pet', { recursive: true });
fs.writeFileSync(DATA + '/plugin-data/multi-pet/config.json', JSON.stringify({ talkEvery: 0, rev: 1 }));
fs.mkdirSync(DATA + '/plugin-data/trpg', { recursive: true });
fs.writeFileSync(DATA + '/plugin-data/trpg/config.json', JSON.stringify({ perMinute: 60 }));
// 联动直播：开着直播彩排跑团，她当 KP 的话念给观众、开场点评一句
fs.mkdirSync(DATA + '/plugin-data/live', { recursive: true });
fs.writeFileSync(DATA + '/plugin-data/live/config.json', JSON.stringify({ source: 'rehearsal', port: 47391, quietPet: true, director: { minGap: 0, coldSeconds: 0, useJudge: false, warmup: false, perMinute: 30 } }));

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
  // 导入模组（选文件的对话框测不了，直接叫导入），重新打开「新的一局」就能选到
  const imp = await t.evaluate(f => window.pet.plugin.call('trpg', 'importModule', { path: f }), FIX);
  check('导入 .zip 模组（Word + PDF + GBK txt + 图）', imp && imp.ok && imp.module.images.includes('map.png') && imp.module.sections >= 3);
  await t.click('#newCancel'); await t.click('#newBtn'); await sleep(300);
  await t.selectOption('#modSel', imp.module.id);
  check('选了模组后显示它的信息', (await t.textContent('#modName')).includes('资料图 map.png'));
  await t.selectOption('#kp', 'main');
  check('除了 KP，两个角色都能当调查员', (await t.$$('#players input:checked')).length === 2);
  await t.fill('#userName', '阿梨');
  await t.selectOption('#userOcc', '记者');
  await t.fill('#userAge', '24');
  check('选职业显示本职点公式', (await t.textContent('#occInfo')).includes('教育×4'));
  await t.screenshot({ path: OUT + '/trpg-new.png' });
  const onAir = await pet.evaluate(() => window.pet.plugin.call('live', 'start').then(() => window.pet.plugin.call('live', 'state')).then(v => v.onAir));
  check('直播彩排开着（桌宠免打扰，跑团照样跑）', onAir);
  await t.click('#newGo');
  const turn = () => t.textContent('#turn');
  let ok = false;
  for (let i = 0; i < 60 && !ok; i++) { await sleep(1000); ok = /车卡完成/.test(await turn()); }
  check('大家车好卡后等用户点「车卡完成，开团」', ok && await t.isVisible('#ready'));
  await t.screenshot({ path: OUT + '/trpg-ready.png' });
  await t.click('#ready');
  ok = false;
  for (let i = 0; i < 60 && !ok; i++) { await sleep(1000); ok = /轮到你/.test(await turn()); }
  check('KP 读模组、大家车卡、开场后轮到用户', ok);
  {
    const lv = await pet.evaluate(() => window.pet.plugin.call('live', 'state'));
    const kpLine = lv.log.find(e => e.kind === 'say' && /灯塔|雾|海/.test(e.text));
    check('联动直播：她当 KP 说的话念给观众', !!kpLine);
    check('联动直播：开场是件大事，记进直播记录', lv.log.some(e => e.kind === 'game' && e.text.includes('跑团开场了')));
    check('联动直播：直播提示里带上这局的情况', /正在跑团/.test(lv.game) && lv.game.includes('你是守秘人'));
    await pet.evaluate(() => window.pet.plugin.call('live', 'stop'));
  }
  check('线索板显示在右边', (await t.textContent('#side')).includes('线索板') && (await t.textContent('#side')).includes('湿脚印'));
  check('能让 KP 重说', await t.isVisible('#redo'));
  check('开场背景显示出来', (await t.textContent('#side')).includes('灯塔看守失踪'));
  check('右边三张调查员卡（阿梨、大肥鱼、早苗）', (await t.$$('#side .card .name')).length === 3);
  check('KP 让用户掷的检定在右边有按钮', (await t.$$('[data-roll]')).length === 1);
  const log = () => t.textContent('#log');
  check('AI 调查员的检定程序直接掷了', (await log()).includes('大肥鱼的困难聆听检定') && (await log()).includes('早苗的困难聆听检定'));
  check('KP 给大家看资料图', (await t.$$('#log img')).length >= 1);
  check('给早苗的悄悄话用户看不到', !(await log()).includes('奇怪的符号'));
  check('看不到守秘人资料', !(await t.textContent('body')).includes('深潜者'));
  await t.screenshot({ path: OUT + '/trpg-turn.png' });
  // 调查员页：打开自己的卡、分点
  await t.click('#side .card[data-pid="user"]'); await sleep(300);
  check('点卡打开调查员页', await t.isVisible('#sheetBox') && (await t.textContent('#inv')).includes('本职技能点'));
  check('调查员页有属性、技能表、背景故事、武器', await t.$$eval('#inv table.sk tr', r => r.length) > 30 && (await t.textContent('#inv')).includes('思想与信念') && (await t.textContent('#inv')).includes('徒手'));
  await t.screenshot({ path: OUT + '/trpg-sheet.png' });
  const occIn = await t.$('#inv [data-occ="图书馆使用"]');
  const was = occIn ? Number(await occIn.inputValue()) : 0;
  if (occIn) await occIn.fill(String(Math.max(0, was - 10)));   // 点数默认已经分满了：先往下调 10 点
  await t.evaluate(() => { window.__alerts = []; window.alert = m => window.__alerts.push(m); });
  await t.click('#saveAlloc'); await sleep(400);
  const lib = await t.evaluate(() => window.pet.plugin.call('trpg', 'state').then(v => v.game.players.find(p => p.id === 'user').sheet));
  check('调查员页：保存分点', !!occIn && (lib.alloc.occ['图书馆使用'] || 0) === Math.max(0, was - 10) && lib.points.occLeft >= 10 && !(await t.evaluate(() => window.__alerts.length)));
  await t.click('#invClose');
  await t.click('[data-roll]');
  await sleep(500);
  check('点按钮掷 KP 要的检定', (await log()).includes('阿梨的侦查检定（看脚印）'));
  check('掷完检定：提示接着说或者交给 KP', (await turn()).includes('检定掷完了') && (await t.textContent('#skip')) === '交给 KP');
  await t.fill('#input', '//孤注一掷怎么用？');
  await t.press('#input', 'Enter');
  ok = false;
  for (let i = 0; i < 30 && !ok; i++) { await sleep(500); ok = (await log()).includes('（场外）KP'); }
  check('场外提问：KP 回答，不占行动', ok && /轮到你/.test(await turn()));
  await t.fill('#input', '.r 1d6+2 煤油灯');
  await t.press('#input', 'Enter'); await sleep(500);
  check('.r 指令', /阿梨掷骰（煤油灯）：1d6\[\d\]\+2 = \d/.test(await log()));
  await t.fill('#input', '我举着煤油灯，小心地走下地下室的台阶。');
  await t.press('#input', 'Enter');
  ok = false;
  for (let i = 0; i < 40 && !ok; i++) { await sleep(1000); ok = (await log()).includes('鳞片的手'); }
  check('用户行动后 KP 接着描述', ok);
  check('用户也在轮换里：用户先说，AI 调查员接着行动、互相搭话', /大肥鱼[\s\S]*这脚印[\s\S]*早苗[\s\S]*这脚印/.test(await log()));
  ok = false;
  for (let i = 0; i < 20 && !ok; i++) { await sleep(500); ok = (await log()).includes('大肥鱼的理智'); }
  check('大肥鱼的理智检定程序掷了', ok);
  check('战斗轮：顶上显示「战斗中」', (await t.textContent('#meta')).includes('战斗中'));
  ok = false;
  for (let i = 0; i < 30 && !ok; i++) { await sleep(500); ok = /轮到你/.test(await turn()); }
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
