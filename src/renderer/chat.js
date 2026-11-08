(async () => {
  const $ = id => document.getElementById(id);
  const log = $('log'), t = $('t'), b = $('send');
  b.innerHTML = ICON('send'); $('gear').innerHTML = ICON('gear'); $('gear').onclick = () => window.pet.openSettings();
  const add = (cls, text) => { const d = document.createElement('div'); d.className = 'msg ' + cls; d.textContent = text; log.appendChild(d); log.scrollTop = log.scrollHeight; return d; };
  const note = text => { const d = document.createElement('div'); d.className = 'note'; d.textContent = text; log.appendChild(d); log.scrollTop = log.scrollHeight; return d; };
  const { name, avatar, history } = await window.pet.chat.history();
  document.title = `和${name}聊天`; $('name').firstChild.textContent = name;
  if (avatar) $('avatar').style.backgroundImage = `url("${avatar}")`;
  for (const m of history) add(m.role === 'user' ? 'me' : 'them', m.content);
  if (!history.length) note(`双击桌面上的${name}也能打开这里。接上 AI 模型后，还可以直接让她改设置，比如"把你调小一点"。`);

  function showReply(r) {
    for (const s of r.say) add('them', s);
    if (r.note) note(r.note);
    if (r.unset) {  // 还没接模型：给个按钮直接去添加
      const box = document.createElement('div'); box.className = 'confirm';
      const go = Object.assign(document.createElement('button'), { className: 'primary', type: 'button', textContent: '去添加 AI 连接' });
      go.onclick = () => window.pet.openSettings('conn'); box.append(go); log.appendChild(box); log.scrollTop = log.scrollHeight;
    } else if (r.error) note('出错了：' + r.error);
    if (r.confirm) {
      const box = document.createElement('div'); box.className = 'confirm';
      const p = document.createElement('div'); p.textContent = `要把 ${r.confirm}，这会影响费用。`;
      const acts = document.createElement('div'); acts.className = 'acts';
      const ok = Object.assign(document.createElement('button'), { className: 'primary', type: 'button', textContent: '确认修改' });
      const no = Object.assign(document.createElement('button'), { className: 'secondary', type: 'button', textContent: '不改了' });
      const done = async v => { ok.disabled = no.disabled = true; showReply(await window.pet.chat.confirm(v)); };
      ok.onclick = () => done(true); no.onclick = () => done(false);
      acts.append(ok, no); box.append(p, acts); log.appendChild(box); log.scrollTop = log.scrollHeight;
    }
  }
  const grow = () => { t.style.height = '40px'; t.style.height = Math.min(120, t.scrollHeight + 2) + 'px'; };
  async function send() {
    const text = t.value.trim(); if (!text || b.disabled) return;
    t.value = ''; grow(); add('me', text); b.disabled = true; $('state').textContent = '正在想…';
    const typing = document.createElement('div'); typing.className = 'typing'; typing.innerHTML = '<i></i><i></i><i></i>'; log.appendChild(typing); log.scrollTop = log.scrollHeight;
    try { showReply(await window.pet.chat.send(text)); }
    catch (e) { note('出错了：' + e.message); }
    finally { typing.remove(); b.disabled = false; $('state').textContent = ''; t.focus(); }
  }
  $('f').onsubmit = e => { e.preventDefault(); send(); };
  t.addEventListener('input', grow);
  t.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); send(); } });
  t.focus();
})();
