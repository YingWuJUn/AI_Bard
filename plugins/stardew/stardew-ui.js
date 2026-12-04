// 星露谷窗口：左边是记录（她说的话、打算、做了什么），右边是农场现在的样子、今天的安排、心得、每天（不含日记）、分享；设置收在二级界面里。
(() => {
  const $ = id => document.getElementById(id);
  const call = (m, a) => window.pet.plugin.call('stardew', m, a);
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  let S = null;
  const showErr = r => { $('err').textContent = r && r.ok === false ? r.text : ''; return r; };
  const money = u => {
    if (!u) return '';
    const tok = u.input + u.output, k = tok >= 1000 ? (tok / 1000).toFixed(1) + 'K' : String(tok);
    if (u.cost > 0) return `约 $${u.cost < 0.01 ? u.cost.toFixed(4) : u.cost.toFixed(2)}${u.unknown ? '+' : ''} · ${k} token`;
    return tok ? `${k} token` : '';
  };

  function render() {
    if (!S) return;
    $('meta').innerHTML = [S.conn.ok ? `<span class="ok">● 连上了</span>${S.conn.hello ? ` · 星露谷 ${esc(S.conn.hello.game)}` : ''}` : `<span class="bad">● ${esc(S.conn.text)}</span>`, esc(money(S.usage))].filter(Boolean).join(' · ');
    $('go').textContent = S.running ? '停下' : '开始';
    $('go').className = S.running ? 'secondary' : 'primary';
    const ps = $('pet'), want = S.pets.map(p => p.id).join();
    if (ps.dataset.k !== want) { ps.innerHTML = S.pets.map(p => `<option value="${esc(p.id)}">${esc(p.name)}</option>`).join(''); ps.dataset.k = want; }
    if (S.pet) ps.value = S.pet.id;

    const log = $('log');
    if (!S.log.length) {
      log.innerHTML = `<div class="empty"><div class="big">🌱</div><b>让她自己经营一座星露谷农场</b>
        <div>装好 SMAPI 和模组，进游戏（标题画面也行），右上角「设置」里测试连接，再按「开始」 <span class="i" tabindex="0" data-tip="模组在仓库的 mods/StardewAgentBridge 里，编译后放进游戏的 Mods 文件夹。她能读档、开新档、种地、浇水、聊天、送礼、买卖、钓鱼、做东西、睡觉。下面的输入框可以跟她说话。">!</span></div></div>`;
    } else {
      const av = S.pet && S.pet.avatar ? `style="background-image:url('${esc(S.pet.avatar)}')"` : '';
      log.innerHTML = S.log.map(e => {
        if (e.kind === 'say') return `<div class="e say"><div class="av" ${av}></div><div style="flex:1"><div class="who">${esc(S.pet ? S.pet.name : '')}</div><div class="text">${esc(e.text)}</div></div></div>`;
        if (e.kind === 'plan') return `<div class="e plan"><b>打算</b>${esc(e.text)}</div>`;
        if (e.kind === 'act') return `<div class="e act">▸ ${esc(e.text)}</div>`;
        if (e.kind === 'err') return `<div class="e err">✕ ${esc(e.text)}</div>`;
        if (e.kind === 'learn') return `<div class="e learn">✎ ${esc(e.text)}</div>`;
        if (e.kind === 'share') return `<div class="e learn">✉ ${esc(e.text)}</div>`;
        if (e.kind === 'user') return `<div class="e user">${esc(e.text)}</div>`;
        return `<div class="e sys">${esc(e.text)}</div>`;
      }).join('') + (S.busy ? `<div class="e typing">${esc(S.calling || '她')}在想…</div>` : '');
      log.scrollTop = log.scrollHeight;
    }

    const g = S.game;
    if (!g) $('game').innerHTML = `<div class="sub">${S.conn.ok ? '读不到游戏' : '还没连上游戏'}</div>`;
    else if (g.title) $('game').innerHTML = `<div class="name">标题画面</div><div class="sub">${g.saves.length ? '存档：' + esc(g.saves.join('、')) : '还没有存档，她会开一个新档'}</div>`;
    else {
      const sta = g.maxStamina ? Math.max(0, Math.min(100, Math.round(g.stamina / g.maxStamina * 100))) : 0;
      $('game').innerHTML = `<div style="display:grid;gap:6px">
        <div class="name">${esc(g.date)}${g.frozen ? ' <span class="sub">（钟停着）</span>' : ''}</div>
        <div>${esc(g.location)} (${esc((g.tile || []).join(','))}) · 💰 ${g.money}g · 手上：${esc(g.active || '空')}</div>
        <div class="sub">体力 ${g.stamina}/${g.maxStamina} · 血 ${g.health}/${g.maxHealth}</div><div class="bar sta"><i style="width:${sta}%"></i></div>
        ${g.doing ? `<div>在做：${esc(g.doing)}${g.queued ? `（后面还有 ${g.queued} 件）` : ''}</div>` : ''}
        ${g.menu ? `<div class="sub">界面：${esc(g.menu)}</div>` : ''}
        ${g.skills ? `<div class="sub" data-note="status">耕种 ${g.skills.farming} · 采矿 ${g.skills.mining} · 采集 ${g.skills.foraging} · 钓鱼 ${g.skills.fishing} · 战斗 ${g.skills.combat}</div>` : ''}
        <div class="inv">${(g.inventory || []).map(i => `<span>${esc(i.name)}${i.stack > 1 ? ' ×' + i.stack : ''}</span>`).join('')}</div></div>`;
    }
    $('today').textContent = S.today || '还没定';
    const N = S.notes || { lessons: [] };
    $('notesCnt').textContent = N.lessons.length ? `${N.lessons.length} 条` : '';
    $('notes').innerHTML = `<div style="display:grid;gap:6px"><div>${N.lessons.length ? `${N.lessons.length} 条 · 第 ${N.rev} 版` : '还没有：每天结束她会自己写'}</div>${N.changes ? `<div class="sub">上次：${esc(N.changes)}</div>` : ''}<div class="row"><button class="secondary" type="button" id="notesBtn">看心得</button></div></div>`;
    $('notesBtn').onclick = openNotes;
    $('daysCnt').textContent = S.days.length ? `${S.days.length} 天` : '';
    const openT = new Set([...$('days').querySelectorAll('details[open]')].map(x => x.dataset.t));   // 刷新时别把她正在看的那篇收起来
    const L = S.letter, pend = L && L.pending ? `<div class="sub">在问 ${esc(L.from)}：${esc(L.q)}…</div>` : '';
    // 日记只有她自己写，这里不显示；只列日期、钱、好奇的事和回信
    $('days').innerHTML = pend + (S.days.length ? S.days.map(d => d.curious
      ? `<details class="sub" data-t="${esc(d.t)}"${openT.has(String(d.t)) ? ' open' : ''}><summary><b>${esc(d.date)}</b> ${d.money != null ? `💰 ${esc(d.money)}` : ''}${d.wrote ? ' · 写了日记' : ''}</summary><div>好奇：${esc(d.curious)}</div>${d.answer ? `<div>${esc(d.from || '')} 回信：${esc(d.answer)}</div>` : ''}</details>`
      : `<div class="sub"><b>${esc(d.date)}</b> ${d.money != null ? `💰 ${esc(d.money)}` : ''}${d.wrote ? ' · 写了日记' : ''}</div>`).join('') : '<div class="sub">还没过完一天</div>');
    const SH = S.shares || [];
    $('sharesCnt').textContent = SH.length ? `${SH.length} 条` : '';
    $('shares').innerHTML = SH.length ? SH.map(x => `<div class="sub"><div>${esc(x.text)}</div><div style="opacity:.75">${esc(x.where || '')}${x.to && x.to.length ? ' · ' + x.to.map(r => `${esc(r.name)}${r.at ? ' ✓' : '（等她出来）'}`).join('、') : ' · 大家庭里还没有别人'}</div></div>`).join('') : '<div class="sub">她还没分享过</div>';
    $('status').textContent = S.status || (S.running ? '' : '没在玩');
    $('ind').innerHTML = S.running ? `<i class="dot ${esc(S.phase || 'idle')}"></i><b>${esc(S.phase === 'think' ? '思考中' : S.phase === 'review' ? '写日记' : '在玩')}</b>` : '';
  }

  async function refresh() { S = await call('state'); render(); }
  window.pet.on('plugin:stardew', d => { S = d; render(); });
  $('go').onclick = async () => { showErr(await call(S && S.running ? 'stop' : 'start')); refresh(); };
  $('pet').onchange = e => call('cfg', { pet: e.target.value });
  for (const d of document.querySelectorAll('aside details')) {
    try { d.open = localStorage.getItem('stardew.open.' + d.dataset.k) === '1'; } catch {}
    d.addEventListener('toggle', () => { try { localStorage.setItem('stardew.open.' + d.dataset.k, d.open ? '1' : '0'); } catch {} });
  }
  $('form').onsubmit = async e => { e.preventDefault(); const t = $('input').value.trim(); if (!t) return; $('input').value = ''; await call('say', { text: t }); refresh(); };

  function openNotes() {
    const N = S.notes;
    $('notesInfo').dataset.tip = '一行一条。她每次做决定都会看这些；每天结束她会自己回顾、改写，你也可以直接改。' + (N.changes ? `\n上次改动：${N.changes}${N.t ? `（${new Date(N.t).toLocaleString()}）` : ''}` : '');
    $('lessons').value = N.lessons.join('\n');
    $('notesSheet').hidden = false;
  }
  $('notesSave').onclick = async () => { S = await call('editNotes', { lessons: $('lessons').value.split('\n').map(x => x.trim()).filter(Boolean) }); render(); $('notesSheet').hidden = true; };

  const fields = ['url', 'perMinute', 'mapRadius', 'timeMode'];
  const LEAD_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
  let playPick = null, consultPick = null;
  // 存的是 model（chat|idle）+ play{adapter,model} + effort；控件里合成一个值
  const playValue = c => {
    const pl = c.play || {}, conn = (S.playConns || []).find(x => x.id === pl.adapter);
    if (!pl.adapter) return { adapter: c.model === 'idle' ? 'idle' : 'chat', model: '', effort: c.effort || '' };
    if (conn && conn.effortInName) { const [base, e] = ModelPick.splitEffort(pl.model); return { adapter: pl.adapter, model: e ? ModelPick.joinEffort(base, c.effort && c.effort !== 'max' ? c.effort : e) : pl.model, effort: '' }; }
    return { adapter: pl.adapter, model: pl.model || '', effort: c.effort || '' };
  };
  const collect = () => {
    const o = {}; for (const k of fields) o[k] = $(k).value;
    o.perMinute = Number(o.perMinute); o.mapRadius = Number(o.mapRadius);
    o.bubble = $('bubble').checked; o.indicator = $('indicator').checked; o.learn = $('learn').checked;
    const pv = playPick.get(), follow = pv.adapter === 'chat' || pv.adapter === 'idle';
    o.model = follow ? pv.adapter : S.cfg.model;
    o.play = follow ? { adapter: '', model: '' } : { adapter: pv.adapter, model: pv.model };
    o.effort = pv.effort || (follow ? '' : ModelPick.splitEffort(pv.model)[1]);
    o.consult = consultPick.get();
    return o;
  };
  $('optBtn').onclick = () => {
    const c = S.cfg;
    for (const k of fields) $(k).value = c[k] ?? '';
    playPick = ModelPick.create({ conns: S.playConns || [], value: playValue(c), label: '星露谷出手', lead: [['chat', '跟她的语言模型（推荐）'], ['idle', '跟她的待机模型（便宜）']], leadEfforts: LEAD_EFFORTS });
    $('playPick').replaceChildren(playPick.el);
    consultPick = ModelPick.create({ conns: S.playConns || [], value: c.consult || {}, label: '请教', lead: [['', '自动（反重力 Neon）']], tail: [['off', '不问']] });
    $('consultPick').replaceChildren(consultPick.el);
    $('bubble').checked = !!c.bubble; $('indicator').checked = c.indicator !== false; $('learn').checked = c.learn !== false; $('testOut').textContent = '';
    $('optSheet').hidden = false;
  };
  $('testBtn').onclick = async () => { await call('cfg', { url: $('url').value }); $('testOut').textContent = '连接中…'; const r = await call('test'); $('testOut').textContent = r.text; refresh(); };
  const closeSheet = async sh => { if (sh.hidden) return; if (sh.id === 'optSheet') { const r = await call('cfg', collect()); S = r && r.cfg ? r : S; } sh.hidden = true; render(); };
  for (const sh of document.querySelectorAll('.sheet')) {
    sh.addEventListener('mousedown', e => { sh._down = e.target === sh; });
    sh.addEventListener('click', e => { if (e.target === sh && sh._down) closeSheet(sh); });
    for (const b of sh.querySelectorAll('[data-close]')) b.onclick = () => closeSheet(sh);
  }
  document.addEventListener('keydown', e => { if (e.key !== 'Escape') return; const sh = [...document.querySelectorAll('.sheet')].reverse().find(x => !x.hidden); if (sh) closeSheet(sh); });
  refresh();
})();
