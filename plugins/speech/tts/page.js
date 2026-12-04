// 朗读插件的设置页
window.registerSettingsPage('tts:main', async ({ h, btn, field, info, call, redraw }) => {
  const S = await call('state'), c = S.cfg;
  const set = async patch => { await call('setConfig', patch); redraw(); };
  const out = h('span', { class: 'help', style: 'margin:0', 'aria-live': 'polite' });
  const zh = S.voices.filter(v => /^zh|^yue|^cmn/i.test(v.lang)), others = S.voices.filter(v => !zh.includes(v));
  const voiceSel = id => h('select', { 'aria-label': '语音', onchange: e => set({ voices: { [id]: e.target.value } }) },
    h('option', { value: '' }, '系统默认的中文语音'), [...zh, ...others].map(v => h('option', { value: v.name, selected: (c.voices[id] || '') === v.name }, `${v.name}（${v.lang}）`)));
  const engine = h('select', { 'aria-label': '用什么读', onchange: e => set({ engine: e.target.value }) },
    [['system', '系统自带的语音（免费、不联网）'], ['openai', 'OpenAI 语音接口（要 key，按字数收费）'], ['http', '自己的语音服务（GPT-SoVITS 等）'], ['voicestudio', '本机的 VoiceStudio（克隆音色）']].map(([v, l]) => h('option', { value: v, selected: c.engine === v }, l)));
  const inp = (val, onchange, attrs = {}) => h('input', { value: val || '', style: 'width:100%', onchange: e => onchange(e.target.value.trim()), ...attrs });
  const engineBox = c.engine === 'system'
    ? [S.voices.length ? null : h('div', { class: 'help' }, '还没读到系统语音列表（第一次打开要等一两秒，点一下「试读」再回来看）。Windows 在「设置 → 时间和语言 → 语音」里能装更多语音。'),   // ui-note: empty
       ...S.pets.map(p => field(`${p.name}的声音`, voiceSel(p.id)))]
    : c.engine === 'openai'
      ? [field('接口地址', inp(c.openai.base, v => set({ openai: { base: v } })), null, '用 OpenAI 官方的就不用改；中转站填它给的地址（以 /v1 结尾）。'),
         field('Key 的变量名', inp(c.openai.keyEnv, v => set({ openai: { keyEnv: v } })), null, '和「连接」页一样：只填变量名。key 可以在「连接」页的 OpenAI 连接里直接填（加密存在这台电脑），也可以放环境变量。'),
         field('模型', inp(c.openai.model, v => set({ openai: { model: v } }))),
         field('声音', inp(c.openai.voice, v => set({ openai: { voice: v } })), null, '比如 alloy、nova、shimmer、coral。')]
      : c.engine === 'voicestudio'
        ? [field('VoiceStudio 地址', inp(c.voicestudio.url, v => set({ voicestudio: { url: v } }), { placeholder: 'http://127.0.0.1:3900' }), null, 'VoiceStudio 桌面程序的后台，默认端口 3900。只能连本机。VoiceStudio 要开着；刚打开时第一句要等模型加载（一分钟左右）。'),
           field('人设文件夹', inp(c.voicestudio.dir, v => set({ voicestudio: { dir: v } }), { placeholder: '比如 E:\\AI\\xiaoke-persona' }), null, '音色用这个文件夹里 desk-pet.json 的配音参数（和直播用的同一套）。下面三项留空就全用它的。'),
           field('参考音', inp(c.voicestudio.ref_audio, v => set({ voicestudio: { ref_audio: v } }), { placeholder: '留空 = 用人设文件夹里的' }), null, '本机 wav 文件的完整路径。'),
           field('描述（instruct）', inp(c.voicestudio.instruct, v => set({ voicestudio: { instruct: v } }), { placeholder: '留空 = 用人设文件夹里的' })),
           field('seed', inp(c.voicestudio.seed, v => set({ voicestudio: { seed: v } }), { placeholder: '留空 = 用人设文件夹里的' }))]
      : [field('地址模板', inp(c.http.url, v => set({ http: { url: v } }), { placeholder: 'http://127.0.0.1:9880/?text={text}&text_language=zh' }), null,
          '{text} 会换成要读的话。GPT-SoVITS 的 api.py 默认就是上面这样；别的服务按它的说明写。要返回音频（wav / mp3）。')];
  return [h('h1', {}, '朗读'), h('p', { class: 'lead' }, '把她说的话读出来。免打扰时不读。'),
    h('div', { class: 'list' },
      h('div', { class: 'item' }, h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: c.enabled, onchange: e => set({ enabled: e.target.checked }) }), '朗读她说的话'),
        h('div', { class: 'controls', style: 'margin-top:8px' }, h('label', { class: 'check' }, h('input', { type: 'radio', name: 'what', checked: c.what === 'chat', onchange: () => set({ what: 'chat' }) }), '只读聊天时的回答'),
          h('label', { class: 'check' }, h('input', { type: 'radio', name: 'what', checked: c.what === 'all', onchange: () => set({ what: 'all' }) }), '气泡里她说的都读（自言自语、闲聊、报时）'))),
      h('div', { class: 'item' }, field('用什么读', engine), ...engineBox,
        field('声音从哪里出来', h('select', { 'aria-label': '声音从哪里出来', onchange: e => set({ output: e.target.value }) },
          h('option', { value: '', selected: !c.output }, '系统默认的设备'),
          ...[...new Set([...(S.outputs || []), ...(c.output ? [c.output] : [])])].map(n => h('option', { value: n, selected: c.output === n }, (S.outputs || []).includes(n) ? n : `${n}（现在没连着）`))), null,
          '只让她的声音从这个设备出来，电脑别的声音照旧。比如把 Echo 当蓝牙音箱连上后选它，她就从 Echo 里说话。\n系统自带的语音没法单独指定设备，会跟着系统默认的走；在线语音、GPT-SoVITS、VoiceStudio 都可以。\n选的设备断开了，就先从系统默认的设备放。'),
        field('语速', h('input', { type: 'number', class: 'num', min: 0.5, max: 2, step: 0.1, value: c.rate, onchange: e => set({ rate: Number(e.target.value) || 1 }) })),
        field('音量', h('input', { type: 'range', min: 0, max: 1, step: 0.05, value: c.volume, 'aria-label': '音量', onchange: e => set({ volume: Number(e.target.value) }) })),
        h('div', { class: 'controls', style: 'margin-top:10px' }, btn('secondary', '试读一句', async e => { const b = e.currentTarget; b.disabled = true; out.style.color = ''; out.textContent = '读着…'; const r = await call('test', {}); out.textContent = r.text; out.style.color = r.ok ? 'var(--ok)' : 'var(--err)'; b.disabled = false; }, 'play'), out),
        S.lastError ? h('div', { class: 'help', style: 'color:var(--err)' }, '上次没读成：' + S.lastError) : null))];
});
