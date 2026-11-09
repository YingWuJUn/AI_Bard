// 聊天室窗口：一整张场景图铺满窗口，对话（头像 + 气泡，角色按站的位置分左右）直接浮在图上；
// 话题输入栏在最上面、话题标签页在最左边，平时藏着，鼠标靠近窗口上边 / 左边才滑出来（决策 87）
(() => {
  const $ = id => document.getElementById(id);
  const call = (m, a) => window.pet.plugin.call('multi-pet', 'room.' + m, a);
  let S = null, viewing = null;   // viewing：正在翻看的旧话题
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const money = u => {
    if (!u) return '';
    const tok = u.input + u.output, k = tok >= 1000 ? (tok / 1000).toFixed(1) + 'K' : String(tok);
    if (u.cost > 0) return `约 $${u.cost < 0.01 ? u.cost.toFixed(4) : u.cost.toFixed(2)}${u.unknown ? '+' : ''} · ${k} token`;
    return tok ? `${k} token` : '';
  };
  $('brush').innerHTML = window.ICON('brush'); $('gear').innerHTML = window.ICON('gear');

  function render() {
    if (!S) return;
    const t = viewing || S.topic;
    document.body.style.backgroundImage = S.sceneUrl ? `url("${S.sceneUrl}")` : '';
    $('title').textContent = t ? (t.title || '（主持者在想题目…）') + (viewing ? '（旧话题）' : '') : '聊天室';
    const n = t ? t.messages.filter(m => m.who !== 'user' && !m.system).length : 0;
    $('meta').textContent = t ? [`${n} 句`, money(t.usage), t.ended ? '已结束' : S.paused ? '暂停中' : ''].filter(Boolean).join(' · ') : '';

    // 左边的话题标签页：现在的话题在最上面，下面是旧话题
    const cur = S.topic, shownId = t && t.id;
    const tabs = [];
    if (cur) tabs.push({ id: cur.id, title: cur.title || '（在想题目…）', sub: cur.ended ? '刚聊完' : '进行中', live: !cur.ended });
    for (const a of S.archive) if (!cur || a.id !== cur.id) tabs.push({ id: a.id, title: a.title, sub: `${a.n} 句 · ${new Date(a.started).toLocaleDateString('zh-CN')}` });
    $('tabs').innerHTML = `<button class="secondary new" type="button" id="next">${window.ICON('plus')}新话题</button>` +
      (tabs.length ? tabs.map(x => `<button class="tab" type="button" role="tab" data-id="${esc(x.id)}" aria-selected="${x.id === shownId}"><b>${esc(x.title)}</b><small class="${x.live ? 'live' : ''}">${esc(x.sub)}</small></button>`).join('') : '<small style="color:var(--muted);padding:6px 10px">还没有话题</small>');
    $('next').onclick = newTopic;

    // 对话：头像 + 气泡；角色按站在聊天室哪一边放在左边或右边
    const side = id => (S.pets.find(p => p.id === id) || {}).side || 'left';
    const log = $('log');
    if (!t) log.innerHTML = '<div class="note glass">把鼠标移到窗口最上面，抛一个话题，或者点「让主持者出题」；直接打字也行。<br>移到最左边能翻以前的话题。参加的角色会站到聊天室两边，轮流发言，主持者聊够了会收尾。</div>';
    else log.innerHTML = t.messages.map(m => m.system ? `<div class="sys glass">${esc(m.text)}</div>` : m.who === 'user'
      ? `<div class="msg user"><div class="av">你</div><div><div class="who">你</div><div class="bubble">${esc(m.text)}</div></div></div>`
      : `<div class="msg ${side(m.who)}" data-who="${esc(m.who)}"><div class="av" style="${m.avatar ? `background-image:url('${esc(m.avatar)}')` : ''}"></div><div><div class="who">${esc(m.name)}</div><div class="bubble glass">${esc(m.text)}</div></div></div>`).join('') +
      (!viewing && S.busy ? '<div class="typing glass">有人在想怎么说…</div>' : '') +
      (t.ended && !viewing ? '<div class="note glass">这个话题聊完了。鼠标移到最上面输入新话题，或者点「让主持者出题」。</div>' : '');
    if (!viewing) log.scrollTop = log.scrollHeight;

    $('err').textContent = S.lastError || '';
    $('status').textContent = S.drawing ? '正在画场景图，要等一会儿…' : '';
    $('pause').textContent = S.paused ? '继续' : '暂停';
    const live = S.topic && !S.topic.ended;
    $('pause').disabled = $('end').disabled = !live || !!viewing;
    $('draw').disabled = !!S.drawing; $('clearScene').disabled = !S.sceneUrl;
    const c = S.cfg;
    $('who').innerHTML = S.pets.map(p => `<label><input type="checkbox" data-id="${esc(p.id)}" ${c.absent.includes(p.id) ? '' : 'checked'}>${esc(p.name)}</label>`).join('');
    $('mod').innerHTML = S.pets.map(p => `<option value="${esc(p.id)}" ${p.id === c.moderator ? 'selected' : ''}>${esc(p.name)}</option>`).join('');
    for (const k of ['perMinute', 'maxTurns', 'minTurns']) if (document.activeElement !== $(k)) $(k).value = c[k];
    $('model').value = c.model;
  }
  const apply = r => { if (r && r.cfg) S = r; else if (r && r.text) { $('err').textContent = r.text; return; } render(); };
  async function newTopic() { viewing = null; if (S && S.topic && !S.topic.ended && !confirm('结束现在的话题，开一页新的？')) return; apply(await call('new', {})); }

  // 右上角两个弹出框：画笔（换场景图）、齿轮（设置）；点别处关掉
  const pops = { brush: 'sceneMenu', gear: 'opts' };
  const toggle = (btn, open) => { const pop = $(pops[btn]); pop.hidden = !open; $(btn).setAttribute('aria-expanded', String(open)); if (typeof reveal === 'function') setTimeout(reveal, 0); };
  for (const b of Object.keys(pops)) $(b).onclick = e => { e.stopPropagation(); const open = $(pops[b]).hidden; for (const o of Object.keys(pops)) toggle(o, false); toggle(b, open); };
  document.addEventListener('click', e => { for (const b of Object.keys(pops)) if (!$(pops[b]).hidden && !$(pops[b]).contains(e.target)) toggle(b, false); });
  document.addEventListener('keydown', e => { if (e.key === 'Escape') for (const b of Object.keys(pops)) toggle(b, false); });

  // 上边的话题栏、左边的话题标签页：鼠标靠近窗口边上才滑出来，离开就收回去。
  // 弹出框开着、输入框里有没发出去的字、或者用键盘 Tab 进去时，话题栏不收。
  const top = $('top'), tabs = $('tabs');
  let nearTop = false, nearLeft = false, byKey = false, hideT = null;
  const popOpen = () => Object.values(pops).some(id => !$(id).hidden);
  function reveal() {
    const keep = byKey && document.activeElement && document.activeElement !== document.body;
    const showTop = nearTop || top.matches(':hover') || popOpen() || $('input').value.trim() !== '' || (keep && top.contains(document.activeElement));
    const showTabs = nearLeft || tabs.matches(':hover') || (keep && tabs.contains(document.activeElement));
    const set = (el, on, edge) => { el.classList.toggle('show', on); $(edge).classList.toggle('gone', on); };
    clearTimeout(hideT);
    // 出来立刻出来，收回去等一小会儿，免得鼠标划过边缘时一闪一闪
    if (showTop) set(top, true, 'edgeTop'); if (showTabs) set(tabs, true, 'edgeLeft');
    if (!showTop || !showTabs) hideT = setTimeout(() => { if (!showTop) set(top, false, 'edgeTop'); if (!showTabs) set(tabs, false, 'edgeLeft'); }, 350);
  }
  document.addEventListener('mousemove', e => { byKey = false; nearTop = e.clientY < 36; nearLeft = e.clientX < 24; reveal(); });
  document.documentElement.addEventListener('mouseleave', () => { nearTop = nearLeft = false; reveal(); });
  document.addEventListener('focusin', () => reveal()); document.addEventListener('focusout', () => setTimeout(reveal, 0));
  document.addEventListener('keydown', e => {
    if (e.key === 'Tab') { byKey = true; setTimeout(reveal, 0); return; }
    // 没点任何东西时直接打字：拉出话题栏，字打进输入框
    if (document.activeElement === document.body && !e.ctrlKey && !e.metaKey && !e.altKey && (e.key.length === 1 || e.key === 'Process')) { nearTop = true; reveal(); nearTop = false; $('input').focus(); }
  });
  $('input').addEventListener('input', reveal);
  // 发出去以后：鼠标已经不在上面就收起来，焦点也放掉，免得后面打的字进了看不见的输入框
  const afterSend = () => { if (!top.matches(':hover')) $('input').blur(); reveal(); };

  window.pet.on('plugin:room', d => { S = d; render(); });
  $('form').addEventListener('submit', async e => {
    e.preventDefault(); const v = $('input').value.trim(); if (!v) return;
    $('input').value = ''; viewing = null; afterSend(); apply(await call('say', { text: v }));
  });
  $('input').addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); $('form').requestSubmit(); } });
  $('ask').onclick = async () => { viewing = null; apply(await call('new', {})); };
  $('pause').onclick = async () => apply(await call('pause', { on: !S.paused }));
  $('end').onclick = async () => apply(await call('end'));
  $('pick').onclick = async () => { toggle('brush', false); apply(await call('pickScene')); };
  $('draw').onclick = async () => { toggle('brush', false); $('draw').disabled = true; apply(await call('drawScene')); };
  $('clearScene').onclick = async () => { toggle('brush', false); apply(await call('cfg', { scene: null })); };
  $('tabs').addEventListener('click', async e => {
    const b = e.target.closest('.tab'); if (!b) return;
    const id = b.dataset.id;
    viewing = S.topic && S.topic.id === id ? null : await call('load', { id });
    render();
  });
  $('who').onchange = async () => apply(await call('cfg', { absent: [...$('who').querySelectorAll('input')].filter(x => !x.checked).map(x => x.dataset.id) }));
  $('mod').onchange = async e => apply(await call('cfg', { moderator: e.target.value }));
  for (const k of ['perMinute', 'maxTurns', 'minTurns']) $(k).onchange = async e => apply(await call('cfg', { [k]: e.target.value }));
  $('model').onchange = async e => apply(await call('cfg', { model: e.target.value }));
  call('state').then(apply);
})();
