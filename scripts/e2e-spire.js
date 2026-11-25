// 端到端测试：开爬塔窗口，连假游戏（scripts/fake-sts2.js），假模型（scripts/fake-llm.js）当早苗打完一局；再换成「你玩她看」出主意、照做。
// npm i --no-save playwright-core && node scripts/e2e-spire.js [输出文件夹]
const { _electron: electron } = require('playwright-core');
const fs = require('fs'), path = require('path');
const os = require('os');
const fake = require('./fake-sts2');
const APP = path.join(__dirname, '..'), OUT = path.resolve(process.argv[2] || path.join(os.tmpdir(), 'xiaoke-spire')), DATA = path.join(OUT, 'data');
const FAKE = path.join(__dirname, 'fake-llm.js');
let failed = 0; const check = (name, ok) => { console.log((ok ? '通过 ' : '失败 ') + name); if (!ok) failed++; };
const sleep = ms => new Promise(r => setTimeout(r, ms));
require('./out-dir').prepare(OUT); fs.mkdirSync(DATA, { recursive: true });
const prov = { id: 'fake', type: 'command', name: '假模型', options: { command: process.execPath, args: `"${FAKE}"`, promptVia: 'stdin' } };
// 一个 Gemini 连接（没有 key）：找思路会用它，查不成也不能挡着她玩
const gem = { id: 'gem', type: 'gemini-api', name: 'Gemini', options: { apiKeyEnv: 'NO_SUCH_KEY_FOR_E2E' } };
fs.writeFileSync(DATA + '/settings.json', JSON.stringify({ providers: [prov, gem], models: { idle: { adapter: 'fake', model: '' }, chat: { adapter: 'fake', model: '' }, judge: { adapter: '', model: '' }, image: { adapter: '', model: '' } }, moderation: { politics: false, r18: false } }));
fs.writeFileSync(DATA + '/profiles.json', JSON.stringify([{ id: 'p2', name: '早苗', character: 'xiaoke', models: {}, scale: null, x: 200, y: null, created: Date.now() }]));
for (const [id, c] of [['lifestyle', { nightQuiet: false, awaySeconds: 99999 }], ['multi-pet', { talkEvery: 0, rev: 1 }]]) {
  fs.mkdirSync(`${DATA}/plugin-data/${id}`, { recursive: true }); fs.writeFileSync(`${DATA}/plugin-data/${id}/config.json`, JSON.stringify(c));
}

