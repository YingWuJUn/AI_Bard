// 端到端测试：用量统计的「API 预估价」。先写几条用量记录，再打开设置页看价钱、换币种、给没有单价的模型填价。
// npm i --no-save playwright-core && node scripts/e2e-usage.js [输出文件夹]
const { _electron: electron } = require('playwright-core');
const fs = require('fs'), path = require('path'), os = require('os');
const P = require('../src/core/prices');
const APP = path.join(__dirname, '..'), OUT = path.resolve(process.argv[2] || path.join(os.tmpdir(), 'xiaoke-usage')), DATA = path.join(OUT, 'data');
const sleep = ms => new Promise(r => setTimeout(r, ms));
let failed = 0; const check = (name, ok) => { console.log((ok ? '通过 ' : '失败 ') + name); if (!ok) failed++; };

// 价格表本身
check('Claude 按官方价：Opus 5.5 一百万输入 + 一百万输出 = $24', P.costOf('claude-opus-5-5', 1e6, 1e6) === 24);
check('带前缀、带后缀的名字也能认出来', P.costOf('openai/gpt-6.1-sol', 1e6, 0) === 2 && P.costOf('claude-opus-5-5[1m]', 1e6, 0) === 4);
check('按前缀匹配：gemini-4-argon-high 用 gemini-4-argon 的价', P.costOf('gemini-4-argon-high', 1e6, 0, {}, Date.parse('2026-11-09')) === 2);
check('计划中的调价按调用时间选', P.costOf('gemini-4-argon', 1e6, 0, {}, Date.parse('2026-12-02')) === 4);
check('用户填的价优先', P.costOf('deepseek-flash', 1e6, 0, { 'deepseek-flash': [9, 9] }) === 9);
check('不认识的模型返回 null', P.costOf('mystery-1', 1000, 1000) === null);

require('./out-dir').prepare(OUT); fs.mkdirSync(path.join(DATA, 'plugin-data', 'usage-stats'), { recursive: true });
fs.writeFileSync(path.join(DATA, 'settings.json'), JSON.stringify({ providers: [], models: { idle: { adapter: '', model: '' }, chat: { adapter: '', model: '' }, judge: { adapter: '', model: '' }, image: { adapter: '', model: '' } } }));
const t = Date.now(), d = new Date(t), m = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
const row = (model, input, output, extra = {}) => JSON.stringify({ t, pet: 'main', petName: '小克', role: 'chat', provider: 'c1', providerName: '连接', type: 'anthropic', model, input, output, total: input + output, ...extra });
fs.writeFileSync(path.join(DATA, 'plugin-data', 'usage-stats', `usage-${m}.jsonl`), [
  row('claude-opus-5-5', 100000, 20000),        // $0.4 + $0.4 = $0.8
  row('deepseek-v4.1-flash', 1000000, 0),       // $0.3
  row('mystery-1', 5000, 1000),                     // 没有单价
].join('\n') + '\n');

