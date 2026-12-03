// Echo 的设置页
(() => {
  const opened = new Set();   // 折叠区的开关状态，刷新页面时保留
  const draft = { email: '', password: '', otp: '' };   // 登录框里填到一半的内容，页面刷新时不丢（只在这个窗口的内存里）
  window.registerSettingsPage('echo:main', async ({ h, btn, field, info, call, redraw }) => {
    const S = await call('state'), c = S.cfg;
    const set = async patch => { await call('setConfig', patch); redraw(); };
    const out = h('span', { class: 'help', style: 'margin:0', 'aria-live': 'polite' });
    const say = (ok, text) => { out.textContent = text; out.style.color = ok ? 'var(--ok)' : 'var(--err)'; };
    const act = (cls, label, method, arg, then, icon) => btn(cls, label, async e => {
      const b = e.currentTarget; b.disabled = true; out.style.color = ''; out.textContent = '…';
      try { const r = await call(method, typeof arg === 'function' ? arg() : arg); if (r && typeof r === 'object' && 'text' in r) say(r.ok, r.text); else out.textContent = ''; if (then && r && r.ok) then(r); } catch (err) { say(false, err.message); }
      b.disabled = false;
    }, icon);
    const inp = (val, onchange, attrs = {}) => h('input', { value: val ?? '', style: 'width:100%', onchange: e => onchange(e.target.value.trim()), ...attrs });
    const fold = (id, title, tip, ...body) => h('details', { open: opened.has(id), ontoggle: e => { if (e.target.open) opened.add(id); else opened.delete(id); } },
      h('summary', {}, title, tip ? info(tip) : null), h('div', { style: 'margin-top:8px' }, ...body));
    const check = (val, label, tip, onchange) => h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: !!val, onchange: e => onchange(e.target.checked) }), label, tip ? info(tip) : null);

    const status = S.loggedIn ? `已登录：${c.email || '亚马逊账号'}${S.domain ? `（amazon.${S.domain}）` : ''}，${S.devices.length} 台设备`
      : S.saved ? '登录还在，但现在没连上。' : '还没登录。';

    // 登录框
    const loginBox = h('div', {},
      field('亚马逊邮箱', h('input', { value: draft.email || c.email, style: 'width:100%', autocomplete: 'username', oninput: e => { draft.email = e.target.value.trim(); } })),
      field('密码', h('input', { type: 'password', value: draft.password, style: 'width:100%', autocomplete: 'current-password', oninput: e => { draft.password = e.target.value; } }), null, '只在这次登录时用，不会存下来。'),
      field('验证码', h('input', { value: draft.otp, inputmode: 'numeric', maxlength: 8, placeholder: '验证器 App 里的 6 位数字', style: 'width:100%', oninput: e => { draft.otp = e.target.value.trim(); } }), null,
        '亚马逊账号要先开「两步验证」，并且用「验证器 App」（Google Authenticator、Microsoft Authenticator 之类）收验证码，短信验证码不行。\n在亚马逊网站：账户服务 → ログインとセキュリティ → 2段階認証 里设置。验证码 30 秒一换，填完马上点登录。'),
      h('div', { class: 'controls', style: 'margin-top:8px' },
        act('primary', '登录', 'login', () => ({ email: draft.email || c.email, password: draft.password, otp: draft.otp }), () => { draft.password = ''; draft.otp = ''; redraw(); })));

    const devSelect = h('select', { onchange: e => set({ device: e.target.value }) },
      h('option', { value: '', selected: !c.device }, '第一台在线的'),
      ...S.devices.map(d => h('option', { value: d.serial, selected: c.device === d.serial }, `${d.name}${d.online ? '' : '（离线）'}`)));

    const testText = h('input', { value: 'こんにちは、小克です。', style: 'width:100%' });
    const cmdText = h('input', { value: '今日の天気は', style: 'width:100%' });

    return [
      h('h1', {}, 'Echo', info('让她指挥家里的 Amazon Echo：在聊天里说「让 Echo 放点爵士乐」「叫 Echo 十分钟后提醒我喝水」，她会把意思翻成日语交给 Alexa 去办，办完告诉你。\n日本区的 Alexa 只懂日语，所以播报出来的是日语。想让 Echo 用她自己的声音说中文，把 Echo 当蓝牙音箱连到电脑，然后在「朗读」页把声音输出选成 Echo。\n这是非官方接口（和 Home Assistant 的 Alexa 集成用的同一个库），亚马逊改了接口可能会暂时用不了。')),
      h('div', { class: 'list' },
        h('div', { class: 'item' },
          h('div', { class: 'help', style: 'margin:0 0 8px' }, status),
          S.lastError ? h('div', { class: 'help', style: 'color:var(--err)' }, S.lastError) : null,
          S.loggedIn
            ? h('div', {},
              field('用哪台', devSelect, null, '她让 Echo 办事时默认用这台。'),
              check(c.chat, '聊天里让她叫 Echo 办事', '你在聊天里提到 Echo、Alexa 或音箱，并且是要她去办事时，她会多用一次聊天模型判断要做什么，再交给 Echo。关掉后只能在这一页手动试。', v => set({ chat: v })),
              h('div', { style: 'height:6px' }),
              check(c.announce, '说话时用「播报」', '播报（アナウンス）前面会有一声提示音，音量也更稳定；不勾就是直接说。', v => set({ announce: v })),
              !S.canEncrypt ? h('div', { class: 'help', style: 'color:var(--err)' }, '这台电脑上没法加密保存登录，重启后要重新登录。') : null)
            : S.saved
              ? h('div', { class: 'controls' }, act('primary', '重新连接', 'reconnect', null, () => redraw()), h('span', { class: 'help', style: 'margin:0' }, '连不上的话，退出后重新登录一次。'))
              : loginBox,
          h('div', { class: 'controls', style: 'margin-top:10px;flex-wrap:wrap;gap:6px' }, out)),
        S.loggedIn ? h('div', { class: 'item' },
          fold('try', '试一下', '直接发给 Echo，不经过模型。',
            field('让 Echo 说', h('div', { style: 'display:flex;gap:6px;width:100%' }, testText, act('secondary', '说', 'test', () => ({ kind: 'speak', text: testText.value }), null, 'play')), null, '日语最自然；中文字会按日语读。'),
            field('对 Alexa 说', h('div', { style: 'display:flex;gap:6px;width:100%' }, cmdText, act('secondary', '发', 'test', () => ({ kind: 'command', text: cmdText.value }), null, 'send')), null, '就像你对 Echo 说「アレクサ、……」，这里只填后面那句。'),
            h('div', { class: 'controls', style: 'margin-top:6px;flex-wrap:wrap;gap:6px' },
              act('secondary', '天气', 'test', { kind: 'info', text: 'weather' }),
              act('secondary', '暂停', 'test', { kind: 'media', op: 'pause' }),
              act('secondary', '继续', 'test', { kind: 'media', op: 'play' }),
              act('secondary', '音量 30', 'test', { kind: 'volume', level: 30 }),
              act('secondary', '刷新设备和例程', 'refresh', null, () => redraw())),
            S.routines.length ? h('div', { class: 'help' }, '她能用的例程：' + S.routines.join('、')) : h('div', { class: 'help' }, '你的 Alexa 里还没有例程（或者还没读到）。在 Alexa 应用里建好例程，她就能按名字执行。'))) : null,
        h('div', { class: 'item' },
          fold('bt', '用 Echo 放她自己的声音', '把 Echo 当电脑的蓝牙音箱。',
            h('ol', { class: 'help', style: 'margin:0;padding-left:18px;line-height:1.7' },
              h('li', {}, '对 Echo 说「アレクサ、ペアリングして」。'),
              h('li', {}, 'Windows：设置 → 蓝牙和其他设备 → 添加设备 → 蓝牙，选列表里的 Echo。'),
              h('li', {}, '到「朗读」页，把「声音从哪里出来」选成 Echo，她读的话就只从 Echo 出来，电脑别的声音不受影响。'),
              h('li', {}, '以后断开了，在 Windows 的蓝牙设置里点 Echo 的「连接」，或者对 Echo 说「アレクサ、Bluetoothに接続して」。'))),
          fold('adv', '高级', 'Python 的位置、退出登录。',
            field('Python', inp(c.python, v => set({ python: v }), { placeholder: S.python }), null, '装了 aioamazondevices 的 Python（3.13 或更新）。怎么装见插件文件夹里的 README.md。'),
            h('div', { class: 'controls', style: 'margin-top:6px;flex-wrap:wrap;gap:6px' },
              act('secondary', '检查 Python', 'check'),
              S.loggedIn || S.saved ? act('secondary', '退出登录', 'logout', null, () => redraw(), 'trash') : null)))),
    ];
  });
})();
