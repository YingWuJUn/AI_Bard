// 爬塔和星露谷共用的「出手用哪个模型」（plugins/games/play-model.js）+ 核心里同一件事换一档努力度（ModelHub.effortUse）。
// 重点是旧设置：打开设置、什么都不改再存，存的东西和实际发出去的模型、努力度都不能变。
// node scripts/test-play-model.js
const fs = require('fs'), os = require('os'), path = require('path');
const PM = require('../plugins/games/play-model');
const MP = require('../src/renderer/model-pick');
const { ModelHub, describeConnection, EFFORTS } = require('../src/core/models');
const adapters = require('../src/core/adapters');
let failed = 0; const check = (name, ok, extra) => { console.log((ok ? '通过 ' : '失败 ') + name + (ok || extra === undefined ? '' : `：${JSON.stringify(extra)}`)); if (!ok) failed++; };
const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);

const st = {
  providers: [
    { id: 'agy', name: '反重力', type: 'cli-agy', options: {} },
    { id: 'agy-old', name: '反重力（自己包的命令）', type: 'cli-agy', options: { args: '--model {model} --effort {effort} -p {prompt}' } },
    { id: 'oa', name: '兼容 API', type: 'openai-api', options: {} },
    { id: 'cx', name: 'Codex', type: 'codex-cli', options: {} },
    { id: 'cc', name: 'Claude Code', type: 'cli-claude', options: {} },
    { id: 'ol', name: 'Ollama', type: 'ollama', options: {} },
  ],
  models: { chat: { adapter: 'agy', model: 'gemini-4-carbon-high' }, idle: { adapter: 'oa', model: 'vendor-high' } },
  showOldModels: false,
};
const hub = new ModelHub({ get: k => st[k] }, fs.mkdtempSync(path.join(os.tmpdir(), 'play-model-')));
const p = { models: hub }, conns = hub.chatConnections();
const use = (cfg, extra) => PM.effortUseOf(cfg, p, extra).use || null;
// 设置窗口里走一遍：存的设置 → 控件的值 → 再存回去
const reopen = cfg => ({ ...cfg, ...PM.fromPick(PM.toPick(cfg, conns), conns, cfg) });

// ---------- 连接说明 ----------
check('全部档位里有 ultra', EFFORTS.includes('ultra') && PM.EFFORTS === EFFORTS);
check('反重力：努力度在名字里；自己的参数模板里单独写了 {effort} 的旧连接照普通连接算', hub.connection('agy').effortInName === true && hub.connection('agy-old').effortInName === false && hub.connection('agy-old').efforts.includes('high'));
check('连接不在了是 null', hub.connection('gone') === null);
{
  // 能不能用要翻磁盘：短时间里只查一次，打开设置（fresh）才重新查
  let n = 0; const a = { ...adapters.get('cli-claude'), available: () => { n++; return true; } }, pr = { id: 'probe', name: 'x', type: 'cli-claude', options: {} };
  describeConnection(pr, a); describeConnection(pr, a); describeConnection(pr, a);
  const once = n; describeConnection(pr, a, { fresh: true });
  check('能不能用：连着问只查一次，设置页重新查', once === 1 && n === 2, { once, n });
}
check('插件窗口也拿得到「哪些算旧模型、列不列旧模型」', (i => i && typeof i.tags === 'object' && i.showOld === false && Object.keys(i.tags).length > 5)(hub.pickInfo(conns)));