(async () => {
  const app = await electron.launch({ executablePath: require('electron'), args: [APP, ...(process.platform === 'linux' ? ['--no-sandbox'] : [])], env: { ...process.env, XIAOKE_PET_DATA: DATA }, cwd: APP });
  app.process().stderr.on('data', x => fs.appendFileSync(path.join(OUT, 'app.log'), x));
  const pet = await app.firstWindow(); await sleep(4000);
  const S = await pet.evaluate(() => window.pet.plugin.call('usage-stats', 'summary', { period: 'today' }));
  check('合计按美元算对了（$0.8 + $0.3，mystery-1 没单价）', Math.abs(S.all.usd - 1.1) < 1e-9 && S.all.unpriced === 1);
  check('默认显示成人民币，带「+」表示有没算进去的', /^¥/.test(S.all.cost) && S.all.cost.endsWith('+'));
  check('单价表里列出用到的模型，deepseek 按前缀找到价', S.priceRows.find(r => r.model === 'deepseek-v4.1-flash').price[0] === 0.3 && S.priceRows.find(r => r.model === 'mystery-1').price === null);
  await pet.evaluate(() => window.pet.openSettings('usage-stats:usage')); await sleep(2500);
  const sw = app.windows().find(w => w.url().includes('settings.html'));
  await sw.setViewportSize({ width: 960, height: 1400 }).catch(() => {});
  await sleep(500);
  check('设置页显示 API 预估价', (await sw.textContent('body')).includes('API 预估价'));
  await sw.fill('input[aria-label="mystery-1 输入单价"]', '1'); await sw.fill('input[aria-label="mystery-1 输出单价"]', '2');
  await sw.press('input[aria-label="mystery-1 输出单价"]', 'Tab'); await sleep(800);
  const S2 = await pet.evaluate(() => window.pet.plugin.call('usage-stats', 'summary', { period: 'today' }));
  check('给没单价的模型填了价，马上算进去', S2.all.unpriced === 0 && Math.abs(S2.all.usd - (1.1 + (5000 * 1 + 1000 * 2) / 1e6)) < 1e-9);
  check('填的价存进了设置', JSON.parse(fs.readFileSync(path.join(DATA, 'settings.json'), 'utf8')).prices['mystery-1'].join() === '1,2');
  await sw.fill('#customModel', 'typesafe/jev-9'); await sw.fill('#customIn', '0.05'); await sw.fill('#customOut', '0');
  await sw.click('text=添加'); await sleep(800);
  check('自定义单价：任意模型名都能加', JSON.parse(fs.readFileSync(path.join(DATA, 'settings.json'), 'utf8')).prices['jev-9'].join() === '0.05,0');
  check('自己加的单价列在表里，可以删除', (await sw.textContent('#priceTable')).includes('Jev 9') && (await sw.textContent('#priceTable')).includes('删除'));
  {
    const text = sel => sw.evaluate(q => { const t = document.querySelector(q).cloneNode(true); t.querySelectorAll('.i').forEach(x => x.remove()); return t.textContent; }, sel);
    await sw.evaluate(() => { document.querySelector('#allPrices').closest('details').open = true; });
    const t = await text('#priceTable'), all = await text('#allPrices');
    const heads = await sw.$$eval('#allPrices tr.grp th', xs => xs.map(x => x.childNodes[0].textContent));
    check('单价按厂商分组，每组只写核对日期', ['Anthropic', 'OpenAI', 'Google', 'DeepSeek', 'TypeSafe'].join() === heads.join() && /Anthropic\d{4}-\d{2}-\d{2} 核对/.test(all) && !/platform\.claude\.com|官方/.test(all + t), heads);
    check('模型名不写带横杠的代号', /Opus 5\.5/.test(all) && /GPT-6\.2 Sol/.test(all) && /DeepSeek V4\.1 Flash/.test(t) && !/claude-|gpt-6|gemini-4|deepseek-v4/.test(all + t), t);
    check('价格表不会比外框宽', await sw.evaluate(() => [...document.querySelectorAll('table.prices')].every(x => x.scrollWidth <= x.closest('.item').clientWidth)));
  }
  await sw.selectOption('select[aria-label="币种"]', 'USD'); await sleep(800);
  const S3 = await pet.evaluate(() => window.pet.plugin.call('usage-stats', 'summary', { period: 'today' }));
  check('换成美元显示', S3.all.cost.startsWith('$'));
  await sw.screenshot({ path: path.join(OUT, 'usage-cost.png'), fullPage: true });
  await (await sw.evaluateHandle(() => document.querySelector('#priceTable').closest('.item'))).screenshot({ path: path.join(OUT, 'usage-prices.png') });
  await app.close();
  console.log(failed ? `有 ${failed} 项失败` : '全部通过'); process.exit(failed ? 1 : 0);
})().catch(e => { console.error('出错', e); process.exit(1); });
