// 跑团窗口：左边是记录（KP 的描述、调查员的行动、骰子结果），右边是模组背景、调查员卡和等你掷的检定。
(() => {
  const $ = id => document.getElementById(id);
  const call = (m, a) => window.pet.plugin.call('trpg', m, a);
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  let S = null, viewing = null;   // viewing：正在翻看的旧的一局
  const money = u => {
    if (!u) return '';
    const tok = u.input + u.output, k = tok >= 1000 ? (tok / 1000).toFixed(1) + 'K' : String(tok);
    if (u.cost > 0) return `约 $${u.cost < 0.01 ? u.cost.toFixed(4) : u.cost.toFixed(2)}${u.unknown ? '+' : ''} · ${k} token`;
    return tok ? `${k} token` : '';
  };
  const DIFF = { regular: '', hard: '困难', extreme: '极难' };

  function render() {
    if (!S) return;
    const g = viewing || S.game;
    $('title').textContent = g ? `${g.title || '（KP 在准备模组…）'}${viewing ? '（往期）' : ''}` : '跑团';
    $('meta').textContent = g ? [`KP：${g.kpName}`, g.round ? `第 ${g.round} 轮` : '', money(g.usage), g.ended ? '已结束' : S.paused && !viewing ? '暂停中' : ''].filter(Boolean).join(' · ') : '';
    const live = !!(S.game && !S.game.ended) && !viewing;
    $('pause').hidden = $('end').hidden = !live;
    $('pause').textContent = S.paused ? '继续' : '暂停';

    // 记录
    const log = $('log');
    if (!g) log.innerHTML = '<div class="empty">点右上角「新的一局」开团。<br>可以让她当 KP 带你玩，也可以你当 KP，让她们当调查员。<br>骰子全部由程序掷，指令和常见骰娘一样：.ra 侦查、.r 1d6、.sc 1/1d6、.st、.coc。</div>';
    else {
      log.innerHTML = g.log.map(e => {
        const av = e.avatar ? `style="background-image:url('${esc(e.avatar)}')"` : '';
        if (e.kind === 'kp' || e.kind === 'intro') return `<div class="e kp ${e.kind}"><div class="av" ${av}>${e.avatar ? '' : 'KP'}</div><div style="flex:1"><div class="who">${esc(e.kind === 'intro' ? `开场 · ${e.name}` : `KP · ${e.name}`)}</div><div class="text">${esc(e.text)}</div></div></div>`;
        if (e.kind === 'pc' || e.kind === 'user') return `<div class="e pc ${e.who === 'user' ? 'me' : ''}"><div class="av" ${av}>${e.who === 'user' ? '你' : ''}</div><div><div class="who">${esc(e.name)}</div><div class="text">${esc(e.text)}</div></div></div>`;
        if (e.kind === 'roll') {
          const cls = e.success === true ? 'ok' : e.success === false ? 'bad' : '';
          const txt = esc(e.text).replace(/(大成功|极难成功|困难成功|成功|大失败|失败)(?![^<]*>)/, '<b>$1</b>');
          return `<div class="e roll ${cls}">${txt}</div>`;
        }
        return `<div class="e sys">${esc(e.text)}</div>`;
      }).join('') + (!viewing && S.busy ? `<div class="e typing">${esc(nameOf(S.calling))}在想…</div>` : '') +
        (g.ended && g.scenario && g.scenario.secret ? `<details class="e"><summary>看看 KP 的守秘人资料</summary><div class="sys" style="text-align:left">${esc(g.scenario.secret)}</div></details>` : '');
      if (!viewing) log.scrollTop = log.scrollHeight;
    }

    // 右边：背景、调查员卡、等你掷的检定
    const side = $('side');
    if (!g) side.innerHTML = '<h2>调查员</h2><div class="card sub">开团后在这里看大家的卡</div>';
    else {
      const pend = (!viewing && g.pending) ? g.pending.map((x, i) => ({ x, i })).filter(({ x }) => x.who === 'user' || g.kp === 'user') : [];
      const nm = id => { const p = g.players.find(q => q.id === id); return p && p.sheet ? p.sheet.name : '?'; };
      side.innerHTML =
        (pend.length ? `<h2>等你掷</h2><div class="pend">${pend.map(({ x, i }) => `<button class="primary" type="button" data-roll="${i}">${x.kind === 'san' ? `理智检定 ${esc(x.loss)}` : `${DIFF[x.difficulty] || ''}${esc(x.skill)}${x.bonus > 0 ? ` 奖励骰×${x.bonus}` : x.bonus < 0 ? ` 惩罚骰×${-x.bonus}` : ''}`}${g.kp === 'user' ? `（${esc(nm(x.who))}）` : ''}${x.reason ? ` · ${esc(x.reason)}` : ''}</button>`).join('')}</div>` : '') +
        (g.scenario ? `<h2>背景</h2><div class="card intro-card">${esc(g.scenario.intro)}</div>` : '') +
        '<h2>调查员</h2>' + g.players.map(p => card(p)).join('');
      side.querySelectorAll('[data-roll]').forEach(b => { b.onclick = async () => apply(await call('roll', { index: +b.dataset.roll })); });
    }

    // 底部：现在轮到谁
    const sg = S.game, turn = $('turn');
    let t = '', mine = false;
    if (viewing) t = '在看往期的记录。';
    else if (!sg || sg.ended) t = sg ? '这局结束了。点「新的一局」再开一局。' : '';
    else if (S.paused) t = '暂停中。点「继续」接着跑。';
    else if (sg.phase === 'prep') t = S.busy ? `${nameOf(S.calling)}在准备…` : '准备中…';
    else if (sg.wait === 'user') { mine = true; t = sg.kp === 'user' ? '轮到你（KP）：描述发生了什么，点名谁行动；或者点「继续」让大家接着行动。' : sg.pending.some(x => x.who === 'user') ? '轮到你了：先在右边掷骰，再说你做什么（或者点「继续」）。' : '轮到你了：说你的调查员做什么。不想行动就点「继续」。'; }
    else if (S.busy) t = `${nameOf(S.calling)}在想…`;
    else t = '…';
    turn.textContent = t; turn.className = mine ? 'mine' : '';
    $('skip').hidden = !(sg && !sg.ended && !viewing && (sg.wait === 'user' || S.paused));
    $('skip').textContent = S.paused ? '继续' : sg && sg.kp === 'user' ? '让大家继续' : '这轮不行动';
    $('err').textContent = S.lastError || '';
  }
  const nameOf = id => { if (!id) return '有人'; const p = S.pets.find(x => x.id === id); return p ? p.name : '有人'; };

  function card(p) {
    const s = p.sheet;
    if (!s) return `<div class="card"><div class="name">${esc(p.name)}</div><div class="sub">在车卡…</div></div>`;
    const bar = (cls, v, max) => `<div class="bar ${cls}"><i style="width:${Math.max(0, Math.min(100, (v / Math.max(1, max)) * 100))}%"></i></div>`;
    const hi = new Set(s.picked || []);
    const skills = Object.entries(s.skills).filter(([k, v]) => v > 0).sort((a, b) => (hi.has(b[0]) - hi.has(a[0])) || b[1] - a[1]);
    return `<div class="card"><div class="row" style="gap:8px">${p.avatar ? `<div class="av" style="width:30px;height:30px;background-image:url('${esc(p.avatar)}')"></div>` : p.id === 'user' ? '<div class="av" style="width:30px;height:30px">你</div>' : ''}<div><div class="name">${esc(s.name)}</div><div class="sub">${esc(s.age)} 岁 · ${esc(s.occupation)}${p.id === 'user' ? ' · 你' : ` · ${esc(p.name)}扮演`}</div></div></div>
      <div class="bars"><span>HP</span>${bar('hp', s.hp, s.hpMax)}<span>${s.hp}/${s.hpMax}</span><span>SAN</span>${bar('san', s.san, 99)}<span>${s.san}</span><span>MP</span>${bar('', s.mp, s.mpMax)}<span>${s.mp}/${s.mpMax}</span><span>幸运</span>${bar('', s.luck, 99)}<span>${s.luck}</span></div>
      ${s.status && s.status.length ? `<div class="tags">${s.status.map(x => `<span>${esc(x)}</span>`).join('')}</div>` : ''}
      <details><summary>属性和技能</summary>
        <div class="skills">${Object.entries({ 力量: 'STR', 体质: 'CON', 体型: 'SIZ', 敏捷: 'DEX', 外貌: 'APP', 智力: 'INT', 意志: 'POW', 教育: 'EDU' }).map(([z, k]) => `<span><em>${z}</em>${s.attrs[k]}</span>`).join('')}<span><em>伤害加值</em>${esc(s.db)}</span><span><em>移动</em>${s.mov}</span></div>
        <div class="skills" style="margin-top:6px">${skills.map(([k, v]) => `<span class="${hi.has(k) ? 'hi' : ''}"><em>${esc(k)}</em>${v}</span>`).join('')}</div>
        ${s.background ? `<div class="sub" style="margin-top:6px">${esc(s.background)}</div>` : ''}
      </details></div>`;
  }

  const apply = r => { if (r && r.cfg) { S = { ...S, ...r }; $('err').textContent = ''; } else if (r && r.text) { $('err').textContent = r.text; return; } render(); };
  window.pet.on('plugin:table', d => { S = { ...S, ...d }; render(); });

  // 发言 / 指令
  $('form').addEventListener('submit', async e => {
    e.preventDefault(); const v = $('input').value.trim(); if (!v) return;
    viewing = null; $('input').value = ''; const r = await call('say', { text: v });
    if (r && r.ok === false && r.text) { $('err').textContent = r.text; if (!/^[.。．]/.test(v)) $('input').value = v; } else apply(r);
  });
  $('input').addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); $('form').requestSubmit(); } });
  $('skip').onclick = async () => apply(await call('skip'));
  $('pause').onclick = async () => apply(await call('pause', { on: !S.paused }));
  $('end').onclick = async () => { if (confirm(S.game.kp === 'user' ? '结束这一局？' : '让 KP 收尾、结束这一局？')) apply(await call('end')); };

  // 新的一局
  const show = (id, on) => { $(id).hidden = !on; };
  function fillNew() {
    const c = S.cfg, pets = S.pets;
    $('kp').innerHTML = pets.map(p => `<option value="${esc(p.id)}">${esc(p.name)}</option>`).join('') + '<option value="user">我来当 KP</option>';
    $('kp').value = c.kp === 'user' || pets.some(p => p.id === c.kp) ? c.kp : (pets[0] || {}).id || 'user';
    $('userOcc').innerHTML = S.occupations.map(o => `<option>${esc(o)}</option>`).join('');
    $('userOcc').value = S.occupations.includes(c.userOcc) ? c.userOcc : S.occupations[0];
    $('userName').value = c.userName || ''; $('userPlays').checked = c.userPlays !== false; $('era').value = c.era || ''; $('theme').value = c.theme || ''; $('model').value = c.model || 'chat';
    fillPlayers(); modLabel();
  }
  function fillPlayers() {
    const kp = $('kp').value, c = S.cfg, pets = S.pets.filter(p => p.id !== kp);
    const chosen = c.players && c.players.length ? c.players : S.pets.map(p => p.id);
    $('players').innerHTML = pets.length ? pets.map(p => `<label><input type="checkbox" data-id="${esc(p.id)}" ${chosen.includes(p.id) ? 'checked' : ''}>${esc(p.name)}</label>`).join('') : '<span class="hint">桌面上没有别的角色（可以在「AI大家族」里加）</span>';
    const userKp = kp === 'user';
    for (const id of ['meRow', 'themeL', 'themeBox']) $(id).hidden = userKp;
    $('meL1').hidden = $('meL2').hidden = userKp || !$('userPlays').checked;
    $('newHint').textContent = userKp ? '你当 KP：描述场景，用 .ra 技能 @名字 让调查员检定，她们会自己行动、自己车卡。' : '骰子全部由程序掷，KP 只讲故事、决定要不要检定。属性是随机掷的，开局后可以用 .st 改。';
  }
  function modLabel() { const st = S.staged; $('modName').textContent = st ? `${st.name}（${st.size} 字）${st.size > 12000 ? '，KP 只看得到前 12000 字' : ''}` : '支持 .txt / .md'; $('dropMod').hidden = !st; $('theme').disabled = !!st; }
  $('kp').onchange = fillPlayers; $('userPlays').onchange = fillPlayers;
  $('pickMod').onclick = async () => { const r = await call('pickModule'); if (r && r.error) { alert(r.error); return; } if (r) { S.staged = r; modLabel(); } };
  $('dropMod').onclick = async () => { await call('dropModule'); S.staged = null; modLabel(); };
  $('newBtn').onclick = async () => {
    if (S.game && !S.game.ended && !confirm('现在这局还没跑完。开新的一局，这局就算结束了，确定吗？')) return;
    S = { ...S, ...(await call('state')) }; fillNew(); show('newSheet', true);
  };
  $('newCancel').onclick = () => show('newSheet', false);
  $('newGo').onclick = async () => {
    const opts = { kp: $('kp').value, players: [...$('players').querySelectorAll('input')].filter(x => x.checked).map(x => x.dataset.id), userPlays: $('userPlays').checked,
      userName: $('userName').value.trim(), userOcc: $('userOcc').value, era: $('era').value.trim(), theme: $('theme').value.trim(), model: $('model').value, useModule: !!S.staged };
    $('newGo').disabled = true;
    try { const r = await call('new', opts); if (r && r.ok === false) { alert(r.text); return; } viewing = null; show('newSheet', false); apply(r); }
    finally { $('newGo').disabled = false; }
  };

  // 设置
  $('optBtn').onclick = () => { $('perMinute').value = S.cfg.perMinute; $('maxRounds').value = S.cfg.maxRounds; show('optSheet', true); };
  $('optOk').onclick = async () => { show('optSheet', false); apply(await call('cfg', { perMinute: $('perMinute').value, maxRounds: $('maxRounds').value })); };

  // 往期：没跑完的可以接着跑
  $('archBtn').onclick = () => {
    const a = S.archive || [];
    $('arch').innerHTML = a.length ? a.map(x => `<button class="secondary" type="button" data-id="${esc(x.id)}" data-ended="${x.ended ? 1 : 0}"><span>${esc(x.title)}</span><small>${esc(x.kp ? 'KP ' + x.kp + ' · ' : '')}${new Date(x.started).toLocaleDateString('zh-CN')}${x.ended ? '' : ' · 没跑完，点开接着跑'}</small></button>`).join('') : '<span class="hint">还没有跑过</span>';
    $('archBack').hidden = !viewing; show('archSheet', true);
  };
  $('arch').onclick = async e => {
    const b = e.target.closest('button[data-id]'); if (!b) return;
    show('archSheet', false);
    if (b.dataset.ended === '0') { viewing = null; apply(await call('resume', { id: b.dataset.id })); return; }
    viewing = S.game && S.game.id === b.dataset.id ? null : await call('load', { id: b.dataset.id }); render();
  };
  $('archBack').onclick = () => { viewing = null; show('archSheet', false); render(); };
  $('archOk').onclick = () => show('archSheet', false);
  document.addEventListener('keydown', e => { if (e.key === 'Escape') for (const id of ['newSheet', 'optSheet', 'archSheet']) show(id, false); });

  call('state').then(r => { S = r; render(); if (!S.game) { fillNew(); show('newSheet', true); } });
})();
