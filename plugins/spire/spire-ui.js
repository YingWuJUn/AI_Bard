// 爬塔窗口：左边是记录（她说的话、打算、做了什么），右边选谁来、玩法（独立 / 直觉 / 作弊）、现在的局面，其余收起来。
// 用户 2026-11-25：爬塔就是她自己玩，不要出主意的模式；说明都做成感叹号悬停；二级界面点外面就关。
(() => {
  const $ = id => document.getElementById(id);
  const call = (m, a) => window.pet.plugin.call('spire', m, a);
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  let S = null;
  const money = u => {
    if (!u) return '';
    const tok = u.input + u.output, k = tok >= 1000 ? (tok / 1000).toFixed(1) + 'K' : String(tok);
    // 缓存：输入里有多少是从缓存读的（Claude Code、Claude API 才知道）
    const hit = u.input && u.cacheRead ? ` · 缓存 ${Math.round(u.cacheRead / u.input * 100)}%` : '';
    if (u.cost > 0) return `约 $${u.cost < 0.01 ? u.cost.toFixed(4) : u.cost.toFixed(2)}${u.unknown ? '+' : ''} · ${k} token${hit}`;
    return tok ? `${k} token${hit}` : '';
  };
  // 来源只显示网站名（窗口里点链接会把这个窗口带走）
  const host = u => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return ''; } };
  const srcs = list => (list && list.length ? `<div class="src">来源：${list.slice(0, 4).map(x => esc(x.title && !/^https?:/.test(x.title) ? x.title : host(x.url))).join('；')}</div>` : '');
  const showErr = r => { $('err').textContent = r && r.ok === false ? r.text : ''; return r; };
  const STYLE = { solo: '独立模式', gut: '直觉模式', cheat: '作弊模式' };
  const CHEAT = { solving: x => `推演中（试了 ${x.tries || 0} 次，最远第 ${x.act || 0} 幕第 ${x.floor || 0} 层）`, found: () => '找到通关路线，照着走', failed: () => '没找到路线，她自己打', off: x => `停了${x.why ? '：' + x.why : ''}`, idle: () => '等开局' };
  const styleOf = c => { const G = c.intuition || {}; return !G.on ? 'solo' : G.cheat ? 'cheat' : 'gut'; };
  const MENU = { character_select: '选角色', modal: '弹窗', unlock: '解锁', patch_notes: '更新说明', cards_view: '看牌', card_pile: '牌堆', card_inspect: '看牌', relic_inspect: '看遗物', timeline: '时间线' };
  const TYPE = { menu: '主菜单', monster: '战斗', elite: '精英战', boss: 'Boss 战', hand_select: '选手牌', rewards: '战利品', card_reward: '选一张牌', map: '地图', event: '事件', rest_site: '篝火', shop: '商店', fake_merchant: '商人', treasure: '宝箱', card_select: '选牌', bundle_select: '选卡包', relic_select: '选遗物', crystal_sphere: '水晶球', game_over: '结算', overlay: '弹窗', unknown: '？' };

  function render() {
    if (!S) return;
    const c = S.cfg, st = styleOf(c);
    $('meta').innerHTML = [S.conn.ok ? `<span class="ok">● 连上了</span>${S.conn.mp ? ' · 联机房间' : ''}` : `<span class="bad">● ${esc(S.conn.text)}</span>`, esc(money(S.usage))].filter(Boolean).join(' · ');
    $('modePill').textContent = STYLE[st];
    $('go').textContent = S.running ? '停下' : '开始';
    $('go').className = S.running ? 'secondary' : 'primary';
    const ps = $('pet'); const want = S.pets.map(p => p.id).join();
    if (ps.dataset.k !== want) { ps.innerHTML = S.pets.map(p => `<option value="${esc(p.id)}">${esc(p.name)}</option>`).join(''); ps.dataset.k = want; }
    if (S.pet) ps.value = S.pet.id;
    for (const b of document.querySelectorAll('.seg button')) b.setAttribute('aria-pressed', String(b.dataset.style === st));
    const gs = S.intuition && S.intuition.status, cheat = S.intuition && S.intuition.cheat;
    $('styleNote').innerHTML = st === 'solo' ? '' : !(c.intuition || {}).adDir ? '<span class="warn">还没装 AlphaDefect：在设置的「直觉和作弊」里填好</span>'
      : esc([gs ? `直觉：${gs}` : '', st === 'cheat' && cheat ? `作弊：${CHEAT[cheat.state] ? CHEAT[cheat.state](cheat) : cheat.state}` : ''].filter(Boolean).join(' · '));

    // 记录
    const log = $('log');
    if (!S.log.length) {
      log.innerHTML = `<div class="empty"><div class="big">🗡️</div><b>和她一起爬《杀戮尖塔2》</b>
        <div>装好模组，右上角「设置」里测试连接，选好玩法按「开始」 <span class="i" tabindex="0" data-tip="在游戏里装 STS2-Agent 模组：Steam 创意工坊订阅，或者把 Release 里的 STS2AIAgent.dll、STS2AIAgent.pck、mod_id.json 放进 <游戏目录>/mods/。还用 STS2MCP 的话在设置里换回去。下面的输入框可以跟她说话。">!</span></div></div>`;
    } else {
      log.innerHTML = S.log.map(e => {
        if (e.kind === 'say') return `<div class="e say"><div class="av" ${e.avatar ? `style="background-image:url('${esc(e.avatar)}')"` : ''}></div><div style="flex:1"><div class="who">${esc(e.name)}</div><div class="text">${esc(e.text)}</div></div></div>`;
        if (e.kind === 'plan') return `<div class="e plan"><b>打算</b>${esc(e.text)}</div>`;
        if (e.kind === 'act') return `<div class="e act">▸ ${esc(e.text)}</div>`;
        if (e.kind === 'err') return `<div class="e err">✕ ${esc(e.text)}</div>`;
        if (e.kind === 'gut') return `<div class="e gut">✦ ${esc(e.text)}</div>`;
        if (e.kind === 'jev') return `<div class="e jev">⚖ ${esc(e.text)}</div>`;
        if (e.kind === 'learn') return `<div class="e learn">✎ ${esc(e.text)}${srcs(e.sources)}</div>`;
        if (e.kind === 'user') return `<div class="e user">${esc(e.text)}</div>`;
        return `<div class="e sys">${esc(e.text)}</div>`;
      }).join('') + (S.busy ? `<div class="e typing">${esc(S.calling || '她')}在想…</div>` : '');
      log.scrollTop = log.scrollHeight;
    }

    // 局面
    const g = S.game;
    if (!g) $('game').innerHTML = `<div class="sub">${S.conn.ok ? '读不到画面' : '还没连上游戏'}</div>`;
    else {
      const hp = g.maxHp ? Math.max(0, Math.min(100, Math.round(g.hp / g.maxHp * 100))) : 0;
      $('game').innerHTML = `<div style="display:grid;gap:6px">
        <div class="name">${esc(TYPE[g.type] || '其他画面')}${g.type === 'menu' && MENU[g.screen] ? ` · ${MENU[g.screen]}` : ''}</div>
        ${g.act ? `<div class="sub">第 ${g.act} 幕 · 第 ${g.floor} 层${g.ascension ? ` · 进阶 ${g.ascension}` : ''}</div>` : ''}
        ${g.character ? `<div>${esc(g.character)} · HP ${g.hp}/${g.maxHp} · 金币 ${g.gold}${g.energy != null ? ` · 能量 ${g.energy}/${g.maxEnergy}` : ''}${g.block ? ` · 格挡 ${g.block}` : ''}</div><div class="bar"><i style="width:${hp}%"></i></div>` : ''}
        ${g.hand ? `<div class="tags">${g.hand.map(x => `<span class="${x.ok ? '' : 'off'}">${esc(x.name)}${x.up ? '+' : ''} ${esc(x.cost)}</span>`).join('')}</div>` : ''}
        ${g.enemies ? g.enemies.map(e => `<div class="sub">${esc(e.name)} HP ${e.hp}/${e.maxHp}${e.block ? ` 格挡 ${e.block}` : ''} · ${esc(e.intent)}</div>`).join('') : ''}
        ${g.players ? `<div class="sub">队伍：${g.players.map(p => `${esc(p.character)}${p.local ? '（她）' : ''} ${p.hp}/${p.maxHp}`).join('，')}</div>` : ''}
        ${g.relics && g.relics.length ? `<div class="sub">遗物：${esc(g.relics.join('、'))}</div>` : ''}
        ${g.potions && g.potions.length ? `<div class="sub">药水：${esc(g.potions.join('、'))}</div>` : ''}
        ${g.waiting ? `<div class="sub">${esc(g.waiting)}</div>` : ''}</div>`;
    }
    $('histCnt').textContent = S.history.length ? `${S.history.length} 局` : '';
    $('hist').innerHTML = S.history.length ? S.history.map(h => `<div class="sub">${new Date(h.t).toLocaleDateString()} · ${esc(h.pet)} · ${esc(h.character)} 第 ${h.act} 幕第 ${h.floor} 层${h.died ? ' · 倒下了' : ''}</div>`).join('') : '<div class="sub">还没打完过一局</div>';
    const N = S.notes;
    $('notesCnt').textContent = N.lessons.length ? `${N.lessons.length} 条` : '';
    $('notes').innerHTML = `<div style="display:grid;gap:6px"><div>${N.lessons.length ? `${N.lessons.length} 条（${['构筑', '战斗', '路线', '通用'].filter(k => (N.counts || {})[k]).map(k => `${k} ${N.counts[k]}`).join('、')}）· 第 ${N.rev} 版` : '还没有'}${c.jev ? ' · 选择题交给判断模型' : ''}</div>${N.changes ? `<div class="sub">上次：${esc(N.changes)}</div>` : ''}${c.jev && !S.judgeSet ? '<div class="sub bad" data-note="warn">她还没设判断模型，现在用待机模型代替（「模型」页里选 Jev）</div>' : ''}<div class="row"><button class="secondary" type="button" id="notesBtn">看心得</button></div></div>`;
    $('notesBtn').onclick = openNotes;
    const B = S.bestiary || [];
    $('bestCnt').textContent = B.length ? `${B.length} 种` : '';
    $('bestiary').innerHTML = `<div style="display:grid;gap:6px"><div>${B.length ? `记了 ${B.length} 种敌人` : '还没有：打过一场战斗就会开始记'}</div>${B.length ? `<div class="sub">最近：${esc(B.slice(0, 4).map(e => e.name).join('、'))}</div><div class="row"><button class="secondary" type="button" id="bestBtn">看图鉴</button></div>` : ''}</div>`;
    if ($('bestBtn')) $('bestBtn').onclick = openBest;
    const TL = S.tools || [], ST = { on: '启用', off: '停用', pending: '等你启用' };
    $('toolCnt').textContent = TL.length ? `${TL.length} 个` : '';
    $('tools').innerHTML = `<div style="display:grid;gap:6px"><div>${TL.length ? `${TL.length} 个 · ${TL.filter(t => t.status === 'on').length} 个在用` : '还没有：她复盘时会自己写'}${c.tools ? '' : ' · 已关'}</div>${TL.length ? `<div class="sub">${esc(TL.map(t => `${t.name}（${ST[t.status]}）`).join('、'))}</div><div class="row"><button class="secondary" type="button" id="toolBtn">看工具</button></div>` : ''}</div>`;
    if ($('toolBtn')) $('toolBtn').onclick = openTools;
    if (!$('toolSheet').hidden) openTools();
    const R = S.research || {};
    $('research').innerHTML = `${R.conn ? `<div class="sub">用「${esc(R.conn.name)}」联网查</div>` : '<div class="sub bad" data-note="warn">还没有能联网搜索的连接 <span class="i" tabindex="0" data-tip="在桌宠设置的「连接」里加一个 Claude Code（或 Gemini API）。">!</span></div>'}
      ${R.running ? `<div>正在查：${esc(R.running)}</div>` : ''}${(R.queue || []).length ? `<div class="sub">排队：${esc(R.queue.join('；'))}</div>` : ''}
      ${(R.recent || []).slice(0, 3).map(x => `<div><b>${esc(x.q)}</b><div class="sub">${esc(x.answer)}</div>${x.merged ? `<div class="sub">心得：${esc(x.merged)}</div>` : ''}${srcs(x.sources)}</div>`).join('')}`;
    $('rgo').disabled = !R.conn;
    $('status').textContent = S.status || (S.running ? '' : '没在玩');
    // 状态灯（和她脚边的状态牌一样）
    const I = S.indicator;
    $('ind').innerHTML = I ? `<i class="dot ${esc(I.state)}"></i><b>${esc(I.text)}</b>${(I.tags || []).map(t => `<span class="tag">${esc(t)}</span>`).join('')}${I.sub ? `<span class="t">${esc(I.sub)}</span>` : ''}` : '';
  }

  async function refresh() { S = await call('state'); render(); }
  window.pet.on('plugin:spire', d => { S = d; render(); });

  $('go').onclick = async () => { showErr(await call(S && S.running ? 'stop' : 'start')); refresh(); };
  $('pet').onchange = e => call('cfg', { pet: e.target.value });
  for (const b of document.querySelectorAll('.seg button')) b.onclick = async () => {
    const st = b.dataset.style; S = await call('cfg', { intuition: { on: st !== 'solo', cheat: st === 'cheat', duo: true } }); render();
  };
  // 侧栏折叠的状态记在本机
  for (const d of document.querySelectorAll('aside details')) {
    try { d.open = localStorage.getItem('spire.open.' + d.dataset.k) === '1'; } catch {}
    d.addEventListener('toggle', () => { try { localStorage.setItem('spire.open.' + d.dataset.k, d.open ? '1' : '0'); } catch {} });
  }
  $('rform').onsubmit = async e => { e.preventDefault(); const q = $('rq').value.trim(); if (!q) return; $('rq').value = ''; showErr(await call('research', { question: q })); refresh(); };
  $('form').onsubmit = async e => { e.preventDefault(); const t = $('input').value.trim(); if (!t) return; $('input').value = ''; await call('say', { text: t }); refresh(); };

  const TNAME = { card_reward: '选牌奖励', map: '地图', rest_site: '篝火', event: '事件', relic_select: '选遗物' };
  function openNotes() {
    const N = S.notes;
    $('notesTitle').textContent = `爬塔心得${N.rev ? `（第 ${N.rev} 版）` : ''}`;
    $('notesInfo').dataset.tip = N.changes ? `上次改动：${N.changes}${N.t ? `（${new Date(N.t).toLocaleString()}）` : ''}` : '打完一局她会自己复盘，把学到的写在这里。你也可以直接改。';
    $('lessons').value = N.lessons.join('\n');
    $('jevInstr').innerHTML = Object.keys(N.defaults).map(t => `<label class="hint">${esc(TNAME[t] || t)}<textarea data-t="${esc(t)}" placeholder="${esc(N.defaults[t])}">${esc(N.jev[t] || '')}</textarea></label>`).join('');
    $('notesUndo').disabled = !N.canUndo;
    $('notesSheet').hidden = false;
  }
  function openBest() {
    const B = S.bestiary || [];
    $('bestList').innerHTML = B.map(e => `<div class="enemy" data-k="${esc(e.key)}"><div><b>${esc(e.name)}</b> <span class="sub">见过 ${e.seen} 次${e.hp && e.hp[1] ? ` · 血量 ${e.hp[0] === e.hp[1] ? e.hp[0] : e.hp[0] + '~' + e.hp[1]}` : ''}</span></div>
      ${Object.values(e.statuses || {}).map(x => `<div class="sub">${esc(x.name)}：${esc(x.description)}</div>`).join('')}
      ${e.auto ? `<div class="seq">出招统计：${esc(e.auto)}</div>` : ''}
      ${(e.fights || []).slice(-3).map(f => `<div class="seq">第 ${f.act || '?'} 幕第 ${f.floor || '?'} 层：${esc(f.seq)}${f.outcome ? `（${esc(f.outcome)}）` : ''}</div>`).join('')}
      <input data-pattern aria-label="出招规律" placeholder="出招规律（她复盘时总结，一句话）" value="${esc(e.pattern || '')}">
      <textarea data-mech aria-label="机制" placeholder="机制，一行一条">${esc((e.mechanics || []).join('\n'))}</textarea>
      <textarea data-notes aria-label="打法笔记" placeholder="打法笔记，一行一条">${esc((e.notes || []).join('\n'))}</textarea>
      <div class="row"><button class="secondary" type="button" data-save>保存笔记</button><button class="quiet danger" type="button" data-del>删掉这条</button></div></div>`).join('') || '<div class="sub">还没有</div>';
    for (const el of document.querySelectorAll('#bestList .enemy')) {
      el.querySelector('[data-save]').onclick = async () => { S = await call('enemyNotes', { key: el.dataset.k, notes: el.querySelector('[data-notes]').value.split('\n'), mechanics: el.querySelector('[data-mech]').value.split('\n'), pattern: el.querySelector('[data-pattern]').value }); render(); };
      el.querySelector('[data-del]').onclick = async () => { if (!confirm('从图鉴里删掉这个敌人？')) return; S = await call('removeEnemy', { key: el.dataset.k }); render(); openBest(); };
    }
    $('bestSheet').hidden = false;
  }
  function openTools() {
    const TL = S.tools || [], ST = { on: '启用', off: '停用', pending: '等你启用' };
    $('toolList').innerHTML = TL.map(t => `<div class="enemy tool" data-n="${esc(t.name)}"><div><b>${esc(t.name)}</b> <span class="sub">${ST[t.status]} · 第 ${t.v || 1} 版 · 跑了 ${t.runs} 次</span></div>
      <div>${esc(t.purpose)}</div>${t.last ? `<div class="sub">最近：${esc(t.last)}</div>` : ''}${t.error ? `<div class="sub bad">出错：${esc(t.error)}</div>` : ''}
      <pre>${esc(t.code)}</pre>
      <div class="row">${t.status === 'on' ? '<button class="secondary" type="button" data-st="off">停用</button>' : '<button class="primary" type="button" data-st="on">启用</button>'}<button class="quiet danger" type="button" data-del>删掉</button></div></div>`).join('') || '<div class="sub">还没有</div>';
    for (const el of document.querySelectorAll('#toolList .tool')) {
      const b = el.querySelector('[data-st]'); b.onclick = async () => { S = await call('toolStatus', { name: el.dataset.n, status: b.dataset.st }); render(); };
      el.querySelector('[data-del]').onclick = async () => { if (!confirm('删掉这个工具？')) return; S = await call('toolRemove', { name: el.dataset.n }); render(); };
    }
    $('toolSheet').hidden = false;
  }
  // 二级界面：点外面、点「关掉」或按 Esc 就关（设置会先保存）
  const closeSheet = async sh => { if (sh.hidden) return; if (sh.id === 'optSheet') { const r = await call('cfg', collect()); if (r && r.ok === false) { $('testOut').textContent = r.text; return; } S = r && r.cfg ? r : S; } sh.hidden = true; render(); };
  for (const sh of document.querySelectorAll('.sheet')) {
    sh.addEventListener('mousedown', e => { sh._down = e.target === sh; });
    sh.addEventListener('click', e => { if (e.target === sh && sh._down) closeSheet(sh); });
    for (const b of sh.querySelectorAll('[data-close]')) b.onclick = () => closeSheet(sh);
  }
  document.addEventListener('keydown', e => { if (e.key !== 'Escape') return; const sh = [...document.querySelectorAll('.sheet')].reverse().find(x => !x.hidden); if (sh) closeSheet(sh); });
  $('notesSave').onclick = async () => {
    const jev = {}; for (const el of document.querySelectorAll('#jevInstr textarea')) jev[el.dataset.t] = el.value.trim();
    S = await call('editNotes', { lessons: $('lessons').value.split('\n').map(x => x.trim()).filter(Boolean), jev }); render(); $('notesSheet').hidden = true;
  };
  $('notesUndo').onclick = async () => { showErr(await call('undoNotes')); await refresh(); openNotes(); };
  $('notesReset').onclick = async () => { if (!confirm('清空所有心得、判断模型的说明恢复默认？（可以退回上一版）')) return; await call('resetNotes'); await refresh(); openNotes(); };

  const fields = ['url', 'perMinute', 'delay', 'character', 'ascension'];
  // 出手、找思路用哪个模型：和设置里一样的选模型控件（连接 + 模型 + 努力度）
  const LEAD_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
  let playPick = null, monsterPick = null, searchPick = null;
  // 存的设置 → 控件上的值：没单独选连接时是「跟她的语言 / 待机模型」；努力度写在模型名里的连接（反重力），把选的努力度换进名字里
  const playValue = c => {
    const pl = c.play || {}, conn = (S.playConns || []).find(x => x.id === pl.adapter);
    if (!pl.adapter) return { adapter: c.model === 'idle' ? 'idle' : 'chat', model: '', effort: c.effort || '' };
    if (conn && conn.effortInName) { const [base, e] = ModelPick.splitEffort(pl.model); return { adapter: pl.adapter, model: e ? ModelPick.joinEffort(base, c.effort && c.effort !== 'max' ? c.effort : e) : pl.model, effort: '' }; }
    return { adapter: pl.adapter, model: pl.model || '', effort: c.effort || '' };
  };
  $('optBtn').onclick = () => {
    const c = S.cfg;
    for (const k of fields) $(k).value = c[k] ?? '';
    const R = S.research || {};
    playPick = ModelPick.create({ conns: S.playConns || [], value: playValue(c), label: '爬塔出手', lead: [['chat', '跟她的语言模型（推荐）'], ['idle', '跟她的待机模型（便宜）']], leadEfforts: LEAD_EFFORTS });
    $('playPick').replaceChildren(playPick.el);
    monsterPick = ModelPick.effortSelect({ efforts: LEAD_EFFORTS, value: c.effortMonster || '', first: '和上面一样', label: '普通小怪战用的努力度' });
    $('monsterPick').replaceChildren(monsterPick.el);
    searchPick = ModelPick.create({ conns: R.conns || [], value: c.search || {}, label: '找思路', lead: [['', '自动（优先 Claude Code，其次 Gemini API）']], tail: [['off', '不用（不联网查）']] });
    $('searchPick').replaceChildren(searchPick.el);
    $('toolsOn').checked = c.tools !== false; $('toolAsk').checked = c.toolApproval === 'ask';
    $('searchAuto').checked = !!c.searchAuto; $('searchPerRun').value = c.searchPerRun;
    $('backend').value = c.backend || 'sts2agent';
    $('backend').onchange = () => { $('url').value = (c.urls || {})[$('backend').value] || ''; };
    const G = c.intuition || {}; $('gutAd').value = G.adDir || ''; $('gutEngine').value = G.engine || ''; $('gutGame').value = G.gameDir || ''; $('gutPython').value = G.python || ''; $('gutK').value = G.topK || 3; $('gutCheatMin').value = G.cheatMinutes || 20; $('gutDuoN').value = G.duoFights || 5; $('gutTrust').checked = G.trust !== false; $('gutAuto').value = Math.round((Number.isFinite(Number(G.autoAt)) ? Number(G.autoAt) : 0.9) * 100); $('gutAudit').checked = G.audit !== false; $('gutThink').checked = G.think !== false; $('gutThinkSecs').value = G.thinkSecs || 60; const TA = Array.isArray(G.thinkAt) ? G.thinkAt : ['reward', 'shop', 'elite', 'boss']; $('thinkReward').checked = TA.includes('reward'); $('thinkShop').checked = TA.includes('shop'); $('thinkElite').checked = TA.includes('elite'); $('thinkBoss').checked = TA.includes('boss'); $('thinkShopFights').value = G.thinkShopFights || 8;
    $('gutOut').textContent = S.intuition ? `现在：${S.intuition.status}` : '';
    $('gutGrp').open = styleOf(c) !== 'solo' && !G.adDir;
    $('bubble').checked = !!c.bubble; $('keepGoing').checked = !!c.keepGoing; $('jev').checked = !!c.jev; $('learn').checked = !!c.learn; $('indicator').checked = c.indicator !== false; $('testOut').textContent = '';
    $('optSheet').hidden = false;
  };
  const collect = () => { const p = { backend: $('backend').value }; for (const k of fields) p[k] = $(k).value;
    p.intuition = { adDir: $('gutAd').value, engine: $('gutEngine').value, gameDir: $('gutGame').value, python: $('gutPython').value, topK: $('gutK').value, cheatMinutes: $('gutCheatMin').value, duoFights: $('gutDuoN').value, trust: $('gutTrust').checked, autoAt: (Number($('gutAuto').value) || 0) / 100, audit: $('gutAudit').checked, think: $('gutThink').checked, thinkSecs: $('gutThinkSecs').value, thinkAt: [['reward', 'thinkReward'], ['shop', 'thinkShop'], ['elite', 'thinkElite'], ['boss', 'thinkBoss']].filter(([, id]) => $(id).checked).map(([k]) => k), thinkShopFights: $('thinkShopFights').value }; p.bubble = $('bubble').checked; p.keepGoing = $('keepGoing').checked; p.jev = $('jev').checked; p.learn = $('learn').checked; p.indicator = $('indicator').checked;
    p.tools = $('toolsOn').checked; p.toolApproval = $('toolAsk').checked ? 'ask' : 'auto';
    // 选模型控件的值 → 存的设置：跟她自己的模型时 play 留空；努力度写在模型名里的连接，把名字里那档也记成爬塔的努力度
    const pv = playPick.get(), follow = pv.adapter === 'chat' || pv.adapter === 'idle';
    p.model = follow ? pv.adapter : S.cfg.model; p.play = follow ? { adapter: '', model: '' } : { adapter: pv.adapter, model: pv.model };
    p.effort = pv.effort || (follow ? '' : ModelPick.splitEffort(pv.model)[1]); p.effortMonster = monsterPick.get();
    p.search = searchPick.get(); p.searchAuto = $('searchAuto').checked; p.searchPerRun = $('searchPerRun').value; return p; };
  $('testBtn').onclick = async () => {
    $('testOut').textContent = '连接中…';
    const r0 = await call('cfg', { backend: $('backend').value, url: $('url').value }); if (r0 && r0.ok === false) { $('testOut').textContent = r0.text; return; }
    const r = await call('test'); $('testOut').innerHTML = `<span class="${r.ok ? 'ok' : 'bad'}">${esc(r.text)}</span>`;
  };
  $('gutTest').onclick = async () => {
    $('gutOut').textContent = '检查中…（第一次要载入 torch，慢一点）';
    const c = collect(); await call('cfg', { intuition: c.intuition });
    const r = await call('testIntuition'); $('gutOut').innerHTML = `<span class="${r.ok ? 'ok' : 'bad'}">${esc(r.text)}</span>`;
  };

  refresh();
})();
