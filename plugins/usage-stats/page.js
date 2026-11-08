// 用量统计设置页
(() => {
  let period = 'today';
  const k = n => (n >= 1e6 ? (n / 1e6).toFixed(2) + 'M' : n >= 1000 ? (n / 1000).toFixed(n >= 1e4 ? 0 : 1) + 'K' : String(n));
  window.registerSettingsPage('usage-stats:usage', async ({ h, btn, info, call, redraw }) => {
    const S = await call('summary', { period });
    const tabs = h('div', { class: 'controls', role: 'tablist' }, [['today', '今天'], ['7d', '近 7 天'], ['30d', '近 30 天'], ['all', '全部']].map(([id, label]) =>
      btn(id === period ? 'primary' : 'secondary', label, () => { period = id; redraw(); }, null, { role: 'tab', 'aria-selected': id === period ? 'true' : 'false' })));
    const note = r => [r.estimated ? `${r.estimated} 次是估算` : '', r.onlyTotal ? `${r.onlyTotal} 次只有总数` : '', r.failed ? `${r.failed} 次失败` : ''].filter(Boolean).join('，');
    const table = (title, rows, tip) => [h('h2', {}, title, tip ? info(tip) : null), h('div', { class: 'list' }, h('div', { class: 'item' }, rows.length
      ? h('table', { class: 'usage' },
          h('thead', {}, h('tr', {}, ['', '次数', '输入', '输出', '合计', ''].map(x => h('th', {}, x)))),
          h('tbody', {}, rows.map(r => h('tr', {}, h('td', {}, r.label), h('td', {}, r.calls), h('td', {}, r.onlyTotal === r.calls ? '—' : k(r.input)), h('td', {}, r.onlyTotal === r.calls ? '—' : k(r.output)), h('td', {}, h('b', {}, k(r.total))), h('td', { class: 'muted' }, note(r))))))
      : h('div', { class: 'help', style: 'margin:0' }, '这段时间没有调用。')))];
    const A = S.all, max = Math.max(1, ...S.day.map(d => d.total));
    const bars = S.day.length > 1 ? [h('h2', {}, '每天'), h('div', { class: 'list' }, h('div', { class: 'item' }, h('div', { class: 'bars' }, S.day.map(d => h('div', { class: 'bar', 'data-tip': `${d.label}：${k(d.total)} token，${d.calls} 次` }, h('span', { style: `height:${Math.max(2, Math.round(d.total / max * 100))}%` }), h('small', {}, d.label))))))] : null;
    return [h('style', {}, '.usage{width:100%;border-collapse:collapse;font-variant-numeric:tabular-nums}.usage th{text-align:right;font-weight:500;color:var(--muted,#8a7a6a);font-size:12px;padding:4px 8px}.usage th:first-child,.usage td:first-child{text-align:left}.usage td{text-align:right;padding:6px 8px;border-top:1px solid var(--line,#eadfd2)}.usage td:last-child{text-align:left;font-size:12px}.bars{display:flex;gap:4px;align-items:flex-end;height:120px}.bar{flex:1;display:flex;flex-direction:column;align-items:center;justify-content:flex-end;height:100%;min-width:0}.bar span{display:block;width:100%;max-width:28px;background:var(--accent,#c4621f);border-radius:3px 3px 0 0}.bar small{font-size:10px;color:var(--muted,#8a7a6a);margin-top:3px;white-space:nowrap}.stat{display:flex;gap:28px;flex-wrap:wrap}.stat div b{display:block;font-size:22px}.stat div small{color:var(--muted,#8a7a6a)}'),
      h('h1', {}, '用量统计'), h('p', { class: 'lead' }, '每次调用模型用了多少 token，按连接、模型、用途和角色分开算。记录只存在这台电脑上。'),
      tabs,
      h('div', { class: 'list', style: 'margin-top:14px' }, h('div', { class: 'item' }, h('div', { class: 'stat' },
        h('div', {}, h('small', {}, '合计'), h('b', {}, k(A.total))), h('div', {}, h('small', {}, '输入'), h('b', {}, k(A.input))), h('div', {}, h('small', {}, '输出'), h('b', {}, k(A.output))), h('div', {}, h('small', {}, '调用次数'), h('b', {}, A.calls))),
        note(A) ? h('div', { class: 'help' }, note(A) + '。') : null)),
      bars,
      table('按连接', S.provider, '"连接"就是你在连接页添加的服务。'),
      table('按模型', S.model),
      table('按用途', S.role, '聊天 = 双击聊天；待机 = 主动搭话、角色之间闲聊、压缩记忆；判断 = 要不要说话、表情、审核、审视时打分；画图 = 画新表情。'),
      table('按角色', S.pet),
      h('div', { class: 'hint', style: 'margin-top:14px' }, h('div', {}, '有真实数字的：Claude、OpenAI 兼容（DeepSeek 等）、Gemini、Ollama 的 API 都会返回用量。Codex 命令行只告诉总数（含它自己的系统提示，所以偏大）。自定义命令等不返回用量的，按字数估算（中文约 1.2 token/字）。JEV 不返回时也按字数估算。')),
      h('div', { class: 'controls', style: 'margin-top:14px' }, btn('secondary', '打开记录文件夹', () => call('openFolder'), 'folder'),
        btn('quiet danger', '清空记录', async () => { if (confirm('清空全部用量记录？')) { await call('clear'); redraw(); } }, 'trash'))];
  });
})();
