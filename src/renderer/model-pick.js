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

  // 界面上的三样 → 存的值
  function toValue(conn, adapter, base, effort) {
    if (!conn) return { adapter: adapter || '', model: '', effort: '' };
    if (!inName(conn)) return { adapter, model: base || '', effort: (conn.efforts || []).includes(effort) ? effort : '' };
    const es = effortsFor(conn, base);
    if (!base || !es.length) return { adapter, model: base || '', effort: '' };
    const e = es.includes(effort) ? effort : es.includes('medium') ? 'medium' : es[0];
    return { adapter, model: joinEffort(base, e), effort: '' };
  }

  // 换了连接以后默认选哪个模型：第一个不是旧模型的常用模型
  function firstModel(conn, models, isOld) {
    const bases = basesOf(conn, models);
    return bases.find(m => !isOld || !isOld(m)) || bases[0] || '';
  }

  // 一句话说清选的是什么（列表、提示里用）：「反重力 / gemini-4-carbon · 高」
  function describe(conns, value, fallback) {
    const v = value || {}, conn = (conns || []).find(c => c.id === v.adapter);
    if (!conn) return fallback || '';
    const s = toView(conn, v);
    return conn.name + (s.base ? ' / ' + s.base : '') + (s.effort ? ' · ' + (EFFORT_NAMES[s.effort] || s.effort) : '');
  }

  const liveCache = {};   // 连接 id → { live: [], tags: {} }（服务商实时列表，一个窗口里只问一次）

  // opts：
  //   conns      [{ id, name, models, imageModels?, efforts, effortInName?, available?, note? }]
  //   value      { adapter, model, effort }
  //   lead       [[值, 文字]] 放在连接列表最前面的假选项，比如 [['', '跟她的语言模型']]；选了假选项时模型和努力度两个框收起来
  //   tail       [[值, 文字]] 放在最后面的假选项，比如 [['off', '不用']]
  //   leadEfforts 选了假选项时努力度那个框也能选（比如「跟她的语言模型」但这里想得更省）：给能选的几档；leadEffortFirst 第一项的文字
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
    const tagOf = m => (liveCache[v.adapter] && liveCache[v.adapter].tags[m]) || o.tags[m] || 'other';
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
      const sug = listOf(c), live = ((liveCache[c.id] || {}).live || []).filter(m => !sug.includes(m) && (o.kind !== 'image' || /image|dall-e|imagen/i.test(m)));
      const cur = toView(c, v).base;
      const sugB = basesOf(c, sug), liveB = basesOf(c, live).filter(m => !sugB.includes(m));
      const visSug = o.showOld ? sugB : sugB.filter(m => !isOld(m));
      const latest = liveB.filter(m => tagOf(m) === 'latest'), other = liveB.filter(m => tagOf(m) === 'other');
      const old = [...liveB.filter(isOld), ...sugB.filter(isOld)].filter((m, i, a) => a.indexOf(m) === i);
      const oldShown = o.showOld ? old.filter(m => !visSug.includes(m)) : [];
      const known = [...visSug, ...latest, ...other, ...oldShown];
      const group = (label, list) => { const g = el('optgroup', { label }); g.append(...list.map(m => opt(m, m))); return g; };
      const hiddenOld = o.showOld ? 0 : old.filter(m => m !== cur).length;
      selModel.replaceChildren(
        opt('', '默认模型'),
        ...(cur && !known.includes(cur) ? [opt(cur, cur + (isOld(cur) ? '（旧模型）' : ''))] : []),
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
      const c = conn(), s = c ? toView(c, v) : null, es = c ? effortsFor(c, s.base, listOf(c)) : [];
      selEffort.hidden = false;
      if (!c && pseudo() && o.leadEfforts && !o.tail.some(([x]) => x === v.adapter)) {
        selEffort.disabled = false;
        selEffort.replaceChildren(opt('', o.leadEffortFirst || '默认努力度'), ...o.leadEfforts.map(e => opt(e, effortLabel(e))));
        selEffort.value = o.leadEfforts.includes(v.effort) ? v.effort : ''; return;
      }
      selEffort.disabled = !es.length;
      if (!es.length) { selEffort.hidden = !c && pseudo(); selEffort.replaceChildren(opt('', c ? '不分努力度' : '—')); return; }
      selEffort.replaceChildren(...(inName(c) ? [] : [opt('', '默认努力度')]), ...es.map(e => opt(e, effortLabel(e))));
      selEffort.value = es.includes(s.effort) ? s.effort : inName(c) ? toView(c, toValue(c, v.adapter, s.base, s.effort)).effort : '';
    }

    function draw() { drawConn(); drawModel(); drawEffort(); }

    function loadLive() {
      const c = conn();
      if (!c || !o.listModels || liveCache[c.id]) return;
      const id = c.id;
      liveCache[id] = { live: [], tags: {} };
      Promise.resolve(o.listModels(id)).then(r => {
        liveCache[id] = { live: (r && r.live) || [], tags: (r && r.tags) || {} };
        if (v.adapter === id && liveCache[id].live.length && inpModel.hidden) { drawModel(); drawEffort(); }
      }).catch(() => {});
    }

    const setModel = base => { const c = conn(); v = toValue(c, v.adapter, base, toView(c, v).effort); drawModel(); drawEffort(); emit(); };
    selConn.onchange = () => {
      const id = selConn.value, c = conns.find(x => x.id === id);
      v = c ? toValue(c, id, firstModel(c, listOf(c), isOld), '') : { adapter: id, model: '', effort: '' };
      draw(); loadLive(); emit();
    };
    selModel.onchange = () => {
      if (selModel.value === CUSTOM) { selModel.hidden = true; inpModel.hidden = false; inpModel.value = toView(conn(), v).base; inpModel.focus(); return; }
      setModel(selModel.value);
    };
    inpModel.onchange = () => setModel(inpModel.value.trim());
    inpModel.onkeydown = e => { if (e.key === 'Escape') { e.stopPropagation(); drawModel(); } };
    selEffort.onchange = () => { const c = conn(); v = c ? toValue(c, v.adapter, toView(c, v).base, selEffort.value) : { adapter: v.adapter, model: '', effort: selEffort.value }; emit(); };

    draw(); loadLive();
    return {
      el: wrap,
      get: () => ({ ...v }),
      // 换一批连接或者换一个值再画一遍（不触发 onChange）
      set(value, newConns) { if (newConns) conns = prep(newConns); v = { adapter: '', model: '', effort: '', ...(value || {}) }; draw(); loadLive(); },
    };
  }

  // 只要一个努力度下拉框的地方（比如爬塔「小怪战」单独的努力度）：efforts 这个连接能选的几档，first 第一项的文字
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

  const api = { EFFORTS, EFFORT_NAMES, EFFORT_TIP, CUSTOM, effortLabel, splitEffort, joinEffort, basesOf, effortsFor, toView, toValue, firstModel, describe, create, effortSelect };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.ModelPick = api;
})(typeof window !== 'undefined' ? window : null);
