(async () => {
  const $ = id => document.getElementById(id);
  const petEl = $('pet'), img = $('sprite'), bubble = $('bubble'), bubbleText = $('bubble-text'), zzz = $('zzz');
  const pick = a => (a && a.length ? a[Math.floor(Math.random() * a.length)] : '');
  const rand = (a, b) => a + Math.random() * (b - a);

  let { character: C, settings, isMain, hushed } = await window.pet.init();
  // 先别主动说话（番茄钟专注时、朗读还在生成上一句时）：不自己找话说，久坐提醒也先不说；你点她、找她聊天照常
  window.pet.on('pet:hush', v => { hushed = !!v; });
  const L = () => C.lines;
  window.pet.on('settings', s => (settings = s));
  window.pet.on('character', c => { C = c; render(); });
  window.pet.on('scale', applyScale);
  function applyScale(s) { $('stage').style.transform = `scale(${s})`; }
  applyScale(settings.scale);

  // 状态：idle / happy / talk / think / drag / sleep；moodOverride 是 AI 选的表情
  let state = 'idle', moodOverride = null, lastInteract = Date.now(), lastTalk = Date.now();
  // 走动（生活方式插件）：moving = { style: 'hop' | 'walk' | 'jump', dir: 'left' | 'right' }
  let moving = null, faceLeft = false, walkTimer = null, walkFrame = 0;
  const walkFrames = () => (C.anim && C.anim.walk) || [];
  let faceHold = false;  // 插件让她转过身（比如和别人面对面聊天），停下后也保持
  window.pet.on('pet:face', d => { faceLeft = d === 'left'; faceHold = true; render(); });
  window.pet.on('pet:move', m => {
    moving = m && m.state === 'start' ? m : null;
    if (moving && moving.dir) { faceLeft = moving.dir === 'left'; faceHold = false; }
    clearInterval(walkTimer); walkTimer = null;
    if (moving && moving.style === 'walk' && walkFrames().length) walkTimer = setInterval(() => { walkFrame = (walkFrame + 1) % walkFrames().length; img.src = walkFrames()[walkFrame]; }, 130);
    render();
  });
  function render() {
    const mood = moodOverride || C.states[state] || C.states.idle;
    const url = C.moods[mood] || C.moods[C.states.idle] || Object.values(C.moods)[0];
    if (!walkTimer && url && img.getAttribute('src') !== url) img.src = url;
    const style = moving ? (moving.style === 'walk' && !walkFrames().length ? 'hop' : moving.style) : '';
    petEl.className = `st-${state}` + (style ? ` moving-${style}` : '') + ((moving || faceHold) && faceLeft && !(C.anim && C.anim.flip === false) ? ' face-left' : '');
    zzz.classList.toggle('hidden', state !== 'sleep' || !bubble.classList.contains('hidden'));  // 有气泡时先不冒 zZ
  }
  function setState(s) { state = s; if (s !== 'talk') moodOverride = null; render(); window.pet.reportState && window.pet.reportState(s); }

  let bubbleTimer;
  let bubbleAction = null;
  bubble.addEventListener('mousedown', e => { if (bubbleAction) e.stopPropagation(); });
  bubble.addEventListener('click', e => { if (!bubbleAction) return; e.stopPropagation(); window.pet.bubbleAction(bubbleAction); bubbleAction = null; bubble.classList.remove('action'); bubble.classList.add('hidden'); });
  // 多句话或太长时一句一句轮流说，免得气泡装不下被截掉
  let queue = [], saying = '';   // saying：气泡里现在这段话的全文（连同后面排着的几句）
  function say(text, opts = {}) {
    if (!text) return;
    saying = String(text);
    const parts = String(text).split('\n').map(s => s.trim()).filter(Boolean);
    if (parts.length > 1 && String(text).length > 28) {
      queue = parts.slice(1).map(t => ({ text: t, opts: { mood: opts.mood, action: opts.action } }));
      return show(parts[0], { ...opts, ms: Math.min(6000, 1800 + parts[0].length * 200), next: true });
    }
    queue = []; show(text, opts);
  }
  function show(text, { mood, ms, action, next } = {}) {
    bubbleAction = action || null; bubble.classList.toggle('action', !!action);
    lastTalk = Date.now();
    if (state === 'sleep') state = 'idle';
    bubbleText.textContent = text;
    bubble.classList.remove('hidden');
    if (mood && C.moods[mood]) { moodOverride = mood; state = 'talk'; }
    render();
    clearTimeout(bubbleTimer);
    bubbleTimer = setTimeout(() => {
      if (next && queue.length) { const q = queue.shift(); return show(q.text, { ...q.opts, ms: Math.min(6000, 1800 + q.text.length * 200), next: true }); }
      bubble.classList.add('hidden'); if (state === 'talk') setState('idle'); else render();
    }, ms || Math.min(12000, 2500 + text.length * 200));
  }
  window.pet.on('pet:show', d => say(d.text, d));
  // 回话之后才挑好的表情（她起了个新表情名，判断模型挑了个凑合的）：还在说那段话就换上，后面排着的几句也用它。
  // 气泡已经换成别的话（聊天室里的发言、点她一下的反应）就不换：那是别的话的表情
  window.pet.on('pet:mood', d => { const m = d && d.mood; if (!m || d.text !== saying || state !== 'talk' || !C.moods[m] || bubble.classList.contains('hidden')) return; moodOverride = m; queue.forEach(q => { q.opts.mood = m; }); render(); });
  // 插件挂的状态牌（爬塔：思考中 / 出手中 / 等画面 / 查攻略 / 复盘）：挂在脚边，不挡点击
  const act = $('activity');
  window.pet.on('pet:activity', a => {
    if (!a) { act.classList.add('hidden'); act.replaceChildren(); $('stage').removeAttribute('data-act'); return; }
    const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
    act.replaceChildren(); act.className = 'st-' + (a.state || 'wait');
    const top = el('div', 'act-top');
    top.append(el('i', 'act-dot'), el('span', 'act-text', a.text || ''));
    for (const t of a.tags || []) top.append(el('span', 'act-tag', t));
    if (a.place) top.append(el('span', 'act-place', a.place));
    act.append(top);
    if (Array.isArray(a.hp) && a.hp[1] > 0) {
      const row = el('div', 'act-hp'), bar = el('div', 'act-bar'), fill = el('i'), pct = Math.max(0, Math.min(1, a.hp[0] / a.hp[1]));
      fill.style.width = (pct * 100).toFixed(1) + '%'; if (pct <= 0.3) fill.className = 'low'; else if (pct <= 0.6) fill.className = 'mid';
      bar.append(fill); row.append(el('span', 'act-heart', '❤'), bar, el('span', 'act-num', `${a.hp[0]}/${a.hp[1]}`));
      act.append(row);
      if ((a.stats || []).length) { const st = el('div', 'act-stats'); a.stats.forEach((t, i) => { if (i) st.append(el('span', 'act-sep', '·')); st.append(el('span', '', t)); }); act.append(st); }
    } else if (a.sub && !a.place) act.append(el('div', 'act-sub', a.sub));
    $('stage').dataset.act = a.state || '';
  });
  window.pet.on('pet:think', on => { if (on) { setState('think'); say(pick(L().thinking), { ms: 60000 }); } else if (state === 'think') setState('idle'); });

  function sleep() { if (state === 'sleep') return; say(pick(L().sleep), { ms: 2500 }); setTimeout(() => setState('sleep'), 1500); }
  function wake() { setState('idle'); say(pick(L().wake)); }

  // 鼠标穿透：只有鼠标在人物身上时才接收点击（按图片透明度判断）
  // 图片换了就算一次透明度掩码（缩小 4 倍），鼠标移动时只查表，不再每次读像素
  let mask = null;
  img.addEventListener('load', () => {
    try {
      const w = Math.max(1, Math.round(img.naturalWidth / 4)), h = Math.max(1, Math.round(img.naturalHeight / 4));
      const cv = document.createElement('canvas'); cv.width = w; cv.height = h;
      const cx = cv.getContext('2d', { willReadFrequently: true }); cx.drawImage(img, 0, 0, w, h);
      const d = cx.getImageData(0, 0, w, h).data, m = new Uint8Array(w * h);
      for (let i = 0; i < m.length; i++) m[i] = d[i * 4 + 3] > 30 ? 1 : 0;
      mask = { w, h, m, src: img.src };
    } catch { mask = null; }
  });
  function onCharacter(x, y) {
    const r = img.getBoundingClientRect();
    if (x < r.left || x > r.right || y < r.top || y > r.bottom || !img.naturalWidth) return false;
    const scale = Math.min(r.width / img.naturalWidth, r.height / img.naturalHeight);
    const w = img.naturalWidth * scale, h = img.naturalHeight * scale, left = r.left + (r.width - w) / 2, top = r.bottom - h;
    const ix = (x - left) / scale, iy = (y - top) / scale;
    if (ix < 0 || iy < 0 || ix >= img.naturalWidth || iy >= img.naturalHeight) return false;
    if (!mask || mask.src !== img.src) return true;  // 掩码还没算好时宁可接住点击
    const mx = Math.min(mask.w - 1, Math.floor(ix / img.naturalWidth * mask.w)), my = Math.min(mask.h - 1, Math.floor(iy / img.naturalHeight * mask.h));
    return mask.m[my * mask.w + mx] === 1;
  }
  let ignoring = true, dragging = false;
  // 摸头：鼠标在头顶附近左右来回蹭
  let patDist = 0, patStart = 0, patCool = 0;
  function checkPat(e, hit) {
    const r = img.getBoundingClientRect(), now = Date.now();
    if (!hit || e.clientY > r.top + r.height * 0.4 || state === 'sleep' || now < patCool) { if (now - patStart > 1200) patDist = 0; return; }
    if (now - patStart > 1200) { patStart = now; patDist = 0; }
    patDist += Math.abs(e.movementX || 0);
    if (patDist > 140) {
      patDist = 0; patCool = now + 6000; lastInteract = now;
      say(pick(L().pat) || pick(L().click), { mood: C.states.pat || C.states.happy, ms: 2500 });
    }
  }
  function updateHit(e) {
    if (dragging) return;
    const onBody = onCharacter(e.clientX, e.clientY);
    checkPat(e, onBody);
    const hit = onBody || !!(e.target.closest && e.target.closest('#bubble'));
    if (hit === ignoring) { ignoring = !hit; window.pet.setIgnore(ignoring); }
  }
  window.addEventListener('mousemove', updateHit);
  document.addEventListener('mouseleave', () => { if (!dragging && !ignoring) { ignoring = true; window.pet.setIgnore(true); } });

  let start, last, moved, clickTimer, pokes = [];
  petEl.addEventListener('mousedown', e => { if (e.button !== 0) return; dragging = true; moved = false; start = last = { x: e.screenX, y: e.screenY }; });
  window.addEventListener('mousemove', e => {
    if (!dragging) return;
    const dx = e.screenX - last.x, dy = e.screenY - last.y; last = { x: e.screenX, y: e.screenY };
    if (!moved && Math.hypot(e.screenX - start.x, e.screenY - start.y) > 4) { moved = true; setState('drag'); say(pick(L().drag), { ms: 2000 }); state = 'drag'; render(); }
    if (moved && (dx || dy)) window.pet.drag(dx, dy);
  });
  window.addEventListener('mouseup', e => {
    if (!dragging) return;
    dragging = false; lastInteract = Date.now();
    if (moved) { setState('idle'); say(pick(L().drop), { ms: 2500 }); }
    else if (state === 'sleep') wake();
    else {
      clearTimeout(clickTimer);
      const now = Date.now(); pokes = pokes.filter(t => now - t < 5000); pokes.push(now);
      if (pokes.length >= 4) { pokes = []; clickTimer = setTimeout(() => say(pick(L().poke) || pick(L().click), { mood: C.states.poke || C.states.drag, ms: 2800 }), 250); }  // 连戳会生气
      else clickTimer = setTimeout(() => { setState('happy'); say(pick(L().click)); state = 'happy'; render(); setTimeout(() => state === 'happy' && setState('idle'), 1300); }, 250);
    }
    updateHit(e);
  });
  petEl.addEventListener('dblclick', () => { clearTimeout(clickTimer); window.pet.openChat(); });
  petEl.addEventListener('contextmenu', e => { e.preventDefault(); window.pet.menu(); });

  // 把图片、文件、链接拖到她身上：她看一看说说想法（回答在气泡里，也记进聊天记录）
  // 窗口平时点穿，拖东西过来时主进程会先发 pet:drag-near（见 app/drop-watch.js）让窗口接住鼠标；2.5 秒内没等到 dragover 就恢复点穿
  let overDrop = false, dropArm = null;
  const release = () => { if (!dragging && !ignoring) { ignoring = true; window.pet.setIgnore(true); } };
  window.pet.on('pet:drag-near', () => {
    if (dragging) return;
    if (ignoring) { ignoring = false; window.pet.setIgnore(false); }
    clearTimeout(dropArm); dropArm = setTimeout(() => { if (!overDrop) release(); }, 2500);
  });
  window.addEventListener('dragover', e => { e.preventDefault(); overDrop = true; if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy'; if (ignoring) { ignoring = false; window.pet.setIgnore(false); } });
  window.addEventListener('dragleave', e => { if (!e.relatedTarget) { overDrop = false; release(); } });
  window.addEventListener('drop', async e => {
    e.preventDefault(); lastInteract = Date.now(); overDrop = false;
    const onBody = onCharacter(e.clientX, e.clientY);
    let r; try { r = await Attach.fromDataTransfer(e.dataTransfer); } catch (err) { release(); say('这个我打不开：' + err.message, { ms: 5000 }); return; }
    if (!onBody) release();   // 读完马上恢复点穿，不等她回答（回答可能要十几秒）
    if (!r.atts.length && !r.text) return;
    try { await window.pet.dropOnPet(r.text ? `看看这个：${r.text}` : '看看这个', r.atts); } catch (err) { say('没看成：' + err.message, { ms: 6000 }); }
  });

  window.pet.on('cmd', async c => {
    lastInteract = Date.now();
    if (c === 'talk') { const r = await window.pet.idleTalk({ sysIdle: 0, minutesSinceTalk: 999 }); say(r ? r.say : pick(L().click), r || {}); }
    if (c === 'toggle-sleep') state === 'sleep' ? wake() : sleep();
  });

  // 眨眼不再单独换图（立绘没有闭眼帧）；问候
  const h0 = new Date().getHours();
  const period = h0 < 5 ? 'night' : h0 < 11 ? 'morning' : h0 < 14 ? 'noon' : h0 < 22 ? 'evening' : 'night';
  setTimeout(() => say(pick(L().greet[period]), { ms: 5000 }), 800);
  // 还没接模型：提醒一下，点气泡直接去设置
  if (isMain && !(settings.models.chat && settings.models.chat.adapter)) setTimeout(() => say('我还没接上 AI 模型，只会说几句固定的话', { ms: 15000, action: 'conn' }), 7000);

  // 待机时偶尔换个小表情（不花额度）
  function idleFidget() {
    const pool = (C.states.idleVariants || [C.states.happy, C.states.think]).filter(m => C.moods[m]);
    if (!pool.length || state !== 'idle' || moving || moodOverride || !bubble.classList.contains('hidden')) return;
    const m = pick(pool); moodOverride = m; render();
    setTimeout(() => { if (moodOverride === m && state === 'idle') { moodOverride = null; render(); } }, rand(4000, 6500));
  }

  // 每 20 秒检查：整点报时、久坐提醒、主动搭话、自动睡觉
  const p = () => settings.proactive;
  let nextIdleTalk = Date.now() + rand(p().minMinutes, p().maxMinutes) * 60e3;
  let lastHour = new Date().getHours(), sitSince = Date.now(), askingIdle = false;
  setInterval(async () => {
    const now = new Date(), sysIdle = await window.pet.idleTime();
    if (sysIdle > 300) sitSince = Date.now();
    if (now.getHours() !== lastHour) {
      lastHour = now.getHours();
      if (isMain && settings.hourlyChime && lastHour >= 8) say(L().hourly.replace('{h}', lastHour), { ms: 5000 });
    }
    if (isMain && settings.sitReminder && !hushed && Date.now() - sitSince > 45 * 60e3) { sitSince = Date.now(); say(pick(L().sit), { ms: 8000 }); }
    if (p().enabled && !hushed && !askingIdle && state === 'idle' && Date.now() > nextIdleTalk && sysIdle < 120) {
      askingIdle = true; nextIdleTalk = Date.now() + rand(p().minMinutes, p().maxMinutes) * 60e3;
      try { const r = await window.pet.idleTalk({ sysIdle, minutesSinceTalk: (Date.now() - lastTalk) / 60e3 }); if (r && state === 'idle') say(r.say, r); } finally { askingIdle = false; }
    }
    if (Math.random() < 0.2) idleFidget();
    const sleepAfter = (now.getHours() >= 1 && now.getHours() < 7 ? 5 : 20) * 60e3;
    if (state === 'idle' && Date.now() - lastInteract > sleepAfter && sysIdle > 120) sleep();
    if (state === 'sleep' && sysIdle < 5 && Date.now() - lastInteract > 60e3 && now.getHours() >= 7 && Math.random() < 0.05) wake();
  }, 20e3);

  render();
})();
