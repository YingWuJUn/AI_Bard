// 朗读插件：把她说的话读出来。
//   system  系统自带的语音（Windows 的「讲述人」语音、Mac 的「朗读」语音），在一个看不见的窗口里用浏览器的 speechSynthesis 读。免费、不联网
//   openai  OpenAI 的语音接口（/audio/speech），key 和连接一样：填变量名，key 可以在「模型」页的连接里填或放环境变量
//   http    自己的语音服务（比如本机的 GPT-SoVITS）：填一个地址模板，{text} 换成要读的话，返回音频
//   voicestudio  本机的 VoiceStudio 桌面程序（要开着）
//   local   本机模型（直接调用）：自己起一个常驻的语音模型进程（CosyVoice、IndexTTS2、VoxCPM，或者自己的脚本），不用开别的程序（local.js）
// 免打扰时不读。只读她自己说的话（聊天回答；也可以选连自言自语、闲聊一起读），程序的提示不读。
const fs = require('fs');
const path = require('path');
const { writeAtomic } = require('../../../src/core/safe');
const engine = require('./engine');
const Local = require('./local');

const DEFAULTS = {
  enabled: false,
  what: 'chat',              // chat 只读聊天回答 / all 气泡里她说的话都读（自言自语、闲聊、报时）
  engine: 'system',
  rate: 1, volume: 1,
  voices: {},                // 桌宠 id → 系统语音名（空 = 系统默认的中文语音）
  openai: { base: 'https://api.openai.com/v1', keyEnv: 'OPENAI_API_KEY', model: 'gpt-4o-mini-tts', voice: 'alloy' },
  http: { url: 'http://127.0.0.1:9880/?text={text}&text_language=zh' },
  voicestudio: { url: 'http://127.0.0.1:3900', dir: '', ref_audio: '', instruct: '', seed: '' },
  // 本机模型：kind = 哪种模型（local.js 的 KINDS）；repo = 它的文件夹；python / model 不填就用文件夹里的；script = 自己的脚本（kind 是 custom 时）；
  // saved = 别的几种模型上次填的 repo / python / model / script（换回去时不用重填）；dir = 人设文件夹（音色用它的），下面几项自己填了的优先
  local: { kind: 'cosyvoice', repo: '', python: '', model: '', script: '', saved: {}, dir: '', ref_audio: '', ref_text: '', instruct: '', seed: '', preload: true, idleMinutes: 0 },
  queue: 1,                  // 正在读的那句之外，最多还排几句（新的来了挤掉最旧的）
  waitGen: true,             // 这句的声音还没生成好、或者还有排着的，她先不想后面的话（用户 2026-12-04）
  output: '',                // 从哪个声音设备放（设备名）；空 = 系统默认。系统自带的语音不受这个管
};
const MAX_CHARS = 400;   // 一次最多读这么多字，太长的截掉（省钱，也免得一直念）

