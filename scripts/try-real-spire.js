// 拿真游戏试爬塔插件：游戏开着、STS2MCP 模组打开后运行。不用模型、不花钱：用 scripts/fake-llm.js 当一个很笨的玩家（能打的牌先打、奖励领第一个、路走第一条）。
// node scripts/try-real-spire.js [秒数=300] [输出文件夹] [--watch]
//   --watch：只读画面不操作（你自己玩，它把每种画面的原始 JSON 存下来）
// 输出：states/<画面>.json（每种画面第一次见到的原始数据）、states/<画面>.md、log.json（插件的记录）、actions.json（发给游戏的动作）
const fs = require('fs'), path = require('path'), os = require('os');
const { execFileSync } = require('child_process');
const S = require('../plugins/games/spire/sts2');
const args = process.argv.slice(2).filter(a => !a.startsWith('--'));
const SECS = Number(args[0]) || 300, OUT = path.resolve(args[1] || path.join(os.tmpdir(), 'spire-real')), WATCH = process.argv.includes('--watch');
const URL = process.env.STS2_URL || S.DEFAULT_URL;
fs.mkdirSync(path.join(OUT, 'states'), { recursive: true });
const sleep = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  const client = S.makeClient(URL);
  try { console.log('模组：', await client.hello()); } catch (e) { console.log('连不上游戏：', e.message); process.exit(1); }
  const seen = new Set(), actions = [];
  // 存每种画面的原始数据（插件按这些字段名读，真游戏和猜的不一样就能看出来）
  const snap = async () => {
    try {
      const s = await client.state(); const k = s.state_type + (s.menu_screen ? '-' + s.menu_screen : '');
      if (!seen.has(k)) { seen.add(k); fs.writeFileSync(path.join(OUT, 'states', k + '.json'), JSON.stringify(s, null, 1)); fs.writeFileSync(path.join(OUT, 'states', k + '.md'), await client.state({ markdown: true })); console.log('新画面：', k, client.mp ? '（多人）' : ''); }
    } catch (e) { console.log('读画面出错：', e.message); }
  };
  if (WATCH) { const t0 = Date.now(); while (Date.now() - t0 < SECS * 1000) { await snap(); await sleep(1000); } console.log('存在', OUT); return; }

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'spire-try-'));
  const pet = {
    id: 'main', name: '测试', isMain: true, alive: true, avatar: () => null, say: t => console.log('她说：', t), noteRoom: () => {},
    models: { isSet: () => false },
    actAs: async ({ task, content, schema }) => {
      const out = execFileSync(process.execPath, [path.join(__dirname, 'fake-llm.js')], { input: `${task}\n\n${content}\n\nJSON Schema：${JSON.stringify(schema)}` }).toString();
      return { mood: '', ...JSON.parse(out) };
    },
  };
  const api = { dataDir: path.join(tmp, 'data'), syncDir: n => path.join(tmp, '_' + n), window: () => null, openWindow: () => null, pets: { list: () => [pet] }, on: () => {}, log: (...a) => console.log(...a), costOf: () => 0, quiet: () => false };
  const game = require('../plugins/games/spire/game')(api);
  game.setCfg({ url: URL, delay: 900, perMinute: 30, learn: false, jev: false, keepGoing: false });
  const t = await game.test(); console.log('测试连接：', t.text);
  game.start();
  const t0 = Date.now(); let lastT = 0;
  while (Date.now() - t0 < SECS * 1000) {
    await snap();
    const v = game.view();
    for (const e of v.log.filter(x => x.t > lastT)) { console.log(`[${e.kind}] ${e.text}`); if (e.kind === 'act' || e.kind === 'err') actions.push(e); }
    if (v.log.length) lastT = v.log[v.log.length - 1].t;
    if (!v.running) { console.log('停下了：', v.status || ''); break; }
    await sleep(1000);
  }
  game.stop();
  fs.writeFileSync(path.join(OUT, 'log.json'), JSON.stringify(game.view().log, null, 1));
  fs.writeFileSync(path.join(OUT, 'actions.json'), JSON.stringify(actions, null, 1));
  console.log('存在', OUT); process.exit(0);
})();
