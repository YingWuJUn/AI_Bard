// 朗读插件的设置页：要不要读 → 用什么读（本机模型选哪一种）→ 音色 → 怎么放
const ttsOpen = {};   // 「细节」开着没有：重画的时候不收回去
window.registerSettingsPage('tts:main', async ({ h, btn, field, info, call, redraw }) => {
  const S = await call('state'), c = S.cfg;
  const set = async patch => { await call('setConfig', patch); redraw(); };
  const rows = (...kids) => h('div', { style: 'display:grid;gap:10px' }, ...kids);
  const check = (val, label, onchange, tip) => h('label', { class: 'check', style: 'margin:0' }, h('input', { type: 'checkbox', checked: !!val, onchange }), label, tip ? info(tip) : null);
  const radio = (name, on, label, onchange) => h('label', { class: 'check', style: 'margin:0' }, h('input', { type: 'radio', name, checked: on, onchange }), label);
  const inp = (val, onchange, attrs = {}) => h('input', { value: val || '', style: 'width:100%', onchange: e => onchange(e.target.value.trim()), ...attrs });
  const sel = (label, value, options, onchange) => h('select', { 'aria-label': label, style: 'min-width:220px;max-width:100%', onchange: e => onchange(e.target.value) }, options.map(([v, l]) => h('option', { value: v, selected: value === v }, l)));
  const more = (key, ...kids) => h('details', { class: 'more', open: !!ttsOpen[key], ontoggle: e => { ttsOpen[key] = e.target.open; } }, h('summary', {}, '细节'), rows(...kids));
  const card = (...kids) => h('div', { class: 'list' }, h('div', { class: 'item' }, rows(...kids)));
  const out = h('span', { class: 'help', style: 'margin:0', 'aria-live': 'polite' });

  // ---------- 用什么读 ----------
  const ENGINES = [['system', '系统自带的语音（免费、不联网）'], ['local', '本机模型（直接调用，不用开别的程序）'], ['voicestudio', '本机的 VoiceStudio（要开着）'], ['http', '自己的语音服务（GPT-SoVITS 等）'], ['openai', 'OpenAI 语音接口（要 key，按字数收费）']];
  const L = S.local || {}, lp = L.paths || {}, kinds = L.kinds || [], K = kinds.find(k => k.id === lp.kind) || kinds[0] || { id: 'cosyvoice', name: 'CosyVoice', folder: 'CosyVoice 文件夹' };
  const setL = patch => set({ local: patch });
  // 每种本机模型：文件夹怎么填、模型怎么填、音色里哪几项对它有用
  const KIND = {
    cosyvoice: { folderHint: '里面有 cosyvoice、pretrained_models 的那个文件夹', folderTip: 'CosyVoice 的源码文件夹。装过 VoiceStudio 的 CosyVoice 引擎的话，就是它数据文件夹里的 engines\\cosyvoice\\CosyVoice。', modelHint: '留空 = pretrained_models 里最新的一个', uses: ['instruct', 'ref_text'] },
    indextts: { folderHint: '里面有 indextts、checkpoints 的那个文件夹', folderTip: 'index-tts 的源码文件夹，模型放在它的 checkpoints 里。', modelHint: '留空 = 文件夹里的 checkpoints', uses: ['instruct'], instructTip: 'IndexTTS2 把这句话当成情绪描述，照着它的情绪读。', needRef: true },
    voxcpm: { folderHint: '留空也行：下面「细节」里直接填 Python', folderTip: 'VoxCPM 是用 pip 装的，这里填装了它的那个环境所在的文件夹（里面有 .venv），只用来找 Python。', modelHint: '模型文件夹，或 Hugging Face 上的名字；留空 = openbmb/VoxCPM2', modelTip: '填本机的模型文件夹就不联网。留空或填 Hugging Face 上的名字的话，第一次用会联网下载模型。', modelUp: true, uses: ['ref_text'], refTextTip: '填参考音里说的那句话：VoxCPM 会接着参考音往下说，音色更像。不填就只学参考音的音色。' },
    custom: { folderHint: '留空也行', folderTip: '会用 --repo 传给你的脚本，用不用随它。', modelHint: '留空也行', modelTip: '会用 --model 传给你的脚本。', uses: ['instruct', 'ref_text'] },
  }[K.id] || {};
  const localState = (L.problems || []).length ? L.problems.join('；')
    : L.ready ? `模型加载好了（${L.info.model}，${L.info.device === 'cuda' ? '显卡' : 'CPU'}，加载用了 ${L.info.loadSeconds} 秒）`
    : L.loading ? '模型加载中…（半分钟到一两分钟）' : L.lastError ? `没起来：${L.lastError}` : '模型还没加载（读第一句时加载）';
  const localBad = (L.problems || []).length || (!L.ready && !L.loading && L.lastError);
  const modelField = () => field('模型', inp(c.local.model, v => setL({ model: v }), { placeholder: KIND.modelHint || '' }), null, KIND.modelTip || null);
  const localBox = () => [
    field('模型', sel('哪种模型', K.id, kinds.map(k => [k.id, k.name]), v => setL({ kind: v })), null,
      '桌宠自己起一个常驻的进程，模型只加载一次，之后每句只花合成的时间；长的话拆成几句，第一句好了就先读。\n只在这台电脑上跑，参考音不往外发。\n换一种模型，上一种填的文件夹会记着，换回来不用重填。\n列表里没有的模型：选「自己的脚本」，写一个小脚本把它接进来。'),
    K.script ? field('脚本', inp(c.local.script, v => setL({ script: v }), { placeholder: '一个 .py 文件的完整路径' }), null,
      '自己写的 Python 脚本：从标准输入一行一行收要读的话（JSON），把声音从标准输出发回来。\n协议写在桌宠自带的 plugins/speech/tts/sidecar/tts_server.py 开头，照着它写就能接任何模型。') : null,
    field(K.folder, inp(c.local.repo, v => setL({ repo: v }), { placeholder: KIND.folderHint || '' }), null, KIND.folderTip || null),
    KIND.modelUp ? modelField() : null,
    field('状态', [h('span', { class: 'muted', 'data-note': 'status', style: localBad ? 'color:var(--err)' : '' }, localState),
      btn('secondary', L.running ? '重新加载模型' : '现在加载', async () => { await call('localRestart'); redraw(); })]),
    more('local',
      field('Python', inp(c.local.python, v => setL({ python: v }), { placeholder: lp.python || '' }), null, '装了这个模型的依赖的那个 Python。不填就用上面那个文件夹里的 .venv，没有再用系统的 python。'),
      KIND.modelUp ? null : modelField(),
      check(c.local.preload, '打开桌宠就把模型加载好', e => setL({ preload: e.target.checked }), '关掉的话，读第一句时才加载，那一句要多等一会儿。'),
      h('label', { class: 'check', style: 'margin:0' }, '空闲', h('input', { type: 'number', class: 'num', min: 0, max: 600, value: c.local.idleMinutes || 0, 'aria-label': '空闲多少分钟后放掉模型', onchange: e => setL({ idleMinutes: Math.max(0, Number(e.target.value) || 0) }) }), '分钟后把模型放掉', info('把显存让出来（比如要打游戏）。0 = 一直留着。放掉以后再读，第一句要重新加载。')))];
  const engineBox = c.engine === 'local' ? localBox()
    : c.engine === 'voicestudio' ? [field('VoiceStudio 地址', inp(c.voicestudio.url, v => set({ voicestudio: { url: v } }), { placeholder: 'http://127.0.0.1:3900' }), null, 'VoiceStudio 桌面程序的后台，默认端口 3900。只能连本机。VoiceStudio 要开着；刚打开时第一句要等模型加载（一分钟左右）。')]
    : c.engine === 'http' ? [field('地址模板', inp(c.http.url, v => set({ http: { url: v } }), { placeholder: 'http://127.0.0.1:9880/?text={text}&text_language=zh' }), null, '{text} 会换成要读的话。GPT-SoVITS 的 api.py 默认就是上面这样；别的服务按它的说明写。要返回音频（wav / mp3）。')]
    : c.engine === 'openai' ? [field('接口地址', inp(c.openai.base, v => set({ openai: { base: v } })), null, '用 OpenAI 官方的就不用改；中转站填它给的地址（以 /v1 结尾）。'),
        field('Key 的变量名', inp(c.openai.keyEnv, v => set({ openai: { keyEnv: v } })), null, '和「模型」页的连接一样：只填变量名。key 可以在那里的 OpenAI 连接里直接填（加密存在这台电脑），也可以放环境变量。'),
        field('模型', inp(c.openai.model, v => set({ openai: { model: v } })))]
    : [];

  // ---------- 音色 ----------
  const zh = S.voices.filter(v => /^zh|^yue|^cmn/i.test(v.lang)), others = S.voices.filter(v => !zh.includes(v));
  const voiceSel = id => h('select', { 'aria-label': '语音', onchange: e => set({ voices: { [id]: e.target.value } }) },
    h('option', { value: '' }, '系统默认的中文语音'), [...zh, ...others].map(v => h('option', { value: v.name, selected: (c.voices[id] || '') === v.name }, `${v.name}（${v.lang}）`)));
  // 本机模型和 VoiceStudio 都是照参考音克隆：人设文件夹里有整套参数，下面几项自己填了的优先
  const cloneBox = (key, uses, tips = {}) => {
    const v = c[key], put = patch => set({ [key]: patch }), blank = v.dir ? '留空 = 用人设文件夹里的' : '';
    const detail = [uses.includes('ref_text') ? field('参考音念的字', inp(v.ref_text, x => put({ ref_text: x }), { placeholder: blank }), null, tips.refText || '填参考音里说的那句话，音色学得更像（写了语气描述时不用它）。') : null,
      field('seed', inp(v.seed, x => put({ seed: x }), { placeholder: blank || '留空 = 每次随机' }), null, '同一个数字，同一句话读出来的语气更稳定。')].filter(Boolean);
    return [field('人设文件夹', inp(v.dir, x => put({ dir: x }), { placeholder: '比如 E:\\AI\\xiaoke-persona' }), null, '音色用这个文件夹里 desk-pet.json 的配音参数（和主播用的同一套）。下面几项留空就全用它的。'),
      field('参考音', inp(v.ref_audio, x => put({ ref_audio: x }), { placeholder: blank || '本机 wav 文件的完整路径' }), null, '几秒到十几秒的一段干净人声，模型照着它的音色读。' + (tips.noRef || '')),
      uses.includes('instruct') ? field('语气描述', inp(v.instruct, x => put({ instruct: x }), { placeholder: blank || '比如：请用温柔又有活力的语气说这句话。' }), null, tips.instruct || null) : null,
      more(key + 'Voice', ...detail)];
  };
  const voiceBox = c.engine === 'system' ? [S.voices.length ? null : h('div', { class: 'help', style: 'margin:0' }, '还没读到系统语音列表（第一次打开要等一两秒，点一下「试读」再回来看）。Windows 在「设置 → 时间和语言 → 语音」里能装更多语音。'),   // ui-note: empty
      ...S.pets.map(p => field(`${p.name}的声音`, voiceSel(p.id)))]
    : c.engine === 'local' ? cloneBox('local', KIND.uses || [], { instruct: KIND.instructTip, refText: KIND.refTextTip, noRef: KIND.needRef ? '' : '\n不填就用模型自带的声音。' })
    : c.engine === 'voicestudio' ? cloneBox('voicestudio', ['instruct'])
    : c.engine === 'openai' ? [field('声音', inp(c.openai.voice, v => set({ openai: { voice: v } })), null, '比如 alloy、nova、shimmer、coral。')]
    : null;

  // ---------- 怎么放 ----------
  const devices = [...new Set([...(S.outputs || []), ...(c.output ? [c.output] : [])])];
  const playBox = [
    field('从哪个设备出来', h('select', { 'aria-label': '声音从哪里出来', onchange: e => set({ output: e.target.value }) },
      h('option', { value: '', selected: !c.output }, '系统默认的设备'), ...devices.map(n => h('option', { value: n, selected: c.output === n }, (S.outputs || []).includes(n) ? n : `${n}（现在没连着）`))), null,
      '只让她的声音从这个设备出来，电脑别的声音照旧。比如把 Echo 当蓝牙音箱连上后选它，她就从 Echo 里说话。\n系统自带的语音没法单独指定设备，会跟着系统默认的走；别的几种都可以。\n选的设备断开了，就先从系统默认的设备放。'),
    field('语速', h('input', { type: 'number', class: 'num', min: 0.5, max: 2, step: 0.1, value: c.rate, 'aria-label': '语速', onchange: e => set({ rate: Number(e.target.value) || 1 }) })),
    field('音量', h('input', { type: 'range', min: 0, max: 1, step: 0.05, value: c.volume, 'aria-label': '音量', style: 'width:220px', onchange: e => set({ volume: Number(e.target.value) }) })),
    field('排队', [h('span', {}, '最多排'), h('input', { type: 'number', class: 'num', min: 1, max: 8, value: c.queue || 1, 'aria-label': '最多排几句', onchange: e => set({ queue: Math.min(8, Math.max(1, Math.round(Number(e.target.value)) || 1)) }) }), h('span', {}, '句')], null,
      '正在读的那句之外，后面最多再排这么多句；新的来了挤掉最旧的。排得少，她说的话和你听到的不会差太远。'),
    field('', check(c.waitGen, '声音生成好之前，她不想后面的话', e => set({ waitGen: e.target.checked }), '这句的声音还在生成、或者后面还排着没读的，她就先不自己找话说，角色之间也不闲聊。你找她聊天照常回。')),
    h('div', { class: 'controls' }, btn('secondary', '试读一句', async e => { const b = e.currentTarget; b.disabled = true; out.style.color = ''; out.textContent = '读着…'; const r = await call('test', {}); out.textContent = r.text; out.style.color = r.ok ? 'var(--ok)' : 'var(--err)'; b.disabled = false; }, 'play'), out),
    S.lastError ? h('div', { class: 'help', style: 'color:var(--err);margin:0' }, '上次没读成：' + S.lastError) : null];

  return [h('h1', {}, '朗读'), h('p', { class: 'lead' }, '把她说的话读出来。免打扰时不读。'),
    card(check(c.enabled, '朗读她说的话', e => set({ enabled: e.target.checked })),
      field('读哪些', [radio('what', c.what === 'chat', '只读聊天时的回答', () => set({ what: 'chat' })), radio('what', c.what === 'all', '气泡里她说的都读', () => set({ what: 'all' }))], null, '「都读」包括自言自语、角色之间的闲聊、报时。程序的提示不读。')),
    h('h2', {}, '用什么读'), card(field('方式', sel('用什么读', c.engine, ENGINES, v => set({ engine: v }))), ...engineBox),
    voiceBox ? h('h2', {}, '音色') : null, voiceBox ? card(...voiceBox) : null,
    h('h2', {}, '怎么放'), card(...playBox)];
});
