// 聊天室窗口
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

  function render() {
    if (!S) return;
    const t = viewing || S.topic;
    $('scene').style.backgroundImage = S.sceneUrl ? `url("${S.sceneUrl}")` : '';
    $('title').textContent = t ? (t.title || '（主持者在想题目…）') + (viewing ? '（旧话题）' : '') : '聊天室';
    const n = t ? t.messages.filter(m => m.who !== 'user' && !m.system).length : 0;
    $('meta').textContent = t ? [`${n} 句`, money(t.usage), t.ended ? '已结束' : S.paused ? '暂停中' : ''].filter(Boolean).join(' · ') : '';
    const log = $('log');
    if (!t) log.innerHTML = '<div class="note">在下面抛一个话题，或者点「让主持者出题」。<br>参加的角色会轮流发言，主持者聊够了会收尾。</div>';
    else log.innerHTML = t.messages.map(m => m.system ? `<div class="sys">${esc(m.text)}</div>` :
      `<div class="row ${m.who === 'user' ? 'user' : ''}"><div class="av" style="${m.avatar ? `background-image:url('${esc(m.avatar)}')` : ''}"></div><div><div class="who">${esc(m.name)}</div><div class="bubble">${esc(m.text)}</div></div></div>`).join('') +
      (!viewing && S.busy ? '<div class="typing">有人在想怎么说…</div>' : '') +
      (t.ended && !viewing ? '<div class="note">这个话题聊完了。输入新话题，或者点「让主持者出题」。</div>' : '');
    if (!viewing) log.scrollTop = log.scrollHeight;
    $('err').textContent = S.lastError || (S.drawing ? '正在画场景图，要等一会儿…' : '');
    $('pause').textContent = S.paused ? '继续' : '暂停';
    const live = S.topic && !S.topic.ended;
    $('pause').disabled = $('end').disabled = !live || !!viewing;
    $('draw').disabled = !!S.drawing;
    $('archive').innerHTML = `<option value="">${S.archive.length ? '翻看旧话题…' : '还没有旧话题'}</option>` + (viewing ? '<option value="__back">← 回到现在的话题</option>' : '') +
      S.archive.map(a => `<option value="${esc(a.id)}">${esc(a.title)}（${a.n} 句，${new Date(a.started).toLocaleDateString('zh-CN')}）</option>`).join('');
    const c = S.cfg;
    $('who').innerHTML = S.pets.map(p => `<label><input type="checkbox" data-id="${esc(p.id)}" ${c.absent.includes(p.id) ? '' : 'checked'}>${esc(p.name)}</label>`).join('');
    $('mod').innerHTML = S.pets.map(p => `<option value="${esc(p.id)}" ${p.id === c.moderator ? 'selected' : ''}>${esc(p.name)}</option>`).join('');
    for (const k of ['perMinute', 'maxTurns', 'minTurns']) if (document.activeElement !== $(k)) $(k).value = c[k];
    $('model').value = c.model;
  }
  const apply = r => { if (r && r.cfg) S = r; else if (r && r.text) { $('err').textContent = r.text; return; } render(); };

  window.pet.on('plugin:room', d => { S = d; render(); });
  $('form').addEventListener('submit', async e => {
    e.preventDefault(); const v = $('input').value.trim(); if (!v) return;
    $('input').value = ''; viewing = null; apply(await call('say', { text: v }));
  });
  $('input').addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); $('form').requestSubmit(); } });
  $('ask').onclick = async () => { viewing = null; apply(await call('new', {})); };
  $('next').onclick = async () => { viewing = null; if (S && S.topic && !S.topic.ended && !confirm('结束现在的话题，开一页新的？')) return; apply(await call('new', {})); };
  $('pause').onclick = async () => apply(await call('pause', { on: !S.paused }));
  $('end').onclick = async () => apply(await call('end'));
  $('pick').onclick = async () => apply(await call('pickScene'));
  $('draw').onclick = async () => { $('draw').disabled = true; apply(await call('drawScene')); };
  $('fold').onclick = () => { $('scene').classList.toggle('small'); $('fold').textContent = $('scene').classList.contains('small') ? '展开' : '收起'; };
  $('archive').onchange = async e => { const v = e.target.value; if (!v) return; viewing = v === '__back' ? null : await call('load', { id: v }); render(); };
  $('who').onchange = async () => apply(await call('cfg', { absent: [...$('who').querySelectorAll('input')].filter(x => !x.checked).map(x => x.dataset.id) }));
  $('mod').onchange = async e => apply(await call('cfg', { moderator: e.target.value }));
  for (const k of ['perMinute', 'maxTurns', 'minTurns']) $(k).onchange = async e => apply(await call('cfg', { [k]: e.target.value }));
  $('model').onchange = async e => apply(await call('cfg', { model: e.target.value }));
  call('state').then(apply);
})();
