// 直播间（room.html）里放音乐：插件那边定放哪首（events 里 type 'music'），这里只管放、淡入淡出、她说话时压低，放完告诉插件。
// 她在不在说话：看 #pet 有没有 talk（page.js 念一句时加上、念完拿掉），不用改 page.js。
// 曲名牌 #np：「♪ 曲名 — 作者」，换歌时淡入。
// 地址参数 ?music=0：这个画面不放音乐（同一台电脑开了两个直播间画面时，只让 OBS 里那个出声）
(() => {
  const $ = id => document.getElementById(id);
  const q = new URLSearchParams(location.search);
  const mute = q.get('music') === '0';
  let mix = { volume: 0.35, duck: 0.25, fade: 2 };
  let cur = null;          // { n, el, env(0~1 淡入淡出), want(1 淡入 / 0 淡出), track }
  const fading = [];       // 换歌时淡出去的旧曲子
  let talk = false, duckLv = 1, quietUntil = 0;

  const post = (play, error) => fetch('music-ended', { method: 'POST', body: JSON.stringify({ play, error: error || '' }) }).catch(() => {});

  function plate(t) {
    const np = $('np'); if (!np) return;
    if (!t) { np.classList.remove('on'); return; }
    $('npTitle').textContent = t.title || '';
    $('npBy').textContent = t.artist ? ' — ' + t.artist : '';
    np.classList.remove('on'); void np.offsetWidth; np.classList.add('on');
  }
  function drop(c) { if (!c) return; c.want = 0; c.el.onended = c.el.onerror = null; fading.push(c); }
  function start(d) {
    drop(cur); cur = null;
    if (mute) { plate(d.track); return; }
    const el = new Audio(d.src); el.preload = 'auto'; el.volume = 0;
    const c = { n: d.play, el, env: 0, want: d.op === 'pause' ? 0 : 1, track: d.track };
    const off = Number(d.offset) || 0;
    el.onloadedmetadata = () => { if (off > 0.5) try { el.currentTime = Math.min(off, Math.max(0, (el.duration || off) - 0.2)); } catch {} };
    el.onended = () => { if (cur === c) post(c.n); };
    el.onerror = () => { if (cur === c) post(c.n, (el.error && el.error.message) || `放不出来（${el.error ? el.error.code : '?'}）`); };
    cur = c; plate(d.track);
    if (c.want) play(c);
  }
  function play(c) {
    c.el.play().catch(e => {
      if (e && e.name === 'NotAllowedError') { const b = $('unmute'); if (b) b.hidden = false; }   // 浏览器里预览要先点一下；OBS 里不会
      else if (cur === c) post(c.n, e && e.message);
    });
  }
  const un = $('unmute');
  if (un) un.addEventListener('click', () => { if (cur && cur.want) play(cur); });

  function onMusic(d) {
    if (d.mix) mix = { ...mix, ...d.mix };
    if (d.op === 'stop') { drop(cur); cur = null; plate(null); return; }
    if (!cur || cur.n !== d.play) return start(d);
    if (d.op === 'pause') cur.want = 0;
    else if (d.op === 'play' && !cur.want) { cur.want = 1; play(cur); }
  }

  // 她在说话：#pet 上有 talk
  const pet = $('pet');
  if (pet) new MutationObserver(() => { const t = pet.classList.contains('talk'); if (talk && !t) quietUntil = Date.now() + 600; talk = t; }).observe(pet, { attributes: true, attributeFilter: ['class'] });

  // 音量：每 50 毫秒挪一点。说话时 0.3 秒压下去；说完停半秒再用 1.2 秒慢慢回来；换歌按 fade 秒淡入淡出
  let lastT = performance.now();
  setInterval(() => {
    const t = performance.now(), dt = Math.min(0.5, (t - lastT) / 1000); lastT = t;
    const goal = talk || Date.now() < quietUntil ? mix.duck : 1;
    duckLv = goal < duckLv ? Math.max(goal, duckLv - dt / 0.3) : Math.min(goal, duckLv + dt / 1.2);
    const step = dt / Math.max(0.05, mix.fade);
    const apply = c => {
      c.env = c.want ? Math.min(1, c.env + step) : Math.max(0, c.env - step);
      try { c.el.volume = Math.max(0, Math.min(1, c.env * mix.volume * duckLv)); } catch {}
    };
    if (cur) { apply(cur); if (!cur.want && cur.env <= 0 && !cur.el.paused) cur.el.pause(); }
    for (let i = fading.length - 1; i >= 0; i--) { const c = fading[i]; apply(c); if (c.env <= 0) { c.el.pause(); c.el.removeAttribute('src'); try { c.el.load(); } catch {} fading.splice(i, 1); } }
  }, 50);

  // page.js 把每条事件交给 window.onRoom：接在 room.js 后面
  const prev = window.onRoom;
  window.onRoom = d => { if (d && d.type === 'music') { try { onMusic(d); } catch (e) { console.error(e); } return; } if (prev) prev(d); };
})();
