// 用量统计设置页
(() => {
  let period = 'today';
  const k = n => (n >= 1e6 ? (n / 1e6).toFixed(2) + 'M' : n >= 1000 ? (n / 1000).toFixed(n >= 1e4 ? 0 : 1) + 'K' : String(n));
  window.registerSettingsPage('usage-stats:usage', async ({ h, btn, info, call, redraw }) => {
    const S = await call('summary', { period });
    const tabs = h('div', { class: 'controls', role: 'tablist' }, [['today', '今天'], ['7d', '近 7 天'], ['30d', '近 30 天'], ['all', '全部']].map(([id, label]) =>
      btn(id === period ? 'primary' : 'secondary', label, () => { period = id; redraw(); }, null, { role: 'tab', 'aria-selected': id === period ? 'true' : 'false' })));
    const note = r => [r.unpriced && r.unpriced < r.calls ? `${r.unpriced} 次没有单价、没算进价钱` : r.unpriced ? '没有单价' : '',r.estimated ? `${r.estimated} 次是估算` : '', r.onlyTotal ? `${r.onlyTotal} 次只有总数` : '', r.failed ? `${r.failed} 次失败` : ''].filter(Boolean).join('，');
    const table = (title, rows, tip) => [h('h2', {}, title, tip ? info(tip) : null), h('div', { class: 'list' }, h('div', { class: 'item' }, rows.length
      ? h('table', { class: 'usage' },
          h('thead', {}, h('tr', {}, ['', '次数', '输入', '输出', '合计', 'API 预估价', ''].map(x => h('th', {}, x)))),
          h('tbody', {}, rows.map(r => h('tr', {}, h('td', {}, r.label), h('td', {}, r.calls), h('td', {}, r.onlyTotal === r.calls ? '—' : k(r.input)), h('td', {}, r.onlyTotal === r.calls ? '—' : k(r.output)), h('td', {}, h('b', {}, k(r.total))), h('td', {}, r.cost || '—'), h('td', { class: 'muted' }, note(r))))))
      : h('div', { class: 'help', style: 'margin:0' }, '这段时间没有调用。')))];   // ui-note: empty
    // 模型名写成「Opus 5.5」这样的（存的、算钱用的还是原来的代号）；单价按厂商分组，每组只写核对日期，来源放在「!」里
    const nice = m => window.ModelPick.modelName(m);
    const VENDORS = ['Anthropic', 'OpenAI', 'Google', 'DeepSeek', 'TypeSafe'];
    const byVendor = (rows, cols, draw) => {
      const groups = [...VENDORS, ''].map(v => ({ v, rows: rows.filter(r => (VENDORS.includes(r.vendor) ? r.vendor : '') === v) })).filter(g => g.rows.length);
      return groups.flatMap(g => { const src = (S.prices.find(p => p.vendor === g.v && p.checked) || {});
        return [h('tr', { class: 'grp' }, h('th', { colspan: String(cols), scope: 'colgroup' }, g.v || '其他', g.v && src.checked ? h('span', { class: 'muted' }, `${src.checked} 核对`) : null, g.v && src.source ? info('来源：' + src.source) : null)), ...g.rows.map(draw)]; });
    };
    const A = S.all, max = Math.max(1, ...S.day.map(d => d.total));
    const bars = S.day.length > 1 ? [h('h2', {}, '每天'), h('div', { class: 'list' }, h('div', { class: 'item' }, h('div', { class: 'bars' }, S.day.map(d => h('div', { class: 'bar', 'data-tip': `${d.label}：${k(d.total)} token，${d.calls} 次` }, h('span', { style: `height:${Math.max(2, Math.round(d.total / max * 100))}%` }), h('small', {}, d.label))))))] : null;
    return [h('style', {}, '.usage{width:100%;border-collapse:collapse;font-variant-numeric:tabular-nums}.usage th{text-align:right;font-weight:500;color:var(--muted,#8a7a6a);font-size:12px;padding:4px 8px}.usage th:first-child,.usage td:first-child{text-align:left}.usage td{text-align:right;padding:6px 8px;border-top:1px solid var(--line,#eadfd2)}.usage td:last-child{text-align:left;font-size:12px}.bars{display:flex;gap:4px;align-items:flex-end;height:120px}.bar{flex:1;display:flex;flex-direction:column;align-items:center;justify-content:flex-end;height:100%;min-width:0}.bar span{display:block;width:100%;max-width:28px;background:var(--accent,#c4621f);border-radius:3px 3px 0 0}.bar small{font-size:10px;color:var(--muted,#8a7a6a);margin-top:3px;white-space:nowrap}.stat{display:flex;gap:28px;flex-wrap:wrap}.stat div b{display:block;font-size:22px}.stat div small{color:var(--muted,#8a7a6a)}.usage td,.usage th{overflow-wrap:anywhere}.prices td,.prices th{text-align:left}.prices td:last-child{font-size:12px}.prices tr.grp th{padding-top:14px;font-size:13px;font-weight:600;color:inherit}.prices tbody tr.grp:first-child th{padding-top:4px}.prices tr.grp th .muted{font-weight:400;font-size:12px;margin-left:8px}.prices input{width:72px}'),
      h('h1', {}, '用量统计'), h('p', { class: 'lead' }, '每次调用模型用了多少 token，按连接、模型、用途和角色分开算。记录只存在这台电脑上。'),
      h('div', { class: 'controls' }, tabs, h('label', { class: 'muted', style: 'margin-left:auto;display:flex;gap:6px;align-items:center' }, '价钱显示成',
        h('select', { 'aria-label': '币种', onchange: async e => { await call('setCurrency', { currency: e.target.value }); redraw(); } }, S.currencies.map(c => h('option', c === S.currency ? { selected: true } : {}, c))))),
      h('div', { class: 'help' }, S.fxInfo),
      h('div', { class: 'list', style: 'margin-top:14px' }, h('div', { class: 'item' }, h('div', { class: 'stat' },
        h('div', {}, h('small', {}, '合计'), h('b', {}, k(A.total))), h('div', {}, h('small', {}, '输入'), h('b', {}, k(A.input))), ...(A.cacheRead ? [h('div', { title: '输入里从缓存读的部分，按十分之一的价钱算' }, h('small', {}, '其中缓存'), h('b', {}, k(A.cacheRead)))] : []), h('div', {}, h('small', {}, '输出'), h('b', {}, k(A.output))), h('div', {}, h('small', {}, '调用次数'), h('b', {}, A.calls)), h('div', {}, h('small', {}, 'API 预估价'), h('b', {}, A.cost || '—'))),
        note(A) ? h('div', { class: 'help' }, note(A) + '。') : null)),
      bars,
      table('按连接', S.provider, '"连接"就是你在「模型」页添加的服务。'),
      table('按模型', S.model.map(r => ({ ...r, label: `${r.model ? nice(r.model) : '默认模型'}（${r.providerName}）` }))),
      table('按用途', S.role, '聊天 = 双击聊天；待机 = 主动搭话、角色之间闲聊、模糊记忆；判断 = 要不要说话、表情、审核、审视时打分；画图 = 画新表情。'),
      table('按角色', S.pet),
      h('h2', {}, '单价', info('按各家公开的 API 标准价算（美元 / 百万 token），不含缓存、批量、夜间折扣，所以一般偏高一点。订阅制的工具（Codex、Antigravity、Claude 订阅）也按这个价折算，看的是"如果按 API 付费要多少"。价格不对、或者没有单价的模型，可以在这里自己填。')),
      h('div', { class: 'list' }, h('div', { class: 'item' }, S.priceRows.length ? h('table', { class: 'usage prices', id: 'priceTable' },
        h('thead', {}, h('tr', {}, ['模型', '输入', '输出', '', ''].map(x => h('th', {}, x)))),
        h('tbody', {}, byVendor(S.priceRows, 5, r => { const inp = (i, label) => h('input', { type: 'number', min: '0', step: 'any', value: r.price ? String(r.price[i]) : '', placeholder: '没有', 'aria-label': `${nice(r.model)} ${label}单价`, onchange: async e => { const row = e.target.closest('tr').querySelectorAll('input'); const a = +row[0].value, b = +row[1].value; if (row[0].value !== '' && row[1].value !== '' && a >= 0 && b >= 0) { await call('setPrice', { model: r.matched || r.model, price: [a, b] }); redraw(); } } });
          return h('tr', {}, h('td', {}, nice(r.model), r.matched ? h('div', { class: 'muted' }, `按 ${nice(r.matched)} 的价`) : null), h('td', {}, inp(0, '输入')), h('td', {}, inp(1, '输出')), h('td', { class: 'muted' }, r.user ? r.source : r.price ? '' : '没有公开价，填了才算'), h('td', {}, r.user ? btn('quiet', r.custom ? '删除' : '恢复默认', async () => { await call('setPrice', { model: r.matched || r.model, price: null }); redraw(); }) : null)); })))
        : h('div', { class: 'help', style: 'margin:0' }, '这段时间没有用到带名字的模型。'),   // ui-note: empty
        (() => {
          // 自定义：任意模型名填价（比如 OpenRouter 上的 typesafe/jev-1.14）
          const name = h('input', { id: 'customModel', placeholder: '模型名，比如 typesafe/jev-1.14', 'aria-label': '自定义单价的模型名', style: 'flex:1;min-width:180px' });
          const a = h('input', { id: 'customIn', type: 'number', min: '0', step: 'any', placeholder: '输入', 'aria-label': '自定义输入单价', style: 'width:80px' });
          const b = h('input', { id: 'customOut', type: 'number', min: '0', step: 'any', placeholder: '输出', 'aria-label': '自定义输出单价', style: 'width:80px' });
          const msg = h('span', { class: 'muted', 'aria-live': 'polite' });
          const add = async () => {
            if (!name.value.trim() || a.value === '' || b.value === '' || +a.value < 0 || +b.value < 0) { msg.textContent = '模型名、输入、输出都要填（美元 / 百万 token）'; return; }
            const ok = await call('setPrice', { model: name.value.trim(), price: [+a.value, +b.value] });
            if (ok) redraw(); else msg.textContent = '没存上，检查一下模型名和价格';
          };
          return h('div', { style: 'display:flex;gap:6px;align-items:center;flex-wrap:wrap;margin-top:10px' }, h('b', { style: 'font-size:13px' }, '自定义单价'), name, a, b, btn('secondary', '添加', add, 'plus'), msg);
        })(),
        h('details', { style: 'margin-top:10px' }, h('summary', {}, '全部内置单价'), h('table', { class: 'usage prices', id: 'allPrices' },
          h('thead', {}, h('tr', {}, ['模型', '输入 / 输出', ''].map(x => h('th', {}, x)))),
          h('tbody', {}, byVendor(S.prices.filter(p => !p.user || p.builtin), 3, p => { const v = p.builtin || p.price; return h('tr', {}, h('td', {}, nice(p.model)), h('td', {}, `$${v[0]} / $${v[1]}`), h('td', { class: 'muted' }, p.next ? `${p.next[0]} 起 $${p.next[1]} / $${p.next[2]}` : '')); })))))),
      h('div', { class: 'hint', 'data-merge': '', style: 'margin-top:14px' }, h('div', {}, '有真实数字的：Claude、OpenAI 兼容（DeepSeek 等）、Gemini、Ollama 的 API 都会返回用量。Codex 命令行只告诉总数（含它自己的系统提示，所以偏大）。自定义命令等不返回用量的，按字数估算（中文约 1.2 token/字）。JEV 不返回时也按字数估算。')),
      h('div', { class: 'controls', style: 'margin-top:14px' }, btn('secondary', '打开记录文件夹', () => call('openFolder'), 'folder'),
        btn('quiet danger', '清空记录', async () => { if (confirm('清空全部用量记录？')) { await call('clear'); redraw(); } }, 'trash'))];
  });
})();
