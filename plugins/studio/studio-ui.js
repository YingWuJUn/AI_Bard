// 工作室窗口
(() => {
  const $ = id => document.getElementById(id);
  const call = (m, a) => window.pet.plugin.call('studio', m, a);
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const PHASE = { planning: '调度者在拆任务…', scoping: '调度者有几件事要先问你', review: '任务拆好了，确认后点「开始」', running: '大家在干活…', waiting: '等你确认', reporting: '调度者在检查结果、写报告…', done: '做完了', stopped: '停下了', error: '出错了' };
  const ST = { todo: '等着', doing: '在做', done: '做完了', waiting: '等你确认', skipped: '跳过', failed: '失败了' };
  let S = null, editing = null, dPick = null;
  // 调度者和团队成员用同一个选模型控件：工具（Claude Code、Codex…）当「连接」
  // kind：成员用的工具后面标（CLI）或（Agent），两种都能改项目里的文件（说明在「团队分工」的「!」里）
  const tools = kind => Object.entries(S.harnesses).map(([id, h]) => ({ id, name: h.name, models: h.models, efforts: h.efforts, effortInName: !!h.effortInName, available: !!h.found, note: kind ? (h.kind === 'agent' ? '（Agent）' : '（CLI）') : '' }));

  // 团队：一个成员一行，各画各的。状态一直在推过来，只有内容真的变了的那一行才重画，
  // 而且正在往里打字的那一行先不动（不然「自己填」模型名打到一半会被清掉），等这一行改完再跟上
  const rows = new Map();   // 成员 id → { el, sig }
  const typing = el => { const f = document.activeElement; return !!f && el.contains(f) && f.tagName === 'INPUT' && f.type !== 'checkbox'; };
  function memberRow(p, t, c) {
    const el = document.createElement('div'); el.className = 'member'; el.dataset.member = p.id;
    // 联机房间里别的电脑带来的角色：只出文字，用那台电脑上的模型；只能设工作角色和参不参加
    if (p.remote) {
      el.classList.add('remote');
      el.innerHTML = `<div class="av" style="${p.avatar ? `background-image:url('${esc(p.avatar)}')` : ''}"></div>
        <div class="row"><b>${esc(p.name)}</b><input data-id="${esc(p.id)}" data-k="role" value="${esc(t.role || '顾问')}" aria-label="${esc(p.name)}的工作角色" class="grow" ${p.open ? '' : 'disabled'}></div>
        <div class="muted" data-note="status">${esc(p.owner)} 的电脑 · ${p.open ? '只出文字，用那边的模型' : p.why === 'cli' ? '那边的语言模型是命令行工具，不接活' : '那边还没打开接活'}</div>
        ${p.open ? `<label class="small"><input type="checkbox" data-id="${esc(p.id)}" data-k="off" ${t.off ? '' : 'checked'}> 让它参加 <span class="i" tabindex="0" data-tip="分给它的任务说明（连同前面任务的产出）会发到那台电脑，由那边的模型写完发回来，花的是那边的额度。它看不到这边的项目文件；发回来的文字只当资料用。">!</span></label>` : ''}`;
      return el;
    }
    el.innerHTML = `<div class="av" style="${p.avatar ? `background-image:url('${esc(p.avatar)}')` : ''}"></div>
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
    const box = $('team'), tool = JSON.stringify([Object.entries(S.harnesses).map(([id, h]) => [id, h.found, h.models, h.efforts]), S.pick || null]);
    if (!S.pets.length) { rows.clear(); box.innerHTML = '<div class="muted" data-note="empty">桌面上还没有角色</div>'; return; }
    if (!rows.size) box.replaceChildren();
    for (const [id, r] of rows) if (!S.pets.some(p => p.id === id)) { r.el.remove(); rows.delete(id); }
    let prev = null;
    for (const p of S.pets) {
      const t = c.team[p.id] || {}, sig = JSON.stringify([p.name, p.avatar, p.isMain, t, c.mode, p.remote ? [p.owner, p.open, p.why] : tool]);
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

  function render() {
    if (!S) return;
    const c = S.cfg, R = S.run, busy = R && ['planning', 'running', 'reporting', 'waiting'].includes(R.phase);
    // 项目
    $('project').innerHTML = (c.projects.length ? '' : '<option value="">还没有项目，在下面新建</option>') + c.projects.map(p => `<option value="${esc(p.id)}" ${p.id === c.active ? 'selected' : ''}>${esc(p.name)}（${p.type === 'github' ? esc(p.repo) : '本地'}）</option>`).join('');
    $('delProject').disabled = !c.active;
    const B = S.budget, spentWord = B && B.period === 'total' ? '一共花了' : '这个月花了';
    $('budgetLine').textContent = B ? (B.amount ? `${spentWord} ${B.usedText}，预警额度 ${B.amountText}${B.over ? '，已经超过了' : ''}` : `${spentWord} ${B.usedText}，没设预警`) : '';
    $('budgetLine').className = B && B.over ? 'over' : 'muted';
    if (!$('editor').open) {
      $('bCur').innerHTML = S.currencies.map(x => `<option>${x}</option>`).join('');
      $('bPeriod').innerHTML = Object.entries(S.periods).map(([k, n]) => `<option value="${k}">${esc(n)}</option>`).join('');
      $('bNotify').innerHTML = Object.entries(S.notifyKinds).map(([k, n]) => `<label class="small"><input type="checkbox" value="${k}"> ${esc(n)}</label>`).join('');
    }
    $('pPerm').innerHTML = Object.entries(S.perms).map(([k, n]) => `<option value="${k}">${esc(n)}</option>`).join('');
    // 调度者
    const d = S.harnesses[c.dispatcher.harness], dv = { adapter: c.dispatcher.harness, model: c.dispatcher.model || '', effort: c.dispatcher.effort || '' };
    if (!dPick) {
      dPick = ModelPick.create({ conns: tools(false), value: dv, label: '调度者', switchTo: 'default', ...(S.pick || {}), onChange: async v => apply(await call('setConfig', { dispatcher: { harness: v.adapter, model: v.model, effort: v.effort } })) });
      dPick.el.classList.add('mp-narrow'); $('dPick').replaceChildren(dPick.el);
    } else if (!dPick.el.contains(document.activeElement)) dPick.set(dv, tools(false));
    $('dNote').textContent = d.found ? `项目规则写在 ${d.memory} 里，它会自己读。${d.verified ? '' : '这个工具的参数还没在真机上验证过。'}` : '这台电脑上没找到它，先装好、登录好（或者在设置 → 工作室里填路径）。';
    // 团队
    drawTeam(c);
    // 联机：在别人的房间里时，接不接房主工作室派来的活
    const L = S.lan, guest = !!L && L.role === 'guest';
    $('lanCard').hidden = !guest;
    if (guest) {
      $('serve').checked = !!L.serving;
      const nameOf = id => (S.pets.find(p => p.id === id) || { name: id }).name;
      $('lanLine').textContent = `你在${L.host}的房间里` + (L.busy.length ? `，${L.busy.map(nameOf).join('、')}正在帮那边做事` : '');
      $('lanSkip').hidden = !(L.serving && L.skip && L.skip.length);
      $('lanSkip').textContent = L.skip && L.skip.length ? `${L.skip.map(nameOf).join('、')}不会接活：语言模型是命令行工具（能读这台电脑上的文件）。要让这个角色接活，把语言模型换成 API 连接、Ollama 或 Claude Code` : '';
      $('served').innerHTML = L.served.map(x => `<div>${new Date(x.t).toLocaleTimeString('zh-CN', { hour12: false, hour: '2-digit', minute: '2-digit' })} ${esc(x.name)}：${esc(x.title)} · ${x.ok === null ? '在做' : x.ok ? '交了' : '没做成'}</div>`).join('');
    }
    $('currency').innerHTML = S.currencies.map(x => `<option ${x === c.currency ? 'selected' : ''}>${x}</option>`).join('');
    $('fx').textContent = S.fxInfo; $('persona').checked = !!c.persona;
    $('mode').value = c.mode || 'queue';
    $('branches').checked = c.branches !== false;
    $('parallel').innerHTML = [1, 2, 3, 4, 5, 6].map(n => `<option value="${n}" ${n === (c.parallel || 3) ? 'selected' : ''}>${n} 个</option>`).join('');
    $('parallel').hidden = $('parallelLabel').hidden = c.mode !== 'swarm';
    $('history').innerHTML = `<option value="">${S.history.length ? '翻看以前的工作…' : '还没有以前的工作'}</option>` + S.history.map(h => `<option value="${esc(h.id)}">${esc(h.request || '（空）')} · ${esc(h.project || '')} · ${PHASE[h.phase] || h.phase}</option>`).join('');
    // 本轮
    const teamRun = !!R && R.collab === 'team';
    $('title').textContent = R ? (teamRun && R.phase === 'review' ? '任务书写好了，同意后点「开工」' : PHASE[R.phase] || R.phase) : '工作室';
    $('plan').textContent = c.mode === 'team' ? '让调度者看需求' : '让调度者拆任务'; $('start').textContent = teamRun ? '同意任务书，开工' : '开始';
    $('cost').textContent = R ? [R.costText, (R.cost.input + R.cost.output) ? `${((R.cost.input + R.cost.output) / 1000).toFixed(1)}K token${R.cost.estimated ? '（部分是估算）' : ''}` : ''].filter(Boolean).join(' · ') : '';
    $('plan').disabled = !!busy; $('start').hidden = !(R && R.phase === 'review'); $('stop').hidden = !busy;
    $('restore').hidden = !(R && R.snapshot && !busy);
    $('err').textContent = R && R.phase === 'error' ? R.error : '';
    $('tasksCard').hidden = !(R && R.tasks.length);
    // 团队方式：先问答，再任务书（目标、验收标准、里程碑）
    const asking = teamRun && R.phase === 'scoping';
    $('scopeCard').hidden = !asking;
    if (asking && $('questions').dataset.run !== R.id) {
      $('questions').dataset.run = R.id;
      $('questions').innerHTML = R.questions.map((x, i) => `<label>${i + 1}. ${esc(x.q)}<textarea data-q="${i}" aria-label="回答第 ${i + 1} 个问题"></textarea></label>`).join('');
    }
    $('briefCard').hidden = !(teamRun && R.brief);
    if (teamRun && R.brief) {
      const MS = { todo: '还没开始', doing: '在做', passed: '通过把关', failed: '没过把关', waived: '没过，你放行了' }, audit = R.audit || [];
      $('brief').textContent = R.brief;
      $('accept').innerHTML = (R.accept || []).length ? `<b>验收标准</b>${R.accept.map((x, i) => { const a = audit.find(y => y.text === x) || audit[i]; return `<div>${a ? (a.pass ? '✓ ' : '✗ ') : `${i + 1}. `}${esc(x)}${a && a.evidence ? `<span class="muted" data-note="status">　${esc(a.evidence)}</span>` : ''}</div>`; }).join('')}` : '';
      $('milestones').innerHTML = `<b>里程碑</b>${(R.milestones || []).map((m, i) => { const g = m.gates[m.gates.length - 1]; return `<div class="ms${i === R.mi && ['running', 'reporting', 'waiting'].includes(R.phase) ? ' now' : ''}" data-ms="${esc(m.id)}"><span>${esc(m.id)}</span><b>${esc(m.title)}</b><span class="st s-${m.status === 'passed' ? 'done' : m.status === 'doing' ? 'doing' : m.status === 'todo' ? 'todo' : 'waiting'}">${MS[m.status] || esc(m.status)}${m.gates.length > 1 ? `（把关 ${m.gates.length} 次）` : ''}</span><div class="muted" data-note="status">${esc(m.goal)}${m.accept ? `　过关：${esc(m.accept)}` : ''}${g && !g.pass ? `<br>把关意见：${esc(g.issues.map(x => x.what).join('；'))}` : ''}</div></div>`; }).join('')}`;
      $('reviseRow').hidden = R.phase !== 'review';
    }
    if (R) {
      $('tasksTitle').textContent = `任务${R.round > 1 ? `（第 ${R.round} 轮）` : ''}`;
      $('notes').textContent = R.notes || '';
      const name = id => id === 'dispatcher' ? '调度者' : (S.pets.find(p => p.id === id) || { name: id }).name;
      $('tasks').innerHTML = R.tasks.map(t => `<tr${t.kind === 'reply' ? ' class="muted"' : ''}><td>${t.mile ? esc(t.mile) + ' · ' : ''}${esc(t.id)}${t.explore ? '<br><span class="muted">探路</span>' : ''}</td><td>${esc(t.who || name(t.assignee))}</td><td><b>${esc(t.title)}</b><div class="muted">${esc(t.detail)}</div>${t.output ? `<details><summary>产出</summary><div style="white-space:pre-wrap">${esc(t.output)}</div></details>` : ''}</td><td class="st s-${t.status}">${ST[t.status] || t.status}</td><td>${esc(t.costText || '')}</td></tr>`).join('');
      $('confirm').hidden = !R.confirm;
      if (R.confirm) {
        const c = R.confirm, kind = c.type === 'budget' ? 'budget' : c.type === 'deliver' ? 'deliver' : c.type === 'gate' ? 'gate' : c.whole ? 'whole' : 'fine';
        const T = {
          budget: ['超过额度预警了', '继续', '停下', ''],
          deliver: ['做完了，要推送吗', '同意，提交并推送', '不推送，留在本地', ''],
          gate: ['里程碑没通过把关', '放行，接着做下一个', '停下', '放行的话这个里程碑记成「没过，你放行了」，最后的验收里会如实写出来。'],
          fine: ['需要你同意', '同意，只放行这几项', '不同意，跳过', '同意后只放行上面列出的操作，其他要权限的事照样会停下来问你。'],
          whole: ['需要你同意', '同意，这个任务改用全自动重做', '不同意，跳过', '这几项没法单独放行。同意的话，这个任务会用「全自动」权限从头重做一遍：不只是上面这几项，这个任务里它运行命令、改文件、联网都不会再问你。'],
        }[kind];
        $('confirm').innerHTML = `<b>${T[0]}</b><div>${c.denials.map(esc).join('<br>')}</div>${T[3] ? `<div class="muted" style="margin-top:6px">${T[3]}</div>` : ''}<div class="row"><button class="primary" type="button" id="allow">${T[1]}</button><button class="secondary" type="button" id="deny">${T[2]}</button></div>`;
      }
      // 公屏
      const board = R.board || [];
      $('boardCard').hidden = R.collab !== 'swarm';
      $('members').innerHTML = (S.members || []).map(m => `<span class="mem ${m.state}" title="${esc(m.model)}">${m.avatar ? `<span class="av" style="background-image:url('${esc(m.avatar)}')"></span>` : ''}<span class="dot"></span><b>${esc(m.name)}</b><span class="muted">${esc(m.role)} · ${m.state === 'active' ? '在做' : '待命'}${m.last ? ` · #${m.last}` : ''}</span></span>`).join('');
      $('sayRow').hidden = !['review', 'running', 'waiting', 'reporting'].includes(R.phase);
      const avOf = from => (S.pets.find(p => p.id === from) || {}).avatar;
      const box = $('board'), atEnd = box.scrollHeight - box.scrollTop - box.clientHeight < 40, sig = board.length + ':' + (board.length ? board[board.length - 1].n : 0);
      if (box.dataset.sig !== sig) {
        box.dataset.sig = sig;
        box.innerHTML = board.length ? board.map(b => { const av = avOf(b.from), long = b.text.length > 600; return `<div class="post p-${esc(b.from === 'dispatcher' || b.from === 'user' ? b.from : 'pet')}"><div class="av" style="${av ? `background-image:url('${esc(av)}')` : ''}"></div>
          <div class="who"><b>#${b.n} ${esc(b.name)}</b>${b.to.length ? ` → ${esc(b.to.join('、'))}` : ''}${b.task ? ` · 任务 ${esc(b.task)}` : ''} · ${new Date(b.t).toLocaleTimeString('zh-CN', { hour12: false })}</div>
          <div class="txt">${long ? `<details><summary>${esc(b.text.slice(0, 200))}…</summary>${esc(b.text)}</details>` : esc(b.text)}</div></div>`; }).join('') : '<div class="muted">还没有帖子</div>';
        if (atEnd) box.scrollTop = box.scrollHeight;
      }
      $('reportCard').hidden = !R.report; $('report').textContent = R.report || '';
      $('log').textContent = R.log.map(l => `${new Date(l.t).toLocaleTimeString('zh-CN', { hour12: false })}  ${l.text}`).join('\n');
      if (R.pr) $('report').textContent += `\n\nPR：${R.pr}`;
    }
  }
  const apply = r => { if (r && r.cfg) S = r; else if (r && r.text) { $('err').textContent = r.text; return; } render(); };
  window.pet.on('plugin:studio', d => { S = d; render(); });

  // 项目编辑
  const ptype = () => document.querySelector('input[name=ptype]:checked').value;
  document.querySelectorAll('input[name=ptype]').forEach(r => r.onchange = () => { $('pRepo').hidden = ptype() !== 'github'; });
  $('project').onchange = async e => apply(await call('setConfig', { active: e.target.value }));
  $('editor').ontoggle = () => {
    if (!$('editor').open) return;
    const p = S.cfg.projects.find(x => x.id === S.cfg.active);
    editing = null; $('editorTitle').textContent = '新建项目';
    $('pName').value = ''; $('pPath').value = ''; $('pRepo').value = ''; $('pPerm').value = 'edit'; $('pCloud').checked = false;
    const setB = b => { b = b || {}; $('bAmount').value = b.amount || ''; $('bCur').value = b.currency || S.cfg.currency; $('bPeriod').value = b.period || 'month'; $('bNotify').querySelectorAll('input').forEach(x => { x.checked = (b.notify || ['pet', 'system']).includes(x.value); }); };
    setB();
    if (p && confirm(`改「${p.name}」？点取消就是新建一个项目。`)) {
      editing = p.id; $('editorTitle').textContent = `改项目：${p.name}`;
      $('pName').value = p.name; $('pPath').value = p.path; $('pRepo').value = p.repo || ''; $('pPerm').value = p.permission; $('pCloud').checked = !!p.cloud; setB(p.budget);
      document.querySelector(`input[name=ptype][value=${p.type}]`).checked = true;
    }
    $('pRepo').hidden = ptype() !== 'github';
  };
  $('pickPath').onclick = async () => { const f = await call('pickFolder'); if (f) $('pPath').value = f; };
  $('saveProject').onclick = async () => {
    if ($('pPerm').value === 'auto' && !confirm('全自动：它运行命令、联网、改文件都不会再问你。确定吗？')) return;
    const r = await call('saveProject', { id: editing, name: $('pName').value, type: ptype(), path: $('pPath').value, repo: $('pRepo').value, permission: $('pPerm').value, cloud: $('pCloud').checked,
      budget: { amount: +$('bAmount').value || 0, currency: $('bCur').value, period: $('bPeriod').value, notify: [...$('bNotify').querySelectorAll('input:checked')].map(x => x.value) } });
    if (r && r.text) { $('pErr').textContent = r.text; return; }
    $('pErr').textContent = ''; $('editor').open = false; apply(r);
  };
  $('delProject').onclick = async () => { const p = S.cfg.projects.find(x => x.id === S.cfg.active); if (p && confirm(`从工作室里删掉「${p.name}」？项目文件不会动。`)) apply(await call('removeProject', { id: p.id })); };
  // 调度者 / 团队 / 其他
  $('team').onchange = async e => { const x = e.target; if (!x.dataset.id) return; apply(await call('setConfig', { team: { [x.dataset.id]: { [x.dataset.k]: x.dataset.k === 'off' ? !x.checked : x.type === 'checkbox' ? x.checked : x.value.trim() } } })); };
  $('serve').onchange = async e => apply(await call('setConfig', { serve: e.target.checked }));
  $('currency').onchange = async e => apply(await call('setConfig', { currency: e.target.value }));
  $('persona').onchange = async e => apply(await call('setConfig', { persona: e.target.checked }));
  $('mode').onchange = async e => apply(await call('setConfig', { mode: e.target.value }));
  $('branches').onchange = async e => apply(await call('setConfig', { branches: e.target.checked }));
  $('parallel').onchange = async e => apply(await call('setConfig', { parallel: +e.target.value }));
  const say = async () => { const v = $('say').value.trim(); if (!v) return; const r = await call('say', { text: v }); if (r && r.text && !r.cfg) { $('err').textContent = r.text; return; } $('say').value = ''; apply(r); };
  $('sayBtn').onclick = say;
  $('say').onkeydown = e => { if (e.key === 'Enter' && !e.isComposing) say(); };
  $('history').onchange = async e => { if (e.target.value) apply(await call('load', { id: e.target.value })); };
  // 本轮
  $('plan').onclick = async () => { const v = $('req').value.trim(); if (!v) { $('err').textContent = '先写需求'; return; } $('err').textContent = ''; apply(await call('plan', { request: v, projectId: S.cfg.active })); };
  $('start').onclick = async () => apply(await call('start'));
  $('scopeGo').onclick = async () => apply(await call('scope', { answers: [...$('questions').querySelectorAll('textarea')].map(x => x.value) }));
  const revise = async () => { const v = $('revise').value.trim(); if (!v) return; $('revise').value = ''; apply(await call('revise', { text: v })); };
  $('reviseBtn').onclick = revise;
  $('revise').onkeydown = e => { if (e.key === 'Enter' && !e.isComposing) revise(); };
  $('stop').onclick = async () => apply(await call('stop'));
  $('restore').onclick = async () => { if (confirm('把项目还原到开工前的样子？这一轮的改动都会丢掉。')) apply(await call('restore')); };
  $('openReport').onclick = () => call('openReport');
  $('confirm').onclick = async e => { if (e.target.id === 'allow' || e.target.id === 'deny') apply(await call('answer', { allow: e.target.id === 'allow' })); };
  call('state').then(apply);
})();
