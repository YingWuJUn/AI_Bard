// 新手向导：数据放哪 → 选角色 → 接 AI（先自动找本机已有的） → 试聊一句。随时可以「先不设了」，以后从设置 →「模型」里的「连接」重新打开。
(async () => {
  const W = window.pet.welcome, S = window.pet.settings;
  const $ = id => document.getElementById(id);
  const h = (tag, attrs = {}, ...kids) => {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) { if (k.startsWith('on')) el.addEventListener(k.slice(2), v); else if (v === true) el.setAttribute(k, ''); else if (v != null && v !== false) el.setAttribute(k, v); }
    for (const c of kids.flat()) if (c != null && c !== false) el.append(c.nodeType ? c : String(c));
    return el;
  };
  const info = text => h('span', { class: 'i', tabindex: '0', role: 'note', 'data-tip': text, 'aria-label': '说明：' + text }, '!');
  let step = 0, st = await W.state(), found = null, detecting = false, chatted = false, loc = await window.pet.dataDir.state(), plan = null, locErr = '';
  const charName = () => (st.characters.find(c => c.id === st.current) || st.characters[0] || {}).name || '她';
  const LEADS = [
    () => '先定一下她的数据放在哪：聊天记录、记忆、设置、角色包和程序缓存都在这一个文件夹里，会慢慢变大。C 盘紧张的话可以放到别的盘。以后在设置里也能改。',
    () => '先选一个角色。以后在设置 →「角色与成长」里随时能换；想要自己的角色，接好 AI 后在那里点「做新角色」。',
    () => `${charName()}要接上一个 AI 才能聊天。我先看看你电脑上已经有什么，点一下就能用；这一步不花钱。`,
    () => `跟${charName()}打个招呼试试。这一句会调用你刚接的 AI。`,
  ];

  async function draw() {
    $('title').textContent = step === 0 ? '你好，欢迎来到小克的奇幻之旅' : step === 1 ? '选一个角色' : step === 2 ? '接上 AI' : '试聊一句';
    $('lead').textContent = LEADS[step]();
    [...$('steps').children].forEach((li, i) => { li.className = i === step ? 'on' : i < step ? 'done' : ''; if (i === step) li.setAttribute('aria-current', 'step'); else li.removeAttribute('aria-current'); });
    $('back').hidden = step === 0;
    $('next').textContent = step === 3 ? '完成' : step === 0 && plan ? '用这个位置，重新启动' : '下一步';
    $('next').disabled = step === 2 && !st.chatReady;
    $('main').replaceChildren(...(await [dataPlace, pickChar, connect, tryChat][step]()));
  }

  // 第 0 步：数据放哪。选了新位置就要重启（下次启动时搬过去），重启后向导接着出来
  function dataPlace() {
    const out = [h('div', { class: 'row' }, h('div', { class: 't' }, h('b', {}, '现在放在'), h('small', { id: 'dataDir', style: 'overflow-wrap:anywhere' }, loc.dir)))];
    if (loc.env) { out.push(h('p', { class: 'help' }, '启动时用 XIAOKE_PET_DATA 指定了数据文件夹，这里不能改。')); return out; }   // ui-note: warn
    if (plan) out.push(h('div', { class: 'row', style: 'border-color:var(--accent)' }, h('div', { class: 't' }, h('b', {}, plan.mode === 'use' ? '改用这里已有的数据' : '搬到这里'), h('small', { id: 'dataPlan', style: 'overflow-wrap:anywhere' }, plan.dir), h('small', {}, plan.note))));
    if (locErr) out.push(h('p', { class: 'help err' }, locErr));
    out.push(h('div', { style: 'margin-top:14px;display:flex;gap:8px;align-items:center;flex-wrap:wrap' },
      h('button', { class: 'secondary', type: 'button', id: 'pickDir', onclick: async () => { locErr = ''; try { plan = await window.pet.dataDir.pick() || plan; } catch (e) { locErr = String(e.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''); } draw(); } }, plan ? '换一个文件夹…' : '放到别的文件夹…'),
      plan ? h('button', { class: 'quiet', type: 'button', onclick: () => { plan = null; locErr = ''; draw(); } }, '算了，就放现在这里') : null,
      loc.custom ? h('button', { class: 'quiet', type: 'button', onclick: async () => { locErr = ''; try { plan = await window.pet.dataDir.pick('default'); } catch (e) { locErr = String(e.message || e); } draw(); } }, '改回默认位置') : null));
    out.push(h('p', { class: 'help' }, plan ? '点「用这个位置，重新启动」后程序会重开一次，向导接着出来。' : '不用改的话直接点「下一步」。'));
    return out;
  }

  function pickChar() {
    return [h('div', { class: 'cards' }, st.characters.map(c => h('button', { class: 'card', type: 'button', 'aria-pressed': String(c.id === st.current), onclick: async () => { st.current = await W.pick(c.id); draw(); } },
      c.avatar ? h('img', { src: c.avatar, alt: '' }) : null, h('b', {}, c.name), c.desc ? h('small', {}, c.desc) : null)))];
  }

  async function connect() {
    if (!found && !detecting) { detecting = true; W.detect().then(f => { found = f; detecting = false; draw(); }); }
    const out = [];
    if (st.chatReady) out.push(h('p', { class: 'help', style: 'margin:0 0 10px;color:var(--ok)' }, '已经接好了，可以下一步。也可以再加别的。'));   // ui-note: status
    if (!found) out.push(h('div', { class: 'empty' }, '正在找…'));
    else if (!found.length) out.push(h('div', { class: 'empty' }, '没找到装好的 AI 工具或设好的 key。', h('br'), '点下面「手动添加」，每种连接都有一步步的说明。'));
    else out.push(h('div', { class: 'list' }, found.map(f => h('div', { class: 'row' },
      h('div', { class: 't' }, h('b', {}, f.name), ' ', h('span', { class: 'badge' }, f.why), h('small', {}, f.description)),
      f.added ? h('span', { class: 'help', style: 'margin:0' }, '已添加') : h('button', { class: 'primary', type: 'button', onclick: async e => {
        e.currentTarget.disabled = true; await S.addProvider(f.type); st = await W.state(); found = found.map(x => x.type === f.type ? { ...x, added: true } : x); draw();
      } }, '用这个')))));
    out.push(h('div', { style: 'margin-top:14px;display:flex;gap:8px;align-items:center' },
      h('button', { class: 'secondary', type: 'button', onclick: () => window.pet.openSettings('conn') }, '手动添加…'),
      h('button', { class: 'quiet', type: 'button', onclick: async () => { found = null; st = await W.state(); draw(); } }, '重新找一遍'),
      info('只看你电脑上装没装这些工具、有没有设对应的环境变量，不会读 key 的内容。\n命令行工具用你自己的账号登录（比如 ChatGPT 订阅），API 按用量收费。')));
    return out;
  }

  function tryChat() {
    const log = h('div', { id: 'log' }), input = h('input', { value: '你好呀', 'aria-label': '想说的话' }), msg = h('p', { class: 'help', 'aria-live': 'polite' });
    const send = async () => {
      const text = input.value.trim(); if (!text) return;
      log.append(h('div', { class: 'msg me' }, text)); input.value = ''; btn.disabled = true; msg.textContent = '她在想…'; msg.className = 'help';
      try {
        const r = await window.pet.chat.send(text);
        log.append(h('div', { class: 'msg them' }, (r.say || []).join('\n') || '……'));
        msg.textContent = r.error ? r.error : '能聊了。以后双击桌面上的她就能打开聊天窗。'; if (r.error) msg.className = 'help err'; else chatted = true;
      } catch (e) { msg.textContent = '没回上来：' + e.message; msg.className = 'help err'; }
      btn.disabled = false;
    };
    const btn = h('button', { class: 'primary', type: 'button', onclick: send }, '发送');
    input.addEventListener('keydown', e => { if (e.key === 'Enter') send(); });
    return [log, h('div', { class: 'say' }, input, btn), msg, h('p', { class: 'help' }, '桌面上的她：单击会说句话，双击聊天，右键是菜单，拖动换位置。')];   // ui-note: empty
  }

  $('next').onclick = async () => {
    if (step === 0 && plan) { $('next').disabled = true; try { await window.pet.dataDir.apply(plan); $('main').replaceChildren(h('div', { class: 'empty' }, '正在重新启动…')); } catch (e) { locErr = String(e.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''); plan = null; draw(); } return; }
    if (step < 3) { step++; draw(); } else W.done();
  };
  $('back').onclick = () => { step = Math.max(0, step - 1); draw(); };
  $('skip').onclick = () => { if (step === 3 || confirm('先不设了？以后在设置 →「模型」的「连接」里能重新打开这个向导。')) W.done(); };
  // 去设置里手动加完连接再回来：刷新一下
  window.addEventListener('focus', async () => { if (step !== 2) return; st = await W.state(); draw(); });
  draw();
})();
