// 朗读插件：把她说的话读出来。
//   system  系统自带的语音（Windows 的「讲述人」语音、Mac 的「朗读」语音），在一个看不见的窗口里用浏览器的 speechSynthesis 读。免费、不联网
//   openai  OpenAI 的语音接口（/audio/speech），key 和连接一样：填变量名，key 可以在「连接」页填或放环境变量
//   http    自己的语音服务（比如本机的 GPT-SoVITS）：填一个地址模板，{text} 换成要读的话，返回音频
// 免打扰时不读。只读她自己说的话（聊天回答；也可以选连自言自语、闲聊一起读），程序的提示不读。
const fs = require('fs');
const path = require('path');
const { writeAtomic } = require('../../../src/core/safe');
const engine = require('./engine');

const DEFAULTS = {
  enabled: false,
  what: 'chat',              // chat 只读聊天回答 / all 气泡里她说的话都读（自言自语、闲聊、报时）
  engine: 'system',
  rate: 1, volume: 1,
  voices: {},                // 桌宠 id → 系统语音名（空 = 系统默认的中文语音）
  openai: { base: 'https://api.openai.com/v1', keyEnv: 'OPENAI_API_KEY', model: 'gpt-4o-mini-tts', voice: 'alloy' },
  http: { url: 'http://127.0.0.1:9880/?text={text}&text_language=zh' },
  voicestudio: { url: 'http://127.0.0.1:3900', dir: '', ref_audio: '', instruct: '', seed: '' },
  output: '',                // 从哪个声音设备放（设备名）；空 = 系统默认。系统自带的语音不受这个管
};
const MAX_CHARS = 400;   // 一次最多读这么多字，太长的截掉（省钱，也免得一直念）

