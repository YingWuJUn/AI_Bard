// AI大家族插件的设置页（在主程序设置窗口里显示）
window.registerSettingsPage('multi-pet:pets', async ({ h, btn, field, info, call, redraw }) => {
  const S = await call('state');
  const packSel = (value, onchange, label) => h('select', { 'aria-label': label, onchange }, S.characters.map(c => h('option', { value: c.id, selected: c.id === value }, `${c.name}（${c.id}）`)));
  const main = S.pets.find(p => p.isMain);

  // 删除时问要不要连记忆一起删
  const askRemove = p => {
    const dlg = h('dialog', { class: 'modal' }), mem = h('input', { type: 'checkbox' });
    dlg.append(h('h2', { style: 'margin-top:0' }, `删除「${p.name}」？`),
      h('p', { class: 'help' }, '她会从桌面上消失。默认保留她的记忆文件（在数据文件夹的 memory/profiles 里），以后想找回可以手动恢复。'),   // ui-note: warn
      h('label', { class: 'check' }, mem, '连她的记忆一起删除（不能恢复）'),
      h('div', { class: 'controls', style: 'margin-top:14px;justify-content:flex-end' }, btn('secondary', '取消', () => dlg.close()),
        btn('primary danger', '删除', async () => { await call('remove', { id: p.id, deleteMemory: mem.checked }); dlg.close(); redraw(); }, 'trash')));
    document.body.append(dlg); dlg.addEventListener('close', () => dlg.remove()); dlg.showModal();
  };

  const rows = S.profiles.map(p => h('div', { class: 'item' }, h('div', { class: 'controls' },
    h('input', { value: p.name, 'aria-label': '名字', style: 'width:140px', onchange: async e => { if (e.target.value.trim()) await call('rename', { id: p.id, name: e.target.value.trim() }); redraw(); } }),
    packSel(p.character, async e => { await call('setCharacter', { id: p.id, character: e.target.value }); redraw(); }, `${p.name}的角色包`),
    btn('secondary', '模型和记忆…', () => call('openSettings', { id: p.id }), 'gear', { 'data-tip': '打开她自己的设置：单独选模型、看她的记忆和成长' }),
    btn('quiet', '表情与台词', () => call('openSettings', { id: p.id, page: 'look' }), 'brush', { 'data-tip': '看她所有的表情，换图、重画、改每个状态用哪张' }),
    btn('quiet danger', '', () => askRemove(p), 'trash', { 'aria-label': `删除${p.name}`, 'data-tip': '删除这个角色' }))));

  const name = h('input', { placeholder: '给她起个名字', 'aria-label': '新角色的名字', style: 'width:140px' });
  const pack = packSel(main ? main.character : (S.characters[0] || {}).id, null, '新角色的角色包');
  const add = h('div', { class: 'item' }, h('div', { class: 'controls' }, name, pack,
    btn('primary', '添加到桌面', async () => { if (!name.value.trim()) return name.focus(); await call('create', { name: name.value.trim(), character: pack.value }); redraw(); }, 'plus')));

  // ---------- 角色包管理 ----------
  const packs = await call('packs.list');
  const msg = h('div', { class: 'help', id: 'packMsg', 'aria-live': 'polite', style: 'margin:8px 0 0' });
  const errText = e => String((e && e.message) || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
  // 看过 zip 之后：确认导入；重名时问替换还是另存一份
  const confirmImport = p => {
    const dlg = h('dialog', { class: 'modal' });
    const go = async mode => { dlg.close(); try { const r = await call('packs.import', { token: p.token, mode }); msg.textContent = `导入好了：「${r.name}」（${r.id}）。在上面添加角色时就能选她。`; } catch (e) { msg.textContent = '没导入成：' + errText(e); } redraw(); };
    dlg.append(h('h2', { style: 'margin-top:0' }, `导入「${p.name}」？`, info('角色包里只有文字和图片，不会运行任何程序。\n别人做的角色包，授权以包里的 LICENSE.md 为准。')),
      h('p', { class: 'help' }, [`${p.id}${p.version ? ' · ' + p.version : ''}${p.author ? ' · 作者 ' + p.author : ''} · ${p.licenseName}`, h('br'), `${p.files} 个文件${p.skipped ? `，另有 ${p.skipped} 个角色包用不到的文件会跳过` : ''}。`]),
      p.conflict ? h('p', { class: 'help', style: 'color:var(--warn)' }, p.conflict.builtin ? `已经有一个同名的内置角色包「${p.conflict.name}」，会另存一份（换个文件夹名），不影响内置的。` : `已经有同名的角色包「${p.conflict.name}」。替换的话，旧的文件会被删掉（「表情与台词」里改过的图不受影响）。`) : null,
      h('div', { class: 'controls', style: 'margin-top:14px;justify-content:flex-end' }, btn('secondary', '取消', () => dlg.close()),
        p.conflict && !p.conflict.builtin ? btn('secondary', '另存一份', () => go('new')) : null,
        btn('primary', p.conflict && !p.conflict.builtin ? '替换旧的' : '导入', () => go(p.conflict && !p.conflict.builtin ? 'replace' : 'new'), 'plus')));
    document.body.append(dlg); dlg.addEventListener('close', () => dlg.remove()); dlg.showModal();
  };
  const fromFile = async f => {
    if (!/\.zip$/i.test(f.name)) { msg.textContent = `「${f.name}」不是 zip。角色包要打成 zip 再拖进来。`; return; }
    if (f.size > 200 * 1024 * 1024) { msg.textContent = '文件太大了（超过 200MB）'; return; }
    msg.textContent = '在读…';
    try { confirmImport(await call('packs.preview', { name: f.name, data: new Uint8Array(await f.arrayBuffer()) })); msg.textContent = ''; } catch (e) { msg.textContent = '这个 zip 用不了：' + errText(e); }
  };
  const drop = h('div', { class: 'item packdrop', id: 'packDrop' }, h('div', { class: 'controls' },
    h('span', { style: 'flex:1;min-width:0' }, '把角色包的 zip 拖到这里导入'),
    btn('secondary', '选文件导入…', async () => { try { const p = await call('packs.pick'); if (p) confirmImport(p); } catch (e) { msg.textContent = '这个 zip 用不了：' + errText(e); } }, 'plus', { id: 'packPick' })), msg);
  drop.addEventListener('dragover', e => { e.preventDefault(); drop.classList.add('over'); });
  drop.addEventListener('dragleave', () => drop.classList.remove('over'));
  drop.addEventListener('drop', e => { e.preventDefault(); drop.classList.remove('over'); const f = e.dataTransfer.files[0]; if (f) fromFile(f); });
  // 微调成新角色：交给角色工坊（草稿里有东西时先问一下）
  const remix = async p => {
    try {
      const st = await window.pet.plugin.call('character-maker', 'state'), d = st && st.draft;
      if (d && d.step !== 'saved' && (d.source.text || d.text) && !confirm('角色工坊里有没做完的草稿，会被清掉。继续？')) return;
      await window.pet.plugin.call('character-maker', 'remixOpen', { id: p.id });
    } catch (e) { msg.textContent = '打不开角色工坊：' + errText(e) + '（看看插件页里「角色工坊」是不是关了）'; }
  };
  const askRemovePack = p => {
    if (!confirm(`删除角色包「${p.name}」（${p.id}）？包里的文件会被删掉，不能恢复。想留着的话先「导出 zip」。`)) return;
    call('packs.remove', { id: p.id }).then(() => { msg.textContent = `删掉了「${p.name}」`; redraw(); }, e => { msg.textContent = '没删成：' + errText(e); });
  };
  const packRows = packs.map(p => h('div', { class: 'item pack', 'data-id': p.id }, h('div', { class: 'controls', style: 'flex-wrap:nowrap;align-items:flex-start' },
    p.avatar ? h('img', { src: p.avatar, alt: '', style: 'width:48px;height:60px;object-fit:contain;flex:none' }) : h('div', { style: 'width:48px;flex:none' }),
    h('div', { style: 'flex:1;min-width:0' },
      h('div', {}, h('b', {}, p.name), ' ', h('span', { class: 'muted' }, `${p.id}${p.version ? ' · ' + p.version : ''}`), ' ', h('span', { class: p.builtin ? 'badge' : 'badge user' }, p.builtin ? '内置' : '我的')),
      h('div', { class: 'help', style: 'margin:2px 0 0' }, [p.author ? `作者 ${p.author}` : '', p.licenseName, `${p.moods} 张表情`, p.basedOn && p.basedOn.name ? `改编自「${p.basedOn.name}」` : '', p.usedBy.length ? `正在用：${p.usedBy.join('、')}` : ''].filter(Boolean).join(' · ')),
      h('div', { class: 'controls', style: 'margin-top:6px' },
        btn('secondary', '微调成新角色', () => remix(p), 'brush', { 'data-tip': '在角色工坊里拿她做底子：改人设台词、重画表情差分，存成新的角色包（原包不动）' }),
        btn('quiet', '导出 zip', async () => { try { const f = await call('packs.export', { id: p.id }); if (f) msg.textContent = `导出到了 ${f}`; } catch (e) { msg.textContent = '没导出成：' + errText(e); } }, 'export'),
        btn('quiet', '打开文件夹', () => call('packs.open', { id: p.id }), 'folder'),
        p.builtin ? null : btn('quiet danger', '', () => askRemovePack(p), 'trash', { 'aria-label': `删除角色包${p.name}`, 'data-tip': p.usedBy.length ? '有角色正在用，先给她们换一个包才能删' : '删除这个角色包', disabled: !!p.usedBy.length }))))));

  const cfg = S.cfg, set = async patch => { await call('setConfig', patch); redraw(); };
  const n = (key, attrs) => h('input', { type: 'number', class: 'num', value: cfg[key], ...attrs, onchange: e => set({ [key]: Number(e.target.value) }) });
  const out = h('span', { class: 'help', style: 'margin:0', 'aria-live': 'polite' }, S.talking ? '正在聊…' : '');
  const last = S.last ? h('div', { class: 'archive', style: 'margin-top:10px' },
    h('div', { class: 'help', style: 'margin:0 0 6px' }, `上次：${new Date(S.last.t).toLocaleString('zh-CN', { hour12: false })}，${S.last.between.join(' 和 ')}`),
    S.last.lines.map(l => h('div', { class: 'msg' }, h('span', {}, `${l.who}：${l.text}`)))) : null;
  const talk = h('div', { class: 'list' }, h('div', { class: 'item' },
    field('多久聊一次', [n('talkEvery', { min: 0, 'aria-label': '多久聊一次（分钟）' }), h('span', { class: 'muted' }, '分钟左右')], null, '填 0 就不主动聊。\n时间会随机前后浮动三成。每句话调用一次说话那个角色的待机模型。'),
    field('每次说几句', [n('turns', { min: 2, max: 60, 'aria-label': '每次说几句' }), h('span', { class: 'muted' }, '句，两个人轮流说')]),
    field('每句显示多久', [n('showTime', { min: 0.5, max: 5, step: 0.5, 'aria-label': '每句显示时间的倍数' }), h('span', { class: 'muted' }, '倍')], null, '按字数算：1 倍大约是 2.5 秒加每个字 0.2 秒。默认 2 倍，看不完就调大。下一句要等这一句显示完才说。'),
    h('label', { class: 'check', style: 'margin-top:8px' }, h('input', { type: 'checkbox', checked: cfg.pauseWhenAway, onchange: e => set({ pauseWhenAway: e.target.checked }) }), '我离开电脑 10 分钟以上时不聊', info('没人看的时候就不聊，省点额度。')),
    h('div', { class: 'controls', style: 'margin-top:10px' }, btn('secondary', '现在聊一次', async e => { const b = e.currentTarget; b.disabled = true; out.textContent = '正在聊…'; const r = await call('talkNow'); out.textContent = r.text; b.disabled = false; setTimeout(redraw, 1500); }, 'play'), out),
    last));

  // ---------- 联机：开房间 / 加入别人的房间 ----------
  const L = await call('lan.state').catch(() => null);
  const lanMsg = h('div', { class: 'help', id: 'lanMsg', 'aria-live': 'polite', style: 'margin:8px 0 0' }, (L && L.warn) || '');
  const lanDo = (method, args, busy) => async e => {
    const b = e && e.currentTarget; if (b) b.disabled = true; lanMsg.textContent = busy || '';
    try { await call(method, args && args()); redraw(); } catch (err) { lanMsg.textContent = errText(err); if (b) b.disabled = false; }
  };
  const lanWho = m => h('div', { class: 'item controls', 'data-member': m.id }, h('span', { style: 'flex:1;min-width:0' }, h('b', {}, m.name), m.me ? '（你）' : '', m.host ? h('span', { class: 'badge', style: 'margin-left:6px' }, '房主') : null,
    h('span', { class: 'muted', style: 'margin-left:8px' }, m.pets.length ? `带来：${m.pets.map(p => p.name).join('、')}` : '还没带角色进来')),
    L.role === 'host' && !m.me ? btn('quiet danger', '请出去', lanDo('lan.kick', () => ({ id: m.id })), null, { 'aria-label': `把${m.name}请出去` }) : null);
  const lanName = h('input', { value: L ? L.name : '', 'aria-label': '我在房间里的名字', maxlength: 40, style: 'width:160px', onchange: e => call('lan.name', { name: e.target.value }) });
  let lanBox = [];
  if (L && L.role === 'host') {
    lanBox = [h('div', { class: 'item' },
      h('div', { class: 'controls' }, h('b', {}, '房间开着'), h('span', { class: 'muted' }, '房间码'), h('code', { id: 'lanCode', style: 'font-size:20px;letter-spacing:3px' }, L.code),
        btn('quiet', '换房间码', lanDo('lan.code'), null, { 'data-tip': '换一个新的码，旧的作废。已经在房间里的不受影响' }), btn('secondary', '关闭房间', lanDo('lan.close'))),
      field('让别人填的地址', h('span', { id: 'lanAddr' }, L.addresses.map(a => (L.port === 47321 ? a : `${a}:${L.port}`)).join('　或　') || '这台电脑现在没有连网'), null,
        '把地址和房间码告诉要来的人。\n同一个路由器下面：用 192.168 或 10 开头的那个。\n不在一个地方：两边装同一个虚拟局域网（ZeroTier、Tailscale、Radmin VPN、蒲公英这类），用它分给这台电脑的地址。\n第一次开房间，系统防火墙可能会问要不要允许，要点允许。')),
      ...L.members.map(lanWho)];
  } else if (L && L.role === 'guest') {
    lanBox = [h('div', { class: 'item controls' }, h('b', {}, `在${L.host.name}的房间里`), h('span', { class: 'muted' }, L.host.address), btn('secondary', '离开', lanDo('lan.close'))), ...L.members.map(lanWho)];
  } else if (L) {
    const addr = h('input', { placeholder: '房主的地址，比如 192.168.1.5', 'aria-label': '房主的地址', style: 'width:220px' });
    const code = h('input', { placeholder: '6 位房间码', 'aria-label': '房间码', inputmode: 'numeric', maxlength: 6, style: 'width:110px' });
    const found = h('span', { class: 'controls', id: 'lanFound' });
    lanBox = [h('div', { class: 'item' },
      field('我在房间里叫', lanName, null, '别的电脑上显示的名字。'),
      h('div', { class: 'controls', style: 'margin-top:8px' }, btn('primary', '开一个房间', lanDo('lan.open', null, '正在开房间…'), 'users', { id: 'lanOpen' }),
        info('这台电脑当房主：开了以后把地址和房间码告诉要来的人。聊天室的话题在你这边，主持者是你这边的角色。'))),
      h('div', { class: 'item' },
        h('div', { class: 'controls' }, addr, code, btn('secondary', '加入', lanDo('lan.join', () => ({ address: addr.value, code: code.value }), '正在加入…'), null, { id: 'lanJoin' }),
          btn('quiet', '搜一下附近的房间', async e => {
            const b = e.currentTarget; b.disabled = true; lanMsg.textContent = '在找…';
            try { const list = await call('lan.scan'); lanMsg.textContent = list.length ? '' : '没搜到。虚拟局域网里一般搜不到，直接填房主那边显示的地址。'; found.replaceChildren(...list.map(r => btn('quiet', `${r.name}（${r.address}）`, () => { addr.value = r.port === 47321 ? r.address : `${r.address}:${r.port}`; code.focus(); }))); }
            catch (err) { lanMsg.textContent = errText(err); }
            b.disabled = false;
          }, 'search'),
          info('进别人开的房间：你桌面上的角色会出现在房主的聊天室里，用的是你自己的模型和额度。\n传过去的只有你起的名字、角色的名字和小头像、聊天室里说的话；记忆、文件、设置、key 都不出这台电脑。')),
        found)];
  }
  const lanSection = L ? [h('h2', {}, '联机', info('同一个局域网（或虚拟局域网）里的几台电脑，各自桌面上的角色进同一个聊天室一起聊。\n一台电脑开房间当房主，别的电脑用房主的地址和 6 位房间码加入，最多 8 台。不经过任何服务器；房间码只管这一次联机，关了房间就作废。\n和「同步」是两回事：同步是你自己的几台电脑共用记忆，联机不碰记忆。')),
    h('div', { class: 'list' }, lanBox, lanMsg)] : [];

  return [h('h1', {}, 'AI大家族'), h('p', { class: 'lead' }, '在桌面上多放几个角色。每个角色有自己的记忆，所以就算用同一个角色包，也是不同的人。右键某个角色 → 设置，可以给她单独选模型。'),
    h('h2', {}, '桌面上的角色'),
    h('div', { class: 'list' }, main ? h('div', { class: 'item' }, h('div', { class: 'controls' }, h('b', {}, main.name), h('span', { class: 'muted' }, '主角色，设置就是这个窗口'))) : null,   // ui-note: status
      rows.length ? rows : h('div', { class: 'empty' }, '还没有别的角色。在下面起个名字、选个角色包就能添加。'), add),
    h('h2', {}, '角色包', info('角色包是角色的「底子」：人设、性格、台词和表情图。上面每个角色都选一个角色包。这里可以导入别人分享的 zip、把包导出成 zip，或者拿一个包微调成新角色。')),
    h('div', { class: 'list' }, packRows, drop),
    h('h2', {}, '聊天室', info('几个角色围绕一个话题在聊天室窗口里讨论，你可以抛话题、插话；主持者聊够了会收尾。聊的内容记进参加者各自的日记，完整记录可以在窗口里翻。')),
    h('div', { class: 'list' }, h('div', { class: 'item controls' }, btn('primary', '打开聊天室', () => call('room.open'), 'users'), info('右键她 →「打开聊天室」也能打开。默认每分钟最多 10 句、每个话题最多 90 句，用各自的待机模型。'))),
    ...lanSection,
    h('h2', {}, '角色之间聊天', info('两个角色在桌面上轮流冒气泡聊几句。聊的内容会记进双方各自的日记，审视时一起整理，但不会混进和你的聊天里。聊天室有话题在聊时，这个先停。')), talk];
});
