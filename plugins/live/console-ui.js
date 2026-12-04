// 主播控制台：左边是弹幕和她说的话，右边是 OBS 地址、正在说的、排队的弹幕和这场的统计；下面打彩排弹幕。
// 不接直播（只在桌面上解说）时，OBS、音乐、彩排这些收起来。
(() => {
  const $ = id => document.getElementById(id);
  const call = (m, a) => window.pet.plugin.call('live', m, a);
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const showErr = r => { $('err').textContent = r && r.ok === false ? r.text : ''; return r; };
  let S = null, stick = true, mPick = null;
  const usd = v => (v > 0 ? `$${v < 0.01 ? v.toFixed(4) : v.toFixed(2)}` : '$0');

  function render() {
    if (!S) return;
    const src = S.source, on = S.onAir;
    const dot = on ? (S.paused ? 'wait' : 'on') : src.status === 'connecting' || src.status === 'retry' ? 'wait' : '';
    const desk = S.cfg.source === 'none';
    const where = desk ? '只在桌面上解说' : S.cfg.source === 'bili' ? (src.anchor && src.anchor.name ? `B 站：${src.anchor.name}的直播间` : 'B 站开放平台') : S.cfg.source === 'forward' ? `弹幕姬转发${src.text ? '（' + src.text + '）' : ''}` : '彩排';
    const text = !on
      ? (src.status === 'error' ? `没连上：${src.text}` : src.status === 'connecting' ? '正在连 B 站…' : `${desk ? '没开始' : '没在播'} · ${where} · ${S.petName}`)
      : `${S.paused ? '暂停中' : desk ? '主播模式开着' : '在播'} · ${where}${src.status === 'retry' ? ` · ${src.text}` : ''}${S.overBudget ? ' · 这小时花到上限了，只答谢' : ''}`;
    $('meta').innerHTML = `<span class="dot ${dot}"></span>${esc(text)}`;
    $('go').textContent = on ? '停止' : '开始';
    $('go').className = on ? 'secondary' : 'primary';
    $('pause').textContent = S.paused ? '继续' : '暂停';
    $('pause').disabled = !on;
    $('inject').hidden = desk || (!on && S.cfg.source !== 'rehearsal');
    $('obsSide').hidden = $('musicSide').hidden = desk; $('queueTitle').textContent = desk ? '排着要说的' : '排队的弹幕';
    $('autoOn').checked = !!S.cfg.auto.on;
    $('autoAi').checked = !!S.cfg.auto.ai;

    // 记录
    const log = $('log');
    if (!S.log.length && !on && desk) {
      log.innerHTML = `<div class="empty"><b>怎么用</b><ol>
        <li>点「开始」打开主播模式：她边做事边说自己在干什么，话说在桌面上（气泡 + 「朗读」的声音）。</li>
        <li>会说的事：工作室里接了任务、交了任务，星露谷，爬塔和跑团里的大事。手头没事时她安静待着。</li>
        <li>想接进直播间：在「设置」里把「接不接直播」换成弹幕姬转发、B 站开放平台，或者先用「彩排」试试。</li></ol></div>`;
    } else if (!S.log.length && !on) {
      log.innerHTML = `<div class="empty"><b>怎么用</b><ol>
        <li>在 OBS 里加一个「浏览器源」，地址填右边那串，宽 1920、高 1080。她的立绘和字幕会出现在画面里，背景是透明的。</li>
        <li>声音：「朗读」里选 OpenAI 或本机语音服务时，声音在浏览器源里，勾上 OBS 的「通过 OBS 控制音频」就能单独调音量；选系统语音时声音从电脑扬声器出来，OBS 收「桌面音频」。</li>
        <li>弹幕：在设置里把弹幕姬 / OBS 插件转发的地址接上。想先试试就选「彩排」，点开始后在下面打几条假弹幕。</li>
        <li>开播、关播还是你自己在直播姬或 OBS 里点，这里只管她说话。</li></ol></div>`;
    } else {
      log.innerHTML = S.log.map(e => {
        if (e.kind === 'dm') return `<div class="e dm${e.guard ? ' g' : ''}"><b>${esc(e.who)}</b>${esc(e.text)}</div>`;
        if (e.kind === 'sc') return `<div class="e sc"><b>SC ¥${esc(e.yuan)} ${esc(e.who)}</b>${esc(e.text)}</div>`;
        if (e.kind === 'gift' || e.kind === 'guard') return `<div class="e gift"><b>${esc(e.who)}</b>${e.kind === 'guard' ? '上舰 ' : '送了 '}${esc(e.text)}</div>`;
        if (e.kind === 'say') return `<div class="e say">${e.reply && e.reply.name ? `<div class="re">回 ${esc(e.reply.name)}：${esc(e.reply.text)}</div>` : ''}${esc(e.text)}</div>`;
        return `<div class="e ${esc(e.kind)}">${esc(e.text)}</div>`;
      }).join('');
      if (stick) log.scrollTop = log.scrollHeight;
    }

    // OBS
    const o = S.overlay;
    $('obs').innerHTML = o.url
      ? `<div class="sub">浏览器源地址 <span class="i" tabindex="0" data-tip="在 OBS 里加一个「浏览器源」，填这个地址。&#10;地址后面加 ?side=left 立绘放左边，?h=60 立绘高度占六成，?ai=0 去掉角落的「AI 主播」。">!</span></div><div class="url" id="url">${esc(o.url)}</div>
         <div class="row"><button class="secondary" type="button" id="copy">复制地址</button><span class="sub">${o.clients ? `<span class="ok">● 画面连着（${o.clients}）</span>` : '画面还没连上'}</span></div>
         <div class="sub" style="margin-top:8px">直播间地址 <span class="i" tabindex="0" data-tip="背景、标题、爬塔状态、弹幕都在里面。&#10;OBS 里先放「游戏采集」，再在它上面加一个 1920×1080 的浏览器源填这个地址。中间的大框是透明的，把游戏画面挪进框里就行（框在 x 48、y 150，大小 1424×801）。">!</span></div><div class="url">${esc(o.room || '')}</div>
         <div class="row"><button class="secondary" type="button" id="copyRoom">复制直播间地址</button></div>`
      : `<span class="bad">画面网页没开起来：${esc(o.error || '端口被占了')}</span>`;
    const cp = $('copy'); if (cp) cp.onclick = () => { navigator.clipboard.writeText(o.url).then(() => { cp.textContent = '复制好了'; }).catch(() => {}); };
    const cr = $('copyRoom'); if (cr) cr.onclick = () => { navigator.clipboard.writeText(o.room).then(() => { cr.textContent = '复制好了'; }).catch(() => {}); };

    const M = S.music || {};
    $('music').innerHTML = !M.count && !M.error ? '<span class="sub" data-note="empty">没填曲库（设置 → 音乐）</span>'
      : M.error ? `<span class="bad">${esc(M.error)}</span>`
      : `${M.current ? `<div>♪ ${esc(M.current.title)}${M.current.artist ? ` <span class="sub">— ${esc(M.current.artist)}</span>` : ''}</div><div class="sub">${M.paused ? '暂停了' : '在放'} · 歌单：${esc(M.current.scene)}${M.current.license ? ` · ${esc(M.current.license)}` : ''}</div>`
        : `<span class="sub">${S.onAir ? (M.on ? '没在放' : '「开播就放」没勾') : '开播后放'}（曲库 ${M.count} 首）</span>`}
       <div class="row" style="margin-top:6px">${M.current ? `<button class="secondary" type="button" id="muNext">下一首</button><button class="secondary" type="button" id="muPause">${M.paused ? '接着放' : '暂停'}</button>` : S.onAir && M.count ? '<button class="secondary" type="button" id="muStart">放起来</button>' : ''}<button class="quiet" type="button" id="muScan" data-tip="往文件夹里加了歌、改了名以后点一下">重新读曲库</button></div>`;
    const mb = (id, op) => { const b = $(id); if (b) b.onclick = () => call('music', { op }).then(v => { S = v; render(); }); };
    mb('muNext', 'next'); mb('muPause', M.paused ? 'resume' : 'pause'); mb('muStart', 'start'); mb('muScan', 'rescan');

    $('now').innerHTML = S.current ? `${S.current.reply && S.current.reply.name ? `<div class="sub">回 ${esc(S.current.reply.name)}</div>` : ''}${esc(S.current.text)}` : `<span class="sub">${S.busy ? '在想…' : '没在说话'}</span>`;
    $('queue').innerHTML = S.queue.length
      ? S.queue.slice(0, 12).map(q => `<div class="q"><span class="k">${esc(q.kindName)}</span><span class="t" title="${esc(q.text)}"><b>${esc(q.who)}</b> ${esc(q.text)}</span><span class="sub">${q.age}s</span><button class="quiet" type="button" data-skip="${q.seq}" title="不回这条">跳过</button></div>`).join('') + (S.queue.length > 12 ? `<div class="sub">还有 ${S.queue.length - 12} 条</div>` : '')
      : '<span class="sub">没有</span>';
    for (const b of $('queue').querySelectorAll('[data-skip]')) b.onclick = () => call('skip', { seq: Number(b.dataset.skip) }).then(v => { S = v; render(); });
    const st = S.stats;
    // 只在桌面上解说时没有弹幕、礼物这些：只留她说了几句和花费
    $('stats').innerHTML = (desk ? [
      ['说了', `${(st.topics || 0) + (st.events || 0)} 句`], ['模型花费', `${usd(st.usd)}${st.unknownCost ? '+' : ''}`], ['这一小时', `${usd(st.hourUsd)} / ${S.cfg.director.costCap ? '$' + S.cfg.director.costCap : '不限'}`],
    ] : [
      ['弹幕', st.dm], ['回了', st.replied], ['答谢', st.thanked], ['找话题', st.topics], ['没回', st.skipped + st.filtered], ['点赞', st.likes],
      ['礼物 / SC', `¥${(st.yuan || 0).toFixed(1)}`], ['模型花费', `${usd(st.usd)}${st.unknownCost ? '+' : ''}`], ['这一小时', `${usd(st.hourUsd)} / ${S.cfg.director.costCap ? '$' + S.cfg.director.costCap : '不限'}`],
    ]).map(([k, v]) => `<span class="sub">${k}</span><span>${esc(v)}</span>`).join('');
  }

  $('log').addEventListener('scroll', () => { const l = $('log'); stick = l.scrollHeight - l.scrollTop - l.clientHeight < 40; });
  $('go').onclick = async () => {
    $('go').disabled = true;
    try { const r = await call(S && S.onAir ? 'stop' : 'start'); showErr(r); S = await call('state'); }
    finally { $('go').disabled = false; render(); }
  };
  $('pause').onclick = async () => { S = await call('pause', { on: !S.paused }); render(); };
  $('panic').onclick = async () => { S = await call('panic'); render(); };
  $('inject').onsubmit = async e => {
    e.preventDefault();
    const kind = $('kind').value, text = $('text').value.trim();
    if (kind === 'dm' && !text) return;
    const r = await call('inject', { kind, name: $('name').value.trim(), text });
    showErr(r);
    if (r && r.ok !== false) { S = r; $('text').value = ''; render(); }
  };
  $('autoOn').onchange = async e => { S = await call('cfg', { auto: { on: e.target.checked } }); render(); };
  $('autoAi').onchange = async e => { S = await call('cfg', { auto: { ai: e.target.checked, ...(e.target.checked ? { on: true } : {}) } }); render(); };

  // 设置
  const D = () => S.cfg.director;
  function fillOpt() {
    const c = S.cfg, d = D();
    $('pet').innerHTML = S.pets.map(p => `<option value="${esc(p.id)}"${p.id === c.pet ? ' selected' : ''}>${esc(p.name)}</option>`).join('');
    $('source').value = c.source; soShow();
    const nr = c.narrate || {}; $('narOn').checked = nr.on !== false; $('narStudio').checked = nr.studio !== false; $('narPomo').checked = nr.pomodoro !== false; $('narStardew').checked = nr.stardew !== false; $('narEvery').value = d.narrateEvery ?? 60;
    $('topic').value = d.topic || ''; $('voice').value = c.voice; $('bubble').checked = !!c.bubble; $('quietPet').checked = c.quietPet !== false; $('diary').checked = !!c.diary;
    // 回弹幕的模型：和设置里一样的选模型控件（连接 + 模型 + 努力度）
    if (!mPick) { mPick = ModelPick.create({ conns: S.providers, value: c.model, label: '回弹幕', lead: [['', '跟她的语言模型']], ...(S.pick || {}) }); $('mPick').replaceChildren(mPick.el); }
    else mPick.set(c.model, S.providers, S.pick || {});
    $('pDir').value = (c.persona && c.persona.dir) || '';
    const l2 = c.live2d || {}, L2 = S.live2d;
    $('l2dModel').value = l2.model || ''; $('l2dCore').value = l2.core || ''; $('l2dScale').value = l2.scale || 1; $('l2dLip').value = l2.lip || 1;
    $('l2dOk').innerHTML = !L2 ? '用立绘' : L2.error ? `<span class="bad">${esc(L2.error)}</span>`
      : `<span class="ok">模型读上了</span>：表情 ${esc(L2.expressions.join('、') || '（没有）')}。她的表情对上的：${esc(Object.entries(L2.map).filter(([, v]) => v).map(([k, v]) => k + '→' + v).join('、') || '（没有，说话时只动嘴）')}`;
    const rm = c.room || {};
    $('roomTitle').value = rm.title || ''; $('roomSub').value = rm.sub || ''; $('roomBg').value = rm.bg || ''; $('roomBgDay').value = rm.bgDay || ''; $('roomNight').value = rm.night || '18:00'; $('roomDay').value = rm.day || '06:00'; $('roomPose').value = rm.pose === 'stage' ? 'stage' : 'bust';
    const mu = c.music || {}, MV = S.music || {};
    $('muDir').value = mu.dir || ''; $('muOn').checked = mu.on !== false; $('muVol').value = mu.volume ?? 35; $('muDuck').value = mu.duck ?? 25; $('muFade').value = mu.fade ?? 2; $('muOrder').value = mu.order === 'list' ? 'list' : 'shuffle'; $('muScene').checked = mu.scene !== false;
    $('muOk').innerHTML = !mu.dir ? '不放音乐' : MV.error ? `<span class="bad">${esc(MV.error)}</span>` : MV.count ? `<span class="ok">读上了 ${MV.count} 首</span>：${esc(MV.scenes)}` : '开播时读曲库';
    const pk = S.persona || {};
    $('pDirOk').innerHTML = !pk.dir ? '用角色包里的人设' : pk.error ? `<span class="bad">${esc(pk.error)}</span>` + (pk.files.length ? `，读上了 ${esc(pk.files.join('、'))}` : '')
      : `<span class="ok">读上了</span> ${esc(pk.files.join('、'))}（${pk.chars} 字）${pk.voice ? '，有配音参数' : ''}`;
    $('appId').value = c.bili.appId || ''; $('code').value = c.bili.code || '';
    $('keyIdOk').innerHTML = S.keys.id ? '<span class="ok">已存</span>' : '没填';
    $('secretOk').innerHTML = S.keys.secret ? '<span class="ok">已存</span>' : '没填';
    for (const k of ['minGap', 'perMinute', 'costCap', 'coldSeconds', 'maxAge']) $(k).value = d[k];
    for (const k of ['useJudge', 'thanks', 'thankFree', 'welcome']) $(k).checked = !!d[k];
    $('warmup').checked = !!d.warmup; $('warmMinutes').value = d.warmMinutes; $('warmCold').value = d.warmCold; $('warmTopics').value = (d.warmTopics || []).join('\n');
    $('spireOn').checked = !!(c.spire && c.spire.on); $('spireSay').checked = !!(c.spire && c.spire.say); $('spireReact').checked = !!(c.spire && c.spire.react);
    $('trpgOn').checked = !!(c.trpg && c.trpg.on); $('trpgSay').checked = !!(c.trpg && c.trpg.say); $('trpgReact').checked = !!(c.trpg && c.trpg.react); $('eventGap').value = d.eventGap;
    $('gameNow').textContent = S.game ? '现在：' + S.game : '现在手头没有事（没开爬塔、跑团、星露谷，工作室也没在干活）';
    $('tGift').value = d.templates.gift; $('tSc').value = d.templates.sc; $('tGuard').value = d.templates.guard;
    $('blockWords').value = (d.blockWords || []).join('\n');
    $('biliBox').hidden = c.source !== 'bili'; $('fwdBox').hidden = c.source !== 'forward';
    $('fwdUrl').textContent = S.forward.url || '（画面网页没开起来）'; $('fwdWs').value = c.forward.ws || '';
    $('fwdSeen').textContent = S.forward.seen ? `${S.forward.seen} 条，最近一条在 ${new Date(S.forward.last).toLocaleTimeString()}` : '还没收到过';
  }
  $('optBtn').onclick = () => { fillOpt(); $('opt').hidden = false; };
  // 只和直播间有关的设置（Live2D、直播间、音乐、桌面上的她藏不藏…）：不接直播时收起来
  function soShow() { const off = $('source').value === 'none'; for (const el of $('opt').querySelectorAll('[data-so]')) el.hidden = off; }
  $('source').onchange = () => { $('biliBox').hidden = $('source').value !== 'bili'; $('fwdBox').hidden = $('source').value !== 'forward'; soShow(); };
  async function saveOpt() {
    const num = (id, d) => { const v = Number($(id).value); return Number.isFinite(v) && v >= 0 ? v : d; };
    const d = D();
    const patch = {
      pet: $('pet').value, source: $('source').value, voice: $('voice').value, bubble: $('bubble').checked, quietPet: $('quietPet').checked, diary: $('diary').checked,
      bili: { appId: $('appId').value.trim(), code: $('code').value.trim() },
      forward: { ws: $('fwdWs').value.trim() },
      model: mPick ? mPick.get() : S.cfg.model,
      persona: { dir: $('pDir').value.trim() },
      live2d: { model: $('l2dModel').value.trim().replace(/^"|"$/g, ''), core: $('l2dCore').value.trim().replace(/^"|"$/g, ''), scale: Math.min(3, Math.max(0.2, Number($('l2dScale').value) || 1)), lip: Math.min(3, Math.max(0.2, Number($('l2dLip').value) || 1)) },
      narrate: { on: $('narOn').checked, studio: $('narStudio').checked, pomodoro: $('narPomo').checked, stardew: $('narStardew').checked },
      spire: { on: $('spireOn').checked, say: $('spireSay').checked, react: $('spireReact').checked },
      trpg: { on: $('trpgOn').checked, say: $('trpgSay').checked, react: $('trpgReact').checked },
      music: { dir: $('muDir').value.trim().replace(/^"|"$/g, ''), on: $('muOn').checked, volume: Math.min(100, num('muVol', 35)), duck: Math.min(100, num('muDuck', 25)), fade: Math.min(10, num('muFade', 2)), order: $('muOrder').value, scene: $('muScene').checked },
      room: { title: $('roomTitle').value.trim().slice(0, 30), sub: $('roomSub').value.trim().slice(0, 40), bg: $('roomBg').value.trim().replace(/^"|"$/g, ''), bgDay: $('roomBgDay').value.trim().replace(/^"|"$/g, ''), night: /^\d{1,2}:\d{2}$/.test($('roomNight').value) ? $('roomNight').value : '18:00', day: /^\d{1,2}:\d{2}$/.test($('roomDay').value) ? $('roomDay').value : '06:00', pose: $('roomPose').value },
      director: {
        topic: $('topic').value.trim().slice(0, 40), narrateEvery: num('narEvery', d.narrateEvery ?? 60),
        minGap: num('minGap', d.minGap), perMinute: Math.max(1, num('perMinute', d.perMinute)), costCap: num('costCap', d.costCap), coldSeconds: num('coldSeconds', d.coldSeconds), maxAge: Math.max(10, num('maxAge', d.maxAge)),
        warmup: $('warmup').checked, warmMinutes: num('warmMinutes', d.warmMinutes), warmCold: num('warmCold', d.warmCold), warmTopics: $('warmTopics').value.split('\n').map(s => s.trim()).filter(Boolean).slice(0, 50), eventGap: num('eventGap', d.eventGap),
        useJudge: $('useJudge').checked, thanks: $('thanks').checked, thankFree: $('thankFree').checked, welcome: $('welcome').checked,
        templates: { gift: $('tGift').value, sc: $('tSc').value, guard: $('tGuard').value },
        blockWords: $('blockWords').value.split('\n').map(s => s.trim()).filter(Boolean).slice(0, 200),
      },
    };
    if (S.onAir && patch.source !== S.cfg.source) { $('err').textContent = '开着的时候不能换「接不接直播」，先点停止'; patch.source = S.cfg.source; }
    for (const [id, which] of [['keyId', 'id'], ['secret', 'secret']]) {
      const v = $(id).value.trim();
      if (v) { const r = await call('setKey', { which, value: v }); showErr(r); $(id).value = ''; }
    }
    S = await call('cfg', patch);
  }
  $('optOk').onclick = async () => { await saveOpt(); $('opt').hidden = true; render(); };
  $('testBtn').onclick = async () => {
    $('testOut').textContent = '在连…'; await saveOpt(); fillOpt();
    const r = await call('testBili');
    $('testOut').innerHTML = `<span class="${r.ok ? 'ok' : 'bad'}">${esc(r.text)}</span>`;
  };
  // 设置：点外面或按 Esc 保存并关掉（用户 2026-11-25）。按下和松开都在暗处才算，免得在输入框里拖选文字时误关
  let downOut = false;
  $('opt').addEventListener('mousedown', e => { downOut = e.target === $('opt'); });
  $('opt').addEventListener('click', e => { if (e.target === $('opt') && downOut) $('optOk').click(); });
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && !$('opt').hidden) $('optOk').click(); });

  window.pet.on('plugin:live', v => { S = v; render(); });
  call('state').then(v => { S = v; render(); });
  setInterval(() => { if (S && S.onAir) call('state').then(v => { S = v; render(); }).catch(() => {}); }, 3000);
})();
