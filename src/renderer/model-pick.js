// 统一的选模型控件：连接 + 模型 + 努力度，三个下拉框排成一行（用户 2026-12-04：所有选模型的地方用同一个控件）。
// 设置页和插件窗口都用它：<script src="…/src/renderer/model-pick.js"></script> 之后 window.ModelPick.create({...})。
// 这个文件前半段是不碰页面的纯函数，Node 里也能 require（scripts/test-model-pick.js）。
//
// 存的值永远是 { adapter, model, effort }：
//   adapter  连接 id；也可以是调用方给的「假选项」（比如 '' = 跟她自己的模型，'off' = 不用）
//   model    模型名；'' = 这个连接的默认模型
//   effort   努力度 low / medium / high / xhigh / max / ultra；'' = 模型自己的默认
// 有的连接把努力度写在模型名里（反重力：gemini-4-carbon-high）。这种连接界面上照样分成「模型」和「努力度」两个框，
// 存的时候再拼回一个模型名，effort 留空。
(function (root) {
  const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'];
  const EFFORT_NAMES = { low: '低', medium: '中', high: '高', xhigh: '很高', max: '最高', ultra: '极限' };
  const EFFORT_TIP = '努力度越高想得越久、回答越仔细，也越慢、越费 token（想的部分按输出算钱）。「默认」就是模型自己的默认。';
  const CUSTOM = '__custom__';
  const SUFFIX = /-(low|medium|high|xhigh|max|ultra)$/;
  const effortLabel = e => (EFFORT_NAMES[e] ? `${EFFORT_NAMES[e]} ${e}` : e);
  const byRank = (a, b) => EFFORTS.indexOf(a) - EFFORTS.indexOf(b);

  // 'gemini-4-carbon-high' → ['gemini-4-carbon', 'high']；没有后缀的原样返回、努力度为空
  function splitEffort(model) {
    const s = String(model || ''), m = SUFFIX.exec(s);
    return m && m.index > 0 ? [s.slice(0, m.index), m[1]] : [s, ''];
  }
  const joinEffort = (base, effort) => (base && effort ? `${base}-${effort}` : String(base || ''));

  // 这个连接要不要把努力度拆出模型名
  const inName = conn => !!(conn && conn.effortInName);

  // 模型列表里有哪些「不带努力度的名字」（顺序不变、去重）
  function basesOf(conn, models) {
    if (!inName(conn)) return [...new Set(models || [])];
    return [...new Set((models || []).map(m => splitEffort(m)[0]))];
  }

  // 这个连接下、这个模型能选哪些努力度
  //   普通连接：连接声明的那几档
  //   努力度在名字里的：列表里这个模型出现过的后缀；列表里没有这个模型（自己填的）就给低中高三档；模型本来就不带后缀（比如 auto）的不分
  function effortsFor(conn, base, models) {
    if (!conn) return [];
    if (!inName(conn)) return [...(conn.efforts || [])];
    const all = models || conn.models || [];
    const found = all.map(splitEffort).filter(([b, e]) => b === base && e).map(([, e]) => e);
    if (found.length) return [...new Set(found)].sort(byRank);
    if (all.includes(base)) return [];
    return base ? ['low', 'medium', 'high'] : [];
  }
  // 努力度在名字里的连接：这个模型在不在连接的列表里（不在就是自己填的，名字原样存，不硬加后缀）
  function listed(conn, base, models) {
    const all = models || (conn && conn.models) || [];
    return all.includes(base) || all.some(m => { const [b, e] = splitEffort(m); return b === base && !!e; });
  }

  // 存的值 → 界面上的三样：{ adapter, base, effort }
  function toView(conn, value) {
    const v = value || {};
    if (!inName(conn)) return { adapter: v.adapter || '', base: v.model || '', effort: (conn && (conn.efforts || []).includes(v.effort)) ? v.effort : '' };
    const all = conn.models || [];
    // 列表里就有这个完整名字、而且不带后缀（auto 这类）：不拆
    if (v.model && all.includes(v.model) && !splitEffort(v.model)[1]) return { adapter: v.adapter || '', base: v.model, effort: '' };
    const [base, e] = splitEffort(v.model);
    return { adapter: v.adapter || '', base, effort: e };
  }

  // 界面上的三样 → 存的值。keep：现在存着的那档努力度（旧设置里列表上已经没有的档位，没改就照原样留着）
  function toValue(conn, adapter, base, effort, keep) {
    if (!conn) return { adapter: adapter || '', model: '', effort: '' };
    if (!inName(conn)) return { adapter, model: base || '', effort: (conn.efforts || []).includes(effort) ? effort : '' };
    if (!base) return { adapter, model: '', effort: '' };
    // 自己填的、列表里没有的模型：选了哪档就加哪档，没选就原样存
    if (!listed(conn, base)) return { adapter, model: joinEffort(base, EFFORTS.includes(effort) ? effort : ''), effort: '' };
    const es = effortsFor(conn, base);
    if (!es.length) return { adapter, model: base, effort: '' };
    const e = es.includes(effort) || (effort && effort === keep) ? effort : es.includes('medium') ? 'medium' : es[0];
    return { adapter, model: joinEffort(base, e), effort: '' };
  }

  // 把一档努力度套到「连接 + 模型」上，得到真正发给模型的 { model, effort }（插件里「同一个模型、这件事换一档」用，比如爬塔的小怪战）：
  //   普通连接：模型名不动，努力度只在连接支持这档时才传
  //   努力度在名字里的：换掉名字后面那档，effort 留空。列表里的模型只换成列表里有的组合，没有就不动；自己填的模型直接换
  function applyEffort(conn, model, effort) {
    model = String(model || '');
    if (!conn) return { model, effort: '' };
    if (!inName(conn)) return { model, effort: (conn.efforts || []).includes(effort) ? effort : '' };
    const s = toView(conn, { model });
    if (!effort || !s.effort || !EFFORTS.includes(effort)) return { model, effort: '' };
    if (listed(conn, s.base) && !effortsFor(conn, s.base).includes(effort)) return { model, effort: '' };
    return { model: joinEffort(s.base, effort), effort: '' };
  }
  // 选了这个值以后还能换哪几档努力度（「跟她的语言模型」这类假选项：调用方先查出它实际是哪个连接、哪个模型）
  function effortsOfValue(conns, value) {
    const v = value || {}, conn = (conns || []).find(c => c.id === v.adapter);
    if (!conn) return [];
    if (!inName(conn)) return [...(conn.efforts || [])];
    const s = toView(conn, v);
    if (!s.effort) return [];
    return listed(conn, s.base) ? effortsFor(conn, s.base) : ['low', 'medium', 'high'];
  }

  // 换了连接以后默认选哪个模型：第一个不是旧模型的常用模型
  function firstModel(conn, models, isOld) {
    const bases = basesOf(conn, models);
    return bases.find(m => !isOld || !isOld(m)) || bases[0] || '';
  }

  // 模型名在界面上怎么写（用户 2026-12-04：不要带横杠的代号，写成「Opus 5.5」这样）。只改显示，存的、发给模型的还是原来的名字。
  //   claude-opus-5-5 → Opus 5.5，claude-3-5-sonnet-20241022 → Sonnet 3.5 (20241022)，gpt-6.2-sol → GPT-6.2 Sol，
  //   gemini-4-carbon → Gemini 4 Carbon，deepseek-v4.1-flash → DeepSeek V4.1 Flash，jev-1.14 → Jev 1.14；认不出的原样返回
  const VENDOR = /^(anthropic|openai|google|deepseek|typesafe)[/.]/i;
  const words = s => String(s || '').split('-').filter(Boolean).map(w => (/^(tts|api|hd|xl)$/i.test(w) ? w.toUpperCase() : w[0].toUpperCase() + w.slice(1))).join(' ');
  function modelName(id) {
    const raw = String(id == null ? '' : id);
    let m = raw.replace(VENDOR, ''), tail = '';
    const t = /(\[[^\]]*\]|:[a-z-]+)$/i.exec(m);
    if (t) { tail = ' ' + t[0]; m = m.slice(0, t.index); }
    const date = x => (x ? ` (${x})` : ''), rest = x => (x ? ' ' + words(x) : '');
    let r;
    if ((r = /^claude-([a-z]+)-(\d+)(?:[-.](\d)(?!\d))?(?:-(\d{8}|\d{4}-\d{2}-\d{2}))?(?:-(.+))?$/i.exec(m))) return `${words(r[1])} ${r[2]}${r[3] ? '.' + r[3] : ''}${rest(r[5])}${date(r[4])}${tail}`;
    if ((r = /^claude-(\d+)(?:[-.](\d)(?!\d))?-([a-z]+)(?:-(\d{8}|\d{4}-\d{2}-\d{2}))?(?:-(.+))?$/i.exec(m))) return `${words(r[3])} ${r[1]}${r[2] ? '.' + r[2] : ''}${rest(r[5])}${date(r[4])}${tail}`;
    if ((r = /^gpt-(\d+(?:\.\d+)?)(?:-(.+))?$/i.exec(m))) return `GPT-${r[1]}${rest(r[2])}${tail}`;
    if ((r = /^gemini-(\d+(?:\.\d+)?)(?:-(.+))?$/i.exec(m))) return `Gemini ${r[1]}${rest(r[2])}${tail}`;
    if ((r = /^gemini-([a-z].*)$/i.exec(m))) return `Gemini ${words(r[1])}${tail}`;   // 没有版本号的：gemini-helium、gemini-nano-banana-3
    if ((r = /^deepseek-(.+)$/i.exec(m))) return `DeepSeek${rest(r[1].replace(/^v(?=\d)/i, 'V'))}${tail}`;
    if ((r = /^jev(?:-(.+))?$/i.exec(m))) return `Jev${rest(r[1])}${tail}`;
    return raw;
  }
  // 这个连接里的模型怎么写：连接自己给了名字的（Claude Code 的 opus / sonnet 这类别名 → Opus 5.5）用它的
  const nameIn = (conn, m) => (conn && conn.modelNames && Object.prototype.hasOwnProperty.call(conn.modelNames, m) ? conn.modelNames[m] : modelName(m));

  // 一句话说清选的是什么（列表、提示里用）：「Antigravity / Gemini 4 Carbon · 高」
  function describe(conns, value, fallback) {
    const v = value || {}, conn = (conns || []).find(c => c.id === v.adapter);
    if (!conn) return fallback || '';
    const s = toView(conn, v);
    return conn.name + (s.base ? ' / ' + nameIn(conn, s.base) : '') + (s.effort ? ' · ' + (EFFORT_NAMES[s.effort] || s.effort) : '');
  }

  // 连接 id → { live: [], tags: {}, pending: Promise }（服务商实时列表，一个窗口里只问一次；同一个连接的几个控件等同一份结果）。
  // 用 Map：连接 id 是用户数据，叫 constructor 这类名字的也不能撞上对象自带的属性
  const liveCache = new Map();
  const own = (o, k) => (o && Object.prototype.hasOwnProperty.call(o, k) ? o[k] : undefined);

  // opts：
  //   conns      [{ id, name, models, imageModels?, efforts, effortInName?, available?, note? }]
  //   value      { adapter, model, effort }
  //   lead       [[值, 文字]] 放在连接列表最前面的假选项，比如 [['', '跟她的语言模型']]；选了假选项时模型和努力度两个框收起来
  //   tail       [[值, 文字]] 放在最后面的假选项，比如 [['off', '不用']]
  //   leadEfforts 选了假选项时努力度那个框也能选（比如「跟她的语言模型」但这里想得更省）：给能选的几档，
  //              或者函数 假选项的值 → 能选的几档（按它实际跟的那个连接和模型算，见 effortsOfValue）；leadEffortFirst 第一项的文字
  //   switchTo   'default'：换连接以后模型选「默认模型」（工作室：每个工具有自己设好的默认模型，别替用户定成列表第一个）
  //   label      给读屏用的名字，比如「爬塔出手」
  //   kind       'image' 时列画图模型、不显示努力度
  //   noEffort   不显示努力度那个框
  //   hideConn   不显示连接那个框（连接已经定死的地方，比如语音助手办事只用 Claude Code）
  //   listModels 异步函数 连接id → { live, tags }：服务商提供的全部模型（可选）
  //   tags       模型名 → latest / old / other；showOld：要不要列旧模型
  //   onChange   值变了：onChange({ adapter, model, effort })
  function create(opts) {
    const o = Object.assign({ conns: [], value: {}, lead: [], tail: [], label: '模型', kind: 'llm', noEffort: false, tags: {}, showOld: false }, opts || {});
    const doc = o.document || root.document;
    const el = (tag, props) => Object.assign(doc.createElement(tag), props || {});
    const opt = (value, text, extra) => Object.assign(el('option', { value, textContent: text }), extra || {});
    const wrap = el('div', { className: 'mp' });
    const selConn = el('select', { className: 'mp-conn' }), selModel = el('select', { className: 'mp-model' });
    const inpModel = el('input', { className: 'mp-model mp-custom', placeholder: '输入模型名，回车保存', hidden: true });
    const selEffort = el('select', { className: 'mp-effort' });
    selConn.setAttribute('aria-label', o.label + '的连接'); selModel.setAttribute('aria-label', o.label + '的模型');
    inpModel.setAttribute('aria-label', o.label + '的模型名（自己填）'); selEffort.setAttribute('aria-label', o.label + '的努力度');
    selEffort.setAttribute('data-tip', EFFORT_TIP);
    const hasEffort = !o.noEffort && o.kind !== 'image';
    if (!o.hideConn) wrap.append(selConn);
    wrap.append(selModel, inpModel); if (hasEffort) wrap.append(selEffort);

    // 画图模型不分努力度：名字里带的后缀（gemini-3.8-flash-low）也不拆，原样列出来
    const prep = list => (o.kind === 'image' ? (list || []).map(c => ({ ...c, effortInName: false })) : list || []);
    let conns = prep(o.conns), v = { adapter: '', model: '', effort: '', ...(o.value || {}) };
    const conn = () => conns.find(c => c.id === v.adapter) || null;
    const pseudo = () => [...o.lead, ...o.tail].some(([x]) => x === v.adapter);
    const listOf = c => (o.kind === 'image' && c.imageModels && c.imageModels.length ? c.imageModels : c.models || []);
    const cached = id => liveCache.get(id) || null;
    const tagOf = m => own((cached(v.adapter) || {}).tags, m) || own(o.tags, m) || 'other';
    // 算努力度、认「在不在列表里」时，服务商实时列表里的模型也算（反重力的 agy models 会报出自带列表里没有的新模型）
    const full = c => (c ? { ...c, models: [...new Set([...listOf(c), ...((cached(c.id) || {}).live || [])])] } : c);
    const leadEfforts = () => (typeof o.leadEfforts === 'function' ? o.leadEfforts(v.adapter) : o.leadEfforts) || null;
    const isOld = m => tagOf(m) === 'old';
    const emit = () => { if (o.onChange) o.onChange({ ...v }); };

    function drawConn() {
      const known = pseudo() || !!conn();
      selConn.replaceChildren(
        ...o.lead.map(([x, t]) => opt(x, t)),
        // 存着的连接已经被删掉了：留一项说明，别悄悄跳到别的连接上
        ...(known || !v.adapter ? [] : [opt(v.adapter, '（这个连接已经不在了）')]),
        ...(!o.lead.length && !v.adapter ? [opt('', '选一个连接')] : []),
        ...conns.map(c => opt(c.id, c.name + (c.available === false ? ' · 还不能用' : '') + (c.note ? c.note : ''))),
        ...o.tail.map(([x, t]) => opt(x, t)));
      selConn.value = v.adapter;
    }

    function drawModel() {
      const c = conn();
      inpModel.hidden = true; selModel.hidden = false; selModel.disabled = !c;
      // 选的是假选项（跟她的模型、不用…）：没有模型可选，这个框收起来
      if (!c) { selModel.hidden = pseudo(); selModel.replaceChildren(opt('', '先选连接')); return; }
      const sug = listOf(c), live = ((cached(c.id) || {}).live || []).filter(m => !sug.includes(m) && (o.kind !== 'image' || /image|dall-e|imagen/i.test(m)));
      const cur = toView(full(c), v).base;
      const sugB = basesOf(c, sug), liveB = basesOf(c, live).filter(m => !sugB.includes(m));
      const visSug = o.showOld ? sugB : sugB.filter(m => !isOld(m));
      const latest = liveB.filter(m => tagOf(m) === 'latest'), other = liveB.filter(m => tagOf(m) === 'other');
      const old = [...liveB.filter(isOld), ...sugB.filter(isOld)].filter((m, i, a) => a.indexOf(m) === i);
      const oldShown = o.showOld ? old.filter(m => !visSug.includes(m)) : [];
      const known = [...visSug, ...latest, ...other, ...oldShown];
      // 列表里显示好读的名字（Opus 5.5），鼠标停上去能看到真正的模型名；两个模型写出来一样时（带日期的快照之类）就用原名，免得分不清
      const all = [...new Set([cur, ...known].filter(Boolean))], seen = new Map();
      for (const m of all) { const n = nameIn(c, m); seen.set(n, (seen.get(n) || 0) + 1); }
      const label = m => { const n = nameIn(c, m); return seen.get(n) > 1 ? m : n; };
      const item = (m, more) => opt(m, label(m) + (more || ''), label(m) === m ? {} : { title: m });
      const group = (label, list) => { const g = el('optgroup', { label }); g.append(...list.map(m => item(m))); return g; };
      const hiddenOld = o.showOld ? 0 : old.filter(m => m !== cur).length;
      selModel.replaceChildren(
        opt('', '默认模型'),
        ...(cur && !known.includes(cur) ? [item(cur, isOld(cur) ? '（旧模型）' : '')] : []),
        ...(visSug.length ? [group('常用', visSug)] : []),
        ...(latest.length ? [group(`服务商提供的 · 各家最新（${latest.length}）`, latest)] : []),
        ...(other.length ? [group(`服务商提供的 · 其他（${other.length}）`, other)] : []),
        ...(oldShown.length ? [group(`旧模型（${oldShown.length}）`, oldShown)] : []),
        ...(hiddenOld ? [opt('', `还有 ${hiddenOld} 个旧模型没列出来（打开「显示旧模型」）`, { disabled: true })] : []),
        opt(CUSTOM, '自己填…'));
      selModel.value = cur;
    }

    function drawEffort() {
      if (!hasEffort) return;
      const c = full(conn()), s = c ? toView(c, v) : null, es = c ? effortsFor(c, s.base) : [];
      selEffort.hidden = false;
      const le = !c && pseudo() && !o.tail.some(([x]) => x === v.adapter) ? leadEfforts() : null;
      if (le) {
        selEffort.disabled = !le.length;
        selEffort.replaceChildren(opt('', le.length ? o.leadEffortFirst || '默认努力度' : '不分努力度'), ...le.map(e => opt(e, effortLabel(e))));
        selEffort.value = le.includes(v.effort) ? v.effort : ''; return;
      }
      // 努力度在名字里的连接：存着的那档列表里没有（旧设置、服务商改了列表）也照样列出来，别显示成另一档；
      // 自己填的模型（或者存着的名字本来就没带档位）多一项「不加」，名字原样用
      const named = !!c && inName(c), free = named && !!s.base && !listed(c, s.base);
      const all = named && s.effort && !es.includes(s.effort) ? [...es, s.effort].sort(byRank) : es;
      selEffort.disabled = !all.length;
      if (!all.length) { selEffort.hidden = !c && pseudo(); selEffort.replaceChildren(opt('', c ? '不分努力度' : '—')); return; }
      selEffort.replaceChildren(...(named ? (free || !s.effort ? [opt('', '不加（名字原样用）')] : []) : [opt('', '默认努力度')]), ...all.map(e => opt(e, effortLabel(e) + (es.includes(e) ? '' : '（列表里没有）'))));
      selEffort.value = all.includes(s.effort) ? s.effort : '';
    }

    function draw() { drawConn(); drawModel(); drawEffort(); }

    // 服务商的实时模型列表：同一个连接只问一次，几个控件等同一份结果；没拿到就把记录清掉，下次还能再试
    function loadLive() {
      const c = conn();
      if (!c || !o.listModels) return;
      const id = c.id;
      let e = cached(id);
      if (!e) {
        e = { live: [], tags: {}, pending: null };
        liveCache.set(id, e);
        // failed：这次没问到（断网之类），和「问到了但是空的」不一样：不记下来，下次打开还会再问
        e.pending = Promise.resolve().then(() => o.listModels(id)).then(r => { e.live = (r && r.live) || []; e.tags = (r && r.tags) || {}; e.pending = null; if (r && r.failed && liveCache.get(id) === e) liveCache.delete(id); }, () => { if (liveCache.get(id) === e) liveCache.delete(id); });
      }
      if (!e.pending || waiting === e) return;
      waiting = e;
      e.pending.then(() => {
        if (waiting === e) waiting = null;
        // 等的时候整页重画过、这个控件已经不在页面上了：不用管
        if (wrap.isConnected === false || v.adapter !== id || !inpModel.hidden) return;
        if (e.live.length || Object.keys(e.tags).length) { drawModel(); drawEffort(); }
      });
    }
    let waiting = null;

    // 换模型：努力度尽量留着原来那档。自己填的名字带着努力度后缀（claude-opus-5-5-high）就按填的那档；不带的、列表里也没有的，原样存
    const setModel = (base, typed) => {
      const c = full(conn()), prev = toView(c, v);
      let effort = prev.effort, typedEffort = '';
      if (typed && inName(c) && !(c.models || []).includes(base)) {
        const [b, e] = splitEffort(base);
        if (e) { base = b; effort = typedEffort = e; } else if (!listed(c, base)) effort = '';
      }
      // 自己填的名字里带着的那档照填的存（列表里这个模型没有这一档也一样：填的人知道自己要什么，不悄悄换成别的档）
      v = toValue(c, v.adapter, base, effort, typedEffort || (base === prev.base ? prev.effort : ''));
      drawModel(); drawEffort(); emit();
    };
    selConn.onchange = () => {
      const id = selConn.value, c = conns.find(x => x.id === id);
      v = c ? toValue(full(c), id, o.switchTo === 'default' ? '' : firstModel(c, listOf(c), isOld), '') : { adapter: id, model: '', effort: '' };
      draw(); loadLive(); emit();
    };
    selModel.onchange = () => {
      if (selModel.value === CUSTOM) { selModel.hidden = true; inpModel.hidden = false; const c = full(conn()), s = toView(c, v); inpModel.value = v.model && inName(c) && !listed(c, s.base) ? v.model : s.base; inpModel.focus(); return; }
      setModel(selModel.value);
    };
    inpModel.onchange = () => setModel(inpModel.value.trim(), true);
    inpModel.onkeydown = e => { if (e.key === 'Escape') { e.stopPropagation(); drawModel(); } };
    selEffort.onchange = () => { const c = full(conn()), s = c ? toView(c, v) : null; v = c ? toValue(c, v.adapter, s.base, selEffort.value, s.effort) : { adapter: v.adapter, model: '', effort: selEffort.value }; emit(); };

    draw(); loadLive();
    return {
      el: wrap,
      get: () => ({ ...v }),
      // 换一批连接或者换一个值再画一遍（不触发 onChange）
      // more：{ tags, showOld } 也跟着换（「显示旧模型」在设置里改了，开着的窗口重画时要用新的）
      set(value, newConns, more) { if (newConns) conns = prep(newConns); if (more) { if ('showOld' in more) o.showOld = !!more.showOld; if (more.tags) o.tags = more.tags; } v = { adapter: '', model: '', effort: '', ...(value || {}) }; draw(); loadLive(); },
    };
  }

  // 只要一个努力度下拉框的地方（比如爬塔「小怪战」单独的努力度）：efforts 这个连接能选的几档，first 第一项的文字
  /** @param {{ efforts?: string[], value?: string, first?: string, label?: string, onChange?: (v: string) => void, document?: Document }} [o] */
  function effortSelect({ efforts = EFFORTS.slice(0, 5), value = '', first = '默认努力度', label = '努力度', onChange, document: d } = {}) {
    const doc = d || root.document, sel = doc.createElement('select');
    sel.className = 'mp-effort'; sel.setAttribute('aria-label', label);
    const fill = (es, val) => {
      sel.replaceChildren(Object.assign(doc.createElement('option'), { value: '', textContent: first }), ...es.map(e => Object.assign(doc.createElement('option'), { value: e, textContent: effortLabel(e) })));
      sel.value = es.includes(val) ? val : '';
    };
    fill(efforts, value);
    sel.onchange = () => { if (onChange) onChange(sel.value); };
    return { el: sel, get: () => sel.value, set: (val, es) => fill(es || efforts, val) };
  }

  const api = { EFFORTS, EFFORT_NAMES, EFFORT_TIP, CUSTOM, effortLabel, modelName, nameIn, splitEffort, joinEffort, basesOf, effortsFor, listed, toView, toValue, applyEffort, effortsOfValue, firstModel, describe, create, effortSelect };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) /** @type {any} */ (root).ModelPick = api;
})(typeof window !== 'undefined' ? window : null);
