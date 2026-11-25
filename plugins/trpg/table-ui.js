// 跑团窗口：左边是记录（KP 的描述、调查员的行动、骰子结果、资料图、悄悄话），右边是行动顺序、等你掷的检定、模组背景和调查员卡。
// 点调查员卡打开调查员页（完整的 COC7 调查员卡）：自己的卡开团前能分技能点、改背景。
(() => {
  const $ = id => document.getElementById(id);
  const call = (m, a) => window.pet.plugin.call('trpg', m, a);
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  let S = null, viewing = null, sheetOf = null;   // viewing：在看的旧的一局；sheetOf：调查员页开着的是谁
  const money = u => {
    if (!u) return '';
    const tok = u.input + u.output, k = tok >= 1000 ? (tok / 1000).toFixed(1) + 'K' : String(tok);
    if (u.cost > 0) return `约 $${u.cost < 0.01 ? u.cost.toFixed(4) : u.cost.toFixed(2)}${u.unknown ? '+' : ''} · ${k} token`;
    return tok ? `${k} token` : '';
  };
  const DIFF = { regular: '', hard: '困难', extreme: '极难' };
  const ATTR = [['STR', '力量'], ['CON', '体质'], ['SIZ', '体型'], ['DEX', '敏捷'], ['APP', '外貌'], ['INT', '智力'], ['POW', '意志'], ['EDU', '教育']];
  const nameOf = id => { if (!id) return '有人'; const p = S.pets.find(x => x.id === id); return p ? p.name : '有人'; };
  const invName = (g, id) => { const p = g.players.find(x => x.id === id); return p && p.sheet ? p.sheet.name : id === 'user' ? '你' : nameOf(id); };

  function render() {
    if (!S) return;
    const g = viewing || S.game;
    $('title').textContent = g ? `${g.title || '（KP 在准备模组…）'}${viewing ? '（往期）' : ''}` : '跑团';
    $('meta').textContent = g ? [`KP：${g.kpName}`, g.round ? `第 ${g.round} 轮` : '', g.day > 1 ? `故事第 ${g.day} 天` : '', g.combat && !g.ended ? '战斗中' : '', money(g.usage), g.ended ? '已结束' : S.paused && !viewing ? '暂停中' : ''].filter(Boolean).join(' · ') : '';
    const live = !!(S.game && !S.game.ended) && !viewing;
    $('pause').hidden = $('end').hidden = !live;
    $('pause').textContent = S.paused ? '继续' : '暂停';
    $('redo').hidden = !(S.canRedo && !viewing && S.game && S.game.kp !== 'user' && !S.busy);
    $('export').hidden = !g;

    // 记录
    const log = $('log');
    if (!g) log.innerHTML = '<div class="empty">点右上角「新的一局」开团。<br>可以让她当 KP 带你和别的角色玩，也可以你当 KP，让她们当调查员。<br>骰子全部由程序掷，指令和常见骰娘一样：.ra 侦查、.r 1d6、.sc 1/1d6、.st、.coc、.help。</div>';
    else {
      log.innerHTML = g.log.map(e => {
        const av = e.avatar ? `style="background-image:url('${esc(e.avatar)}')"` : '';
        const hid = e.hidden ? ' hid' : '';
        if (e.kind === 'kp' || e.kind === 'intro') return `<div class="e kp ${e.kind}"><div class="av" ${av}>${e.avatar ? '' : 'KP'}</div><div style="flex:1"><div class="who">${esc(e.kind === 'intro' ? `开场 · ${e.name}` : `KP · ${e.name}`)}</div><div class="text">${esc(e.text)}</div></div></div>`;
        if (e.kind === 'whisper') return `<div class="e kp whisper"><div class="av" ${av}>KP</div><div style="flex:1"><div class="who">KP 悄悄告诉${e.to === 'user' ? '你' : esc(e.toName)}</div><div class="text">${esc(e.text)}</div></div></div>`;
        if (e.kind === 'ooc' || e.kind === 'kpooc') return `<div class="e ooc">（场外）${esc(e.kind === 'kpooc' ? `KP · ${e.name}` : e.name)}：${esc(e.text)}</div>`;
        if (e.kind === 'handout') return `<div class="e handout"><div class="who">KP 给大家看了：${esc(e.file)}</div>${e.url ? `<img src="${esc(e.url)}" alt="${esc(e.file)}" data-zoom>` : '<div class="sys">（图片找不到了）</div>'}</div>`;
        if (e.kind === 'pc' || e.kind === 'user') return `<div class="e pc ${e.who === 'user' ? 'me' : ''}"><div class="av" ${av}>${e.who === 'user' ? '你' : ''}</div><div><div class="who">${esc(e.name)}</div><div class="text">${esc(e.text)}</div></div></div>`;
        if (e.kind === 'roll') {
          const cls = e.success === true ? 'ok' : e.success === false ? 'bad' : '';
          const txt = esc(e.text).replace(/(大成功|极难成功|困难成功|成功|大失败|失败)/, '<b>$1</b>');
          return `<div class="e roll ${cls}${hid}">${txt}</div>`;
        }
        return `<div class="e sys">${esc(e.text)}</div>`;
      }).join('') + (!viewing && S.busy ? `<div class="e typing">${esc(nameOf(S.calling))}在想…</div>` : '') +
        (g.ended && g.scenario && g.scenario.secret ? `<details class="e"><summary>看看 KP 的守秘人资料${g.memo ? '和笔记' : ''}</summary><div class="sys" style="text-align:left">${esc(g.scenario.secret)}${g.memo ? `\n\n笔记：${esc(g.memo)}` : ''}</div></details>` : '');
      if (!viewing) log.scrollTop = log.scrollHeight;
    }

    // 右边
    const side = $('side');
    if (!g) side.innerHTML = '<h2>调查员</h2><div class="card sub">开团后在这里看大家的卡</div>';
    else {
      const userKp = g.kp === 'user';
      const pend = !viewing && g.pending ? g.pending.map((x, i) => ({ x, i })).filter(({ x }) => x.who === 'user' || userKp) : [];
      const lf = !viewing && g.lastFail;
      const me = g.players.find(p => p.id === 'user');
      const order = !viewing && !g.ended && g.queue && g.queue.length ? `<div class="order">${g.combat ? '<span class="combat">战斗轮</span> · 按敏捷：' : '接下来：'}${g.queue.map((id, i) => i === 0 ? `<b>${esc(invName(g, id))}</b>` : esc(invName(g, id))).join(' → ')}${userKp ? '' : ' → KP'}</div>` : '';
      side.innerHTML = order +
        (pend.length ? `<h2>等你掷</h2><div class="pend">${pend.map(({ x, i }) => `<button class="primary" type="button" data-roll="${i}">${x.kind === 'san' ? `理智检定 ${esc(x.loss)}` : `${DIFF[x.difficulty] || ''}${esc(x.skill)}${x.opposed ? `（对抗 ${x.opposed}）` : ''}${x.bonus > 0 ? ` 奖励骰×${x.bonus}` : x.bonus < 0 ? ` 惩罚骰×${-x.bonus}` : ''}`}${userKp ? `（${esc(invName(g, x.who))}）` : ''}${x.reason ? ` · ${esc(x.reason)}` : ''}</button>`).join('')}</div>` : '') +
        (lf && me ? `<h2>刚才的${esc(lf.skill)}检定失败了</h2><div class="pend"><button class="secondary" type="button" data-act="push">孤注一掷（重掷，失败后果更严重）</button>${lf.luckNeed > 0 && me.sheet.luck >= lf.luckNeed ? `<button class="secondary" type="button" data-act="luck">花 ${lf.luckNeed} 点幸运补成成功（剩 ${me.sheet.luck}）</button>` : ''}</div>` : '') +
        (g.recap ? `<h2>线索板</h2><div class="card recap" style="cursor:default">${esc(g.recap)}</div>` : '') +
        (g.scenario ? `<h2>背景</h2><div class="card intro-card" style="cursor:default">${esc(g.scenario.intro)}</div>` : '') +
        `<h2>调查员（点开看完整的卡）</h2>` + g.players.map(p => card(p)).join('');
      side.querySelectorAll('[data-roll]').forEach(b => { b.onclick = async () => apply(await call('roll', { index: +b.dataset.roll })); });
      side.querySelectorAll('[data-act]').forEach(b => { b.onclick = async () => apply(await call('act', { kind: b.dataset.act })); });
      side.querySelectorAll('.card[data-pid]').forEach(c => { c.onclick = () => openSheet(c.dataset.pid); });
    }

    // 底部：现在轮到谁
    const sg = S.game, turn = $('turn');
    let t = '', mine = false;
    if (viewing) t = '在看往期的记录。';
    else if (!sg || sg.ended) t = sg ? '这局结束了。打 .en 给成功过的技能做成长检定，或者点「新的一局」。' : '';
    else if (S.paused) t = '暂停中。点「继续」接着跑。';
    else if (S.cooldown) t = `每分钟的发言次数到上限了，${Math.max(1, Math.ceil((S.cooldown - Date.now()) / 1000))} 秒后接着跑（设置里可以调）。`;
    else if (sg.wait === 'ready') { mine = true; t = '大家都车好卡了。点右边自己的卡看看、改改，弄好了点「车卡完成，开团」。'; }
    else if (sg.phase === 'prep') t = (S.busy ? `${nameOf(S.calling)}在准备…` : '准备中…') + (sg.players.some(p => p.id === 'user') && !sg.userReady ? ' 你可以先点右边自己的卡分点、写背景。' : '');
    else if (sg.wait === 'user') { mine = true; t = sg.kp === 'user' ? '轮到你（KP）：描述发生了什么，点名谁行动；或者点「让大家继续」。' : sg.pending.some(x => x.who === 'user') ? '轮到你了：先在右边掷骰，再说你做什么（或者点「这轮不行动」）。' : justRolled(sg) ? '检定掷完了：说你接着做什么，或者点「交给 KP」让 KP 描述结果。' : sg.combat ? '战斗轮，轮到你了：说你做什么（攻击就 .ra 斗殴 / .ra 手枪，打中了 .dmg 武器）。' : '轮到你了：说你的调查员做什么。不想行动就点「这轮不行动」。'; }
    else if (S.busy) t = `${nameOf(S.calling)}在想…`;
    else t = '…';
    turn.textContent = t; turn.className = mine ? 'mine' : '';
    $('skip').hidden = !(sg && !sg.ended && !viewing && (sg.wait === 'user' || S.paused));
    $('skip').textContent = S.paused ? '继续' : sg && sg.kp === 'user' ? '让大家继续' : sg && justRolled(sg) && !sg.pending.some(x => x.who === 'user') ? '交给 KP' : '这轮不行动';
    $('ready').hidden = !(sg && !sg.ended && !viewing && sg.phase === 'prep' && !sg.userReady && sg.players.some(p => p.id === 'user'));
    $('err').textContent = S.lastError || '';
    if (sheetOf && !$('sheetBox').hidden && !document.activeElement.closest?.('#inv')) renderSheet();
  }

  // 用户这一轮刚掷完骰（最后一条是用户的骰子）
  const justRolled = g => { const e = g.log[g.log.length - 1]; return !!(e && e.kind === 'roll' && e.who === 'user'); };
  setInterval(() => { if (S && S.cooldown) { if (S.cooldown < Date.now()) S.cooldown = 0; render(); } }, 1000);

  function card(p) {
    const s = p.sheet;
    if (!s) return `<div class="card"><div class="name">${esc(p.name)}</div><div class="sub">在车卡…</div></div>`;
    const bar = (cls, v, max) => `<div class="bar ${cls}"><i style="width:${Math.max(0, Math.min(100, (v / Math.max(1, max)) * 100))}%"></i></div>`;
    return `<div class="card" data-pid="${esc(p.id)}" role="button" tabindex="0" aria-label="打开${esc(s.name)}的调查员页"><div class="row" style="gap:8px">${p.avatar ? `<div class="av" style="width:30px;height:30px;background-image:url('${esc(p.avatar)}')"></div>` : p.id === 'user' ? '<div class="av" style="width:30px;height:30px">你</div>' : ''}<div><div class="name">${esc(s.name)}</div><div class="sub">${esc(s.age)} 岁 · ${esc(s.occupation)}${p.id === 'user' ? ' · 你' : ` · ${esc(p.name)}扮演`}</div></div></div>
      <div class="bars"><span>HP</span>${bar('hp', s.hp, s.hpMax)}<span>${s.hp}/${s.hpMax}</span><span>SAN</span>${bar('san', s.san, 99)}<span>${s.san}</span><span>MP</span>${bar('', s.mp, s.mpMax)}<span>${s.mp}/${s.mpMax}</span><span>幸运</span>${bar('', s.luck, 99)}<span>${s.luck}</span></div>
      ${s.status && s.status.length ? `<div class="tags">${s.status.map(x => `<span>${esc(x)}</span>`).join('')}</div>` : ''}</div>`;
  }

  // ---------- 调查员页 ----------
  function openSheet(pid) { sheetOf = pid; $('sheetBox').hidden = false; renderSheet(); }
  function renderSheet() {
    const g = viewing || S.game; const p = g && g.players.find(x => x.id === sheetOf); if (!p || !p.sheet) { $('sheetBox').hidden = true; return; }
    const s = p.sheet, mine = p.id === 'user' && !viewing && !g.ended, early = mine && (g.phase === 'prep' || g.round <= 1);
    const occ = S.occupations.find(o => o.name === s.occupation) || {};
    $('invTitle').textContent = `${s.name}的调查员卡${p.id === 'user' ? '' : `（${p.name}扮演）`}`;
    const inp = (k, v, ph) => mine ? `<input data-f="${k}" value="${esc(v)}" placeholder="${esc(ph || '')}">` : `<span>${esc(v) || '—'}</span>`;
    const half = v => Math.floor(v / 2), fifth = v => Math.floor(v / 5);
    const occSet = new Set(s.occSkills || []);
    const names = Object.keys(s.skills).sort((a, b) => (occSet.has(b) - occSet.has(a)) || ((b === '信用评级') - (a === '信用评级')) || ((s.intSkills || []).includes(b) - (s.intSkills || []).includes(a)) || (s.skills[b] - s.skills[a]));
    const base = k => s.skills[k] - (s.alloc.occ[k] || 0) - (s.alloc.int[k] || 0) - ((s.extra || {})[k] != null ? 0 : 0);
    const w = s.wealth || {};
    $('inv').innerHTML = `
      <div class="two">
        <div><h3>基本信息</h3><div class="kv">
          <span>姓名</span>${inp('name', s.name)}<span>玩家</span><span>${esc(s.player || (p.id === 'user' ? '你' : p.name))}</span>
          <span>时代</span><span>${esc(s.era || g.era || '')}</span><span>职业</span><span>${esc(s.occupation)}<small class="hint">（本职点 ${esc(occ.formula || '')}，信用评级 ${occ.cr ? occ.cr.join('~') : ''}）</small></span>
          <span>年龄</span><span>${esc(s.age)}</span><span>性别</span>${inp('gender', s.gender)}
          <span>住地</span>${inp('residence', s.residence)}<span>出生地</span>${inp('birthplace', s.birthplace)}
        </div>${s.ageNotes && s.ageNotes.length ? `<div class="hint" style="margin-top:6px">年龄修正：${esc(s.ageNotes.join('；'))}</div>` : ''}</div>
        <div><h3>属性</h3><div class="attrs">${ATTR.map(([k, z]) => `<div><span>${z}</span><b>${s.attrs[k]}</b><small>${half(s.attrs[k])}/${fifth(s.attrs[k])}</small></div>`).join('')}</div>
          <div class="attrs" style="margin-top:6px"><div><span>体力</span><b>${s.hp}/${s.hpMax}</b></div><div><span>魔法</span><b>${s.mp}/${s.mpMax}</b></div><div><span>理智</span><b>${s.san}</b><small>起始 ${s.sanStart ?? ''} 上限 ${s.sanMax}</small></div><div><span>幸运</span><b>${s.luck}</b></div>
          <div><span>移动</span><b>${s.mov}</b></div><div><span>伤害加值</span><b>${esc(s.db)}</b></div><div><span>体格</span><b>${s.build}</b></div><div><span>闪避</span><b>${s.skills.闪避}</b></div></div>
          ${s.status && s.status.length ? `<div class="tags">${s.status.map(x => `<span>${esc(x)}</span>`).join('')}</div>` : ''}
          ${mine ? '<div class="hint" style="margin-top:6px">属性要改就在聊天框打 .st，比如 .st 力量60（.coc 可以掷几组看看）。</div>' : ''}</div>
      </div>
      <div><h3>技能 <small class="hint">★ 是本职技能；数值后面是困难（一半）/ 极难（五分之一）</small></h3>
        ${early ? `<div class="pts" id="pts"></div>` : ''}
        <div class="skwrap"><table class="sk"><thead><tr><th>技能</th><th>基础</th>${early ? '<th>本职点</th><th>兴趣点</th>' : ''}<th>数值</th><th>困难/极难</th></tr></thead><tbody>
        ${names.map(k => { const v = s.skills[k]; return `<tr class="${occSet.has(k) ? 'occ' : ''} ${v === base(k) && !occSet.has(k) ? 'zero' : ''}"><td>${esc(k)}${(s.marks || []).includes(k) ? ' <small title="这局成功过，跑完可以做成长检定">✓</small>' : ''}</td><td>${base(k)}</td>${early ? `<td>${occSet.has(k) || k === '信用评级' ? `<input type="number" min="0" data-occ="${esc(k)}" value="${s.alloc.occ[k] || 0}">` : ''}</td><td>${k === '克苏鲁神话' ? '' : `<input type="number" min="0" data-int="${esc(k)}" value="${s.alloc.int[k] || 0}">`}</td>` : ''}<td><b>${v}</b></td><td>${half(v)}/${fifth(v)}</td></tr>`; }).join('')}
        </tbody></table></div>
        ${early ? `<div class="row" style="margin-top:8px"><button class="primary" type="button" id="saveAlloc">保存分点</button><button class="quiet" type="button" id="reroll">重新车卡（重掷属性）</button><span class="hint">开团第一轮之后就不能再分点了</span></div>` : ''}
      </div>
      <div class="two">
        <div><h3>武器</h3><table class="sk"><thead><tr><th>武器</th><th>技能</th><th>成功率</th><th>伤害</th><th>射程</th>${mine ? '<th></th>' : ''}</tr></thead><tbody>
          ${(s.weapons || []).map(n => { const x = S.weapons[n] || {}; const v = s.skills[x.skill] ?? 0; return `<tr><td>${esc(n)}</td><td>${esc(x.skill || '')}</td><td>${v}/${half(v)}/${fifth(v)}</td><td>${esc(x.damage || '')}</td><td>${esc(x.range || '')}</td>${mine ? `<td><button class="quiet" type="button" data-dmg="${esc(n)}">掷伤害</button></td>` : ''}</tr>`; }).join('')}
        </tbody></table>
        ${mine ? `<div class="row" style="margin-top:6px"><select id="addWeapon" aria-label="加一件武器">${Object.keys(S.weapons).filter(n => !(s.weapons || []).includes(n)).map(n => `<option>${esc(n)}</option>`).join('')}</select><button class="secondary" type="button" id="addWeaponBtn">带上</button></div>` : ''}
        <h3 style="margin-top:12px">资产（按信用评级 ${s.skills.信用评级}）</h3><div class="kv"><span>生活水平</span><span>${esc(w.level || '')}</span><span>现金</span><span>$${w.cash ?? ''}</span><span>资产</span><span>$${w.assets ?? ''}</span><span>消费水平</span><span>每天 $${w.spend ?? ''} 以内</span></div></div>
        <div><h3>背景</h3><div class="bs">
          ${Object.entries(S.backstoryFields).map(([k, z]) => `<label><span>${z}</span>${mine ? `<textarea data-bs="${k}">${esc((s.backstory || {})[k] || '')}</textarea>` : `<span>${esc((s.backstory || {})[k] || '—')}</span>`}</label>`).join('')}
          <label><span>背景故事</span>${mine ? `<textarea data-f="background">${esc(s.background || '')}</textarea>` : `<span>${esc(s.background || '—')}</span>`}</label>
        </div>${mine ? '<div class="row" style="margin-top:6px"><button class="primary" type="button" id="saveInfo">保存信息和背景</button></div>' : ''}</div>
      </div>`;
    if (early) {
      const pts = () => {
        const sum = sel => [...$('inv').querySelectorAll(sel)].reduce((a, x) => a + (Number(x.value) || 0), 0);
        const o = sum('[data-occ]'), i = sum('[data-int]');
        $('pts').innerHTML = `<span class="${o > s.points.occ ? 'over' : ''}">本职技能点（${esc(s.points.formula)}）：用了 ${o} / ${s.points.occ}</span><span class="${i > s.points.int ? 'over' : ''}">兴趣技能点（智力×2）：用了 ${i} / ${s.points.int}</span><span>信用评级要在 ${occ.cr ? occ.cr.join('~') : ''}</span>`;
      };
      pts(); $('inv').querySelectorAll('[data-occ],[data-int]').forEach(x => { x.oninput = pts; });
      $('saveAlloc').onclick = async () => {
        const occA = {}, intA = {};
        $('inv').querySelectorAll('[data-occ]').forEach(x => { if (+x.value) occA[x.dataset.occ] = +x.value; });
        $('inv').querySelectorAll('[data-int]').forEach(x => { if (+x.value) intA[x.dataset.int] = +x.value; });
        const r = await call('sheet', { alloc: { occ: occA, int: intA } }); if (r && r.ok === false) alert(r.text); else apply(r);
        renderSheet();
      };
      $('reroll').onclick = async () => { if (!confirm('重新掷属性、按职业重新分点？你分的点会没掉。')) return; apply(await call('sheet', { reroll: true })); renderSheet(); };
    }
    if (mine) {
      $('saveInfo').onclick = async () => {
        const patch = { backstory: {} };
        $('inv').querySelectorAll('[data-f]').forEach(x => { patch[x.dataset.f] = x.value; });
        $('inv').querySelectorAll('[data-bs]').forEach(x => { patch.backstory[x.dataset.bs] = x.value; });
        const r = await call('sheet', patch); if (r && r.ok === false) alert(r.text); else { apply(r); renderSheet(); }
      };
      const add = $('addWeaponBtn'); if (add) add.onclick = async () => { const r = await call('sheet', { weapons: [...(s.weapons || []), $('addWeapon').value] }); if (r && r.ok === false) alert(r.text); else { apply(r); renderSheet(); } };
      $('inv').querySelectorAll('[data-dmg]').forEach(b => { b.onclick = async () => { await say(`.dmg ${b.dataset.dmg}`); }; });
    }
  }
  $('invClose').onclick = () => { $('sheetBox').hidden = true; sheetOf = null; };

  const apply = r => { if (r && r.cfg) { S = { ...S, ...r }; $('err').textContent = ''; } else if (r && r.text) { $('err').textContent = r.text; return; } render(); };
  window.pet.on('plugin:table', d => { S = { ...S, ...d }; render(); });

  // 发言 / 指令
  async function say(v) {
    viewing = null; const r = await call('say', { text: v });
    if (r && r.ok === false && r.text) { $('err').textContent = r.text; return false; }
    apply(r); return true;
  }
  $('form').addEventListener('submit', async e => {
    e.preventDefault(); const v = $('input').value.trim(); if (!v) return;
    $('input').value = ''; if (!(await say(v)) && !/^[.。．]/.test(v)) $('input').value = v;
  });
  $('input').addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); $('form').requestSubmit(); } });
  $('skip').onclick = async () => apply(await call('skip'));
  $('ready').onclick = async () => apply(await call('ready'));
  $('redo').onclick = async () => { if (confirm('让 KP 把上一轮重说一遍？上一轮之后的骰子和发言都会撤掉。')) apply(await call('redo')); };
  $('export').onclick = async () => { const g = viewing || S.game; if (!g) return; const r = await call('export', { id: g.id }); if (r && r.ok === false) $('err').textContent = r.text; else if (r && r.file) $('err').textContent = `记录存到了 ${r.file}`; };
  $('pause').onclick = async () => apply(await call('pause', { on: !S.paused }));
  $('end').onclick = async () => { if (confirm(S.game.kp === 'user' ? '结束这一局？' : '让 KP 收尾、结束这一局？')) apply(await call('end')); };
  $('log').addEventListener('click', e => { const im = e.target.closest('img[data-zoom]'); if (im) { $('zoomImg').src = im.src; $('zoom').hidden = false; } });
  $('zoom').onclick = () => { $('zoom').hidden = true; };

  // ---------- 新的一局 ----------
  const show = (id, on) => { $(id).hidden = !on; };
  let modPick = '';
  function fillNew() {
    const c = S.cfg, pets = S.pets;
    $('kp').innerHTML = pets.map(p => `<option value="${esc(p.id)}">${esc(p.name)}</option>`).join('') + '<option value="user">我来当 KP</option>';
    $('kp').value = c.kp === 'user' || pets.some(p => p.id === c.kp) ? c.kp : (pets[0] || {}).id || 'user';
    $('userName').value = c.userName || ''; $('userGender').value = c.userGender || ''; $('userAge').value = c.userAge || 30;
    $('userPlays').checked = c.userPlays !== false; $('era').value = c.era || ''; $('theme').value = c.theme || ''; $('model').value = c.model || 'chat';
    $('sheetMode').value = c.sheetMode || 'standard'; $('pcMode').value = c.pcMode || 'self';
    fillOcc(c.userOcc); fillMods(); fillPlayers();
  }
  // 职业下拉框：按时代筛（有些职业只在 1920 年代或现代有），按拼音排
  const modernEra = era => /现代|当代|modern|20[0-9]{2}|19[5-9]0/i.test(era || '');
  function fillOcc(want) {
    const m = modernEra($('era').value || '1920'), keep = want || $('userOcc').value;
    const list = S.occupations.filter(o => !o.era || (o.era === 'modern') === m).sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));
    $('userOcc').innerHTML = list.map(o => `<option>${esc(o.name)}</option>`).join('');
    $('userOcc').value = list.some(o => o.name === keep) ? keep : list.some(o => o.name === '私家侦探') ? '私家侦探' : list[0].name;
    occInfo();
  }
  function fillMods() {
    $('modSel').innerHTML = '<option value="">不用模组：让 KP 按主题自己编</option>' + S.modules.map(m => `<option value="${esc(m.id)}">${esc(m.title)}（${m.chars} 字${m.images.length ? `，${m.images.length} 张图` : ''}）</option>`).join('');
    $('modSel').value = S.modules.some(m => m.id === modPick) ? modPick : '';
    modChanged();
  }
  function modChanged() {
    modPick = $('modSel').value; const m = S.modules.find(x => x.id === modPick);
    $('theme').hidden = !!m; $('viewMod').hidden = $('delMod').hidden = !m;
    $('modName').textContent = m ? `${m.title}：${m.chars} 字，${m.sections} 节${m.images.length ? `，资料图 ${m.images.join('、')}` : ''}${m.chars > 24000 ? '。模组很长，KP 每轮按目录翻需要的小节' : ''}${m.notes && m.notes.length ? `。注意：${m.notes.join('；')}` : ''}` : '.zip 里可以放 Word（.docx）、PDF、txt、md、网页和图片（地图、手稿会当资料图），都会转成 Markdown。扫描版 PDF 要先 OCR。';
  }
  function occInfo() { const o = S.occupations.find(x => x.name === $('userOcc').value); $('occInfo').textContent = o ? `本职技能点 ${o.formula}，信用评级 ${o.cr.join('~')}；本职技能：${o.skills.join('、').replace(/\|/g, '或').replace(/\(\*\)/g, '（任一）').replace(/社交/g, '社交（魅惑/话术/恐吓/说服挑一）').replace(/任意/g, '任意一项')}` : ''; }
  function fillPlayers() {
    const kp = $('kp').value, c = S.cfg, pets = S.pets.filter(p => p.id !== kp);
    const chosen = c.players && c.players.length ? c.players : S.pets.map(p => p.id);
    $('players').innerHTML = pets.length ? pets.map(p => `<label><input type="checkbox" data-id="${esc(p.id)}" ${chosen.includes(p.id) ? 'checked' : ''}>${esc(p.name)}</label>`).join('') + '<span class="hint" style="flex-basis:100%">几个都行，每个角色用她自己的模型；人越多每轮越慢、越花钱。想要更多调查员就去「AI大家族」多放几个角色。</span>' : '<span class="hint">桌面上没有别的角色（可以在「AI大家族」里加）</span>';
    const userKp = kp === 'user';
    for (const id of ['meRow', 'themeL', 'themeBox']) $(id).hidden = userKp;
    $('meL1').hidden = $('meL2').hidden = $('occL').hidden = $('occInfo').hidden = userKp || !$('userPlays').checked;
    $('newHint').dataset.tip = userKp ? '你当 KP：描述场景，用 .ra 技能 @名字 让调查员检定，她们会自己行动、自己车卡。' : '骰子全部由程序掷，KP 只讲故事、决定要不要检定。属性按年龄修正后随机掷，开团后点自己的卡可以分点、写背景。';
  }
  $('kp').onchange = fillPlayers; $('userPlays').onchange = fillPlayers; $('userOcc').onchange = occInfo; $('era').oninput = () => fillOcc(); $('modSel').onchange = modChanged;
  $('pickMod').onclick = async () => {
    $('pickMod').disabled = true; $('modName').textContent = '正在读模组、转成文字…（PDF 大的话要一会儿）';
    try {
      const r = await call('pickModule'); if (!r) { modChanged(); return; }
      if (r.ok === false) { alert(r.text); modChanged(); return; }
      S.modules = await call('modules'); modPick = r.module.id; fillMods();
    } finally { $('pickMod').disabled = false; }
  };
  $('viewMod').onclick = () => call('openModule', { id: modPick });
  $('delMod').onclick = async () => { const m = S.modules.find(x => x.id === modPick); if (!m || !confirm(`删掉模组「${m.title}」？（用过它的旧记录还在）`)) return; await call('removeModule', { id: modPick }); S.modules = await call('modules'); modPick = ''; fillMods(); };
  $('newBtn').onclick = async () => {
    if (S.game && !S.game.ended && !confirm('现在这局还没跑完。开新的一局，这局就算结束了，确定吗？')) return;
    S = { ...S, ...(await call('state')) }; fillNew(); show('newSheet', true);
  };
  $('newCancel').onclick = () => show('newSheet', false);
  $('newGo').onclick = async () => {
    const opts = { kp: $('kp').value, players: [...$('players').querySelectorAll('input')].filter(x => x.checked).map(x => x.dataset.id), userPlays: $('userPlays').checked,
      userName: $('userName').value.trim(), userGender: $('userGender').value.trim(), userAge: +$('userAge').value, userOcc: $('userOcc').value, sheetMode: $('sheetMode').value, pcMode: $('pcMode').value,
      era: $('era').value.trim(), theme: $('theme').value.trim(), model: $('model').value, moduleId: $('modSel').value || undefined };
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
  // 二级界面：按 Esc 或点外面就关（设置会先保存；用户 2026-11-25）
  const closeAll = () => { if (!$('optSheet').hidden) $('optOk').click(); for (const id of ['newSheet', 'archSheet', 'sheetBox']) show(id, false); $('zoom').hidden = true; sheetOf = null; };
  document.addEventListener('keydown', e => { if (e.key === 'Escape') closeAll(); });
  for (const id of ['newSheet', 'optSheet', 'archSheet', 'sheetBox']) {
    const sh = $(id); let down = false;
    sh.addEventListener('mousedown', e => { down = e.target === sh; });
    sh.addEventListener('click', e => { if (e.target !== sh || !down) return; if (id === 'optSheet') $('optOk').click(); else { show(id, false); if (id === 'sheetBox') sheetOf = null; } });
  }

  call('state').then(r => { S = r; render(); if (!S.game) { fillNew(); show('newSheet', true); } });
})();
