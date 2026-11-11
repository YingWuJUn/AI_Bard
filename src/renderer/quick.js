(async () => {
  const $ = id => document.getElementById(id);
  const t = $('t'), out = $('out'), tray = $('atts'), b = $('send');
  b.innerHTML = ICON('send');
  const fit = () => requestAnimationFrame(() => window.pet.quick.resize(document.body.scrollHeight + 2));
  const r0 = await window.pet.chat.history();
  t.placeholder = `问${r0.name}点什么，Enter 发送，Esc 收起`;
  if (r0.avatar) $('avatar').style.backgroundImage = `url("${r0.avatar}")`;
  let atts = [], busy = false;
  function drawAtts() {
    tray.replaceChildren(...atts.map((a, i) => { const c = document.createElement('span'); c.className = 'chip'; c.textContent = Attach.label(a); const x = Object.assign(document.createElement('button'), { type: 'button', className: 'quiet', textContent: '×' }); x.setAttribute('aria-label', `去掉 ${a.name}`); x.onclick = () => { atts.splice(i, 1); drawAtts(); }; c.append(x); return c; }));
    tray.hidden = !atts.length; fit();
  }
  const note = text => { const d = document.createElement('div'); d.className = 'note'; d.textContent = text; out.append(d); fit(); };
  async function send() {
    const text = t.value.trim(); if ((!text && !atts.length) || busy) return;
    busy = true; window.pet.quick.busy(true); b.disabled = true;
    const sending = atts; atts = []; drawAtts();
    out.replaceChildren(); note('正在想…');
    try {
      const r = await window.pet.chat.send(text || '看看这个', sending);
      out.replaceChildren();
      if ((r.say || []).length) { const d = document.createElement('div'); d.textContent = r.say.join('\n'); out.append(d); }
      if (r.note) note(r.note);
      if (r.confirm) note('这个改动会影响费用，到聊天窗口里确认');
      if (r.error) note('出错了：' + r.error);
      t.value = '';
    } catch (e) { out.replaceChildren(); note('出错了：' + e.message); }
    finally { busy = false; window.pet.quick.busy(false); b.disabled = false; t.focus(); fit(); }
  }
  $('f').onsubmit = e => { e.preventDefault(); send(); };
  document.addEventListener('keydown', e => { if (e.key === 'Escape') window.pet.quick.close(); });
  document.addEventListener('dragover', e => { e.preventDefault(); document.body.classList.add('dropping'); });
  document.addEventListener('dragleave', e => { if (!e.relatedTarget) document.body.classList.remove('dropping'); });
  document.addEventListener('drop', async e => {
    e.preventDefault(); document.body.classList.remove('dropping');
    try { const r = await Attach.fromDataTransfer(e.dataTransfer); if (r.atts.length) { atts = [...atts, ...r.atts].slice(0, 6); drawAtts(); } else if (r.text) t.value = (t.value ? t.value + ' ' : '') + r.text; } catch (err) { note('没读进来：' + err.message); }
    t.focus();
  });
  t.addEventListener('paste', async e => { try { const r = await Attach.fromClipboard(e); if (r) { atts = [...atts, ...r].slice(0, 6); drawAtts(); } } catch (err) { note('没读进来：' + err.message); } });
  window.pet.on('quick:focus', () => t.focus());
  t.focus(); fit();
})();