(async () => {
  const srv = await fake.start();
  fs.mkdirSync(DATA + '/plugin-data/spire', { recursive: true });
  fs.writeFileSync(DATA + '/plugin-data/spire/config.json', JSON.stringify({ backend: 'sts2mcp', url: srv.url, delay: 150, perMinute: 60, pet: 'p2' }));
  const app = await electron.launch({ executablePath: require('electron'), args: [APP, ...(process.platform === 'linux' ? ['--no-sandbox'] : [])], env: { ...process.env, XIAOKE_PET_DATA: DATA }, cwd: APP });
  app.process().stderr.on('data', d => fs.appendFileSync(OUT + '/app.log', d)); app.process().stdout.on('data', d => fs.appendFileSync(OUT + '/app.log', d));
  let pet = await app.firstWindow(); await sleep(4000);
  for (const w of app.windows()) { if (!w.url().includes('index.html')) continue; const sc = await w.evaluate(() => window.pet.settings.get().then(d => d.scope)).catch(() => null); if (sc && sc.isMain) pet = w; }
  await pet.evaluate(() => window.pet.plugin.call('spire', 'open'));
  await sleep(2500);
  const t = app.windows().find(w => w.url().includes('spire.html'));
  check('爬塔窗口打开了', !!t);
  await t.setViewportSize({ width: 1000, height: 760 }).catch(() => {});
  check('第一次打开：写着怎么装模组', (await t.textContent('#log')).includes('STS2AIAgent.dll'));
  check('自动连上假游戏', (await t.textContent('#meta')).includes('连上了'));
  check('右边能选谁来（早苗）', (await t.$eval('#pet', s => [...s.options].map(o => o.textContent).join())).includes('早苗') && await t.inputValue('#pet') === 'p2');
  await t.click('#optBtn');
  check('设置里有游戏地址', (await t.inputValue('#url')) === srv.url);
  await t.click('#testBtn'); await sleep(800);
  check('测试连接：说清楚连上了', (await t.textContent('#testOut')).includes('Hello from STS2 MCP'));
  check('设置里有「选择题交给判断模型」和「复盘」（复盘默认开）', !(await t.isChecked('#jev')) && await t.isChecked('#learn'));
  check('设置里能选找思路用哪个连接（Gemini）、自动查默认开', (await t.$eval('#searchConn', s => [...s.options].map(o => o.textContent).join())).includes('Gemini') && await t.isChecked('#searchAuto'));
  await t.check('#jev');
  await t.screenshot({ path: OUT + '/spire-settings.png' });
  await t.click('#optOk');
  await t.screenshot({ path: OUT + '/spire-empty.png' });

  // 她来玩：从主菜单一直打到结算
  await t.fill('#input', '这把你先走小怪练练手');
  await t.press('#input', 'Enter'); await sleep(300);
  check('对她说的话进了记录', (await t.textContent('#log')).includes('你：这把你先走小怪练练手'));
  await t.click('#go');
  let ok = false, shot = false;
  for (let i = 0; i < 90 && !ok; i++) {
    await sleep(1000);
    const log = await t.textContent('#log');
    if (!shot && /Jaw Worm/.test(await t.textContent('#game'))) { await t.screenshot({ path: OUT + '/spire-fight.png' }); shot = true; }
    ok = log.includes('停下了。想再来一局');
  }
  const log = await t.textContent('#log');
  check('她来玩：开局、打怪、领奖、走地图、打到结算后停下', ok || (console.log(log), false));
  check('记录里有她说的话、打算和出牌', log.includes('看我的！') && log.includes('打算') && log.includes('出 Strike → Jaw Worm'));
  check('战斗时右边显示手牌和敌人', shot);
  check('往期里有这一局', (await t.textContent('#hist')).includes('The Ironclad'));
  check('选择题交给了判断模型（没设时用待机模型代替）', /判断模型选了/.test(log) && (await t.textContent('#notes')).includes('还没设判断模型'));
  check('打完复盘：心得第 1 版', /复盘（心得第 1 版/.test(log) && (await t.textContent('#notes')).includes('第 1 版'));
  check('找思路：她拿不准时去查，查不成（没 key）只记一笔，照样打完', /去查：/.test(log) && /找思路没成/.test(log));
  check('右边有「找思路」卡片，用的是 Gemini', (await t.textContent('#research')).includes('Gemini'));
  check('怪物图鉴：打过一场就记下了 Jaw Worm', (await t.textContent('#bestiary')).includes('Jaw Worm'));
  await t.click('#bestBtn'); await sleep(300);
  check('图鉴页：每回合的意图', (await t.textContent('#bestList')).includes('Attack 5'));
  await t.screenshot({ path: OUT + '/spire-bestiary.png' });
  await t.click('#bestClose');
  check('她的工具：复盘时写了一个，自动启用', (await t.textContent('#tools')).includes('画面计数（启用）'));
  await t.click('#toolBtn'); await sleep(300);
  check('工具页：看得到代码', (await t.textContent('#toolList')).includes('memory.n'));
  await t.screenshot({ path: OUT + '/spire-tools.png' });
  await t.click('#toolClose');
  await t.screenshot({ path: OUT + '/spire-done.png' });
  await t.click('#notesBtn'); await sleep(300);
  check('心得页：她写的心得和改过的选牌说明', (await t.inputValue('#lessons')).includes('血量不到一半') && (await t.inputValue('#jevInstr textarea[data-t="card_reward"]')).includes('易伤'));
  await t.fill('#lessons', (await t.inputValue('#lessons')) + '\n手动加一条：Boss 前留药水');
  await t.screenshot({ path: OUT + '/spire-notes.png' });
  await t.click('#notesSave'); await sleep(300);
  check('手动改心得保存成第 2 版', (await t.textContent('#notes')).includes('2 条（路线 1、通用 1）· 第 2 版'));

  // 你玩她看
  await t.selectOption('#mode', 'advise'); await sleep(300);
  check('换成你玩她看：按钮变成「开始看」', (await t.textContent('#go')) === '开始看');
  for (const b of [{ action: 'menu_select', option: 'singleplayer' }, { action: 'menu_select', option: 'standard' }, { action: 'menu_select', option: 'SILENT' }, { action: 'menu_select', option: 'embark' }]) srv.game.act(b);
  const n0 = srv.actions.length;
  await t.click('#go');
  ok = false;
  for (let i = 0; i < 30 && !ok; i++) { await sleep(500); ok = await t.isVisible('#follow'); }
  check('到地图时出主意，有「照做」按钮', ok);
  check('出主意时她不动手', srv.actions.length === n0);
  await t.screenshot({ path: OUT + '/spire-advise.png' });
  await t.click('#follow'); await sleep(800);
  check('点「照做」替你走了一步', srv.actions.length === n0 + 1 && srv.game.raw.type === 'monster');
  await t.click('#askBtn');
  ok = false;
  for (let i = 0; i < 30 && !ok; i++) { await sleep(500); ok = await t.isVisible('#follow'); }
  check('「问她」随时出主意', ok && (await t.textContent('#prop')).includes('出 Strike'));
  await t.click('#go');
  check('停下', (await t.textContent('#go')) === '开始看');

  // 右键菜单：默认没有爬塔，生活方式页打开开关才有
  await app.evaluate(({ Menu }) => { Menu.prototype.popup = function () { global.__top = this.items.map(i => i.label); }; });
  const menuWith = async patch => { await pet.evaluate(p => window.pet.plugin.call('lifestyle', 'setConfig', p), patch); await pet.evaluate(() => window.pet.menu()); await sleep(200); return app.evaluate(() => global.__top); };
  check('默认右键没有爬塔（简洁菜单）', !(await menuWith({})).includes('爬塔'));
  check('开「右键显示爬塔」：右键有爬塔', (await menuWith({ menuSpire: true })).includes('爬塔'));
  await app.close(); srv.close();
  console.log(failed ? `\n${failed} 项失败` : '\n全部通过');
  process.exit(failed ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
