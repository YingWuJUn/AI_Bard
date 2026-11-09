// AI大家族插件的设置页（在主程序设置窗口里显示）
window.registerSettingsPage('multi-pet:pets', async ({ h, btn, field, info, call, redraw }) => {
  const S = await call('state');
  const packSel = (value, onchange, label) => h('select', { 'aria-label': label, onchange }, S.characters.map(c => h('option', { value: c.id, selected: c.id === value }, `${c.name}（${c.id}）`)));
  const main = S.pets.find(p => p.isMain);

  // 删除时问要不要连记忆一起删
  const askRemove = p => {
    const dlg = h('dialog', { class: 'modal' }), mem = h('input', { type: 'checkbox' });
    dlg.append(h('h2', { style: 'margin-top:0' }, `删除「${p.name}」？`),
      h('p', { class: 'help' }, '她会从桌面上消失。默认保留她的记忆文件（在数据文件夹的 memory/profiles 里），以后想找回可以手动恢复。'),
      h('label', { class: 'check' }, mem, '连她的记忆一起删除（不能恢复）'),
      h('div', { class: 'controls', style: 'margin-top:14px;justify-content:flex-end' }, btn('secondary', '取消', () => dlg.close()),
        btn('primary danger', '删除', async () => { await call('remove', { id: p.id, deleteMemory: mem.checked }); dlg.close(); redraw(); }, 'trash')));
    document.body.append(dlg); dlg.addEventListener('close', () => dlg.remove()); dlg.showModal();
  };

  const rows = S.profiles.map(p => h('div', { class: 'item' }, h('div', { class: 'controls' },
    h('input', { value: p.name, 'aria-label': '名字', style: 'width:140px', onchange: async e => { if (e.target.value.trim()) await call('rename', { id: p.id, name: e.target.value.trim() }); redraw(); } }),
    packSel(p.character, async e => { await call('setCharacter', { id: p.id, character: e.target.value }); redraw(); }, `${p.name}的角色包`),
    btn('secondary', '模型和记忆…', () => call('openSettings', { id: p.id }), 'gear', { 'data-tip': '打开她自己的设置：单独选模型、看她的记忆和成长' }),
    btn('quiet', '她的图片', () => call('openSettings', { id: p.id, page: 'look' }), 'brush', { 'data-tip': '看她所有的表情，换图、重画、改每个状态用哪张' }),
    btn('quiet danger', '', () => askRemove(p), 'trash', { 'aria-label': `删除${p.name}`, 'data-tip': '删除这个角色' }))));

  const name = h('input', { placeholder: '给她起个名字', 'aria-label': '新角色的名字', style: 'width:140px' });
  const pack = packSel(main ? main.character : (S.characters[0] || {}).id, null, '新角色的角色包');
  const add = h('div', { class: 'item' }, h('div', { class: 'controls' }, name, pack,
    btn('primary', '添加到桌面', async () => { if (!name.value.trim()) return name.focus(); await call('create', { name: name.value.trim(), character: pack.value }); redraw(); }, 'plus')));

  const cfg = S.cfg, set = async patch => { await call('setConfig', patch); redraw(); };
  const n = (key, attrs) => h('input', { type: 'number', class: 'num', value: cfg[key], ...attrs, onchange: e => set({ [key]: Number(e.target.value) }) });
  const out = h('span', { class: 'help', style: 'margin:0', 'aria-live': 'polite' }, S.talking ? '正在聊…' : '');
  const last = S.last ? h('div', { class: 'archive', style: 'margin-top:10px' },
    h('div', { class: 'help', style: 'margin:0 0 6px' }, `上次：${new Date(S.last.t).toLocaleString('zh-CN', { hour12: false })}，${S.last.between.join(' 和 ')}`),
    S.last.lines.map(l => h('div', { class: 'msg' }, h('span', {}, `${l.who}：${l.text}`)))) : null;
  const talk = h('div', { class: 'list' }, h('div', { class: 'item' },
    field('多久聊一次', [n('talkEvery', { min: 0, 'aria-label': '多久聊一次（分钟）' }), h('span', { class: 'muted' }, '分钟左右（0 = 不主动聊）')], null, '时间会随机前后浮动三成。每句话调用一次说话那个角色的待机模型。'),
    field('每次说几句', [n('turns', { min: 2, max: 20, 'aria-label': '每次说几句' }), h('span', { class: 'muted' }, '句，两个人轮流说')]),
    h('label', { class: 'check', style: 'margin-top:8px' }, h('input', { type: 'checkbox', checked: cfg.pauseWhenAway, onchange: e => set({ pauseWhenAway: e.target.checked }) }), '我离开电脑 10 分钟以上时不聊', info('没人看的时候就不聊，省点额度。')),
    h('div', { class: 'controls', style: 'margin-top:10px' }, btn('secondary', '现在聊一次', async e => { const b = e.currentTarget; b.disabled = true; out.textContent = '正在聊…'; const r = await call('talkNow'); out.textContent = r.text; b.disabled = false; setTimeout(redraw, 1500); }, 'play'), out),
    last));

  return [h('h1', {}, 'AI大家族'), h('p', { class: 'lead' }, '在桌面上多放几个角色。每个角色有自己的记忆，所以就算用同一个角色包，也是不同的人。右键某个角色 → 设置，可以给她单独选模型。'),
    h('h2', {}, '桌面上的角色'),
    h('div', { class: 'list' }, main ? h('div', { class: 'item' }, h('div', { class: 'controls' }, h('b', {}, main.name), h('span', { class: 'muted' }, '主角色，设置就是这个窗口'))) : null,
      rows.length ? rows : h('div', { class: 'empty' }, '还没有别的角色。在下面起个名字、选个角色包就能添加。'), add),
    h('h2', {}, '聊天室', info('家庭组模式：几个角色围绕一个话题在聊天室窗口里讨论，你可以抛话题、插话；主持者聊够了会收尾。聊的内容记进参加者各自的日记，完整记录可以在窗口里翻。')),
    h('div', { class: 'list' }, h('div', { class: 'item' }, h('div', { class: 'help', style: 'margin:0 0 8px' }, '右键她 →「打开聊天室」也能打开。默认每分钟最多 4 句、每个话题最多 30 句，用各自的待机模型。'),
      btn('primary', '打开聊天室', () => call('room.open'), 'users'))),
    h('h2', {}, '角色之间聊天', info('两个角色在桌面上轮流冒气泡聊几句。聊的内容会记进双方各自的日记，审视时一起整理，但不会混进和你的聊天里。聊天室有话题在聊时，这个先停。')), talk];
});
