// 生活方式插件的设置页
const lifeOpen = {};   // 「看应用」里哪些折叠展开着
window.registerSettingsPage('lifestyle:life', async ({ h, btn, field, info, call, redraw, data, modelPick }) => {
  const S = await call('state'), cfg = S.cfg, W = cfg.watch;
  const set = async patch => { await call('setConfig', patch); redraw(); };
  const setW = patch => set({ watch: patch });
  const check = (val, label, onchange, tip) => h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: !!val, onchange }), label, tip ? info(tip) : null);
  const sel = (opts, value, onchange, label) => h('select', { 'aria-label': label, onchange }, opts.map(([v, n]) => h('option', { value: v, selected: v === value }, n)));
  const lv = S.levels.map(l => [l, l]);

  // ---------- 聊天室和工作室（以前的「模式」，用户 2026-11-11 改成独立开关） ----------
  const chk = (key, label, help) => h('div', { class: 'item' },
    h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: !!cfg[key], onchange: e => set({ [key]: e.target.checked }) }), label, help ? info(help) : null));
  const modeBox = h('div', { class: 'list' },
    chk('menuRoom', '右键菜单里显示「打开聊天室」', '聊天室开着的时候，她们会走进聊天室窗口里，站在左右两边听大家聊（这个一直会）。'),
    chk('menuStudio', '右键菜单里显示「打开工作室」'),
    chk('menuTrpg', '右键菜单里显示「跑团」'),
    chk('menuSpire', '右键菜单里显示「爬塔」', '和她一起玩《杀戮尖塔2》（要在游戏里装 STS2-Agent 模组）。'),
    chk('menuStardew', '右键菜单里显示「星露谷」', '她自己玩《星露谷物语》（要装 SMAPI 和仓库里的 Stardew Agent Bridge 模组）。'),
    chk('menuLive', '右键菜单里显示「主播」', '主播模式：她边做事边说自己在干什么。也可以接进 B 站直播间：读弹幕姬转发的弹幕、挑着回，画面给 OBS 当浏览器源。'),
    chk('studioGather', '干活时走到工位旁', '工作室开着的时候，她们走到工作室窗口旁边；谁在干活，头顶会冒出在做什么。'),
    h('div', { class: 'item' },
      h('div', { class: 'controls' }, info('托盘 / 菜单栏图标的完整菜单里一直都有这几个。'),
        btn('secondary', S.roomOpen ? '聊天室已经开着' : '打开聊天室', () => window.pet.plugin.call('multi-pet', 'room.open'), 'users'),
        btn('secondary', S.studioOpen ? '工作室已经开着' : '打开工作室', () => window.pet.plugin.call('studio', 'open'), 'desk'))));

  // ---------- 走动 ----------
  const petRows = S.pets.map(p => h('div', { class: 'item' }, h('div', { class: 'controls' },
    h('b', { style: 'min-width:90px' }, p.name),
    sel([['', `跟随默认（${cfg.level}）`], ...lv], cfg.levels[p.id] || '', e => set({ levels: { [p.id]: e.target.value || null } }), `${p.name}的活跃程度`),
    check(cfg.paused[p.id], '先别乱跑', e => set({ paused: { [p.id]: e.target.checked } }), '托盘 / 菜单栏图标的菜单里「别乱跑 / 可以走动了」也能切换主角色的'),
    p.perched ? h('span', { class: 'badge user' }, '正坐在窗口上') : null,
    p.why ? h('span', { class: 'muted' }, `现在不动：${p.why}`) : h('span', { class: 'muted' }, '会自己走动'))));
  const move = h('div', { class: 'list' },
    h('div', { class: 'item' },
      field('默认活跃程度', sel(lv, cfg.level, e => set({ level: e.target.value }), '默认活跃程度'), null, '好动：半分钟到一分钟动一次；一般：一到两分半；安静：三到七分钟；不动：只在你叫她「过来」时动。'),
      field('走路方式', sel([['auto', '自动（角色包有行走帧就走，没有就蹦跳）'], ['hop', '蹦蹦跳跳'], ['walk', '用行走帧走路']], cfg.style, e => set({ style: e.target.value }), '走路方式'), null, '行走帧在角色包 character.json 的 anim.walk 里配置。没有行走帧时选「用行走帧走路」会原地平移。'),
      h('div', { style: 'margin-top:8px;display:grid;gap:6px' },
        check(cfg.climb, '会跳到当前窗口的顶上坐着', e => set({ climb: e.target.checked }), '窗口挪动她会跟着走；窗口关掉、最小化或最大化时她会掉下来。'),
        check(cfg.dodge, '你在用她挡住的窗口时，她会让开', e => set({ dodge: e.target.checked }), '连着几秒你都在操作她身后的窗口，她就走到窗口旁边去。一分钟最多让一次。'),
        check(cfg.nightQuiet, '夜里（23 点到 7 点）不走动', e => set({ nightQuiet: e.target.checked })),
        h('label', { class: 'check' }, '你离开电脑', h('input', { type: 'number', class: 'num', value: cfg.awaySeconds, min: 30, onchange: e => set({ awaySeconds: Math.max(30, Number(e.target.value) || 120) }) }), '秒后她就歇着'))),
    ...petRows);

  // ---------- 番茄钟 ----------
  const P = cfg.pomodoro, T = S.pomodoro, running = T.phase !== 'idle';
  const num = (key, label, max) => h('label', { class: 'check' }, label, h('input', { type: 'number', class: 'num', value: P[key], min: 1, max, 'aria-label': label, onchange: e => set({ pomodoro: { [key]: Number(e.target.value) } }) }), key === 'rounds' ? '个专注后长休息' : '分钟');
  const op = name => async () => { await call('pomodoro', { op: name }); redraw(); };
  const pomo = h('div', { class: 'list' },
    h('div', { class: 'item' },
      h('div', { class: 'controls' },
        running ? btn('secondary', '停下', op('stop'), 'x') : btn('primary', '开始专注', op('start'), 'play'),
        running ? btn('secondary', T.paused ? '继续' : '暂停', op(T.paused ? 'resume' : 'pause')) : null,
        running ? btn('secondary', '跳过这一段', op('skip')) : null,
        h('span', { class: 'muted', 'data-note': 'status' }, running ? `${T.name}${T.paused ? '（暂停）' : ''}，还剩 ${T.clock}` + (T.total ? ` · 已经做完 ${T.total} 个` : '') : T.total ? `这次打开以来做完了 ${T.total} 个` : ''))),
    h('div', { class: 'item' },
      h('div', { class: 'controls' }, num('focus', '专注', 180), num('rest', '休息', 60), num('long', '长休息', 120), num('rounds', '每', 12)),
      h('div', { style: 'margin-top:8px;display:grid;gap:6px' },
        check(P.auto, '休息完自动开始下一个', e => set({ pomodoro: { auto: e.target.checked } }), '关掉的话，休息结束就停下，等你再点开始。'),
        check(P.hush, '专注的时候她不主动搭话', e => set({ pomodoro: { hush: e.target.checked } }), '专注时她不自己找话说，角色之间也不闲聊；你找她聊天照常回。休息的时候恢复。'))));

  // ---------- 看应用 ----------
  const chip = (name, onremove) => h('span', { class: 'badge user', style: 'font-size:13px;padding:2px 8px;display:inline-flex;gap:4px;align-items:center' }, name,
    h('button', { class: 'quiet', type: 'button', style: 'height:auto;padding:0 2px;min-width:0', 'aria-label': `移除${name}`, onclick: onremove }, '×'));
  const apps = W.apps.map(a => chip(a, () => setW({ apps: W.apps.filter(x => x !== a) })));
  const unseen = S.seen.filter(p => !W.apps.some(a => a.toLowerCase() === p.toLowerCase()));
  const addSel = h('select', { 'aria-label': '从最近用过的程序里挑', style: 'width:170px' }, h('option', { value: '' }, unseen.length ? '最近用过的程序…' : '还没记到别的程序'), unseen.map(p => h('option', { value: p }, p)));
  const addIn = h('input', { placeholder: '或手动输入 chrome.exe / Safari', 'aria-label': '程序名', style: 'width:170px' });
  const BROWSERS = ['chrome.exe', 'msedge.exe', 'firefox.exe', 'brave.exe', 'opera.exe', 'vivaldi.exe', 'arc.exe', '360se.exe', 'qqbrowser.exe', 'safari', 'google chrome', 'microsoft edge', 'firefox', 'arc', 'brave browser', 'opera', 'vivaldi'];
  const addApp = () => {
    const v = (addSel.value || addIn.value).trim(); if (!v || W.apps.includes(v)) return;
    if (BROWSERS.includes(v.toLowerCase()) && !confirm(`浏览器里什么都有（邮箱、私信、网银）。标题黑名单挡不住所有隐私页面，截图会发给你选的看图模型。确定让她看「${v}」吗？`)) return;
    setW({ apps: [...W.apps, v] });
  };

  const conns = (data.providers || []).filter(p => p.kinds.includes('llm'));
  const m = W.model, conn = conns.find(c => c.id === m.adapter);
  // 看图模型：和别处一样的选模型控件；前两项是「跟她的待机 / 语言模型」，其余是单独选的连接
  const modelRow = modelPick({
    conns: conns.map(c => ({ ...c, note: c.vision ? '' : '（不能看图）' })), label: '看图',
    lead: [['idle', '跟她的待机模型（默认）'], ['chat', '跟她的语言模型']],
    value: m.mode === 'custom' && m.adapter ? { adapter: m.adapter, model: m.model, effort: m.effort } : { adapter: m.mode === 'chat' ? 'chat' : 'idle' },
    onChange: v => setW({ model: v.adapter === 'idle' || v.adapter === 'chat' ? { mode: v.adapter, adapter: '', model: '', effort: '' } : { mode: 'custom', adapter: v.adapter, model: v.model, effort: v.effort } }),
  }).el;
  const visionWarn = (() => {
    const role = m.mode === 'chat' ? 'chat' : m.mode === 'idle' ? (data.settings.models.idle.adapter ? 'idle' : 'chat') : null;
    const c = role ? conns.find(x => x.id === data.settings.models[role].adapter) : conn;
    if (!c) return m.mode === 'custom' && !m.adapter ? null : h('div', { class: 'help', style: 'color:var(--err)' }, '这个模型还没设置，看不了图。');   // ui-note: warn
    if (!c.vision) return h('div', { class: 'help', style: 'color:var(--err)' }, `「${c.name}」不能看图，换一个支持看图的连接（Claude、OpenAI、Gemini、Ollama 的视觉模型、Codex）。`);   // ui-note: warn
    if (c.visionViaFile) return h('div', {}, h('div', { class: 'help', style: 'color:var(--warn, var(--err))' }, `「${c.name}」只能从文件看图：截图会先存成临时文件（在数据文件夹的 work 里），看完马上删。不允许的话她就不会用它看。`),   // ui-note: warn
      check(!!W.allowDisk, '允许把截图临时存成文件', e => setW({ allowDisk: e.target.checked })));
    return null;
  })();

  const out = h('span', { class: 'help', style: 'margin:0', 'aria-live': 'polite' });
  const obs = S.observations.length ? h('div', { class: 'archive' }, S.observations.map(o => h('div', { class: 'msg' },
    h('small', {}, new Date(o.t).toLocaleTimeString('zh-CN', { hour12: false })), `${o.pet} 看了 ${o.app}：${o.observation}`, o.say ? h('div', { class: 'muted' }, `她说：${o.say}`) : null))) : h('div', { class: 'empty' }, '还没看过。');

  const watch = h('div', { class: 'list' }, h('div', { class: 'item' },
    check(W.enabled, '允许她偶尔看一眼白名单里的程序', e => setW({ enabled: e.target.checked }), '只看白名单里的程序。窗口标题变了、停稳 15 秒后，先用判断模型看标题值不值得看；值得才截这个窗口给看图模型。截图只在内存里，看完就丢，日记里只留一句话（用 Codex 看图例外，见下面的说明）。'),
    !S.available ? h('div', { class: 'help', style: 'color:var(--err)' }, '这个系统上读不到窗口信息（目前支持 Windows 和 macOS），这部分功能不会生效。') : null,   // ui-note: warn
    // 细节收起来（用户 2026-11-25）；展开状态在重画时保留
    h('details', { class: 'more', style: 'margin-top:10px', open: !!lifeOpen.watch, ontoggle: e => { lifeOpen.watch = e.target.open; } }, h('summary', {}, '白名单和细节', h('small', {}, W.apps.length ? `白名单 ${W.apps.length} 个程序` : '白名单是空的')),
    h('div', { style: W.enabled ? '' : 'opacity:.55' },
      field('白名单', [h('div', { style: 'display:flex;flex-wrap:wrap;gap:6px' }, apps.length ? apps : h('span', { class: 'muted' }, '空：她什么都不看'))], null, '按程序名匹配，不区分大小写。Windows 是任务管理器「详细信息」里的名字（chrome.exe），Mac 是程序的名字（Safari、Google Chrome）。Mac 要在「系统设置 → 隐私与安全性 → 屏幕录制」里允许 AI Bard：Fantastic Journey（从源码运行时显示为 Electron，或者终端），才读得到窗口标题、截得到图。'),
      field('添加程序', [addSel, addIn, btn('secondary', '', addApp, 'plus', { 'aria-label': '添加到白名单', 'data-tip': '添加到白名单' })]),
      field('标题黑名单', h('textarea', { rows: 2, style: 'width:100%', 'aria-label': '标题黑名单', onchange: e => setW({ blacklist: e.target.value.split(/[,，\n]/).map(s => s.trim()).filter(Boolean) }) }, W.blacklist.join('，')), '窗口标题里有这些词就不看（用逗号分开）。', '默认挡掉密码、银行、支付、登录、无痕窗口。'),
      field('至少隔', [h('input', { type: 'number', class: 'num', min: 1, value: W.cooldown, 'aria-label': '至少隔几分钟', onchange: e => setW({ cooldown: Math.max(1, Number(e.target.value) || 10) }) }), h('span', { class: 'muted' }, '分钟看一次')]),
      field('每小时最多', [h('input', { type: 'number', class: 'num', min: 1, value: W.perHour, 'aria-label': '每小时最多看几次', onchange: e => setW({ perHour: Math.max(1, Number(e.target.value) || 6) }) }), h('span', { class: 'muted' }, `次（这一小时已看 ${S.looksHour} 次）`)]),   // ui-note: status
      field('看图模型', modelRow, null, '默认用待机模型（没设待机模型时用语言模型）。也可以单独选一个连接，比如便宜的视觉模型。'),
      visionWarn,
      field('谁能看', h('div', { class: 'controls', id: 'watchWho' }, S.pets.map(p => check(!(W.exclude || []).includes(p.id), p.name, e => {
        const ex = new Set(W.exclude || []); if (e.target.checked) ex.delete(p.id); else ex.add(p.id); setW({ exclude: [...ex] });
      }))), '默认所有角色都能看，轮流来（挑最久没看过、现在有空的那个），各自用自己的看图模型。取消勾选的角色不会看。'),
      check(W.speak, '看完说一句反应（她觉得不该打扰时会不说）', e => setW({ speak: e.target.checked })),
      h('div', { class: 'controls', style: 'margin-top:10px' }, btn('secondary', '3 秒后看一眼当前窗口', async e => {
        const b = e.currentTarget; b.disabled = true; out.textContent = '3 秒内切到要看的窗口…';
        const r = await call('lookNow'); out.textContent = r.text; b.disabled = false; setTimeout(redraw, 1500);
      }, 'eye', { 'data-tip': '测试用：不经过判断、不受次数限制，但白名单和黑名单照样生效' }), out),
      S.lastError ? h('div', { class: 'help', style: 'color:var(--err)' }, `上次出错：${S.lastError}`) : null,
      S.lastSkip ? h('div', { class: 'help' }, `上次没看：${S.lastSkip}`) : null))),
    h('div', { class: 'item' }, h('details', { open: !!lifeOpen.obs, ontoggle: e => { lifeOpen.obs = e.target.open; } }, h('summary', { class: 'help', style: 'margin:0 0 4px;cursor:pointer' }, `最近看过的（${S.observations.length}）`, info('只在这次运行里保留；值得记的已经写进她的日记')), obs)));

  return [h('h1', {}, '生活方式'), h('p', { class: 'lead' }, '让她在桌面上自己过日子：溜达、跳上窗口坐着、你忙的时候让开。走动不花额度。'),
    h('h2', {}, '聊天室和工作室', info('聊天室：几只桌宠一起聊天。工作室：接上 Claude Code、Codex 这些工具，大家一起干活。')), modeBox,
    h('h2', {}, '走动'), move,
    h('h2', {}, '番茄钟', info('专注一段、休息一段，轮着来。倒计时显示在她脚边；右键她 →「动作」→「番茄钟：开始 / 停下」也能开关。到点了她会说一声，也会发一条系统通知。')), pomo,
    h('h2', {}, '看应用', info('默认关闭。打开后她会偶尔瞄一眼你允许的程序，记进日记，可能说一句。会调用模型，花额度。')), watch];
});
