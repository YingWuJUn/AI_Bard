// 直播画面网页（在 OBS 浏览器源里跑）：收 events，换立绘、出字幕、放语音，念完告诉插件。
// 地址参数：?side=left 立绘放左边；?h=60 立绘高度占画面的百分比；?preview=1 棋盘格背景（在浏览器里看效果）；?ai=1 角落标「AI 主播」
(() => {
  const $ = id => document.getElementById(id);
  const q = new URLSearchParams(location.search);
  if (q.get('side') === 'left') document.body.classList.add('left');
  if (q.get('preview')) document.body.classList.add('preview');
  if (q.get('ai') !== '0') $('ai').hidden = false;
  const h = Math.min(95, Math.max(20, Number(q.get('h')) || 72));
  document.documentElement.style.setProperty('--h', h + 'vh');
  const pet = $('pet');
  pet.onload = () => document.documentElement.style.setProperty('--w', (h * pet.naturalWidth / Math.max(1, pet.naturalHeight)).toFixed(1) + 'vh');
  let idleMood = '', name = '', cur = 0, hideT = null, typeT = null, audio = null;
  const sprite = m => { const src = 'sprite?m=' + encodeURIComponent(m || idleMood || ''); if (pet.getAttribute('src') !== src) pet.src = src; };
  const ended = (seq, error) => fetch('ended', { method: 'POST', body: JSON.stringify({ seq, error }) }).catch(() => {});
  const stopAudio = () => { if (audio) { audio.onended = audio.onerror = null; audio.pause(); audio = null; } try { speechSynthesis.cancel(); } catch {} };
  function finish(seq) {
    if (seq !== cur) return;
    pet.classList.remove('talk'); ended(seq);
    clearTimeout(hideT); hideT = setTimeout(() => { if (seq === cur) { $('box').classList.remove('on'); sprite(''); } }, 4500);
  }
  function type(text, ms) {
    clearInterval(typeT); const el = $('text'); el.textContent = '';
    const chars = [...text]; let i = 0; const step = Math.max(25, Math.min(120, ms / Math.max(1, chars.length)));
    typeT = setInterval(() => { el.textContent += chars[i++] || ''; if (i >= chars.length) clearInterval(typeT); }, step);
  }
  function line(d) {
    stopAudio(); clearTimeout(hideT);
    cur = d.seq; sprite(d.mood);
    $('name').textContent = name;
    const r = d.reply;
    $('reply').className = r && r.kind === 'sc' ? 'sc' : '';
    $('reply').innerHTML = '';
    if (r && (r.name || r.text)) { const b = document.createElement('b'); b.textContent = r.kind === 'sc' ? `SC ¥${r.yuan || ''} ${r.name}` : r.name; $('reply').append(b, document.createTextNode(r.text || '')); }
    $('box').classList.add('on'); pet.classList.add('talk');
    const est = 1500 + [...d.text].length * 230;
    const seq = d.seq;
    if (d.audio) {
      audio = new Audio(d.audio);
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
  $('unmute').onclick = () => { $('unmute').hidden = true; new Audio().play().catch(() => {}); };
  const es = new EventSource('events');
  es.onmessage = e => {
    let d; try { d = JSON.parse(e.data); } catch { return; }
    if (d.type === 'hello') { idleMood = d.idle || ''; name = d.name || ''; if (!cur || !$('box').classList.contains('on')) sprite(''); }
    else if (d.type === 'line') { if (d.seq !== cur && Date.now() - (d.at || 0) < 60000) line(d); }
    else if (d.type === 'mood') sprite(d.mood);
    else if (d.type === 'clear') { stopAudio(); clearInterval(typeT); cur = 0; pet.classList.remove('talk'); $('box').classList.remove('on'); sprite(''); }
  };
  sprite('');
})();
