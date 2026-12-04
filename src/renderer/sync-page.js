// 设置里的「同步」页：局域网里几台电脑同步记忆和设置。一台主机，其他电脑只和主机同步（决策 #79）
window.registerSettingsPage('core-sync:main', async ({ h, btn, field, info, call, redraw }) => {
  const S = await call('state');
  if (S.error) return [h('h1', {}, '同步'), h('p', { class: 'help', style: 'color:var(--err)' }, S.error)];
  const ago = t => { if (!t) return '还没同步过'; const s = Math.round((Date.now() - t) / 1000); return s < 60 ? '刚刚' : s < 3600 ? `${Math.round(s / 60)} 分钟前` : new Date(t).toLocaleString('zh-CN', { hour12: false }); };
  const out = h('span', { class: 'help', style: 'margin:0', 'aria-live': 'polite' });
  const say = (t, bad) => { out.textContent = t; out.style.color = bad ? 'var(--err)' : ''; };
  const intro = h('p', { class: 'lead' }, '同一个网络（同一个 Wi-Fi 或路由器）里的几台电脑，可以让她在每台电脑上都是同一个她：记忆、日记、角色包、她画的表情、AI大家族和设置会通过主机自动同步。数据只在你的电脑之间直接传，加密，不经过任何服务器。');

  const onoff = h('div', { class: 'item' },
    h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: S.enabled, onchange: async e => { const r = await call('enable', { on: e.target.checked }); if (r.error) say(r.error, true); redraw(); } }), '在这台电脑上打开同步', info('打开后这台电脑会在局域网里广播自己（端口 47318、47319）。第一次打开时系统防火墙可能会问要不要允许，选「允许」（只勾专用网络就行）。')),
    field('这台电脑叫', h('input', { value: S.name, 'aria-label': '这台电脑的名字', style: 'width:220px', onchange: async e => { await call('setName', { name: e.target.value }); redraw(); } }), null, '在另一台电脑上看到的名字。'),
    S.enabled ? h('div', { class: 'help' }, `本机地址：${S.addresses.join('、') || '没联网'}${S.port ? `，端口 ${S.port}` : ''}`) : null,   // ui-note: status
    S.lastError ? h('div', { class: 'help', style: 'color:var(--err)' }, S.lastError) : null);

  if (!S.enabled) return [h('h1', {}, '同步'), intro, h('div', { class: 'list' }, onoff),
    h('p', { class: 'help', 'data-merge': '' }, '会同步：记忆（人设之外的所有层、日记、归档）、自己导入的角色包、她学会的表情和台词、AI大家族的档案、设置、连接列表（只有名字、类型和模型这些；接口地址、key 的变量名、要运行的命令只留在各自电脑上，新电脑上要自己填一次。key 本身从来不存）。不会同步：桌宠在屏幕上的位置和大小、插件数据、你信任过的外部插件、「允许外部插件」这个开关。')];

  // 已配对
  const peers = S.peers.length ? S.peers.map(p => h('div', { class: 'item' }, h('div', { class: 'controls' },
    h('b', { style: 'min-width:120px' }, p.name),
    h('span', { class: p.online ? 'badge user' : 'badge' }, p.online ? '在线' : '不在线'),
    h('span', { class: 'muted' }, `上次同步：${ago(p.lastSync)}`),
    btn('secondary', '立即同步', async e => {
      const b = e.currentTarget; b.disabled = true; say('同步中…');
      const r = await call('syncNow', { id: p.id }); b.disabled = false;
      const x = Array.isArray(r) ? r[0] : r;
      if (!x || x.error) say('没同步成：' + ((x && x.error) || '未知错误'), true);
      else if (x.kicked) say('已经通知对方来同步，几秒后刷新看看');
      else say(`同步好了：拿来 ${x.pulled} 个、发过去 ${x.pushed} 个、合并 ${x.merged} 个文件`);
      setTimeout(redraw, 2500);
    }, 'sync'),
    btn('quiet', '取消配对', async () => { if (confirm(`取消和「${p.name}」的配对？两边的数据都会保留，只是不再同步。`)) { await call('unpair', { id: p.id }); redraw(); } }, 'trash')),
    S.role === 'host' ? h('div', { class: 'controls', style: 'margin-top:6px' }, btn('quiet', '让它当主机', async e => {
      if (!confirm(`把主机交给「${p.name}」？\n\n会先和所有电脑同步一遍，再让它们都改成跟着「${p.name}」。所有电脑都要开着同步。以后要在「${p.name}」上配对新电脑。`)) return;
      const b = e.currentTarget; b.disabled = true; say('换主机中…（先同步一遍）');
      const r = await call('handover', { id: p.id }); b.disabled = false;
      if (r.error) return say('没换成：' + r.error, true);
      say(r.failed && r.failed.length ? `换好了。「${r.failed.join('、')}」这次没收到通知，等它下次连上这台电脑时会自动改过去，不用重新配对` : `换好了，现在「${p.name}」是主机`, false);
      setTimeout(redraw, 1500);
    }, 'sync')) : null,
    p.lastError ? h('div', { class: 'help', style: 'color:var(--err)' }, `上次出错：${p.lastError}`) : null,
    p.old ? h('div', { class: 'help', style: 'color:var(--err)' }, '对方的小克版本比较旧：照常同步，但对方删掉的文件先不跟着删。两台都升级后就正常了。') : null,   // ui-note: warn
    p.tooBig && p.tooBig.length ? h('div', { class: 'help' }, `这些文件这次没有同步（超过 20 MB，或者等对方升级）：${p.tooBig.join('、')}`) : null))   // ui-note: warn
    : [h('div', { class: 'empty' }, '还没有配对的电脑。')];

  // 主机坏了 / 不用了：这台自己当主机（member 才有）
  const takeover = S.role === 'member' ? h('div', { class: 'controls', style: 'margin-top:6px' }, btn('quiet', '主机不在了，让这台当主机', async e => {
    if (!confirm(`「${S.host}」坏了或者不用了？\n\n这台会不再跟着它同步，自己当主机，并显示一个配对码。其他电脑要在各自的同步页「取消配对」后，用这个码重新配过来（选「用对方的」）。两边的数据都会留着。`)) return;
    const b = e.currentTarget; b.disabled = true; const r = await call('takeover'); b.disabled = false;
    if (r.error) return say('没改成：' + r.error, true);
    say('这台现在是主机了，配对码在下面'); redraw();
  }, 'sync'), info('换主机最好用主机上的「让它当主机」（要所有电脑都开着）。主机已经打不开了，才用这个。')) : null;
  const conflicts = (S.conflicts || []).length ? h('div', { class: 'item' }, h('div', { class: 'help', style: 'margin:0 0 6px' }, '最近有两台电脑同时改了同一个文件，用了后改的那份，另一份另存了（保留 30 天）：'),   // ui-note: warn
    h('ul', { class: 'lines' }, S.conflicts.slice(0, 5).map(c => h('li', {}, `${c.path}（${c.who}的那份，${ago(c.t)}）`))),
    btn('quiet', '打开另存的文件夹', () => call('openConflicts'), 'folder')) : null;

  // 这台的位置
  const roleBox = h('div', { class: 'item' }, h('div', { class: 'controls' },
    h('b', {}, S.role === 'host' ? '这台是主机' : S.role === 'member' ? `这台跟着「${S.host}」同步` : '还没和别的电脑配对'),
    info('几台电脑里有一台主机，其他电脑只和主机同步，互相不直接同步。发配对码的那台就是主机，新电脑只能在主机上配对。主机可以交给别的电脑（在主机上点那台电脑旁的「让它当主机」）。主机关着的时候，其他电脑照常用，改动先存着，主机开了再同步。')));

  // 让别的电脑来配对（只有主机或还没配对的电脑能发码）
  const codeBox = S.role === 'member' ? h('div', { class: 'item' }, h('div', { class: 'help', style: 'margin:0' }, `新电脑要在主机「${S.host}」上配对。`)) : h('div', { class: 'item' },   // ui-note: status
    S.code ? h('div', { class: 'controls' }, h('b', { style: 'font-size:26px;letter-spacing:6px' }, S.code.code), h('span', { class: 'muted' }, `到 ${new Date(S.code.until).toLocaleTimeString('zh-CN', { hour12: false })} 前在另一台电脑上输入`))   // ui-note: status
      : h('div', { class: 'controls' }, btn('secondary', '让别的电脑来配对', async () => { await call('code'); redraw(); }, 'plus'), info('在有她的记忆的那台电脑上点这里，会出现一个 6 位配对码，5 分钟内有效。\n这台会成为主机。')));

  // 去和别的电脑配对
  const pick = h('select', { 'aria-label': '选一台电脑', style: 'width:220px' },
    h('option', { value: '' }, S.seen.length ? '选一台找到的电脑…' : '还没找到别的电脑'),
    S.seen.map(s => h('option', { value: `${s.host}:${s.port}` }, `${s.name}（${s.host}）`)));
  const ip = h('input', { placeholder: '或手动输入 IP，如 192.168.1.20', 'aria-label': '对方的 IP', style: 'width:220px' });
  const code = h('input', { placeholder: '6 位配对码', inputmode: 'numeric', maxlength: 7, 'aria-label': '配对码', style: 'width:120px' });
  const prefer = h('select', { 'aria-label': '第一次同步听谁的' },
    h('option', { value: 'them' }, '用对方的（这台是新装的）'), h('option', { value: 'me' }, '用这台的'));
  const pairBox = S.role ? null : h('div', { class: 'item' },
    field('对方', [pick, ip], null, '在另一台电脑上点「让别的电脑来配对」，再回到这里：选中它（或输入它的 IP），填上它显示的配对码。'),
    field('配对码', code),
    field('第一次同步时', prefer, null, '两边都有、但内容不一样的文件，第一次听谁的。日记不受影响：两边的日记会合在一起。之后谁后改听谁的。'),
    h('div', { class: 'controls', style: 'margin-top:8px' }, btn('primary', '配对', async e => {
      const [host, port] = (pick.value || ip.value.trim()).split(':');
      if (!host) return say('先选一台电脑或者输入 IP', true);
      const b = e.currentTarget; b.disabled = true; say('配对中…（要几秒）');
      const r = await call('pair', { host, port, code: code.value, prefer: prefer.value }); b.disabled = false;
      if (r.error) return say('没配上：' + r.error, true);
      say(`配好了：${r.name}。马上开始第一次同步。`); setTimeout(redraw, 3000);
    }, 'check'), out));

  return [h('h1', {}, '同步'), intro,
    h('div', { class: 'list' }, onoff),
    h('h2', {}, S.role === 'member' ? '主机' : '已配对的电脑'), h('div', { class: 'list' }, roleBox, ...peers, takeover, conflicts),
    h('h2', {}, '添加一台电脑', info('两台电脑都要打开同步。先在主机上生成配对码，再到新电脑上输入。')), h('div', { class: 'list' }, codeBox, pairBox),
    !pairBox ? h('div', { class: 'controls' }, out) : null,
    h('p', { class: 'help', 'data-merge': '' }, '每分钟自动同步一次。几台电脑同时改了同一份日记，大家新写的都会留下；重点记忆也会合在一起（各自新记的都留下）；其他文件听后改的那份，另一份另存在「sync-conflicts」文件夹里。同步不花额度。')];
});
