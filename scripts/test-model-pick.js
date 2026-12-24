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
check('说明：连接 / 模型 · 努力度', MP.describe([claude, agy], { adapter: 'agy', model: 'gemini-4-carbon-high' }) === '反重力 / Gemini 4 Carbon · 高' && MP.describe([claude], { adapter: 'cc', model: '', effort: '' }) === 'Claude Code');
// ---------- 模型名的写法（用户 2026-12-04：不显示带横杠的代号） ----------
const names = { 'claude-opus-5-5': 'Opus 5.5', 'claude-sonnet-5-5': 'Sonnet 5.5', 'claude-fable-5-2': 'Fable 5.2', 'claude-opus-5[1m]': 'Opus 5 [1m]', 'gpt-6.2-sol': 'GPT-6.2 Sol', 'gemini-4-carbon': 'Gemini 4 Carbon', 'gemini-helium': 'Gemini Helium', 'gemini-nano-banana-3': 'Gemini Nano Banana 3', 'deepseek-v4.1-flash': 'DeepSeek V4.1 Flash', 'jev-1.14': 'Jev 1.14', 'typesafe/jev': 'Jev', 'my-own-model': 'my-own-model', auto: 'auto', '': '' };
const wrong = Object.entries(names).filter(([id, n]) => MP.modelName(id) !== n).map(([id]) => `${id} → ${MP.modelName(id)}`);
check('模型名：家族 + 版本号', !wrong.length, wrong);
check('模型名：连接自己给的别名优先', MP.nameIn({ modelNames: { opus: 'Opus 5.5' } }, 'opus') === 'Opus 5.5' && MP.nameIn({ modelNames: {} }, 'opus') === 'opus' && MP.nameIn(null, 'claude-haiku-5-5') === 'Haiku 5.5');
// ---------- 新旧和单价（2026-12-24：Opus 5.6 被前缀匹配错按 Opus 5 的 5/25 算；nano-banana 被当成旧的聊天模型藏起来） ----------
{
  const C = require('../src/core/model-catalog'), P = require('../src/core/prices');
  const T = Date.parse('2026-12-24'), T27 = Date.parse('2027-01-02');
  check('新模型的单价', eq(['claude-opus-5-6', 'claude-sonnet-5-6[1m]', 'gpt-6.3-astra', 'gemini-helium', 'jev-latest', 'jev-1.16'].map(m => P.priceOf(m, {}, T)), [[4, 20], [2, 10], [8, 40], [1.5, 7.5], [0.042, 0], [0.021, 0]]));
  check('Jev 1.16 的半价到 2026 年底', eq(P.priceOf('jev-1.16.0', {}, T27), [0.042, 0]));
  check('新旧：没有版本号的 Helium 算最新，上一代算旧的', eq(['gemini-helium', 'gemini-helium-high', 'claude-opus-5-6', 'claude-opus-5', 'gpt-6.2-astra', 'gpt-6.2-sol'].map(C.classify), ['latest', 'latest', 'latest', 'old', 'old', 'latest']));
  check('Antigravity 的 Claude 只到 5.5：不当旧模型藏起来', eq(['claude-opus-5-5-high', 'claude-sonnet-5-5-low'].map(C.classify), ['latest', 'latest']));
  check('别名 opus / sonnet 显示成最新一代', eq(C.aliasNames(['opus', 'sonnet', 'haiku']), { opus: 'Opus 5.6', sonnet: 'Sonnet 5.6', haiku: 'Haiku 5.5' }));
  check('画图模型不分新旧，不会被藏起来', ['gemini-nano-banana-3', 'gemini-3.1-flash-image', 'gpt-image-2'].every(m => C.classify(m) === 'other'));
}
check('说明：连接不在了用调用方给的话', MP.describe([claude], { adapter: 'gone' }, '跟她的语言模型') === '跟她的语言模型');

