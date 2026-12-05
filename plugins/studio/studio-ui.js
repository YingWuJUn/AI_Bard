// 工作室窗口（用户 2026-12-04 改版）：顶上一排项目标签，左边是这个项目的任务选单，右边是看板，一个 AI 一列。
// 项目设置是一张浮层，里面分「基本 / 团队分工 / 其他」三页；点一个 AI 从右边滑出它的实时进度。浮层和抽屉点外面或按 Esc 关上。
(() => {
  const $ = id => document.getElementById(id);
  const call = (m, a) => window.pet.plugin.call('studio', m, a);
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const PHASE = { planning: '调度者在拆任务…', scoping: '调度者有几件事要先问你', review: '任务拆好了，确认后点「开始」', running: '大家在干活…', waiting: '等你确认', reporting: '调度者在检查结果、写报告…', done: '做完了', stopped: '停下了', error: '出错了' };
  const PHASE_SHORT = { planning: '在拆任务', scoping: '等你回答', review: '等你点开始', running: '在做', waiting: '等你确认', reporting: '在写报告', done: '做完了', stopped: '停下了', error: '出错了' };
  const ST = { todo: '等着', doing: '在做', done: '做完了', waiting: '等你确认', skipped: '跳过', failed: '失败了' };
  const BUSY = ['planning', 'running', 'reporting', 'waiting'];   // 这几个阶段里不能换别的任务
  const ASKING = ['scoping', 'review', 'waiting'];                // 停着等你的
  const hm = t => new Date(t).toLocaleTimeString('zh-CN', { hour12: false, hour: '2-digit', minute: '2-digit' });
  const hms = t => new Date(t).toLocaleTimeString('zh-CN', { hour12: false });
  const day = t => { const d = new Date(t), n = new Date(); return d.toDateString() === n.toDateString() ? hm(t) : `${d.getMonth() + 1}月${d.getDate()}日`; };
  const av = url => (url ? `background-image:url('${esc(url)}')` : '');
  // 看板和抽屉里的头像：没有头像的（调度者是个工具）放名字的第一个字
  const face = m => `<span class="av${m.avatar ? '' : ' blank'}" style="${av(m.avatar)}">${m.avatar ? '' : esc([...String(m.name || '')][0] || '')}</span>`;
  const STATE = { active: '在做', waiting: '等你确认', idle: '待命' };
  const stateDot = m => `<span class="dot${m.state === 'active' ? ' on' : m.state === 'waiting' ? ' wait' : ''}"></span>`;
  const dot = phase => `<span class="dot${ASKING.includes(phase) ? ' wait' : BUSY.includes(phase) ? ' on' : ''}"></span>`;

  let S = null, dPick = null, flash = '';
  const sheet = { open: false, pg: 'basic', editing: null };   // editing：在改的项目 id；null = 新建
  let drawer = null, back = null;                              // 抽屉里是哪个 AI；关上浮层后焦点回到哪
  const opened = new Set();                                    // 展开着的任务卡
  // 状态一直在推过来：内容没变的那一块不重画（不然展开的卡片、滚动的位置、正在选的下拉框都会被打断）
  const sigs = {};
  const fresh = (key, value) => { const s = JSON.stringify(value); if (sigs[key] === s) return false; sigs[key] = s; return true; };
  // 现在显示的这一轮：只有它属于选中的那个项目时才显示（别的项目的那一轮在它自己的标签里）
  const run = () => (S && S.run && S.run.projectId === S.cfg.active ? S.run : null);
  const liveOf = id => (run() && (S.live || {})[id]) || [];   // 实时进度只算现在这个标签自己的那一轮
  const projectOf = id => S.cfg.projects.find(p => p.id === id);
  const nameOf = id => (id === 'dispatcher' ? ((S.crew || [])[0] || {}).name || '调度者' : (S.pets.find(p => p.id === id) || { name: id }).name);
  // 调度者和团队成员用同一个选模型控件：工具（Claude Code、Codex…）当「连接」
  // kind：成员用的工具后面标（CLI）或（Agent），两种都能改项目里的文件（说明在「团队分工」的「!」里）
  const tools = kind => Object.entries(S.harnesses).map(([id, h]) => ({ id, name: h.name, models: h.models, efforts: h.efforts, effortInName: !!h.effortInName, available: !!h.found, note: kind ? (h.kind === 'agent' ? '（Agent）' : '（CLI）') : '' }));
  const toolText = m => (m.remote ? `${m.owner} 的电脑` : m.kind === 'text' ? '只出文字' : m.tool ? `${m.tool}（${m.kind === 'agent' ? 'Agent' : 'CLI'}）${m.model ? ' · ' + ModelPick.modelName(m.model) : ''}` : '');

  // ---------- 项目设置 · 团队分工 ----------
  // 一个成员一行，各画各的。只有内容真的变了的那一行才重画，
  // 而且正在往里打字的那一行先不动（不然「自己填」模型名打到一半会被清掉），等这一行改完再跟上
  const rows = new Map();   // 成员 id → { el, sig }
  const typing = el => { const f = document.activeElement; return !!f && el.contains(f) && f.tagName === 'INPUT' && f.type !== 'checkbox'; };
  function memberRow(p, t, c) {
    const el = document.createElement('div'); el.className = 'member'; el.dataset.member = p.id;
    // 联机房间里别的电脑带来的角色：只出文字，用那台电脑上的模型；只能设工作角色和参不参加
    if (p.remote) {
      el.classList.add('remote');
      el.innerHTML = `<div class="av" style="${av(p.avatar)}"></div>
        <div class="row"><b>${esc(p.name)}</b><input data-id="${esc(p.id)}" data-k="role" value="${esc(t.role || '顾问')}" aria-label="${esc(p.name)}的工作角色" class="grow" ${p.open ? '' : 'disabled'}></div>
        <div class="muted" data-note="status">${esc(p.owner)} 的电脑 · ${p.open ? '只出文字，用那边的模型' : p.why === 'cli' ? '那边的语言模型是命令行工具，不接活' : '那边还没打开接活'}</div>
        ${p.open ? `<label class="small"><input type="checkbox" data-id="${esc(p.id)}" data-k="off" ${t.off ? '' : 'checked'}> 让它参加 <span class="i" tabindex="0" data-tip="分给它的任务说明（连同前面任务的产出）会发到那台电脑，由那边的模型写完发回来，花的是那边的额度。它看不到这边的项目文件；发回来的文字只当资料用。">!</span></label>` : ''}`;
      return el;
    }
    el.innerHTML = `<div class="av" style="${av(p.avatar)}"></div>
      <div class="row"><b>${esc(p.name)}</b><input data-id="${esc(p.id)}" data-k="role" value="${esc(t.role || (p.isMain ? '产品经理' : '程序员'))}" aria-label="${esc(p.name)}的工作角色" class="grow"></div>
      <div data-pick></div>
      <span></span><label class="small"><input type="checkbox" data-id="${esc(p.id)}" data-k="lead" ${t.lead ? 'checked' : ''}> 当指挥者 <span class="i" tabindex="0" data-tip="就是调度者本人，用上面选的工具；也能接任务。">!</span></label>
      ${c.mode !== 'queue' && !t.lead && (t.worker || 'text') !== 'text' ? `<span></span><label class="small"><input type="checkbox" data-id="${esc(p.id)}" data-k="verifier" ${t.verifier ? 'checked' : ''}> ${c.mode === 'team' ? '当把关人' : '当验证员'} <span class="i" tabindex="0" data-tip="${c.mode === 'team' ? '团队方式用：每个里程碑做完由它检查（评审、挑战、审计），也能接任务。没有人当把关人就由调度者自己把关。' : '蜂群模式用：检查别人的改动、跑测试，也能接任务。'}">!</span></label>` : ''}`;
    const pick = ModelPick.create({ conns: tools(true), lead: [['text', '只出文字（用她自己的语言模型）']], label: `${p.name}干活`, switchTo: 'default', ...(S.pick || {}),
      value: { adapter: t.worker || 'text', model: t.model || '', effort: t.effort || '' },
      onChange: async v => apply(await call('setConfig', { team: { [p.id]: { worker: v.adapter, model: v.model, effort: v.effort } } })) });
    pick.el.classList.add('mp-narrow'); pick.el.dataset.pick = p.id; el.querySelector('[data-pick]').replaceWith(pick.el);
    return el;
  }
  // 重画前记下焦点在这一行的哪个控件上，画完放回去（下拉框选到一半、键盘操作时别丢焦点）
  const focusKey = el => { const f = document.activeElement; if (!f || !el.contains(f)) return ''; return f.dataset.k ? `[data-k="${f.dataset.k}"]` : f.className ? '.' + f.className.trim().split(/\s+/).join('.') : ''; };
  function drawTeam(c) {
    const box = $('team'), tool = JSON.stringify([c.active, Object.entries(S.harnesses).map(([id, h]) => [id, h.found, h.models, h.efforts]), S.pick || null]);
    if (!S.pets.length) { rows.clear(); box.innerHTML = '<div class="muted" data-note="empty">桌面上还没有角色</div>'; return; }
    if (!rows.size) box.replaceChildren();
    for (const [id, r] of rows) if (!S.pets.some(p => p.id === id)) { r.el.remove(); rows.delete(id); }
    let prev = null;
    for (const p of S.pets) {
      const t = S.team[p.id] || {}, sig = JSON.stringify([p.name, p.avatar, p.isMain, t, c.mode, p.remote ? [p.owner, p.open, p.why] : tool]);
      let r = rows.get(p.id);
      if (!r || (r.sig !== sig && !typing(r.el))) {
        const el = memberRow(p, t, c), at = r ? focusKey(r.el) : '';
        if (r) r.el.replaceWith(el); else box.insertBefore(el, prev ? prev.nextSibling : box.firstChild);
        r = { el, sig }; rows.set(p.id, r);
        if (at) { const again = el.querySelector(at); if (again) again.focus(); }
      }
      prev = r.el;
    }
  }

  // ---------- 项目标签、任务选单 ----------
  function drawTabs(c) {
    const live = S.run ? [S.run.projectId, S.run.phase] : null;
    if (!fresh('tabs', [c.projects.map(p => [p.id, p.name]), c.active, live])) return;
    $('projTabs').innerHTML = c.projects.length
      ? c.projects.map(p => `<button type="button" class="ptab" role="tab" data-id="${esc(p.id)}" aria-selected="${p.id === c.active}" data-tip="${esc(p.type === 'github' ? p.repo : p.path)}">${live && live[0] === p.id && (BUSY.includes(live[1]) || ASKING.includes(live[1])) ? dot(live[1]) : ''}<span class="nm">${esc(p.name)}</span></button>`).join('')
      : '<span class="muted" data-note="empty" style="padding:0 4px 9px">还没有项目，点右边的 ＋ 新建一个</span>';
    const on = $('projTabs').querySelector('[aria-selected=true]'); if (on) on.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }
  function drawRuns(c, R) {
    const list = S.history.filter(h => h.projectId === c.active).map(h => (R && h.id === R.id ? { ...h, phase: R.phase } : h));
    if (R && !list.some(h => h.id === R.id)) list.unshift({ id: R.id, request: R.request, phase: R.phase, started: R.started });   // 刚开始、还没存盘的这一轮
    if (!fresh('runs', [c.active, R && R.id, list.map(h => [h.id, h.phase, h.request])])) return;
    $('runs').innerHTML = !c.active ? '' : list.length
      ? list.map(h => `<button type="button" class="run" data-id="${esc(h.id)}" aria-current="${!!R && h.id === R.id}">${dot(h.phase)}<span class="rq">${esc(h.request || '（空）')}</span><span class="meta">${PHASE_SHORT[h.phase] || esc(h.phase)}${h.started ? ' · ' + day(h.started) : ''}</span></button>`).join('')
      : '<div class="none" data-note="empty">这个项目还没有任务</div>';
  }

  // ---------- 看板 ----------
  // 一个 AI 一列：调度者 + 团队里的每个成员；分到过任务、但现在不在团队里的，补在最后
  function columns(R) {
    // 指挥者（勾了「当指挥者」的角色）就是调度者本人：以前分给它的任务也算在调度者那一列
    const mine = (m, t) => t.assignee === m.id || (!!m.pet && t.assignee === m.pet);
    const tasks = R ? R.tasks : [], cols = (S.crew || []).map(m => ({ ...m, tasks: tasks.filter(t => mine(m, t)) }));
    for (const t of tasks) if (!cols.some(m => mine(m, t))) cols.push({ id: t.assignee, name: t.who || nameOf(t.assignee), avatar: (S.pets.find(p => p.id === t.assignee) || {}).avatar || '', role: '', kind: '', gone: true, state: 'idle', tasks: tasks.filter(x => x.assignee === t.assignee) });
    return cols;
  }
  const subOf = (m, c) => [m.role, m.verifier ? (c.mode === 'team' ? '把关人' : '验证员') : '', toolText(m)].filter(Boolean).join(' · ');
  const taskCard = (t, where) => `<details class="tcard t-${esc(t.status)}" data-task="${esc(where + t.id)}"${opened.has(where + t.id) ? ' open' : ''}><summary><span class="tt">${esc(t.title)}</span><span class="tm"><span class="st s-${esc(t.status)}">${ST[t.status] || esc(t.status)}</span><span>${t.mile ? esc(t.mile) + ' · ' : ''}${esc(t.id)}</span>${t.explore ? '<span>探路</span>' : ''}${t.costText ? `<span>${esc(t.costText)}</span>` : ''}</span></summary><div class="body"><b>任务说明</b>\n${esc(t.detail)}${t.output ? `\n\n<b>产出</b>\n${esc(t.output)}` : ''}</div></details>`;
  const slim = t => [t.id, t.status, t.title, t.detail, (t.output || '').length, t.costText, t.mile, t.explore];
  function idleNote(m, R) {
    if (m.gone) return '现在不在团队里';
    if (m.id === 'dispatcher') return R && R.phase === 'planning' ? '在看项目、拆任务' : R && R.phase === 'reporting' ? '在检查结果、写报告' : R && R.tasks.length ? '没有给自己分任务' : '待命';
    return R && R.tasks.length ? '这一轮没有分到任务' : '待命';
  }
  function drawBoard(c, R) {
    const cols = columns(R);
    if (fresh('board', [R && R.id, R && R.phase, c.mode, cols.map(m => [m.id, m.name, m.avatar, subOf(m, c), m.state, m.gone, m.tasks.map(slim)])])) {
      $('tasks').innerHTML = cols.map(m => `<div class="col${m.state === 'active' ? ' active' : ''}" data-col="${esc(m.id)}">
        <button type="button" class="col-head" data-ai="${esc(m.id)}" aria-label="看${esc(m.name)}的实时进度">${face(m)}<b>${esc(m.name)}</b>${stateDot(m)}<span class="sub">${esc(subOf(m, c))}</span></button>
        <div class="peek" data-peek="${esc(m.id)}" hidden></div>
        ${m.tasks.map(t => taskCard(t, '')).join('') || `<div class="none" data-note="empty">${idleNote(m, R)}</div>`}</div>`).join('');
    }
    // 每一列头下面带一句它刚说的话或正在用的工具（只在它干活时）
    for (const m of cols) {
      const el = $('tasks').querySelector(`[data-peek="${CSS.escape(m.id)}"]`), a = liveOf(m.id), last = a[a.length - 1];
      if (!el) continue;
      const text = m.state === 'active' && last ? (last.kind === 'tool' ? '▸ ' : '') + last.text : '';
      el.hidden = !text; if (el.textContent !== text) el.textContent = text;
    }
  }

  // ---------- 某个 AI 的实时进度（右边抽屉） ----------
  function drawDrawer(c, R) {
    const m = drawer && columns(R).find(x => x.id === drawer);
    if (!m) { drawer = null; $('drawer').hidden = true; return; }
    $('drawer').hidden = false;
    if (fresh('dwHead', [m.id, m.name, m.avatar, subOf(m, c), m.state])) {
      $('dwAv').outerHTML = face(m).replace('<span ', '<span id="dwAv" '); $('dwName').textContent = m.name;
      $('dwSub').textContent = [subOf(m, c), m.gone ? '' : STATE[m.state] || ''].filter(Boolean).join(' · ');
    }
    const lines = liveOf(m.id);
    if (fresh('dwLive', [m.id, lines.length, lines.length ? lines[lines.length - 1].t : 0])) {
      const box = $('liveBox'), atEnd = box.scrollHeight - box.scrollTop - box.clientHeight < 40;
      box.innerHTML = lines.length
        ? lines.map(l => `<div class="ln k-${esc(l.kind)}"><time>${hms(l.t)}</time><span>${l.kind === 'tool' ? '▸ ' : ''}${esc(l.text)}</span></div>`).join('')
        : `<div class="none" data-note="empty">${m.state === 'active' ? '在干活，还没有新的动静' : '现在没有在干活'}</div>`;
      if (atEnd) box.scrollTop = box.scrollHeight;
    }
    if (fresh('dwTasks', [m.id, m.tasks.map(slim)])) $('dwTasks').innerHTML = m.tasks.map(t => taskCard(t, 'dw:')).join('') || '<div class="none" data-note="empty">这一轮没有分到任务</div>';
  }
  function openDrawer(id) {
    drawer = id;
    for (const k of ['dwHead', 'dwLive', 'dwTasks']) delete sigs[k];
    render(); $('liveBox').scrollTop = $('liveBox').scrollHeight; $('dwClose').focus();
  }
  function closeDrawer() {
    if (!drawer) return;
    const head = $('tasks').querySelector(`[data-ai="${CSS.escape(drawer)}"]`);   // 看板重画过的话，原来那个按钮已经不在了
    drawer = null; $('drawer').hidden = true; back = null; if (head) head.focus();
  }

  // ---------- 项目设置（浮层） ----------
  const ptype = () => document.querySelector('input[name=ptype]:checked').value;
  function fillBasic() {
    const p = sheet.editing ? projectOf(sheet.editing) : null, b = (p && p.budget) || {};
    $('bCur').innerHTML = S.currencies.map(x => `<option>${x}</option>`).join('');
    $('bPeriod').innerHTML = Object.entries(S.periods).map(([k, n]) => `<option value="${k}">${esc(n)}</option>`).join('');
    $('bNotify').innerHTML = Object.entries(S.notifyKinds).map(([k, n]) => `<label class="small"><input type="checkbox" value="${k}"> ${esc(n)}</label>`).join('');
    $('pPerm').innerHTML = Object.entries(S.perms).map(([k, n]) => `<option value="${k}">${esc(n)}</option>`).join('');
    $('pName').value = p ? p.name : ''; $('pPath').value = p ? p.path : ''; $('pRepo').value = p ? p.repo || '' : '';
    $('pPerm').value = p ? p.permission : 'edit'; $('pCloud').checked = !!(p && p.cloud);
    document.querySelector(`input[name=ptype][value=${p && p.type === 'github' ? 'github' : 'local'}]`).checked = true;
    $('bAmount').value = b.amount || ''; $('bCur').value = b.currency || S.cfg.currency; $('bPeriod').value = b.period || 'month';
    $('bNotify').querySelectorAll('input').forEach(x => { x.checked = (b.notify || ['pet', 'system']).includes(x.value); });
    $('pRepo').hidden = ptype() !== 'github'; $('pErr').textContent = '';
  }
  function openSheet(pg, editing) {
    if (!S) return;
    back = document.activeElement;
    sheet.open = true; sheet.editing = editing && projectOf(editing) ? editing : null; sheet.pg = pg;
    fillBasic(); render();
    (sheet.pg === 'basic' ? $('pName') : $('sheetClose')).focus();
  }
  function closeSheet() { if (!sheet.open) return; sheet.open = false; $('sheet').hidden = true; if (back && back.isConnected) back.focus(); back = null; }
  function drawSheet(c) {
    $('sheet').hidden = !sheet.open;
    if (!sheet.open) return;
    if (sheet.editing && !projectOf(sheet.editing)) sheet.editing = null;   // 在改的项目被删了
    const p = sheet.editing ? projectOf(sheet.editing) : null;
    // 新建项目时还没有它自己的团队分工：有别的项目的话先不让进那一页（进去改的会是别的项目）
    const noTeam = !p && c.projects.length > 0;
    if (noTeam && sheet.pg === 'team') sheet.pg = 'basic';
    $('sheetTitle').textContent = p ? `项目设置：${p.name}` : '新建项目';
    for (const b of $('sheetNav').children) { b.setAttribute('aria-selected', String(b.dataset.pg === sheet.pg)); if (b.dataset.pg === 'team') b.disabled = noTeam; }
    for (const pg of ['basic', 'team', 'more']) $('pg-' + pg).hidden = pg !== sheet.pg;
    $('delProject').hidden = !p; $('saveProject').textContent = p ? '保存项目' : '建好这个项目';
  }

  // ---------- 整页 ----------
  function render() {
    if (!S) return;
    const c = S.cfg, R = run(), busy = !!R && BUSY.includes(R.phase);
    const other = S.run && !R ? S.run : null, busyElse = !!other && BUSY.includes(other.phase);
    drawTabs(c); drawRuns(c, R);
    const B = c.active ? S.budget : null, spentWord = B && B.period === 'total' ? '一共花了' : '这个月花了';
    $('budgetLine').textContent = B ? (B.amount ? `${spentWord} ${B.usedText}，预警额度 ${B.amountText}${B.over ? '，已经超过了' : ''}` : `${spentWord} ${B.usedText}，没设预警`) : '';
    $('budgetLine').className = B && B.over ? 'over' : 'muted';
    $('openSettings').hidden = !c.active; $('newTask').hidden = !c.active;
    // 项目设置里的调度者、团队分工、其他
    const d = S.harnesses[S.dispatcher.harness] || {}, dv = { adapter: S.dispatcher.harness, model: S.dispatcher.model || '', effort: S.dispatcher.effort || '' };
    if (!dPick) {
      dPick = ModelPick.create({ conns: tools(false), value: dv, label: '调度者', switchTo: 'default', ...(S.pick || {}), onChange: async v => apply(await call('setConfig', { dispatcher: { harness: v.adapter, model: v.model, effort: v.effort } })) });
      dPick.el.classList.add('mp-narrow'); $('dPick').replaceChildren(dPick.el);
    } else if (!dPick.el.contains(document.activeElement)) dPick.set(dv, tools(false));
    $('dNote').textContent = d.found ? `项目规则写在 ${d.memory} 里，它会自己读。${d.verified ? '' : '这个工具的参数还没在真机上验证过。'}` : '这台电脑上没找到它，先装好、登录好（或者在设置 → 工作室里填路径）。';
    drawTeam(c);
    // 这个项目有一轮还没做完：调度者和团队分工先不让改
    $('teamLock').hidden = !S.locked; for (const x of $('pg-team').querySelectorAll('section')) x.inert = !!S.locked;
    if (fresh('currency', [S.currencies, c.currency])) $('currency').innerHTML = S.currencies.map(x => `<option ${x === c.currency ? 'selected' : ''}>${x}</option>`).join('');
    $('fx').textContent = S.fxInfo; $('persona').checked = !!c.persona;
    drawSheet(c);
    // 联机：在别人的房间里时，接不接房主工作室派来的活
    const L = S.lan, guest = !!L && L.role === 'guest';
    $('lanCard').hidden = !guest;
    if (guest) {
      $('serve').checked = !!L.serving;
      $('lanLine').textContent = `你在${L.host}的房间里` + (L.busy.length ? `，${L.busy.map(nameOf).join('、')}正在帮那边做事` : '');
      $('lanSkip').hidden = !(L.serving && L.skip && L.skip.length);
      $('lanSkip').textContent = L.skip && L.skip.length ? `${L.skip.map(nameOf).join('、')}不会接活：语言模型是命令行工具（能读这台电脑上的文件）。要让这个角色接活，把语言模型换成 API 连接、Ollama 或 Claude Code` : '';
      $('served').innerHTML = L.served.map(x => `<div>${hm(x.t)} ${esc(x.name)}：${esc(x.title)} · ${x.ok === null ? '在做' : x.ok ? '交了' : '没做成'}</div>`).join('');
    }
    // 新任务（没有在显示的这一轮时）
    $('composer').hidden = !!R;
    if ($('mode') !== document.activeElement) $('mode').value = c.mode || 'queue';
    $('branches').checked = c.branches !== false;
    if (fresh('parallel', c.parallel || 3)) $('parallel').innerHTML = [1, 2, 3, 4, 5, 6].map(n => `<option value="${n}" ${n === (c.parallel || 3) ? 'selected' : ''}>${n} 个</option>`).join('');
    $('parallel').hidden = $('parallelLabel').hidden = c.mode !== 'swarm';
    $('plan').textContent = c.mode === 'team' ? '让调度者看需求' : '让调度者拆任务';
    $('plan').disabled = busyElse || !c.active; $('req').disabled = !c.active;
    $('busyElse').textContent = !c.active ? '先新建一个项目' : busyElse ? `「${(projectOf(other.projectId) || { name: '另一个项目' }).name}」那边还在干活，一次只做一个项目的任务` : '';
    // 这一轮
    const teamRun = !!R && R.collab === 'team';
    $('title').textContent = R ? (teamRun && R.phase === 'review' ? '任务书写好了，同意后点「开工」' : PHASE[R.phase] || R.phase) : c.active ? '新任务' : '工作室';
    $('cost').textContent = R ? [R.costText, (R.cost.input + R.cost.output) ? `${((R.cost.input + R.cost.output) / 1000).toFixed(1)}K token${R.cost.estimated ? '（部分是估算）' : ''}` : ''].filter(Boolean).join(' · ') : '';
    $('runCard').hidden = !R; $('reqShow').textContent = R ? R.request : '';
    $('start').textContent = teamRun ? '同意任务书，开工' : '开始';
    $('start').hidden = !(R && R.phase === 'review'); $('stop').hidden = !busy; $('restore').hidden = !(R && R.snapshot && !busy);
    $('err').textContent = flash || (R && R.phase === 'error' ? R.error : ''); $('err').hidden = !$('err').textContent;
    // 团队方式：先问答，再任务书（目标、验收标准、里程碑）
    const asking = teamRun && R.phase === 'scoping';
    $('scopeCard').hidden = !asking;
    if (asking && $('questions').dataset.run !== R.id) {
      $('questions').dataset.run = R.id;
      $('questions').innerHTML = R.questions.map((x, i) => `<label>${i + 1}. ${esc(x.q)}<textarea data-q="${i}" aria-label="回答第 ${i + 1} 个问题"></textarea></label>`).join('');
    }
    $('briefCard').hidden = !(teamRun && R.brief);
    // 任务书等你确认时放在看板上面（要先看它），开工后挪到看板下面
    { const b = $('briefCard'), k = $('tasksCard'), first = teamRun && R.phase === 'review'; if (first && b.nextElementSibling !== k) k.before(b); else if (!first && k.nextElementSibling !== b) k.after(b); }
    if (teamRun && R.brief) {
      const MS = { todo: '还没开始', doing: '在做', passed: '通过把关', failed: '没过把关', waived: '没过，你放行了' }, audit = R.audit || [];
      $('brief').textContent = R.brief;
      $('accept').innerHTML = (R.accept || []).length ? `<b>验收标准</b>${R.accept.map((x, i) => { const a = audit.find(y => y.text === x) || audit[i]; return `<div>${a ? (a.pass ? '✓ ' : '✗ ') : `${i + 1}. `}${esc(x)}${a && a.evidence ? `<span class="muted" data-note="status">　${esc(a.evidence)}</span>` : ''}</div>`; }).join('')}` : '';
      $('milestones').innerHTML = `<b>里程碑</b>${(R.milestones || []).map((m, i) => { const g = m.gates[m.gates.length - 1]; return `<div class="ms${i === R.mi && ['running', 'reporting', 'waiting'].includes(R.phase) ? ' now' : ''}" data-ms="${esc(m.id)}"><span>${esc(m.id)}</span><b>${esc(m.title)}</b><span class="st s-${m.status === 'passed' ? 'done' : m.status === 'doing' ? 'doing' : m.status === 'todo' ? 'todo' : 'waiting'}">${MS[m.status] || esc(m.status)}${m.gates.length > 1 ? `（把关 ${m.gates.length} 次）` : ''}</span><div class="muted" data-note="status">${esc(m.goal)}${m.accept ? `　过关：${esc(m.accept)}` : ''}${g && !g.pass ? `<br>把关意见：${esc(g.issues.map(x => x.what).join('；'))}` : ''}</div></div>`; }).join('')}`;
      $('reviseRow').hidden = R.phase !== 'review';
    }
    // 需要你点头的事
    $('confirm').hidden = !(R && R.confirm);
    if (R && R.confirm && fresh('confirm', [R.id, R.confirm])) {
      const q = R.confirm, kind = q.type === 'budget' ? 'budget' : q.type === 'deliver' ? 'deliver' : q.type === 'gate' ? 'gate' : q.whole ? 'whole' : 'fine';
      const T = {
        budget: ['超过额度预警了', '继续', '停下', ''],
        deliver: ['做完了，要推送吗', '同意，提交并推送', '不推送，留在本地', ''],
        gate: ['里程碑没通过把关', '放行，接着做下一个', '停下', '放行的话这个里程碑记成「没过，你放行了」，最后的验收里会如实写出来。'],
        fine: ['需要你同意', '同意，只放行这几项', '不同意，跳过', '同意后只放行上面列出的操作，其他要权限的事照样会停下来问你。'],
        whole: ['需要你同意', '同意，这个任务改用全自动重做', '不同意，跳过', '这几项没法单独放行。同意的话，这个任务会用「全自动」权限从头重做一遍：不只是上面这几项，这个任务里它运行命令、改文件、联网都不会再问你。'],
      }[kind];
      $('confirm').innerHTML = `<b>${T[0]}</b><div>${q.denials.map(esc).join('<br>')}</div>${T[3] ? `<div class="muted" data-note="warn" style="margin-top:6px">${T[3]}</div>` : ''}<div class="row"><button class="primary" type="button" id="allow">${T[1]}</button><button class="secondary" type="button" id="deny">${T[2]}</button></div>`;
    }
    if (!R || !R.confirm) delete sigs.confirm;
    // 看板、实时进度
    $('tasksCard').hidden = !c.active;
    $('tasksTitle').firstChild.textContent = R && R.round > 1 ? `看板（第 ${R.round} 轮） ` : '看板 ';
    $('notes').textContent = R ? R.notes || '' : '';
    drawBoard(c, R); drawDrawer(c, R);
    // 公屏
    const swarm = !!R && R.collab === 'swarm';
    $('boardCard').hidden = !swarm;
    if (swarm) {
      const board = R.board || [], avOf = from => (S.pets.find(p => p.id === from) || {}).avatar;
      $('sayRow').hidden = !['review', 'running', 'waiting', 'reporting'].includes(R.phase);
      if (fresh('posts', [R.id, board.length, board.length ? board[board.length - 1].n : 0])) {
        const box = $('board'), atEnd = box.scrollHeight - box.scrollTop - box.clientHeight < 40;
        box.innerHTML = board.length ? board.map(b => { const long = b.text.length > 600; return `<div class="post p-${esc(b.from === 'dispatcher' || b.from === 'user' ? b.from : 'pet')}"><div class="av" style="${av(avOf(b.from))}"></div>
          <div class="who"><b>#${b.n} ${esc(b.name)}</b>${b.to.length ? ` → ${esc(b.to.join('、'))}` : ''}${b.task ? ` · 任务 ${esc(b.task)}` : ''} · ${hms(b.t)}</div>
          <div class="txt">${long ? `<details><summary>${esc(b.text.slice(0, 200))}…</summary>${esc(b.text)}</details>` : esc(b.text)}</div></div>`; }).join('') : '<div class="none" data-note="empty">还没有帖子</div>';
        if (atEnd) box.scrollTop = box.scrollHeight;
      }
    }
    // 报告、过程记录
    $('reportCard').hidden = !(R && R.report); $('report').textContent = R && R.report ? R.report + (R.pr ? `\n\nPR：${R.pr}` : '') : '';
    $('logCard').hidden = !R; $('log').textContent = R ? R.log.map(l => `${hms(l.t)}  ${l.text}`).join('\n') : '';
  }
  // 后台回的要么是整份状态，要么是一句「为什么没做成」
  const apply = r => { if (r && r.cfg) { S = r; flash = ''; } else if (r && r.text) flash = r.text; render(); };
  const say = text => { flash = text; render(); };
  window.pet.on('plugin:studio', d => { S = d; render(); });

  // ---------- 项目标签、任务选单 ----------
  $('projTabs').onclick = async e => { const b = e.target.closest('.ptab'); if (b && b.dataset.id !== S.cfg.active) apply(await call('setConfig', { active: b.dataset.id })); };
  $('projTabs').ondblclick = e => { const b = e.target.closest('.ptab'); if (b) openSheet('basic', b.dataset.id); };
  $('newProject').onclick = () => openSheet('basic', null);
  $('openSettings').onclick = () => openSheet('basic', S.cfg.active);
  $('newTask').onclick = async () => {
    const R = run();
    if (R && BUSY.includes(R.phase)) return say('这一轮还在做，等它做完或者先点「停下」');
    if (R) apply(await call('new'));
    $('req').focus();
  };
  $('runs').onclick = async e => {
    const b = e.target.closest('.run'); if (!b || (run() && run().id === b.dataset.id)) return;
    if (S.run && BUSY.includes(S.run.phase)) return say('现在有一轮还在做，等它做完再翻别的');
    apply(await call('load', { id: b.dataset.id }));
  };
  $('serve').onchange = async e => apply(await call('setConfig', { serve: e.target.checked }));

  // ---------- 项目设置 ----------
  document.querySelectorAll('input[name=ptype]').forEach(r => { r.onchange = () => { $('pRepo').hidden = ptype() !== 'github'; }; });
  $('sheetNav').onclick = e => { const b = e.target.closest('button'); if (b && !b.disabled) { sheet.pg = b.dataset.pg; render(); } };
  $('sheetClose').onclick = closeSheet;
  $('pickPath').onclick = async () => { const f = await call('pickFolder'); if (f) $('pPath').value = f; };
  $('saveProject').onclick = async () => {
    if ($('pPerm').value === 'auto' && !confirm('全自动：它运行命令、联网、改文件都不会再问你。确定吗？')) return;
    const r = await call('saveProject', { id: sheet.editing, name: $('pName').value, type: ptype(), path: $('pPath').value, repo: $('pRepo').value, permission: $('pPerm').value, cloud: $('pCloud').checked,
      budget: { amount: +$('bAmount').value || 0, currency: $('bCur').value, period: $('bPeriod').value, notify: [...$('bNotify').querySelectorAll('input:checked')].map(x => x.value) } });
    if (r && r.text && !r.cfg) { $('pErr').textContent = r.text; return; }
    closeSheet(); apply(r);
  };
  $('delProject').onclick = async () => { const p = projectOf(sheet.editing); if (p && confirm(`从工作室里删掉「${p.name}」？项目文件不会动。`)) { closeSheet(); apply(await call('removeProject', { id: p.id })); } };
  $('team').onchange = async e => { const x = e.target; if (!x.dataset.id) return; apply(await call('setConfig', { team: { [x.dataset.id]: { [x.dataset.k]: x.dataset.k === 'off' ? !x.checked : x.type === 'checkbox' ? x.checked : x.value.trim() } } })); };
  $('currency').onchange = async e => apply(await call('setConfig', { currency: e.target.value }));
  $('persona').onchange = async e => apply(await call('setConfig', { persona: e.target.checked }));
  // 浮层和抽屉：点外面或按 Esc 关上（在里面按下、拖到外面松开的不算）
  for (const [id, close] of [['sheet', closeSheet], ['drawer', closeDrawer]]) {
    let down = null;
    $(id).addEventListener('mousedown', e => { down = e.target; });
    $(id).addEventListener('click', e => { if (e.target === $(id) && down === $(id)) close(); });
  }
  document.addEventListener('keydown', e => { if (e.key !== 'Escape') return; if (drawer) closeDrawer(); else if (sheet.open) closeSheet(); });
  $('dwClose').onclick = closeDrawer;

  // ---------- 新任务、这一轮 ----------
  $('mode').onchange = async e => apply(await call('setConfig', { mode: e.target.value }));
  $('branches').onchange = async e => apply(await call('setConfig', { branches: e.target.checked }));
  $('parallel').onchange = async e => apply(await call('setConfig', { parallel: +e.target.value }));
  $('plan').onclick = async () => {
    const v = $('req').value.trim(); if (!v) return say('先写需求');
    flash = '';
    const r = await call('plan', { request: v, projectId: S.cfg.active });   // 回来的是 { ok, text }；这一轮的样子跟着状态推过来
    if (r && r.ok) $('req').value = '';   // 没拆成的话需求留着，点「新任务」回来还在
    apply(r);
  };
  $('start').onclick = async () => apply(await call('start'));
  $('scopeGo').onclick = async () => apply(await call('scope', { answers: [...$('questions').querySelectorAll('textarea')].map(x => x.value) }));
  const revise = async () => { const v = $('revise').value.trim(); if (!v) return; $('revise').value = ''; apply(await call('revise', { text: v })); };
  $('reviseBtn').onclick = revise;
  $('revise').onkeydown = e => { if (e.key === 'Enter' && !e.isComposing) revise(); };
  $('stop').onclick = async () => apply(await call('stop'));
  $('restore').onclick = async () => { if (confirm('把项目还原到开工前的样子？这一轮的改动都会丢掉。')) apply(await call('restore')); };
  $('openReport').onclick = () => call('openReport');
  $('confirm').onclick = async e => { if (e.target.id === 'allow' || e.target.id === 'deny') apply(await call('answer', { allow: e.target.id === 'allow' })); };
  const post = async () => { const v = $('say').value.trim(); if (!v) return; const r = await call('say', { text: v }); if (r && r.cfg) $('say').value = ''; apply(r); };
  $('sayBtn').onclick = post;
  $('say').onkeydown = e => { if (e.key === 'Enter' && !e.isComposing) post(); };
  // 看板：点 AI 的名字看实时进度；任务卡展开着的记下来，重画后还开着（toggle 不冒泡，所以在捕获阶段听）
  $('tasks').onclick = e => { const b = e.target.closest('[data-ai]'); if (b) openDrawer(b.dataset.ai); };
  for (const id of ['tasks', 'dwTasks']) $(id).addEventListener('toggle', e => { const k = e.target.dataset && e.target.dataset.task; if (k) { if (e.target.open) opened.add(k); else opened.delete(k); } }, true);
  call('state').then(apply);
})();