// ---------- 调用时实际发什么 ----------
check('跟她的模型、没单独设努力度：照平常调用', eq(PM.effortUseOf({ model: 'chat', play: { adapter: '' }, effort: '' }, p), {}));
check('跟她的模型（反重力）+ 低：换的是名字后面那档', eq(use({ model: 'chat', effort: 'low' }), { adapter: 'agy', model: 'gemini-4-carbon-low' }));
check('跟她的待机模型（兼容 API）+ 低：名字不动，努力度单独传', eq(use({ model: 'idle', effort: 'low' }), { adapter: 'oa', model: 'vendor-high', effort: 'low' }));
check('单独选的普通连接：名字叫 vendor-high 也不拆、不换', eq(use({ play: { adapter: 'oa', model: 'vendor-high' }, effort: '' }), { adapter: 'oa', model: 'vendor-high' }) && eq(use({ play: { adapter: 'oa', model: 'vendor-high' }, effort: 'low' }), { adapter: 'oa', model: 'vendor-high', effort: 'low' }));
check('Codex 的 ultra 一路传到调用', eq(use({ play: { adapter: 'cx', model: 'gpt-6.2-sol' }, effort: 'ultra' }), { adapter: 'cx', model: 'gpt-6.2-sol', effort: 'ultra' }) && PM.cleanEffort('ultra') === 'ultra' && PM.cleanUse({ adapter: 'cx', model: ' m ', effort: 'ultra' }).effort === 'ultra' && PM.cleanEffort('turbo') === '');
check('连接不支持的档位不传', eq(use({ play: { adapter: 'ol', model: 'llama4' }, effort: 'high' }), { adapter: 'ol', model: 'llama4' }) && eq(use({ play: { adapter: 'oa', model: 'm' }, effort: 'ultra' }), { adapter: 'oa', model: 'm' }));
check('反重力单独的模型 + 小怪战另一档：目录里有这个组合才换', use({ play: { adapter: 'agy', model: 'gemini-4-neon-medium' }, effort: 'medium' }, 'low').model === 'gemini-4-neon-low' && use({ play: { adapter: 'agy', model: 'claude-opus-5-5-high' }, effort: 'high' }, 'xhigh').model === 'claude-opus-5-5-high');
check('小怪战那档在现在的模型上用不了（设好以后换了模型）：退回平常出手那档，不把它盖掉', eq(use({ model: 'chat', effort: 'low' }, 'xhigh'), { adapter: 'agy', model: 'gemini-4-carbon-low' }) && eq(use({ model: 'chat', effort: 'low' }, 'medium'), { adapter: 'agy', model: 'gemini-4-carbon-medium' }));
check('旧的反重力连接（{effort} 分开传）：努力度单独传，名字不动', eq(use({ play: { adapter: 'agy-old', model: 'gemini-4-carbon' }, effort: 'high' }), { adapter: 'agy-old', model: 'gemini-4-carbon', effort: 'high' }));
check('单独选的连接被删了：照原样交出去，由调用那边报「找不到连接」', eq(use({ play: { adapter: 'gone', model: 'm' }, effort: 'low' }), { adapter: 'gone', model: 'm' }));
check('她自己的模型都没设：照平常调用', eq(PM.effortUseOf({ model: 'chat', effort: 'low' }, { models: new ModelHub({ get: k => ({ providers: [], models: {} })[k] }, os.tmpdir()) }), {}));

// ---------- 设置窗口：打开再存，什么都不变 ----------
{
  const old = { model: 'chat', play: { adapter: 'oa', model: 'vendor-high' }, effort: '' };
  check('旧设置：兼容 API 的 vendor-high、没设努力度，打开再存不会多出 effort: high', eq(reopen(old), old), reopen(old));
  const agyOld = { model: 'chat', play: { adapter: 'agy', model: 'gemini-4-neon-medium' }, effort: 'low' };
  const again = reopen(agyOld);
  check('旧设置：反重力 neon-medium + 低，控件上显示实际用的 neon-low，存回去调用结果不变', PM.toPick(agyOld, conns).model === 'gemini-4-neon-low' && use(again).model === use(agyOld).model && again.effort === 'low', again);
  const follow = { model: 'idle', play: { adapter: '', model: '' }, effort: 'high' };
  check('旧设置：跟待机模型 + 高，原样', eq(reopen(follow), follow));
  const cx = { model: 'chat', play: { adapter: 'cx', model: 'gpt-6.2-sol' }, effort: 'ultra' };
  check('旧设置：Codex + ultra，原样', eq(reopen(cx), cx));
  const sep = { model: 'chat', play: { adapter: 'agy-old', model: 'gemini-4-carbon' }, effort: 'high' };
  check('旧设置：{effort} 分开传的反重力连接，努力度不丢', eq(reopen(sep), sep) && eq(PM.toPick(sep, conns), { adapter: 'agy-old', model: 'gemini-4-carbon', effort: 'high' }));
}
{
  const follows = PM.follows(hub);
  check('跟她的模型：各是哪个连接、哪个模型', eq(follows, { chat: { adapter: 'agy', model: 'gemini-4-carbon-high' }, idle: { adapter: 'oa', model: 'vendor-high' } }));
  check('能换哪几档按实际的模型列', eq(PM.effortsOf({ adapter: 'chat' }, conns, follows), ['low', 'medium', 'high']) && eq(PM.effortsOf({ adapter: 'idle' }, conns, follows), ['low', 'medium', 'high', 'xhigh']) && PM.effortsOf({ adapter: 'cx', model: 'gpt-6.2-sol' }, conns, follows).includes('ultra') && eq(PM.effortsOf({ adapter: 'ol', model: 'llama4' }, conns, follows), []));
  check('没设的角色：跟不上，没有档位可选', eq(PM.follows(new ModelHub({ get: k => ({ providers: [], models: {} })[k] }, os.tmpdir())), { chat: null, idle: null }) && eq(PM.effortsOf({ adapter: 'chat' }, conns, { chat: null }), []));
}

