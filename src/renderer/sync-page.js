// 设置里的「同步」页：局域网里两台电脑互相同步记忆和设置
window.registerSettingsPage('core-sync:main', async ({ h, btn, field, info, call, redraw }) => {
  const S = await call('state');
  if (S.error) return [h('h1', {}, '同步'), h('p', { class: 'help', style: 'color:var(--err)' }, S.error)];
  const ago = t => { if (!t) return '还没同步过'; const s = Math.round((Date.now() - t) / 1000); return s < 60 ? '刚刚' : s < 3600 ? `${Math.round(s / 60)} 分钟前` : new Date(t).toLocaleString('zh-CN', { hour12: false }); };
  const out = h('span', { class: 'help', style: 'margin:0', 'aria-live': 'polite' });
  const say = (t, bad) => { out.textContent = t; out.style.color = bad ? 'var(--err)' : ''; };
  const intro = h('p', { class: 'lead' }, '同一个网络（同一个 Wi-Fi 或路由器）里的电脑，可以让她在每台电脑上都是同一个她：记忆、日记、角色包、她画的表情、AI大家族和设置会自动互相同步。数据只在你的电脑之间直接传，加密，不经过任何服务器。');

  const onoff = h('div', { class: 'item' },
    h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: S.enabled, onchange: async e => { const r = await call('enable', { on: e.target.checked }); if (r.error) say(r.error, true); redraw(); } }), '在这台电脑上打开同步', info('打开后这台电脑会在局域网里广播自己（端口 47318、47319）。第一次打开时系统防火墙可能会问要不要允许，选「允许」（只勾专用网络就行）。')),
    field('这台电脑叫', h('input', { value: S.name, 'aria-label': '这台电脑的名字', style: 'width:220px', onchange: async e => { await call('setName', { name: e.target.value }); redraw(); } }), null, '在另一台电脑上看到的名字。'),
    S.enabled ? h('div', { class: 'help' }, `本机地址：${S.addresses.join('、') || '没联网'}${S.port ? `，端口 ${S.port}` : ''}`) : null,
    S.lastError ? h('div', { class: 'help', style: 'color:var(--err)' }, S.lastError) : null);

  if (!S.enabled) return [h('h1', {}, '同步'), intro, h('div', { class: 'list' }, onoff),
    h('p', { class: 'help' }, '会同步：记忆（人设之外的所有层、日记、归档）、自己导入的角色包、她学会的表情和台词、AI大家族的档案、设置和连接（只有变量名，key 本身从来不存）。不会同步：桌宠在屏幕上的位置和大小、插件数据、你信任过的外部插件。')];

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
    p.lastError ? h('div', { class: 'help', style: 'color:var(--err)' }, `上次出错：${p.lastError}`) : null,
    p.old ? h('div', { class: 'help', style: 'color:var(--err)' }, '对方的小克版本比较旧：照常同步，但对方删掉的文件先不跟着删。两台都升级后就正常了。') : null,
    p.tooBig && p.tooBig.length ? h('div', { class: 'help' }, `这些文件这次没有同步（超过 20 MB，或者等对方升级）：${p.tooBig.join('、')}`) : null))
    : [h('div', { class: 'empty' }, '还没有配对的电脑。')];

  // 让别的电脑来配对
  const codeBox = h('div', { class: 'item' },
    h('div', { class: 'help', style: 'margin:0 0 6px' }, '在有她的记忆的那台电脑上点这里，会出现一个 6 位配对码，5 分钟内有效。'),
    S.code ? h('div', { class: 'controls' }, h('b', { style: 'font-size:26px;letter-spacing:6px' }, S.code.code), h('span', { class: 'muted' }, `到 ${new Date(S.code.until).toLocaleTimeString('zh-CN', { hour12: false })} 前在另一台电脑上输入`))
      : btn('secondary', '让别的电脑来配对', async () => { await call('code'); redraw(); }, 'plus'));

  // 去和别的电脑配对
  const pick = h('select', { 'aria-label': '选一台电脑', style: 'width:220px' },
    h('option', { value: '' }, S.seen.length ? '选一台找到的电脑…' : '还没找到别的电脑'),
    S.seen.map(s => h('option', { value: `${s.host}:${s.port}` }, `${s.name}（${s.host}）`)));
  const ip = h('input', { placeholder: '或手动输入 IP，如 192.168.1.20', 'aria-label': '对方的 IP', style: 'width:220px' });
  const code = h('input', { placeholder: '6 位配对码', inputmode: 'numeric', maxlength: 7, 'aria-label': '配对码', style: 'width:120px' });
  const prefer = h('select', { 'aria-label': '第一次同步听谁的' },
    h('option', { value: 'them' }, '用对方的（这台是新装的）'), h('option', { value: 'me' }, '用这台的'));
  const pairBox = h('div', { class: 'item' },
    h('div', { class: 'help', style: 'margin:0 0 6px' }, '在另一台电脑上：选中它（或输入它的 IP），填上它显示的配对码。'),
    field('对方', [pick, ip]),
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
    h('h2', {}, '已配对的电脑'), h('div', { class: 'list' }, ...peers),
    h('h2', {}, '添加一台电脑', info('两台电脑都要打开同步。先在一台上生成配对码，再到另一台上输入。')), h('div', { class: 'list' }, codeBox, pairBox),
    h('p', { class: 'help' }, '每分钟自动同步一次。两台电脑同时改了同一份日记，两边新写的都会留下；其他文件听后改的那份。同步不花额度。')];
});