// ---------- 自己填的、列表里没有的模型（审查 #1） ----------
check('反重力：自己填的不带后缀的名字原样存，不硬加努力度', eq(MP.toValue(agy, 'agy', 'my-model', ''), { adapter: 'agy', model: 'my-model', effort: '' }) && MP.toView(agy, { model: 'my-model' }).base === 'my-model');
check('反重力：自己填的模型选了哪档就加哪档（列表外的档位也行）', MP.toValue(agy, 'agy', 'claude-opus-9', 'xhigh').model === 'claude-opus-9-xhigh');
check('反重力：旧设置里列表上没有的那档，没改就照原样留着', MP.toValue(agy, 'agy', 'gemini-4-neon', 'low', 'low').model === 'gemini-4-neon-low' && MP.toValue(agy, 'agy', 'gemini-4-neon', 'low').model === 'gemini-4-neon-medium');
check('在不在列表里', MP.listed(agy, 'gemini-4-neon') && MP.listed(agy, 'auto') && !MP.listed(agy, 'my-model') && !MP.listed(agy, ''));

// ---------- 同一个模型换一档努力度（审查 #2 #4） ----------
const openai = { id: 'oa', name: '兼容 API', models: ['vendor-high'], efforts: ['low', 'medium', 'high', 'xhigh'] };
check('换一档：普通连接不动模型名（名字叫 xxx-high 也不动），只传连接支持的档', eq(MP.applyEffort(openai, 'vendor-high', 'low'), { model: 'vendor-high', effort: 'low' }) && eq(MP.applyEffort(openai, 'vendor-high', 'max'), { model: 'vendor-high', effort: '' }) && eq(MP.applyEffort(ollama, 'llama4', 'high'), { model: 'llama4', effort: '' }));
check('换一档：反重力换名字后面那档', eq(MP.applyEffort(agy, 'gemini-4-carbon-high', 'low'), { model: 'gemini-4-carbon-low', effort: '' }));
check('换一档：列表里没有这个组合就不动（Argon 只有中档）', MP.applyEffort(agy, 'gemini-4-argon-medium', 'low').model === 'gemini-4-argon-medium' && MP.applyEffort(agy, 'auto', 'low').model === 'auto');
check('换一档：自己填的模型直接换；没给档位不动', MP.applyEffort(agy, 'claude-opus-9-high', 'low').model === 'claude-opus-9-low' && MP.applyEffort(agy, 'gemini-4-carbon-high', '').model === 'gemini-4-carbon-high' && MP.applyEffort(null, 'x', 'low').effort === '');
check('这个值还能换哪几档', eq(MP.effortsOfValue([agy, claude], { adapter: 'agy', model: 'gemini-4-argon-medium' }), ['medium']) && eq(MP.effortsOfValue([agy, claude], { adapter: 'cc', model: 'opus' }), claude.efforts) && eq(MP.effortsOfValue([agy], { adapter: 'agy', model: 'auto' }), []) && eq(MP.effortsOfValue([agy], null), []) && eq(MP.effortsOfValue([agy], { adapter: 'gone' }), []));

// ---------- 控件本身（一个够用的假页面） ----------
function fakeDoc() {
  const mk = tag => {
    const el = { tagName: tag.toUpperCase(), children: [], attrs: {}, hidden: false, disabled: false, className: '', isConnected: true, _v: '',
      setAttribute(k, v) { this.attrs[k] = String(v); }, getAttribute(k) { return this.attrs[k]; }, focus() {},
      append(...xs) { this.children.push(...xs); },
      replaceChildren(...xs) { this.children = xs; if (tag === 'select') this._v = (this.options.find(o => !o.disabled) || { value: '' }).value; },
      get options() { return this.children.flatMap(c => (c.tagName === 'OPTGROUP' ? c.children : [c])); } };
    // 下拉框：设一个不在选项里的值，就是什么都没选中（和浏览器一样）
    Object.defineProperty(el, 'value', { get() { return this._v; }, set(v) { this._v = tag !== 'select' || this.options.some(o => o.value === v) ? String(v) : ''; this.none = tag === 'select' && !this.options.some(o => o.value === v); } });
    return el;
  };
  return { createElement: mk };
}
const parts = pick => { const [conn, model, input, effort] = pick.el.children; return { conn, model, input, effort }; };
const efforts = pick => parts(pick).effort.options.map(o => o.value);
const choose = (sel, v) => { sel.value = v; sel.onchange(); };
const type = (pick, text) => { const P = parts(pick); choose(P.model, MP.CUSTOM); P.input.value = text; P.input.onchange(); };
const wait = () => new Promise(r => setTimeout(r, 5));

