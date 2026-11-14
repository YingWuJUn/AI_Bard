(async () => {
  const $ = id => document.getElementById(id);
  const log = $('log'), t = $('t'), b = $('send'), tray = $('atts'), tools = $('tools');
  b.innerHTML = ICON('send'); $('gear').innerHTML = ICON('gear'); $('gear').onclick = () => window.pet.openSettings();
  const add = (cls, text) => { const d = document.createElement('div'); d.className = 'msg ' + cls; d.textContent = text; log.appendChild(d); log.scrollTop = log.scrollHeight; return d; };
  const note = text => { const d = document.createElement('div'); d.className = 'note'; d.textContent = text; log.appendChild(d); log.scrollTop = log.scrollHeight; return d; };
  let name = '她', busy = false;
  async function load() {
    const r = await window.pet.chat.history(); name = r.name;
    document.title = `和${r.name}聊天`; $('name').firstChild.textContent = r.name;
    if (r.avatar) $('avatar').style.backgroundImage = `url("${r.avatar}")`;
    log.replaceChildren();
    for (const m of r.history) add(m.role === 'user' ? 'me' : 'them', m.content);
    if (!r.history.length) note(`双击桌面上的${r.name}也能打开这里。可以把图片、文本文件、链接拖进来或者粘贴进来让她看。接上 AI 模型后，还可以直接让她改设置，比如"把你调小一点"。`);
    tools.hidden = !r.history.length;
  }
  await load();
  window.pet.on('chat:changed', () => { if (!busy) load(); });

  // 附件：拖进来 / 粘贴的图片和文件，发送时一起带上
  let atts = [];
  function drawAtts() {
    tray.replaceChildren(...atts.map((a, i) => {
      const chip = document.createElement('span'); chip.className = 'chip'; chip.textContent = Attach.label(a);
      const x = Object.assign(document.createElement('button'), { type: 'button', className: 'quiet', textContent: '×', title: '去掉' }); x.setAttribute('aria-label', `去掉 ${a.name}`);
      x.onclick = () => { atts.splice(i, 1); drawAtts(); }; chip.append(x); return chip;
    }));
    tray.hidden = !atts.length;
  }
  const take = list => { atts = [...atts, ...list].slice(0, 6); drawAtts(); t.focus(); };
  document.addEventListener('dragover', e => { e.preventDefault(); document.body.classList.add('dropping'); });
  document.addEventListener('dragleave', e => { if (!e.relatedTarget) document.body.classList.remove('dropping'); });
  document.addEventListener('drop', async e => {
    e.preventDefault(); document.body.classList.remove('dropping');
    try { const r = await Attach.fromDataTransfer(e.dataTransfer); if (r.atts.length) take(r.atts); else if (r.text) { t.value = (t.value ? t.value + '\n' : '') + r.text; grow(); t.focus(); } }
    catch (err) { note('没读进来：' + err.message); }
  });
  t.addEventListener('paste', async e => { try { const r = await Attach.fromClipboard(e); if (r) take(r); } catch (err) { note('没读进来：' + err.message); } });

  function showReply(r) {
    for (const s of r.say || []) add('them', s);
    if (r.note) note(r.note);
    if (r.unset) {  // 还没接模型：给个按钮直接去添加
      const box = document.createElement('div'); box.className = 'confirm';
      const go = Object.assign(document.createElement('button'), { className: 'primary', type: 'button', textContent: '去添加 AI 连接' });
      go.onclick = () => window.pet.openSettings('conn'); box.append(go); log.appendChild(box); log.scrollTop = log.scrollHeight;
    } else if (r.error) note('出错了：' + r.error);
    if (r.confirm) {
      const box = document.createElement('div'); box.className = 'confirm';
      const p = document.createElement('div'); p.textContent = `要${/^记住/.test(r.confirm) ? '' : '把 '}${r.confirm}。${r.confirmWhy || '这会影响费用。'}`;
      const acts = document.createElement('div'); acts.className = 'acts';
      const ok = Object.assign(document.createElement('button'), { className: 'primary', type: 'button', textContent: '确认修改' });
      const no = Object.assign(document.createElement('button'), { className: 'secondary', type: 'button', textContent: '不改了' });
      const done = async v => { ok.disabled = no.disabled = true; showReply(await window.pet.chat.confirm(v)); };
      ok.onclick = () => done(true); no.onclick = () => done(false);
      acts.append(ok, no); box.append(p, acts); log.appendChild(box); log.scrollTop = log.scrollHeight;
    }
    tools.hidden = false;
  }
  const grow = () => { t.style.height = '40px'; t.style.height = Math.min(120, t.scrollHeight + 2) + 'px'; };
  async function waitFor(fn) {
    busy = true; b.disabled = true; for (const x of tools.querySelectorAll('button')) x.disabled = true; $('state').textContent = '正在想…';
    const typing = document.createElement('div'); typing.className = 'typing'; typing.innerHTML = '<i></i><i></i><i></i>'; log.appendChild(typing); log.scrollTop = log.scrollHeight;
    try { showReply(await fn()); }
    catch (e) { note('出错了：' + e.message); }
    finally { typing.remove(); busy = false; b.disabled = false; for (const x of tools.querySelectorAll('button')) x.disabled = false; $('state').textContent = ''; t.focus(); }
  }
  async function send() {
    const text = t.value.trim(); if ((!text && !atts.length) || b.disabled) return;
    const sending = atts; atts = []; drawAtts();
    t.value = ''; grow(); add('me', [text, ...sending.map(Attach.label)].filter(Boolean).join('\n'));
    await waitFor(() => window.pet.chat.send(text || '看看这个', sending));
  }
  // 撤回：她最后那句回答和你那句话一起删掉（眼前的对话和日记里都删）；重新生成：换一个回答
  $('undo').onclick = async () => {
    if (busy) return;
    const r = await window.pet.chat.undo();
    if (!r.ok) return note(r.text || '没有可以撤回的');
    await load(); note('撤回了最后一轮（她不会记得）');
  };
  $('regen').onclick = async () => {
    if (busy) return;
    const last = [...log.querySelectorAll('.msg')].at(-1);
    if (!last || !last.classList.contains('them')) return note('最后一句不是她的回答，没法重新生成');
    // 去掉屏幕上她最后那几句（一轮可能有好几个气泡）
    for (let m = [...log.children].at(-1); m && !m.classList.contains('me'); m = [...log.children].at(-1)) m.remove();
    await waitFor(() => window.pet.chat.regen());
  };
  $('f').onsubmit = e => { e.preventDefault(); send(); };
  t.addEventListener('input', grow);
  t.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); send(); } });
  t.focus();
})();
