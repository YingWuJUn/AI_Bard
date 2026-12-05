// 语音助手的设置页
(() => {
  const opened = new Set();   // 折叠区的开关状态，刷新页面时保留
  window.registerSettingsPage('voice:main', async ({ h, btn, field, info, call, redraw, modelPick }) => {
    const S = await call('state'), c = S.cfg;
    const set = async patch => { await call('setConfig', patch); redraw(); };
    const out = h('span', { class: 'help', style: 'margin:0', 'aria-live': 'polite' });
    const say = (ok, text) => { out.textContent = text; out.style.color = ok ? 'var(--ok)' : 'var(--err)'; };
    const act = (label, method, arg, icon) => btn('secondary', label, async e => {
      const b = e.currentTarget; b.disabled = true; out.style.color = ''; out.textContent = '…';
      try { const r = await call(method, arg); if (r && typeof r === 'object' && 'text' in r) say(r.ok, r.text); else out.textContent = ''; } catch (err) { say(false, err.message); }
      b.disabled = false;
    }, icon);
    const inp = (val, onchange, attrs = {}) => h('input', { value: val ?? '', style: 'width:100%', onchange: e => onchange(e.target.value.trim()), ...attrs });
    const num = (val, onchange, attrs = {}) => h('input', { type: 'number', class: 'num', value: val, onchange: e => onchange(Number(e.target.value)), ...attrs });
    const fold = (id, title, tip, ...body) => h('details', { open: opened.has(id), ontoggle: e => { if (e.target.open) opened.add(id); else opened.delete(id); } },
      h('summary', {}, title, tip ? info(tip) : null), h('div', { style: 'margin-top:8px' }, ...body));
    const check = (val, label, tip, onchange) => h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: !!val, onchange: e => onchange(e.target.checked) }), label, tip ? info(tip) : null);

    const on = c.wake || c.record;
    const status = !on ? '两个开关都关着，麦克风没在用。'
      : c.muted ? '麦克风关着（设置都留着，开麦就恢复）。'
      : S.running ? (S.ready ? `麦克风开着：${S.mic || '系统默认'}` : '正在打开麦克风、加载模型…') : '没在运行。';
    const problems = (S.problems || []).filter(Boolean);

    return [
      h('h1', {}, '语音助手', info('喊她的名字唤起她，说一句话让她记下来或者去办；也可以打开实时记录，把你说的话转成文字存在这台电脑上，定时整理成摘要。录音、唤醒词和转写都在本机完成，不存录音。')),
      h('div', { class: 'list' },
        h('div', { class: 'item' },
          check(c.wake, '喊她的名字唤起她', '麦克风一直开着，但只有本机的唤醒词模型在听，它只认她的名字。听到名字之前什么都不转写、不保存、不上传。\n听到后把你接下来说的那句话转成文字：说「记一下……」就记进灵感本；别的交给下面选的助手去办，回答显示在气泡里并读出来。\n也可以只说名字，等她回「我在听」再说。', v => set({ wake: v })),
          h('div', { style: 'height:6px' }),
          check(c.record, '实时记录我说的话', '把你说的每句话在本机转成文字，按天存进记录文件夹（只存文字，不存录音）。\n每隔一段时间，让「摘要用的模型」把新内容整理成要点、待办、点子，写进摘要文件夹。只有做摘要这一步会把文字发给那个模型。\n记录是你的私人内容：默认放在本机的插件数据文件夹，不跟着同步。', v => set({ record: v })),
          on ? h('div', { style: 'height:6px' }) : null,
          on ? check(c.muted, '暂时关麦', '两个开关的设置都留着，只是先不听，麦克风会真正松开。托盘图标的菜单里也能开关麦。', v => set({ muted: v })) : null,
          h('div', { class: 'help', style: 'margin-top:8px' }, status, info('麦克风开着的时候，她头上会有一个小牌子：红点是在记录，绿点是在等你喊她，橙点闪是在听你说，蓝点是在办事。')),
          S.lastError ? h('div', { class: 'help', style: 'color:var(--err)' }, S.lastError) : null,
          problems.length && (on || c.sttDir) ? h('div', { class: 'help', style: 'color:var(--err)' }, problems.join('；'), info('在下面「语音模型和麦克风」里填模型文件夹。怎么准备模型见插件文件夹里的 README.md。')) : null,
          h('div', { class: 'controls', style: 'margin-top:10px;flex-wrap:wrap;gap:6px' },
            act('现在对她说一句', 'listen', null, 'mic'),
            act('试一下麦克风', 'probe', null, 'play'),
            out)),
        h('div', { class: 'item' },
          h('div', { class: 'controls', style: 'flex-wrap:wrap;gap:6px' },
            act('打开灵感本', 'open', 'notes', 'folder'),
            act('今天的记录', 'open', 'transcript', 'folder'),
            act('今天的摘要', 'open', 'summary', 'folder'),
            act('助手记录', 'open', 'assistant', 'folder'),
            act('现在总结今天', 'summarize', null))),
        h('div', { class: 'item' },
          fold('answer', '唤醒和回答', '唤醒灵敏度、快捷键，以及唤醒后的话交给谁。',
            field('唤醒灵敏度', h('input', { type: 'range', min: 0, max: 1, step: 0.05, value: c.sensitivity, 'aria-label': '唤醒灵敏度', onchange: e => set({ sensitivity: Number(e.target.value) }) }), null, '越往右越容易叫醒她，但也越容易把别的话听成她的名字。叫不醒就往右调，老是误唤醒就往左调。'),
            field('快捷键', inp(c.hotkey, v => set({ hotkey: v }), { placeholder: '比如 Ctrl+Alt+K，留空不用' }), S.hotkeyError ? h('span', { style: 'color:var(--err)' }, S.hotkeyError) : null, '按一下直接说，不用喊名字。两个开关都关着也能用：说完就把麦克风关掉。'),
            field('交给谁', h('select', { onchange: e => set({ handler: e.target.value }) },
              [['auto', '自动：聊天秒回，办事交给 Claude Code'], ['claude', '都交给 Claude Code（能查资料、动手做事，慢）'], ['chat', '都交给她的聊天模型（只聊天，快）']].map(([v, l]) => h('option', { value: v, selected: c.handler === v }, l))), null,
              '自动：平时聊天用她的聊天模型，几秒就回；说「帮我查 / 做……」或者问时间、天气、新闻这类要查的，交给 Claude Code；提到 Echo、Alexa、音箱的，交给 Echo 插件去办（要先在「Echo」页登录）。\nClaude Code 要先在终端装好并登录（和「连接」页的 Claude Code 一样）。她会带着角色设定的口吻回答。'),
            check(c.speak, '回答读出来', '用「朗读」页选的声音读。朗读插件没打开也会读这一句。', v => set({ speak: v })),
            c.handler !== 'chat' ? h('div', { style: 'margin-top:8px' },
              field('工作文件夹', inp(c.claude.cwd, v => set({ claude: { cwd: v } }), { placeholder: '留空 = 用户主文件夹' }), null, 'Claude Code 在这个文件夹里干活，也会读这里的 CLAUDE.md。'),
              field('能做什么', h('select', { onchange: e => set({ claude: { mode: e.target.value } }) },
                [['default', '查资料、看文件，改东西前不动手'], ['acceptEdits', '可以直接改文件']].map(([v, l]) => h('option', { value: v, selected: c.claude.mode === v }, l))), null,
                '语音可能听错，所以默认只让它查和看；要它跑命令或改文件的事，它会先在回答里告诉你。\n「可以直接改文件」相当于 Claude Code 的 acceptEdits 模式，跑命令仍然按你 Claude Code 自己的权限设置。'),
              field('模型', modelPick({ conns: [{ id: 'claude', name: 'Claude Code', models: S.claude.models, efforts: S.claude.efforts }], hideConn: true, label: 'Claude Code 办事',
                value: { adapter: 'claude', model: c.claude.model, effort: c.claude.effort }, listModels: null, onChange: v => set({ claude: { model: v.model, effort: v.effort } }) }).el, null,
                '「默认模型」「默认努力度」就是 Claude Code 自己的默认。'),
              field('接着上一件事聊', num(c.claude.keepMin, v => set({ claude: { keepMin: v } }), { min: 0, max: 120 }), null, '这么多分钟内再唤起她，接着上一次的对话（她记得刚才说过什么）。0 = 每次都重新开始。'),
              field('命令', inp(c.claude.command, v => set({ claude: { command: v || 'claude' } })), null, '一般不用改；装在别处时填完整路径。')) : null),
          fold('record', '记录和摘要', '记录、摘要、灵感本放在哪，多久摘要一次，用哪个模型摘要。',
            field('放在哪', h('div', { style: 'display:flex;gap:6px;width:100%' }, inp(c.notesDir, v => set({ notesDir: v }), { placeholder: '留空 = 插件数据文件夹' }),
              btn('secondary', '选…', async () => { const d = await call('pickFolder'); if (d) set({ notesDir: d }); })), h('span', {}, '现在：' + S.folder),
              '灵感本.md、记录/、摘要/、助手记录/ 都放在这里。这些是你的私人内容，别放进会公开的文件夹或仓库。'),
            field('多久摘要一次', num(c.summary.everyMin, v => set({ summary: { everyMin: v } }), { min: 5, max: 240 }), null, '分钟。到时间并且新攒了足够多的话才摘要；免打扰时不做，等回来再补。跨天时会把前一天剩下的补完。'),
            field('至少攒几句', num(c.summary.minLines, v => set({ summary: { minLines: v } }), { min: 1, max: 200 })),
            field('摘要用的模型', modelPick({ label: '摘要', lead: [['chat', '跟她的语言模型'], ['idle', '跟她的待机模型（一般更便宜）']],
              value: c.summary.use && c.summary.use.adapter ? c.summary.use : { adapter: c.summary.role === 'idle' ? 'idle' : 'chat' },
              onChange: v => set({ summary: v.adapter === 'chat' || v.adapter === 'idle' ? { role: v.adapter, use: null } : { use: v } }) }).el, null,
              '可以跟她平时的模型，也可以单独选一个。想让文字完全不出这台电脑，就选本机的 Ollama。')),
          fold('engine', '语音模型和麦克风', '转写、唤醒词、人声检测模型的位置，用哪个麦克风。',
            field('模型文件夹', inp(c.sttDir, v => set({ sttDir: v }), { placeholder: '里面有 venv、models、kws' }), null, '下面几项留空就从这里找：venv（装了 faster-whisper、sherpa-onnx、sounddevice 的 Python）、models/faster-whisper-…、kws/sherpa-onnx-kws-…、kws/silero_vad.onnx。准备方法见插件文件夹里的 README.md。'),
            field('Python', inp(c.python, v => set({ python: v }), { placeholder: S.paths.python })),
            field('转写模型', inp(c.whisperModel, v => set({ whisperModel: v }), { placeholder: S.paths.whisperModel || 'faster-whisper 模型文件夹' })),
            field('唤醒词模型', inp(c.kwsDir, v => set({ kwsDir: v }), { placeholder: S.paths.kwsDir || 'sherpa-onnx-kws-… 文件夹' })),
            field('人声检测模型', inp(c.vadModel, v => set({ vadModel: v }), { placeholder: S.paths.vadModel || 'silero_vad.onnx' })),
            field('麦克风', inp(c.mic, v => set({ mic: v }), { placeholder: '留空 = 系统默认' }), null, '填麦克风名字里的一段（比如 USB），或者编号。'),
            field('转写用', h('select', { onchange: e => set({ device: e.target.value }) },
              [['cuda', '显卡（快，占 3~4GB 显存）'], ['cpu', 'CPU（慢一些）']].map(([v, l]) => h('option', { value: v, selected: c.device === v }, l))), null, '显卡用不了时会自动改用 CPU。')))),
    ];
  });
})();
