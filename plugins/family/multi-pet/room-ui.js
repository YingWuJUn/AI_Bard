// 聊天室窗口：一整张场景图铺满窗口，对话（头像 + 气泡，角色按站的位置分左右）直接浮在图上；
// 话题栏（标题、出题 / 暂停 / 收尾）在最上面、话题标签页在最左边，平时藏着；输入框一直在底下，鼠标靠近窗口上边 / 左边才滑出来（决策 87）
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
    // 联机：我自己说的话（别人那边记的是 u:我的电脑）照样显示成「你」；别的电脑上的人说的话带名字
    const meUser = S.lan ? S.lan.me : null, guest = !!S.lan && S.lan.role === 'guest';
    const human = m => m.who === 'user' || String(m.who).startsWith('u:'), mine = m => m.who === 'user' || m.who === meUser;
    const n = t ? t.messages.filter(m => !human(m) && !m.system).length : 0;
    $('lan').hidden = !S.lan; $('lan').textContent = !S.lan ? '' : guest ? `联机 · 在${S.lan.host || '别人'}的房间里` : `联机 · ${S.lan.computers} 台电脑`;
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
    const log = $('log'), avs = (t && t.avatars) || [];   // 头像单放一张表，发言里只写第几个
    if (!t) log.innerHTML = '<div class="note glass" data-note="empty">在下面说一句话就开聊了，也可以把鼠标移到最上面点「让主持者出题」。<br>大家不按顺序说话：每个角色隔十几秒看一眼聊天室，想接话才说。你随时能插话。<br>移到最左边能翻以前的话题；最小化聊天室，站在里面的角色也一起藏起来。</div>';
    else log.innerHTML = t.messages.map(m => m.system ? `<div class="sys glass">${esc(m.text)}</div>` : mine(m)
      ? `<div class="msg user"><div class="av">你</div><div><div class="who">你</div><div class="bubble">${esc(m.text)}</div></div></div>`
      : human(m) ? `<div class="msg left guest" data-who="${esc(m.who)}"><div class="av">${esc([...String(m.name || '客')][0])}</div><div><div class="who">${esc(m.name)}</div><div class="bubble glass">${esc(m.text)}</div></div></div>`
      : `<div class="msg ${side(m.who)}" data-who="${esc(m.who)}"><div class="av" style="${avs[m.av] ? `background-image:url('${esc(avs[m.av])}')` : ''}"></div><div><div class="who">${esc(m.name)}</div><div class="bubble glass">${esc(m.text)}</div></div></div>`).join('') +
      (!viewing && S.busy ? `<div class="typing glass">${esc((S.thinking || []).join('、') || '有人')}在想怎么接…</div>` : '') +
      (t.ended && !viewing ? '<div class="note glass" data-note="empty">这个话题聊完了。在下面说句话就开新话题，或者鼠标移到最上面点「让主持者出题」。</div>' : '');
    if (!viewing) log.scrollTop = log.scrollHeight;

    $('err').textContent = S.lastError || '';
    $('status').textContent = S.drawing ? '正在画场景图，要等一会儿…' : '';
    $('pause').textContent = S.paused ? '继续' : '暂停';
    const live = S.topic && !S.topic.ended;
    const hostLive = guest ? !!(t && !t.ended) : live;
    $('pause').disabled = $('end').disabled = !live || !!viewing || guest;
    $('ask').disabled = $('next').disabled = guest;   // 在别人的房间里：话题由房主那边开和收
    $('input').placeholder = guest ? (hostLive ? '说点什么，房间里的人都看得到（Enter 发送）' : '说一句话，在房主的聊天室里开个话题') : '说点什么，大家都看得到（Enter 发送，Shift+Enter 换行）';
    $('draw').disabled = !!S.drawing; $('clearScene').disabled = !S.sceneUrl;
    const c = S.cfg;
    $('who').innerHTML = (S.mine || S.pets).map(p => `<label><input type="checkbox" data-id="${esc(p.id)}" ${c.absent.includes(p.id) ? '' : 'checked'}>${esc(p.name)}</label>`).join('');
    $('mod').innerHTML = (S.mine || S.pets).map(p => `<option value="${esc(p.id)}" ${p.id === c.moderator ? 'selected' : ''}>${esc(p.name)}</option>`).join('');
    for (const k of ['perMinute', 'maxTurns', 'minTurns', 'scanMin', 'scanMax']) if (document.activeElement !== $(k)) $(k).value = c[k];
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
  // 弹出框开着、或者用键盘 Tab 进去时，话题栏不收。
  const top = $('top'), tabs = $('tabs');
  let nearTop = false, nearLeft = false, byKey = false, hideT = null;
  const popOpen = () => Object.values(pops).some(id => !$(id).hidden);
  function reveal() {
    const keep = byKey && document.activeElement && document.activeElement !== document.body;
    const showTop = nearTop || top.matches(':hover') || popOpen() || (keep && top.contains(document.activeElement));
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
    // 没点任何东西时直接打字：字打进底下的输入框
    if (document.activeElement === document.body && !e.ctrlKey && !e.metaKey && !e.altKey && (e.key.length === 1 || e.key === 'Process')) $('input').focus();
  });

  window.pet.on('plugin:room', d => { S = d; render(); });
  $('form').addEventListener('submit', async e => {
    e.preventDefault(); const v = $('input').value.trim(); if (!v) return;
    $('input').value = ''; viewing = null; apply(await call('say', { text: v }));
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
  for (const k of ['perMinute', 'maxTurns', 'minTurns', 'scanMin', 'scanMax']) $(k).onchange = async e => apply(await call('cfg', { [k]: e.target.value }));
  $('model').onchange = async e => apply(await call('cfg', { model: e.target.value }));
  call('state').then(apply);
})();
