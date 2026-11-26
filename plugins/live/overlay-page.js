// 直播画面网页（在 OBS 浏览器源里跑）：收 events，换立绘、出字幕、放语音，念完告诉插件。
// 设置里填了 Live2D 模型时用 Live2D 代替立绘：嘴跟着语音的音量动，表情跟着她这句话的情绪换，不跟鼠标。
// 直播间（room 页，body data-room="1"）也用这份：画布固定 1920×1080，模型放进 #l2dBox 那一块，别的事件交给 window.onRoom。
// 地址参数：?side=left 立绘放左边；?h=60 立绘高度占画面的百分比；?preview=1 棋盘格背景（在浏览器里看效果）；?ai=1 角落标「AI 主播」
(() => {
  const $ = id => document.getElementById(id);
  const q = new URLSearchParams(location.search);
  const ROOM = document.body.dataset.room === '1';
  if (q.get('side') === 'left') document.body.classList.add('left');
  if (q.get('preview')) document.body.classList.add('preview');
  if ($('ai') && q.get('ai') !== '0') $('ai').hidden = false;   // 直播间页面没有这个角标
  const h = Math.min(ROOM ? 130 : 95, Math.max(20, Number(q.get('h')) || (ROOM ? 100 : 72)));
  document.documentElement.style.setProperty('--h', h + 'vh');
  const pet = $('pet');
  pet.onload = () => !L && document.documentElement.style.setProperty('--w', (h * pet.naturalWidth / Math.max(1, pet.naturalHeight)).toFixed(1) + 'vh');
  let idleMood = '', name = '', cur = 0, hideT = null, typeT = null, audio = null, vol = null;

  // ---------- Live2D ----------
  let L = null, loading = '', talking = false, mouth = 0, actx = null, analyser = null, buf = null;
  const load = src => new Promise((ok, bad) => { if (document.querySelector(`script[src="${src}"]`)) return ok(); const t = document.createElement('script'); t.src = src; t.onload = ok; t.onerror = () => bad(new Error(src + ' 没加载上')); document.head.append(t); });
  // 立绘真正画出来的那一块（模型画布常常比人大一圈，空白多在一边）：所有看得见的图层的外框，模型自己的坐标
  function artBox(m) {
    try {
      const im = m.internalModel, core = im.coreModel, n = core.getDrawableCount();
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      for (let i = 0; i < n; i++) {
        if (core.getDrawableOpacity && core.getDrawableOpacity(i) < 0.05) continue;
        const b = im.getDrawableBounds(i);
        if (!b || !(b.width > 0) || !(b.height > 0)) continue;
        x0 = Math.min(x0, b.x); y0 = Math.min(y0, b.y); x1 = Math.max(x1, b.x + b.width); y1 = Math.max(y1, b.y + b.height);
      }
      if (!(x1 > x0 && y1 > y0)) return null;
      return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
    } catch { return null; }
  }
  // 按立绘的外框摆：H 是人的高度，cx 是人的中线，bottom 是脚底
  function place(m, H, cx, bottom) {
    const a = L.art || (L.art = artBox(m)) || { x: 0, y: 0, w: m.internalModel.width, h: m.internalModel.height };
    const s = H / Math.max(1, a.h);
    m.anchor.set(0, 0); m.scale.set(s);
    m.x = cx - (a.x + a.w / 2) * s; m.y = bottom - (a.y + a.h) * s;
    return a.w * s;
  }
  function layout() {
    if (!L) return;
    const m = L.model, bust = ROOM && document.body.dataset.pose !== 'stage', box = ROOM && $(bust ? 'l2dBust' : 'l2dBox');
    if (box) {   // 直播间（offset* 是没缩放前的 1920×1080 坐标）
      const k = h / 100 * (L.scale || 1), cx = box.offsetLeft + box.offsetWidth / 2;
      // 半身像：#l2dBust 的上边 = 头顶，框里只露出全身高度的 data-frac 那么多，下面出画
      if (bust) { const H = box.offsetHeight / (Number(box.dataset.frac) || 0.6) * k; place(m, H, cx, box.offsetTop + H); }
      else place(m, box.offsetHeight * k, cx, box.offsetTop + box.offsetHeight);   // 站舞台：#l2dBox 的底边 = 脚底
      return;
    }
    const H = innerHeight * h / 100 * (L.scale || 1), gap = innerWidth * 0.03;
    // 先按高度算出宽，再定中线
    const a = L.art || (L.art = artBox(m)), w = a ? H * a.w / Math.max(1, a.h) : H * m.internalModel.width / Math.max(1, m.internalModel.height);
    place(m, H, document.body.classList.contains('left') ? gap + w / 2 : innerWidth - gap - w / 2, innerHeight);
    document.documentElement.style.setProperty('--w', (w / innerHeight * 100).toFixed(1) + 'vh');
  }
  async function live2d(info) {
    if (!info) { if (L) { L.app.destroy(false, { children: true }); L = null; $('l2d').hidden = true; pet.hidden = false; } return; }
    if ((L && L.url === info.model) || loading === info.model) { if (L) { L.scale = info.scale; L.lip = info.lip; layout(); } return; }
    loading = info.model;
    try {
      for (const f of ['lib/core.js', 'lib/pixi.js', 'lib/unsafe-eval.js', 'lib/cubism4.js']) await load(f);
      const app = L ? L.app : new PIXI.Application(ROOM ? { view: $('l2d'), backgroundAlpha: 0, width: 1920, height: 1080, antialias: true, autoDensity: true, resolution: Math.max(1, Math.min(innerWidth / 1920, innerHeight / 1080)) * (devicePixelRatio || 1) } : { view: $('l2d'), backgroundAlpha: 0, resizeTo: window, antialias: true });
      if (L) app.stage.removeChildren();
      const model = await PIXI.live2d.Live2DModel.from(info.model, { autoInteract: false });   // 不跟鼠标、不点
      model.anchor.set(0.5, 1);
      app.stage.addChild(model);
      // 每帧动作算完以后改嘴：说话时按音量张嘴，不说话合上
      model.internalModel.on('beforeModelUpdate', () => {
        const target = talking ? level() : 0;
        mouth += (target - mouth) * (target > mouth ? 0.6 : 0.3);
        try { model.internalModel.coreModel.setParameterValueById('ParamMouthOpenY', Math.max(0, Math.min(1, mouth))); } catch {}
        window.__l2dMouth = mouth;   // 测试里看嘴张了多少
      });
      L = { app, model, url: info.model, scale: info.scale, lip: info.lip };
      $('l2d').hidden = false; pet.hidden = true; layout();
      setTimeout(() => { if (L && L.model === model) { L.art = null; layout(); window.__l2dArt = L.art; } }, 600);   // 动起来以后再量一次外框
      window.__l2dReady = true;
    } catch (e) { console.error('Live2D 没加载上', e); window.__l2dError = String(e && e.message || e); $('l2d').hidden = true; pet.hidden = false; }
    loading = '';
  }
  addEventListener('resize', layout);
  // 音量：放语音时接一个分析器；没有音频（系统语音 / 只出字幕）时嘴一张一合
  function hook(a) {
    try {
      actx = actx || new AudioContext();
      // 分析器只听（嘴型按原音量算），声音走音量节点出去
      if (!analyser) { analyser = actx.createAnalyser(); analyser.fftSize = 1024; buf = new Float32Array(analyser.fftSize); vol = actx.createGain(); vol.connect(actx.destination); const sink = actx.createGain(); sink.gain.value = 0; analyser.connect(sink); sink.connect(actx.destination); }
      const src = actx.createMediaElementSource(a); src.connect(analyser); src.connect(vol);
      vol.gain.value = a._gain || 1; a.volume = 1;
      if (actx.state === 'suspended') actx.resume().catch(() => {});
    } catch {}
  }
  function level() {
    if (audio && analyser && !audio.paused) {
      analyser.getFloatTimeDomainData(buf);
      let sum = 0; for (let i = 0; i < buf.length; i++) sum += buf[i] * buf[i];
      const rms = Math.sqrt(sum / buf.length);
      return Math.max(0, Math.min(1, (rms - 0.01) * 9 * ((L && L.lip) || 1)));
    }
    return 0.25 + 0.25 * Math.sin(performance.now() / 90);
  }
  const expr = name => { if (!L) return; try { if (name) L.model.expression(name); else L.model.internalModel.motionManager.expressionManager.resetExpression(); } catch {} };

  const sprite = m => { const src = 'sprite?m=' + encodeURIComponent(m || idleMood || ''); if (pet.getAttribute('src') !== src) pet.src = src; };
  const ended = (seq, error) => fetch('ended', { method: 'POST', body: JSON.stringify({ seq, error }) }).catch(() => {});
  const stopAudio = () => { if (audio) { audio.onended = audio.onerror = null; audio.pause(); audio = null; } try { speechSynthesis.cancel(); } catch {} };
  // 说话时的小动作：模型里的 Talk 组（轻轻点头、晃一下身子，幅度已调小），说得久就每 4 秒再来一段；说完回到待机
  let gestT = null;
  function gesture() {
    clearInterval(gestT); if (!L) return;
    const go = () => { if (talking && L) try { L.model.motion('Talk', undefined, 2); } catch {} };
    go(); gestT = setInterval(() => (talking ? go() : clearInterval(gestT)), 4200);
  }
  function finish(seq) {
    if (seq !== cur) return;
    pet.classList.remove('talk'); talking = false; ended(seq);
    clearTimeout(hideT); hideT = setTimeout(() => { if (seq === cur) { $('box').classList.remove('on'); sprite(''); expr(''); } }, 4500);
  }
  function type(text, ms) {
    clearInterval(typeT); const el = $('text'); el.textContent = '';
    const chars = [...text]; let i = 0; const step = Math.max(25, Math.min(120, ms / Math.max(1, chars.length)));
    typeT = setInterval(() => { el.textContent += chars[i++] || ''; if (i >= chars.length) clearInterval(typeT); }, step);
  }
  function line(d) {
    stopAudio(); clearTimeout(hideT);
    cur = d.seq; sprite(d.mood); expr(d.expr || '');
    $('name').textContent = name;
    const r = d.reply;
    $('reply').className = r && r.kind === 'sc' ? 'sc' : '';
    $('reply').innerHTML = '';
    if (r && (r.name || r.text)) { const b = document.createElement('b'); b.textContent = r.kind === 'sc' ? `SC ¥${r.yuan || ''} ${r.name}` : r.name; $('reply').append(b, document.createTextNode(r.text || '')); }
    $('box').classList.add('on'); pet.classList.add('talk'); talking = true; gesture();
    const est = 1500 + [...d.text].length * 230;
    const seq = d.seq;
    if (d.audio) {
      audio = new Audio(d.audio);
      audio._gain = Math.min(1, Math.pow(10, (Number(d.gain) || 0) / 20)); audio.volume = audio._gain;   // 分贝 → 倍数（-3dB ≈ 0.71）
      if (L) hook(audio);
      audio.onloadedmetadata = () => type(d.text, (audio.duration || est / 1000) * 1000 * 0.9);
      audio.onended = () => finish(seq);
      audio.onerror = () => { type(d.text, est); setTimeout(() => finish(seq), est); };
      audio.play().catch(() => { $('unmute').hidden = false; type(d.text, est); setTimeout(() => finish(seq), est); });
    } else if (d.speak === 'browser' && window.speechSynthesis) {
      const u = new SpeechSynthesisUtterance(d.text); u.lang = 'zh-CN';
      u.onend = () => finish(seq); u.onerror = () => finish(seq);
      type(d.text, est); speechSynthesis.speak(u);
    } else { type(d.text, est * 0.7); setTimeout(() => finish(seq), est); }
  }
  $('unmute').onclick = () => { $('unmute').hidden = true; new Audio().play().catch(() => {}); if (actx) actx.resume().catch(() => {}); };
  const es = new EventSource('events');
  es.onmessage = e => {
    let d; try { d = JSON.parse(e.data); } catch { return; }
    if (window.onRoom) try { window.onRoom(d); } catch (err) { console.error(err); }
    if (d.type === 'hello') { idleMood = d.idle || ''; name = d.name || ''; if (!cur || !$('box').classList.contains('on')) sprite(''); live2d(d.live2d || null); }
    else if (d.type === 'line') { if (d.seq !== cur && Date.now() - (d.at || 0) < 60000) line(d); }
    else if (d.type === 'mood') sprite(d.mood);
    else if (d.type === 'clear') { stopAudio(); clearInterval(typeT); cur = 0; talking = false; expr(''); pet.classList.remove('talk'); $('box').classList.remove('on'); sprite(''); }
  };
  sprite('');
})();