// ---------- 找思路 / 请教用哪个连接 ----------
{
  const list = hub.searchConnections(), auto = l => l.find(c => c.type === 'cli-claude') || l[0];
  check('没选：自动挑', PM.pickConn(list, { adapter: '' }, auto).conn.id === 'cc' && PM.pickConn(list, null, auto).gone === false);
  check('选了「不用」：不挑', eq(PM.pickConn(list, { adapter: 'off' }, auto), { conn: null, gone: false }));
  check('明确选的连接还在：用它', PM.pickConn(conns, { adapter: 'ol' }, auto).conn.id === 'ol');
  check('明确选的连接不在了：不换别的，说它不在了', eq(PM.pickConn(conns, { adapter: 'deleted', model: 'llama4' }, auto), { conn: null, gone: true }));
  check('旧设置「自动 + 指定模型」：显示时算到现在自动选中的连接上，模型留着', eq(PM.pinAuto({ adapter: '', model: 'haiku' }, { id: 'cc' }), { adapter: 'cc', model: 'haiku', effort: '' }) && PM.pinAuto({ adapter: '', model: '' }, { id: 'cc' }) === null && PM.pinAuto({ adapter: 'cc', model: 'haiku' }, { id: 'cc' }) === null && PM.pinAuto({ adapter: '', model: 'haiku' }, null) === null);
}
{
  // 爬塔的找思路：真的走一遍
  const makeResearch = require('../plugins/games/spire/research');
  const mk = search => { const cfg = { search, searchAuto: true, searchPerRun: 3 }; let saved = 0; const r = makeResearch({ models: () => hub, cfg: () => cfg, saveCfg: () => { saved++; }, getNotes: () => ({ lessons: [] }), saveNotes() {}, withNotes: async fn => fn(), add() {}, push() {} }); return { r, cfg, saved: () => saved }; };
  const legacy = mk({ adapter: '', model: 'haiku' });
  check('找思路：旧的「自动 + haiku」还是自动（现在挑中 Claude Code），不写死到这个连接上、不存盘', legacy.r.view().conn.id === 'cc' && eq(legacy.cfg.search, { adapter: '', model: 'haiku' }) && legacy.saved() === 0);
  check('设置窗口里把它显示成现在挑中的连接 + 那个模型（看得见、改得了）', eq(PM.pinAuto(legacy.cfg.search, legacy.r.view().conn), { adapter: 'cc', model: 'haiku', effort: '' }));
  const gone = mk({ adapter: 'deleted', model: 'llama4', effort: '' });
  const v = gone.r.view(), asked = gone.r.ask('怎么打', '', { auto: false });
  check('找思路：选的连接被删了，不换别的连接，提示重新选', v.conn === null && v.gone === true && asked.ok === false && /已经不在了/.test(asked.text), { v, asked });
  check('找思路：没选连接也没有能联网的：照旧提示去加连接', (x => x.conn === null && !x.gone)(makeResearch({ models: () => null, cfg: () => ({ search: {} }), getNotes: () => ({}), saveNotes() {}, withNotes: async fn => fn(), add() {}, push() {} }).view()));
}

console.log(failed ? `\n${failed} 项失败` : '\n全部通过');
process.exit(failed ? 1 : 0);