module.exports = function activate(api) {
  fs.mkdirSync(api.dataDir, { recursive: true });
  const file = path.join(api.dataDir, 'config.json');
  let cfg = JSON.parse(JSON.stringify(DEFAULTS));
  try { const saved = JSON.parse(fs.readFileSync(file, 'utf8')); cfg = { ...cfg, ...saved, openai: { ...cfg.openai, ...(saved.openai || {}) }, http: { ...cfg.http, ...(saved.http || {}) }, voicestudio: { ...cfg.voicestudio, ...(saved.voicestudio || {}) }, voices: { ...(saved.voices || {}) } }; } catch {}
  const save = () => { try { writeAtomic(file, JSON.stringify(cfg, null, 2)); } catch (e) { api.log('设置没存上', e.message); } };
  let voices = [], outputs = [], lastError = '', player = null, ready = false;

  // 放声音的窗口：看不见，第一次要读的时候才开
  const ensurePlayer = () => { if (!player || !player.isOpen) { ready = false; player = api.openWindow({ id: 'player', page: 'player.html', title: '朗读', width: 320, height: 200, minWidth: 200, minHeight: 100, show: false }); } return player; };
  const clean = t => String(t || '').replace(/[（(][^）)]{0,40}[）)]/g, ' ').replace(/[*_#`>~]/g, '').replace(/\s+/g, ' ').trim().slice(0, MAX_CHARS);

  const fetchAudio = text => engine.fetchAudio(cfg, text);

  // 排队读，一句读完再读下一句；新的来了队伍太长就丢掉旧的
  const queue = []; let speaking = false;
  async function speak(text, petId, { force = false } = {}) {
    if (!force && (!cfg.enabled || (api.quiet && api.quiet()))) return;
    const t = clean(text); if (!t) return;
    queue.push({ t, petId, force }); if (queue.length > 4) queue.splice(0, queue.length - 4);
    if (speaking) return;
    speaking = true;
    try {
      while (queue.length) {
        const { t: line, petId: id, force: f } = queue.shift();
        try {
          const audio = await fetchAudio(line);
          if (!f && (!cfg.enabled || (api.quiet && api.quiet()))) continue;   // 等音频的时候进了免打扰 / 关掉了朗读
          ensurePlayer();
          for (let i = 0; i < 30 && !ready; i++) await new Promise(r => setTimeout(r, 100));   // 窗口刚开：等它加载好
          const my = ++seq; lastError = '';
          const done = new Promise(r => { pending = { seq: my, r }; setTimeout(r, 60000); });
          player.send('speak', { seq: my, text: line, audio, voice: cfg.voices[id] || cfg.voices.main || '', rate: Number(cfg.rate) || 1, volume: Number(cfg.volume) || 1, output: cfg.output || '' });
          await done; pending = null;   // 超时了也清掉（读成没读成看 lastError，窗口报错时会写上）
        } catch (e) { lastError = e.message; api.log('朗读失败', e.message); }
      }
    } finally { speaking = false; }
  }
  let pending = null, seq = 0;   // pending：正在读的那一句 { seq, r }；窗口回报时对一下 seq，上一句迟到的回报不算
  const settle = n => { if (pending && (n == null || n === pending.seq)) { const { r } = pending; pending = null; r(); } };

  api.on('reply', d => { if (cfg.what === 'chat' && d && d.say) speak(d.say.join('，'), d.pet); });
  // 别的插件刚用 tts:speak 读过的话，紧接着冒出同一句气泡时不再读一遍（语音助手先发朗读、再冒气泡）
  let forced = { text: '', at: 0 };
  const justForced = t => forced.text && Date.now() - forced.at < 10000 && clean(t).startsWith(clean(forced.text).slice(0, 40));
  api.on('said', d => { if (cfg.what === 'all' && d && !d.system && !justForced(d.text)) speak(d.text, d.pet); });
  // 别的插件（直播、语音助手）要她用电脑的扬声器读一句：api.emit('tts:speak', { text, pet })
  api.on('tts:speak', d => { if (d && d.text) { forced = { text: String(d.text), at: Date.now() }; speak(d.text, d.pet || 'main', { force: true }); } });
  api.on('quiet', ({ on }) => { if (on) { queue.length = 0; if (player && player.isOpen) player.send('stop', null); } });

  // 窗口那边调过来的
  api.handle('voices', list => { ready = true; if (Array.isArray(list)) voices = list.filter(v => v && typeof v.name === 'string').slice(0, 300).map(v => ({ name: v.name, lang: String(v.lang || ''), local: !!v.local })); return true; });
  api.handle('outputs', list => { if (Array.isArray(list)) outputs = [...new Set(list.filter(x => typeof x === 'string' && x).map(x => x.slice(0, 200)))].slice(0, 50); return true; });
  api.handle('outputMissing', name => { lastError = `没找到「${String(name || '').slice(0, 80)}」，先用系统默认的设备放了（蓝牙音箱断开了？）`; return true; });
  api.handle('ended', n => { settle(Number.isFinite(n) ? n : null); return true; });
  api.handle('error', e => { const n = e && typeof e === 'object' ? e.seq : null; if (n != null && pending && n !== pending.seq) return true; lastError = String((e && typeof e === 'object' ? e.msg : e) || '').slice(0, 200); settle(n); return true; });

  // 设置页
  api.addSettingsPage({ id: 'main', title: '朗读', icon: 'speaker', script: 'page.js' });
  api.handle('state', () => { if (!voices.length) ensurePlayer(); if (player && player.isOpen) player.send('outputs', null); return { cfg, voices, outputs, lastError, pets: api.pets.list().map(p => ({ id: p.id, name: p.name })) }; });
  api.handle('setConfig', patch => {
    for (const [k, v] of Object.entries(patch || {})) {
      if (!(k in DEFAULTS)) continue;
      if (k === 'openai' || k === 'http' || k === 'voices' || k === 'voicestudio') cfg[k] = { ...cfg[k], ...(v || {}) };
      else cfg[k] = v;
    }
    save(); return cfg;
  });
  api.handle('test', async ({ text } = {}) => { lastError = ''; await speak(text || '你好，我是小克。这样读听得清楚吗？', 'main', { force: true }); return { ok: !lastError, text: lastError || '读完了' }; });
};