(async () => {
  {
    const pick = MP.create({ document: fakeDoc(), conns: [agy, claude], value: { adapter: 'agy', model: 'gemini-4-carbon-medium' } });
    type(pick, 'claude-opus-5-5-high');
    check('控件：反重力手填带后缀的完整名字，按填的那档存，不再多拼一档', pick.get().model === 'claude-opus-5-5-high' && parts(pick).effort.value === 'high', pick.get());
    type(pick, 'gemini-4-carbon-medium'); type(pick, 'claude-opus-5-5-xhigh');
    check('控件：反重力手填带着列表里没有的那档（xhigh）：照填的存，不悄悄换成别的档', pick.get().model === 'claude-opus-5-5-xhigh', pick.get());
    type(pick, 'my-model');
    check('控件：反重力手填不带后缀的名字原样存，努力度多一项「不加」', pick.get().model === 'my-model' && efforts(pick)[0] === '' && parts(pick).effort.value === '', { v: pick.get(), e: efforts(pick) });
    choose(parts(pick).effort, 'low');
    check('控件：自己填的模型再选一档，拼在后面', pick.get().model === 'my-model-low');
    choose(parts(pick).effort, '');
    check('控件：选回「不加」，名字恢复原样', pick.get().model === 'my-model');
  }
  {
    // 旧设置：gemini-4-neon-low，现在的列表里 neon 只有 medium / high
    const pick = MP.create({ document: fakeDoc(), conns: [agy], value: { adapter: 'agy', model: 'gemini-4-neon-low' } }), P = parts(pick);
    check('控件：列表里没有的那档照样显示成存着的那档，不显示成别的', P.effort.value === 'low' && efforts(pick).join() === 'low,medium,high' && pick.get().model === 'gemini-4-neon-low', { shown: P.effort.value, e: efforts(pick) });
    choose(P.effort, 'high');
    check('控件：改选列表里的档位后，那档旧的不再列', pick.get().model === 'gemini-4-neon-high' && (pick.set(pick.get()), efforts(pick).join() === 'medium,high'));
  }
  {
    // 两个控件用同一个连接：实时列表只问一次，两个都拿到（审查 #8）
    let asked = 0, fail = true;
    const listModels = async () => { asked++; await wait(); if (fail) throw new Error('断网'); return { live: ['claude-new-1'], tags: { 'claude-new-1': 'latest' } }; };
    const mkPick = () => MP.create({ document: fakeDoc(), conns: [claude], value: { adapter: 'cc', model: 'opus' }, listModels });
    const a = mkPick(), b = mkPick(); await wait(); await wait();
    check('控件：实时列表没拿到，不留空记录', asked === 1 && !parts(a).model.options.some(o => o.value === 'claude-new-1'));
    fail = false; a.set(a.get()); b.set(b.get()); await wait(); await wait();
    const has = p => parts(p).model.options.some(o => o.value === 'claude-new-1');
    check('控件：下次再试一次就拿到了，同一个连接的两个控件都列出新模型，而且只问了一次', asked === 2 && has(a) && has(b), { asked, a: has(a), b: has(b) });
    const c = mkPick(); await wait();
    check('控件：之后新建的控件直接用存着的结果', asked === 2 && has(c));
    {
      // 主进程把「这次没问到」报成空列表 + failed：也不记下来，重开再问一次
      let n = 0; const lm = async () => { n++; await wait(); return n === 1 ? { live: [], tags: {}, failed: true } : { live: ['m-new'], tags: {} }; };
      const p1 = MP.create({ document: fakeDoc(), conns: [{ ...claude, id: 'cc-f' }], value: { adapter: 'cc-f', model: 'opus' }, listModels: lm });
      await wait(); await wait(); p1.set(p1.get()); await wait(); await wait();
      check('控件：实时列表这次没问到（空列表 + failed）不当成问到了，重开再问', n === 2 && parts(p1).model.options.some(o => o.value === 'm-new'), n);
    }
    // 等结果的时候控件已经不在页面上了：不去动它
    const gone = MP.create({ document: fakeDoc(), conns: [{ ...claude, id: 'cc2' }], value: { adapter: 'cc2', model: 'opus' }, listModels: async () => { await wait(); return { live: ['x-live'], tags: {} }; } });
    gone.el.isConnected = false; const before = parts(gone).model.children; await wait(); await wait();
    check('控件：已经移出页面的控件，结果回来也不重画', parts(gone).model.children === before);
  }
  {
    // 连接 id、模型名撞上对象自带的属性名（审查 #12）
    const odd = { id: 'constructor', name: '怪名字', models: ['toString', 'm1'], efforts: ['low'] };
    let ok = true, pick = null;
    try { pick = MP.create({ document: fakeDoc(), conns: [odd], value: { adapter: 'constructor', model: 'toString' }, listModels: async () => ({ live: [], tags: {} }) }); await wait(); } catch (e) { ok = e.message; }
    check('控件：连接叫 constructor、模型叫 toString 也照常画', ok === true && parts(pick).model.value === 'toString' && parts(pick).model.options.some(o => o.value === 'm1'), ok);
  }
  {
    // 假选项的努力度按它实际跟的模型列（审查 #4）；换连接后选「默认模型」（审查 #11）
    const follow = { chat: { adapter: 'agy', model: 'gemini-4-argon-medium' }, idle: { adapter: 'cc', model: 'haiku' } };
    const pick = MP.create({ document: fakeDoc(), conns: [agy, claude], value: { adapter: 'chat', model: '', effort: 'high' }, lead: [['chat', '跟语言模型'], ['idle', '跟待机模型']], leadEfforts: k => MP.effortsOfValue([agy, claude], follow[k]) });
    check('控件：跟她的模型时，努力度只列那个模型真有的几档', efforts(pick).join() === ',medium' && parts(pick).effort.value === '', efforts(pick));
    choose(parts(pick).conn, 'idle');
    check('控件：换成跟待机模型，档位跟着换', efforts(pick).join() === ',low,medium,high,xhigh,max');
    const tool = MP.create({ document: fakeDoc(), conns: [agy, claude], value: { adapter: 'agy', model: 'gemini-4-neon-high' }, switchTo: 'default' });
    choose(parts(tool).conn, 'cc');
    check('控件：switchTo default 时换连接不替用户定模型', eq(tool.get(), { adapter: 'cc', model: '', effort: '' }), tool.get());
    const plain = MP.create({ document: fakeDoc(), conns: [agy, claude], value: { adapter: 'agy', model: 'gemini-4-neon-high' } });
    choose(parts(plain).conn, 'cc');
    check('控件：平常换连接自动选第一个常用模型', plain.get().model === 'sonnet');
  }
  {
    // 服务商实时列表里的模型（反重力 agy models 报出来的）：不带档位的原样存，带档位的按它真有的几档
    const pick = MP.create({ document: fakeDoc(), conns: [{ ...agy, id: 'agy-live' }], value: { adapter: 'agy-live', model: 'gemini-4-neon-high' }, listModels: async () => ({ live: ['orchestrator-neon', 'gemini-5-x-low', 'gemini-5-x-xhigh'], tags: {} }) });
    await wait(); await wait();
    choose(parts(pick).model, 'orchestrator-neon');
    check('控件：实时列表里不带档位的模型原样存，不拼努力度', pick.get().model === 'orchestrator-neon' && parts(pick).effort.disabled === true, pick.get());
    choose(parts(pick).model, 'gemini-5-x');
    check('控件：实时列表里带档位的新模型，只列它真有的几档', efforts(pick).join() === 'low,xhigh' && pick.get().model === 'gemini-5-x-low', { e: efforts(pick), v: pick.get() });
  }
  console.log(failed ? `\n${failed} 项失败` : '\n全部通过');
  process.exit(failed ? 1 : 0);
})();
