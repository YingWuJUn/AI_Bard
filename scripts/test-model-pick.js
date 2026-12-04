// 选模型控件（src/renderer/model-pick.js）不碰页面的那一半：存的值和界面上三样之间怎么换。
// node scripts/test-model-pick.js（界面部分在 scripts/e2e-model-pick.js）
const MP = require('../src/renderer/model-pick');
let failed = 0; const check = (name, ok, extra) => { console.log((ok ? '通过 ' : '失败 ') + name + (ok || extra === undefined ? '' : `：${JSON.stringify(extra)}`)); if (!ok) failed++; };
const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);

const claude = { id: 'cc', name: 'Claude Code', models: ['sonnet', 'haiku', 'opus'], efforts: ['low', 'medium', 'high', 'xhigh', 'max'] };
const ollama = { id: 'ol', name: 'Ollama', models: ['llama4'], efforts: [] };
const agy = { id: 'agy', name: '反重力', effortInName: true, efforts: [], models: ['gemini-4-carbon-high', 'gemini-4-carbon-medium', 'gemini-4-carbon-low', 'gemini-4-neon-high', 'gemini-4-neon-medium', 'gemini-4-argon-medium', 'auto'] };

// ---------- 模型名里的努力度 ----------
check('拆后缀', eq(MP.splitEffort('gemini-4-carbon-high'), ['gemini-4-carbon', 'high']) && eq(MP.splitEffort('claude-opus-5-5'), ['claude-opus-5-5', '']) && eq(MP.splitEffort(''), ['', '']));
check('只有后缀的名字不拆（-high 本身不是一个模型）', eq(MP.splitEffort('-high'), ['-high', '']));
check('拼回去', MP.joinEffort('gemini-4-neon', 'medium') === 'gemini-4-neon-medium' && MP.joinEffort('gemini-4-neon', '') === 'gemini-4-neon' && MP.joinEffort('', 'high') === '');
check('努力度的叫法：中文 + 原名', MP.effortLabel('xhigh') === '很高 xhigh' && MP.effortLabel('off') === 'off');

// ---------- 列表 ----------
check('普通连接：模型原样列、努力度按连接', eq(MP.basesOf(claude, claude.models), claude.models) && eq(MP.effortsFor(claude, 'opus'), claude.efforts));
check('不分努力度的连接', eq(MP.effortsFor(ollama, 'llama4'), []) && eq(MP.effortsFor(null, 'x'), []));
check('反重力：模型名去掉后缀、去重', eq(MP.basesOf(agy, agy.models), ['gemini-4-carbon', 'gemini-4-neon', 'gemini-4-argon', 'auto']));
check('反重力：每个模型只列它真有的几档，按低到高排', eq(MP.effortsFor(agy, 'gemini-4-carbon'), ['low', 'medium', 'high']) && eq(MP.effortsFor(agy, 'gemini-4-argon'), ['medium']));
check('反重力：auto 这种不带后缀的不分努力度', eq(MP.effortsFor(agy, 'auto'), []));
check('反重力：自己填的模型给低中高三档', eq(MP.effortsFor(agy, 'gemini-5-x'), ['low', 'medium', 'high']) && eq(MP.effortsFor(agy, ''), []));
check('换连接后默认选第一个不是旧模型的', MP.firstModel(claude, claude.models, m => m === 'sonnet') === 'haiku' && MP.firstModel(agy, agy.models) === 'gemini-4-carbon' && MP.firstModel(ollama, []) === '');

// ---------- 存的值 ↔ 界面 ----------
check('普通连接：存什么显示什么', eq(MP.toView(claude, { adapter: 'cc', model: 'opus', effort: 'high' }), { adapter: 'cc', base: 'opus', effort: 'high' }));
check('普通连接：连接不认的努力度不显示、不保存', MP.toView(claude, { adapter: 'cc', model: 'opus', effort: 'ultra' }).effort === '' && MP.toValue(ollama, 'ol', 'llama4', 'high').effort === '');
check('普通连接：保存 { adapter, model, effort }', eq(MP.toValue(claude, 'cc', 'opus', 'low'), { adapter: 'cc', model: 'opus', effort: 'low' }) && eq(MP.toValue(claude, 'cc', '', ''), { adapter: 'cc', model: '', effort: '' }));
check('反重力：显示时拆成模型和努力度', eq(MP.toView(agy, { adapter: 'agy', model: 'gemini-4-carbon-high', effort: '' }), { adapter: 'agy', base: 'gemini-4-carbon', effort: 'high' }));
check('反重力：保存时拼回一个模型名，effort 留空', eq(MP.toValue(agy, 'agy', 'gemini-4-carbon', 'low'), { adapter: 'agy', model: 'gemini-4-carbon-low', effort: '' }));
check('反重力：没选努力度就用中档', MP.toValue(agy, 'agy', 'gemini-4-neon', '').model === 'gemini-4-neon-medium');
check('反重力：这个模型没有选的那一档，换成它有的', MP.toValue(agy, 'agy', 'gemini-4-argon', 'high').model === 'gemini-4-argon-medium');
check('反重力：auto 原样', eq(MP.toView(agy, { adapter: 'agy', model: 'auto' }), { adapter: 'agy', base: 'auto', effort: '' }) && MP.toValue(agy, 'agy', 'auto', 'high').model === 'auto');
check('反重力：默认模型（空）不拼努力度', eq(MP.toValue(agy, 'agy', '', 'high'), { adapter: 'agy', model: '', effort: '' }));
check('来回一遍不变', ['gemini-4-carbon-high', 'gemini-4-neon-medium', 'auto', ''].every(m => { const s = MP.toView(agy, { adapter: 'agy', model: m }); return MP.toValue(agy, 'agy', s.base, s.effort).model === m; }));
check('连接不在了：只留连接 id', eq(MP.toValue(null, 'gone', 'x', 'high'), { adapter: 'gone', model: '', effort: '' }));

// ---------- 一句话说明 ----------
check('说明：连接 / 模型 · 努力度', MP.describe([claude, agy], { adapter: 'agy', model: 'gemini-4-carbon-high' }) === '反重力 / gemini-4-carbon · 高' && MP.describe([claude], { adapter: 'cc', model: '', effort: '' }) === 'Claude Code');
check('说明：连接不在了用调用方给的话', MP.describe([claude], { adapter: 'gone' }, '跟她的语言模型') === '跟她的语言模型');

console.log(failed ? `\n${failed} 项失败` : '\n全部通过');
process.exit(failed ? 1 : 0);