module.exports = function activate(api) {
  fs.mkdirSync(api.dataDir, { recursive: true });
  const file = path.join(api.dataDir, 'config.json');
  let cfg = JSON.parse(JSON.stringify(DEFAULTS));
  try { const saved = JSON.parse(fs.readFileSync(file, 'utf8')); cfg = { ...cfg, ...saved, openai: { ...cfg.openai, ...(saved.openai || {}) }, http: { ...cfg.http, ...(saved.http || {}) }, voicestudio: { ...cfg.voicestudio, ...(saved.voicestudio || {}) }, local: { ...cfg.local, ...(saved.local || {}) }, voices: { ...(saved.voices || {}) } }; } catch {}
  const save = () => { try { writeAtomic(file, JSON.stringify(cfg, null, 2)); } catch (e) { api.log('设置没存上', e.message); } };
  let voices = [], outputs = [], lastError = '', player = null, ready = false;

  // 放声音的窗口：看不见，第一次要读的时候才开
  const ensurePlayer = () => { if (!player || !player.isOpen) { ready = false; player = api.openWindow({ id: 'player', page: 'player.html', title: '朗读', width: 320, height: 200, minWidth: 200, minHeight: 100, show: false }); } return player; };
  const clean = t => engine.clip(String(t || '').replace(/[（(][^）)]{0,40}[）)]/g, ' ').replace(/[*_#`>~]/g, '').replace(/\s+/g, ' ').trim(), MAX_CHARS);

  const fetchAudio = text => engine.fetchAudio(cfg, text);

  // 排队读，一句读完再读下一句；新的来了队伍太长就丢掉旧的
  const queue = []; let speaking = false, generating = false;
  const cap = () => Math.min(8, Math.max(1, Math.round(Number(cfg.queue)) || 1));
  // 声音还没生成好（或者还有排着没读的）：让她先别想后面的话，免得越攒越多
  const syncHush = () => { if (api.setHush) api.setHush(!!cfg.waitGen && (generating || queue.length > 0)); };
  // 本机模型、VoiceStudio 合成要好几秒：长的话拆成几句，第一句好了就读，后面的边读边生成
  const parts = line => (cfg.engine === 'local' || cfg.engine === 'voicestudio' ? engine.sentences(line) : [line]);
  async function play(line, audio, id) {
    ensurePlayer();
    for (let i = 0; i < 30 && !ready; i++) await new Promise(r => setTimeout(r, 100));   // 窗口刚开：等它加载好
    const my = ++seq; lastError = '';
    const done = new Promise(r => { pending = { seq: my, r }; setTimeout(r, 60000); });
    player.send('speak', { seq: my, text: line, audio, voice: cfg.voices[id] || cfg.voices.main || '', rate: Number(cfg.rate) || 1, volume: Number(cfg.volume) || 1, output: cfg.output || '' });
    await done; pending = null;   // 超时了也清掉（读成没读成看 lastError，窗口报错时会写上）
  }
  async function speak(text, petId, { force = false } = {}) {
    if (!force && (!cfg.enabled || (api.quiet && api.quiet()))) return;
    const t = clean(text); if (!t) return;
    queue.push({ t, petId, force }); if (queue.length > cap()) queue.splice(0, queue.length - cap());
    syncHush();
    if (speaking) return;
    speaking = true;
    try {
      while (queue.length) {
        const { t: line, petId: id, force: f } = queue.shift();
        const off = () => !f && (!cfg.enabled || (api.quiet && api.quiet()));   // 等音频的时候进了免打扰 / 关掉了朗读
        try {
          const list = parts(line);
          generating = true; syncHush();
          // 等声音的时候进了免打扰 / 关掉了朗读：不再等，马上放开（晚到的声音不要了）
          const my = epoch, gone = new Promise(r => { wake = () => r(GONE); });
          let next = fetchAudio(list[0]); next.catch(() => {});
          for (let i = 0; i < list.length; i++) {
            let audio = await Promise.race([next, gone]);
            while (audio === GONE && my === epoch && !off()) audio = await Promise.race([next, new Promise(r => { wake = () => r(GONE); })]);
            if (audio === GONE || my !== epoch) break;
            // 这一句开始读的同时，下一句已经在生成了
            next = i + 1 < list.length ? fetchAudio(list[i + 1]) : null;
            if (next) next.catch(() => {}); else { generating = false; syncHush(); }
            if (off()) break;
            await play(list[i], audio, id);
            if (stopped) { stopped = false; break; }
          }
        } catch (e) { lastError = e.message; api.log('朗读失败', e.message); }
        wake = null; generating = false; syncHush();
      }
    } finally { speaking = false; generating = false; syncHush(); }
  }
  const GONE = Symbol('gone'); let epoch = 0, wake = null;   // epoch：免打扰一开就加一，正在等声音的那段作废；wake：叫醒正在等声音的那一步
  let stopped = false;   // 免打扰把正在读的掐了：这段剩下的几句也不读了
  let pending = null, seq = 0;   // pending：正在读的那一句 { seq, r }；窗口回报时对一下 seq，上一句迟到的回报不算
  const settle = n => { if (pending && (n == null || n === pending.seq)) { const { r } = pending; pending = null; r(); } };

  api.on('reply', d => { if (cfg.what === 'chat' && d && d.say) speak(d.say.join('，'), d.pet); });
  // 别的插件刚用 tts:speak 读过的话，紧接着冒出同一句气泡时不再读一遍（语音助手先发朗读、再冒气泡）
  let forced = { text: '', at: 0 };
  const justForced = t => forced.text && Date.now() - forced.at < 10000 && clean(t).startsWith(clean(forced.text).slice(0, 40));
  api.on('said', d => { if (cfg.what === 'all' && d && !d.system && !justForced(d.text)) speak(d.text, d.pet); });
  // 别的插件（直播、语音助手）要她用电脑的扬声器读一句：api.emit('tts:speak', { text, pet })
  api.on('tts:speak', d => { if (d && d.text) { forced = { text: String(d.text), at: Date.now() }; speak(d.text, d.pet || 'main', { force: true }); } });
  api.on('quiet', ({ on }) => { if (on) { queue.length = 0; epoch++; if (wake) wake(); stopped = speaking && !generating; if (player && player.isOpen) player.send('stop', null); syncHush(); } });

  // 窗口那边调过来的
  api.handle('voices', list => { ready = true; if (Array.isArray(list)) voices = list.filter(v => v && typeof v.name === 'string').slice(0, 300).map(v => ({ name: v.name, lang: String(v.lang || ''), local: !!v.local })); return true; });
  api.handle('outputs', list => { if (Array.isArray(list)) outputs = [...new Set(list.filter(x => typeof x === 'string' && x).map(x => x.slice(0, 200)))].slice(0, 50); return true; });
  api.handle('outputMissing', name => { lastError = `没找到「${String(name || '').slice(0, 80)}」，先用系统默认的设备放了（蓝牙音箱断开了？）`; return true; });
  api.handle('ended', n => { settle(Number.isFinite(n) ? n : null); return true; });
  api.handle('error', e => { const n = e && typeof e === 'object' ? e.seq : null; if (n != null && pending && n !== pending.seq) return true; lastError = String((e && typeof e === 'object' ? e.msg : e) || '').slice(0, 200); settle(n); return true; });

  // 设置页
  api.addSettingsPage({ id: 'main', title: '朗读', icon: 'speaker', script: 'page.js' });
  api.handle('state', () => { if (!voices.length) ensurePlayer(); if (player && player.isOpen) player.send('outputs', null); return { cfg, voices, outputs, lastError, pets: api.pets.list().map(p => ({ id: p.id, name: p.name })), local: { ...Local.status(), paths: Local.paths(cfg.local), problems: cfg.engine === 'local' ? Local.problems(cfg.local) : [], kinds: Object.entries(Local.KINDS).map(([id, k]) => ({ id, name: k.name, folder: k.folder, needRepo: k.needRepo, script: !!k.script })) } }; });
  api.handle('setConfig', patch => {
    for (let [k, v] of Object.entries(patch || {})) {
      if (!(k in DEFAULTS)) continue;
      if (k === 'local' && v) v = localPatch(v);
      if (k === 'openai' || k === 'http' || k === 'voices' || k === 'voicestudio' || k === 'local') cfg[k] = { ...cfg[k], ...(v || {}) };
      else cfg[k] = v;
    }
    save(); if (wake) wake(); syncHush();
    // 换了模型种类或文件夹：原来那个进程不再对得上，先停掉（它占着好几 GB 显存），新的填好了才起
    if (cfg.engine !== 'local' || !Local.fits(cfg.local)) Local.stop();
    if (cfg.engine === 'local' && ('local' in (patch || {}) || 'engine' in (patch || {}))) preload();
    return cfg;
  });
  // 换一种本机模型：现在这种填的文件夹、Python、模型先记下来，换成那一种上次填的（没填过就是空的）
  const PER_KIND = ['repo', 'python', 'model', 'script'];
  function localPatch(v) {
    v = { ...v }; delete v.saved;
    if (!('kind' in v)) return v;
    if (!Local.KINDS[v.kind] || v.kind === Local.kindOf(cfg.local)) { delete v.kind; return v; }
    const saved = { ...(cfg.local.saved || {}), [Local.kindOf(cfg.local)]: Object.fromEntries(PER_KIND.map(k => [k, cfg.local[k] || ''])) };
    return { ...Object.fromEntries(PER_KIND.map(k => [k, ''])), ...(saved[v.kind] || {}), ...v, saved };
  }
  // 本机模型：打开桌宠就先把模型加载好（要二三十秒），第一句就不用等加载
  function preload() {
    if (cfg.engine !== 'local' || !cfg.local.preload || Local.problems(cfg.local).length) return;
    try { Local.start(cfg.local, engine.localVoice(cfg)); } catch (e) { api.log('语音模型没起来', e.message); }
  }
  Local.onChange(() => { try { api.refreshSettings(); } catch {} });
  preload();
  api.handle('localRestart', () => { Local.stop(); try { Local.start(cfg.local, engine.localVoice(cfg)); return { ok: true }; } catch (e) { return { ok: false, text: e.message }; } });
  api.handle('test', async ({ text } = {}) => { lastError = ''; await speak(text || '你好，我是小克。这样读听得清楚吗？', 'main', { force: true }); return { ok: !lastError, text: lastError || '读完了' }; });
};

module.exports.DEFAULTS = DEFAULTS;   // 给测试用（scripts/test-decided-defaults.js）
