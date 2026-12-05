// 主播插件（原来叫「直播」，用户 2026-12-04 改名；插件 id 和数据文件夹还是 live）。
// 主播模式：她边做事边说自己在干什么（activity.js 收工作室、番茄钟、星露谷的动静，games.js 收爬塔、跑团的）。
// 不接直播间（source: 'none'）时话说在桌面上：气泡 + 「朗读」的声音。
// 接直播间时：弹幕从「弹幕源」进来（弹幕姬转发、B 站直播开放平台，或者控制台里的彩排弹幕），
// 导播（director.js）挑着回，画面网页（overlay.js）给 OBS 当浏览器源，语音用「朗读」插件的引擎。
// 开播、关播永远是用户自己在直播姬 / OBS 里点；插件只读弹幕，不发弹幕、不发动态。
const fs = require('fs');
const path = require('path');
const { writeAtomic } = require('../../src/core/safe');
const { getEnv } = require('../../src/core/env');
const { makeDirector, DEFAULTS: DIRECTOR_DEFAULTS } = require('./director');
const { makeOverlay } = require('./overlay');
const bili = require('./bili');
const ttsEngine = require('../speech/tts/engine');
const rehearsal = require('./rehearsal');
const { makeCrowd } = require('./crowd');
const { readPack } = require('./pack');
const { spireContext, spireEvents, trpgContext, trpgLine } = require('./games');
const { makeMusic, DEFAULTS: MUSIC_DEFAULTS } = require('./music');
const { makeActivity } = require('./activity');

const DEFAULTS = {
  pet: 'main',
  source: 'none',               // none 不接直播间，只在桌面上解说 / forward 弹幕姬、OBS 插件转发过来 / rehearsal 彩排（控制台里自己打弹幕）/ bili B 站直播开放平台
  // 解说她手头在干什么：工作室接了任务、交了任务，番茄钟换段，开始玩星露谷这些时候说一句；手头有事、又有一阵没说话时说说做到哪了。
  // 爬塔、跑团在下面各有各的开关
  narrate: { on: true, studio: true, pomodoro: true, stardew: true },
  forward: { ws: '' },          // 转发工具要是开了 WebSocket（比如 ws://127.0.0.1:xxxx），填这里她去连；不填就等工具 POST 过来
  port: 47330,
  token: '',                    // 画面网页地址里的口令（第一次生成后不变，OBS 里填一次就行）
  voice: 'tts',                 // tts 用「朗读」插件选的语音 / pack 用人设文件夹 desk-pet.json 里的音色（VoiceStudio）/ off 只出字幕
  voiceDb: -3,                  // 语音音量（分贝，0 = 原样；用户 2026-11-27 要 -3dB）
  bubble: false,                // 桌面上的她也冒气泡
  quietPet: true,               // 开播时桌面上的角色先藏起来，朗读、自言自语、闲聊这些都停（免打扰），下播恢复
  diary: true,                  // 下播后写一篇直播日记
  bili: { appId: '', code: '', keyEnv: 'BILI_ACCESS_KEY_ID', secretEnv: 'BILI_ACCESS_KEY_SECRET', base: bili.BASE },
  auto: { on: false, every: 8, ai: false, model: { adapter: '', model: '' } },// 彩排时自动冒假弹幕，几秒一条；ai：让模型扮观众，看着刚才的对话和游戏打弹幕（model 空 = 她的待机模型）
  model: { adapter: '', model: '', effort: '' },   // 直播回弹幕用的模型（空 = 用她自己的语言模型；冷场找话题也用它）
  spire: { on: true, say: true, react: true },   // 联动爬塔：开着爬塔时，她知道游戏里的情况（回弹幕时带上），say 把她在游戏里说的话也念给观众，react 出了大事（Boss 战、打赢、血量危险、换幕）点评一句
  trpg: { on: true, say: true, react: true },    // 联动跑团：同上；她当 KP 或调查员时的台词念出来，大成功、大失败、疯狂、倒下、开场和结局点评一句
  persona: { dir: '' },
  live2d: { model: '', core: '', moods: {}, instruments: {}, scale: 1, lip: 1 },   // Live2D：model 填 .model3.json 的位置，core 填 live2dcubismcore.min.js 的位置；空 = 用立绘。moods：表情名 → 模型里的表情（不填按名字猜）；instruments：表情名 → 乐器（0/1/2/3 或 none/lute/lyre/violin）         // 自己的设定文件夹（比如私人的人设仓库）：里面的 desk-pet.json 写直播用哪些人设文件、配音参数；空 = 用角色包里的人设
  // 直播间（OBS 浏览器源 /room，1920×1080）：title 正上方的大标题，sub 标题下面一行小字，bg 夜晚背景图、bgDay 白天背景图（png/jpg/webp，空 = 深色木纹底；只填一张就一直用那张），
  // night 几点换夜晚、day 几点换白天（按这台电脑的时间）
  // pose：bust 放大的半身像（默认）/ stage 全身站在舞台上
  room: { title: '吟游诗人小克的酒馆', sub: '今天也在爬塔', bg: '', bgDay: '', night: '18:00', day: '06:00', pose: 'bust' },
  // 音乐：开播后在直播间页面里放本机曲库的 BGM，她说话时压低；开着爬塔时战斗、Boss、商店、篝火各放各的（曲库里的子文件夹）。不开放点歌
  music: { ...MUSIC_DEFAULTS },
  director: {},
};

module.exports = function activate(api) {
  fs.mkdirSync(api.dataDir, { recursive: true });
  const file = path.join(api.dataDir, 'config.json');
  let cfg = JSON.parse(JSON.stringify(DEFAULTS));
  try { const s = JSON.parse(fs.readFileSync(file, 'utf8')); cfg = { ...cfg, ...s, bili: { ...cfg.bili, ...(s.bili || {}) }, forward: { ...cfg.forward, ...(s.forward || {}) }, model: { ...cfg.model, ...(s.model || {}) }, persona: { ...cfg.persona, ...(s.persona || {}) }, spire: { ...cfg.spire, ...(s.spire || {}) }, narrate: { ...cfg.narrate, ...(s.narrate || {}) }, trpg: { ...cfg.trpg, ...(s.trpg || {}) }, live2d: { ...cfg.live2d, ...(s.live2d || {}) }, room: { ...cfg.room, ...(s.room || {}) }, music: { ...cfg.music, ...(s.music || {}) }, auto: { ...cfg.auto, ...(s.auto || {}) }, director: { ...(s.director || {}) } }; } catch {}
  if (!cfg.token) cfg.token = require('crypto').randomBytes(9).toString('base64url');
  const save = () => { try { writeAtomic(file, JSON.stringify(cfg, null, 2)); } catch (e) { api.log('主播设置没存上', e.message); } };
  save();

  const pet = () => api.pets.get(cfg.pet) || api.pets.get('main');
  const charOf = p => { try { return p.character(); } catch { return null; } };
  const moodFiles = () => { const c = charOf(pet()); return c ? Object.fromEntries(Object.entries(c.moods || {}).map(([k, v]) => [k, v.file])) : {}; };
  // 模板句的「happy」这类状态名换成她真有的表情
  const realMood = m => { const c = charOf(pet()); if (!c) return m; if (c.moods && c.moods[m]) return m; return (c.states && c.states[m]) || (c.states && c.states.talk) || m; };

  // ---------- Live2D ----------
  // 模型文件夹不进程序（一般是自己做的形象）：设置里填 .model3.json 的位置；Cubism Core 也是自己下载的
  let l2dCache = null;
  function l2d() {
    const file = String((cfg.live2d && cfg.live2d.model) || '').trim();
    if (!file) return null;
    let st; try { st = fs.statSync(file); } catch { return { error: '找不到模型文件' }; }
    if (!/\.model3\.json$/i.test(file)) return { error: '模型要填 .model3.json 文件' };
    const key = file + '|' + st.mtimeMs + '|' + cfg.live2d.core;
    if (l2dCache && l2dCache.key === key) return l2dCache;
    let j; try { j = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')); } catch (e) { return { error: '模型文件读不懂：' + e.message }; }
    const refs = (j && j.FileReferences) || {};
    const core = String(cfg.live2d.core || '').trim();
    l2dCache = {
      key, dir: path.dirname(file), core, file: path.basename(file),
      expressions: (refs.Expressions || []).map(e => String(e.Name || '')).filter(Boolean),
      motions: Object.keys(refs.Motions || {}),
      error: !core ? '还没填 Cubism Core（live2dcubismcore.min.js）的位置' : !fs.existsSync(core) ? '找不到 Cubism Core 文件' : '',
    };
    return l2dCache;
  }
  // 她的表情名（立绘的名字，比如「开怀大笑」）→ 模型里的表情。先看设置里的对照表，再按名字猜
  // 每组：她的表情名像这样 → 模型里叫这些名字的表情（中英文都认，按顺序找第一个有的）
  const GUESS = [
    [/星星|期待|崇拜/, /starry|星星/i], [/嚎啕|大哭|含泪/, /cry|哭/i], [/委屈|难过|失落|叹气|伤心/, /sad|悲伤|难过|cry|哭/i],
    [/害羞|不好意思/, /shy|害羞|blush|脸红/i], [/脸红/, /blush|脸红|shy|害羞/i], [/惊讶|吃惊/, /surpris|惊讶|panic|慌张/i],
    [/担心|害怕|慌|吓/, /panic|慌张|surpris|惊讶/i], [/暴怒|生气/, /angry|生气|fume|气鼓鼓/i], [/鼓腮|嫌弃|哼/, /fume|气鼓鼓|angry|生气/i],
    [/晕|迷糊|疑惑/, /dizzy|晕/i], [/困|睡|累|哈欠/, /sleepy|困/i], [/阴沉|郁闷|失望/, /gloom|阴沉|sad|悲伤/i],
    [/开怀|大笑|开心|得意|斗志|眨眼|兴奋/, /happy|开心|smile|微笑/i], [/微笑|平静|笑/, /smile|微笑|happy|开心/i],
  ];
  function exprFor(mood) {
    const L = l2d(); if (!L || !L.expressions || !L.expressions.length || !mood) return '';
    const has = n => L.expressions.find(e => e.toLowerCase() === String(n).toLowerCase()) || '';
    const set = (cfg.live2d.moods || {})[mood];
    if (set != null) return set === '' ? '' : has(set);
    if (has(mood)) return has(mood);
    for (const [re, names] of GUESS) {
      if (!re.test(mood)) continue;
      const src = names.source.split('|');
      for (const n of src) { const hit = L.expressions.find(e => new RegExp(n, 'i').test(e)); if (hit) return hit; }
    }
    return '';
  }
  const l2dHello = () => { const L = l2d(); return L && L.dir && !L.error ? { model: 'l2d/' + encodeURIComponent(L.file), scale: Number(cfg.live2d.scale) || 1, lip: Number(cfg.live2d.lip) || 1, instruments: (cfg.live2d && cfg.live2d.instruments) || {} } : null; };

  // ---------- 画面网页 ----------
  const waits = new Map();   // seq → resolve：等画面念完
  // 音乐（music.js）：放什么由这边定，直播间页面只管放、放完了说一声
  const music = makeMusic({ cfg: () => cfg.music, send: m => { if (overlay) overlay.music(m); push(); }, log: t => api.log('直播音乐：' + t) });
  const overlay = makeOverlay({ moods: moodFiles, music, roomBg: t => { const r = cfg.room || {}; return (t === 'day' ? r.bgDay || r.bg : r.bg || r.bgDay) || ''; }, live2d: () => { const L = l2d(); return L && L.dir && !L.error ? { dir: L.dir, core: L.core } : null; }, token: cfg.token, log: api.log, onDanmaku: list => forwardIn(list), onClients: () => push(), onEnded: seq => { const r = waits.get(seq); if (r) { waits.delete(seq); r(); } } });
  let listenErr = '';
  overlay.listen(Number(cfg.port) || 47330).then(() => hello()).catch(e => { listenErr = e.message; api.log('直播画面网页没开起来', e.message); });
  const hello = () => { const p = pet(), c = charOf(p), r = cfg.room || {}; overlay.hello({ name: p ? p.name : '', idle: c && c.states ? c.states.idle : '', live2d: l2dHello(), room: { title: String(r.title || ''), sub: String(r.sub || ''), bg: !!String(r.bg || '').trim(), bgDay: !!String(r.bgDay || '').trim(), night: String(r.night || '18:00'), day: String(r.day || '06:00'), pose: r.pose === 'stage' ? 'stage' : 'bust' } }); };

  // 一句话：先拿语音，交给画面，等画面念完（没有画面连着就按字数等一会儿）
  async function show(line) {
    const p = pet(); const mood = realMood(line.mood || 'talk');
    if (!director.fresh(line)) return;
    // 没接直播间：话说在桌面上。先让「朗读」读（它记得刚读过这句，紧跟着的气泡不会再读一遍），再冒气泡；按字数等她说完
    if (deskMode) {
      if (cfg.voice !== 'off') api.emit('tts:speak', { text: line.text, pet: p ? p.id : 'main' });
      const ms = Math.min(20000, 1500 + [...line.text].length * 230);
      if (p) try { p.say(line.text, mood, ms + 1500); } catch {}
      await new Promise(r => { waits.set(line.seq, r); setTimeout(() => { if (waits.get(line.seq) === r) { waits.delete(line.seq); r(); } }, ms); });
      return;
    }
    let audio = null, speak = 'none';
    if (cfg.voice === 'pack') {
      const v = pack().voice;
      if (!v) director.log.push({ t: Date.now(), kind: 'err', text: '人设文件夹里没有配音参数（desk-pet.json 的 live.voice），这句只出字幕' });
      else {
        // 朗读插件选的是「本机模型（直接调用）」：这里也直接调，不用开 VoiceStudio；音色还是人设文件夹里的
        const t = readTts();
        const spec = t.engine === 'local' ? { engine: 'local', local: { ...(t.local || {}), dir: '', ref_audio: v.ref_audio || '', ref_text: v.ref_text || '', instruct: v.instruct || '', seed: v.seed == null ? '' : v.seed } } : { engine: 'voicestudio', voicestudio: v };
        try { audio = await ttsEngine.fetchAudio(spec, line.text); speak = 'audio'; }
        catch (e) { director.log.push({ t: Date.now(), kind: 'err', text: `语音没拿到：${e.message}` }); }
      }
    } else if (cfg.voice === 'tts') {
      const t = readTts();
      if (t.engine === 'openai' || t.engine === 'http' || t.engine === 'local') {
        try { audio = await ttsEngine.fetchAudio(t, line.text); speak = 'audio'; }
        catch (e) { director.log.push({ t: Date.now(), kind: 'err', text: `语音没拿到：${e.message}` }); }
      } else {
        // 系统语音：OBS 的浏览器源里多半没有，用朗读插件在电脑扬声器上读（OBS 收「桌面音频」）
        api.emit('tts:speak', { text: line.text, pet: p ? p.id : 'main' });
      }
    }
    if (!director.fresh(line)) return;   // 等语音的时候停了 / 换了一场：这句不放出去
    if (cfg.bubble && p) try { p.say(line.text, mood); } catch {}
    // 有语音就按它的实际长度等：画面早早报「念完」（没放出来、出错）也至少等够这么久，上一句真说完了下一句才去要语音
    const est = 1500 + [...line.text].length * 230, secs = audio ? wavSeconds(audio) : 0, t0 = Date.now();
    const done = new Promise(r => { waits.set(line.seq, r); setTimeout(() => { if (waits.get(line.seq) === r) { waits.delete(line.seq); r(); } }, overlay.clients ? (secs ? secs * 1000 + 8000 : est + (audio ? 30000 : 6000)) : Math.max(est, secs * 1000)); });
    overlay.line({ seq: line.seq, text: line.text, mood, expr: exprFor(mood), reply: line.reply, audio, speak, gain: Number(cfg.voiceDb) || 0 });
    await done;
    const left = secs * 1000 - (Date.now() - t0); if (left > 300 && director.view().onAir) await new Promise(r => setTimeout(r, left));
  }
  // WAV 有几秒（看文件头）；不是 WAV 就当不知道（0）
  function wavSeconds(a) {
    try {
      const b = Buffer.from(String(a.data || ''), 'base64');
      if (b.toString('ascii', 0, 4) !== 'RIFF') return 0;
      let i = 12, rate = 0;
      while (i + 8 <= b.length) {
        const id = b.toString('ascii', i, i + 4), n = b.readUInt32LE(i + 4);
        if (id === 'fmt ') rate = b.readUInt32LE(i + 16);
        if (id === 'data') return rate ? Math.min(n, b.length - i - 8) / rate : 0;
        i += 8 + n + (n & 1);
      }
    } catch {}
    return 0;
  }
  function readTts() {
    try { const t = JSON.parse(fs.readFileSync(path.join(api.dataDir, '..', 'tts', 'config.json'), 'utf8')); return { engine: 'system', rate: 1, openai: {}, http: {}, ...t }; }
    catch { return { engine: 'system', rate: 1, openai: {}, http: {} }; }
  }

  // ---------- 自己的设定文件夹（人设、配音参数） ----------
  let packCache = null;
  const pack = () => {
    const dir = String((cfg.persona && cfg.persona.dir) || '').trim();
    if (!dir) return { dir: '', text: '', files: [], voice: null, error: '' };
    packCache = readPack(dir, packCache);
    return packCache;
  };

  // ---------- 联动游戏（爬塔、跑团） ----------
  // 爬塔每次画面变了发 spire:state、她说话时发 spire:say；跑团每条记录发 trpg:log、局面变了发 trpg:state。只认当前主播这只的
  let game = null, trpg = null;
  const spireMemo = {};
  const mine = d => { const p = pet(); return d && (!d.pet || !p || d.pet === p.id); };
  const onAir = () => director.view().onAir;
  function gameContext() {
    const now = Date.now();
    // 两个都开着：最近有动静的那个放前面
    const parts = [cfg.spire.on && { t: game ? game.t : 0, text: spireContext(game, now) }, cfg.trpg.on && { t: trpg ? trpg.t : 0, text: trpgContext(trpg, now) }].filter(x => x && x.text);
    const doing = cfg.narrate.on ? activity.context(meId(), cfg.narrate) : '';
    return [...parts.sort((a, b) => b.t - a.t).map(x => x.text), doing].filter(Boolean).join('\n');
  }
  // 她手头的事（工作室、番茄钟、星露谷）：新动静交给导播说一句。这些插件自己会在桌面上冒气泡的那几句，
  // 只在接了直播间时才念（那时桌面上的她藏着，观众听不到）；只在桌面上解说时不重复
  const activity = makeActivity({ nameOf: id => (api.pets.get(id) || { name: id }).name });
  const meId = () => (pet() || {}).id || '';
  const note = text => { if (text && cfg.narrate.on && onAir()) director.ingest({ kind: 'event', text, game: 'activity' }); };
  const gameEvent = (text, which) => { if (onAir()) director.ingest({ kind: 'event', text, game: which }); };
  if (api.on) {
    api.on('spire:state', d => {
      if (!mine(d)) return;
      // 只在桌面上解说的那一场：游戏画面、状态、音乐都不往直播画面（OBS）发
      if (cfg.spire.on && !deskMode) music.scene(d.game && d.game.floor ? d.game.type : '');
      const next = { t: Date.now(), running: !!d.running, mode: d.mode || '', game: d.game || null };
      const evs = spireEvents(game, next, spireMemo);
      game = next;
      if (cfg.spire.on && !deskMode) overlay.game({ running: game.running, mode: game.mode, game: game.game });
      if (cfg.spire.on && d.running) director.touchGame();
      if (cfg.spire.on && cfg.spire.react) for (const e of evs) gameEvent(e, 'spire');
    });
    api.on('spire:status', d => { if (mine(d) && cfg.spire.on && !deskMode) overlay.status({ running: !!d.running, ind: d.ind || null, gut: d.gut || null }); });
    api.on('spire:say', d => { if (mine(d) && cfg.spire.on && cfg.spire.say && onAir() && !deskMode && d.text) director.ingest({ kind: 'game', text: d.text, mood: d.mood }); });
    api.on('studio-work', d => { const t = activity.studio(d, meId()); if (cfg.narrate.studio) note(t); });
    api.on('pomodoro', d => { const t = activity.pomodoro(d); if (cfg.narrate.pomodoro && !deskMode) note(t); });
    api.on('stardew:status', d => { const t = activity.stardew(d, meId()); if (cfg.narrate.stardew) note(t); });
    api.on('stardew:say', d => { if (mine(d) && cfg.narrate.on && cfg.narrate.stardew && onAir() && !deskMode && d.text) director.ingest({ kind: 'game', text: d.text, mood: d.mood }); });
    api.on('trpg:state', d => {
      if (!d) return;
      const p = pet(), me = p ? p.id : '';
      const pc = (d.players || []).find(x => x.id === me);
      trpg = { ...d, t: Date.now(), meIs: d.kp === me ? 'kp' : pc ? 'pc' : '', meName: pc ? pc.name : '' };
    });
    api.on('trpg:log', d => {
      if (!d || !cfg.trpg.on || !onAir()) return;
      director.touchGame();
      const p = pet(), r = trpgLine(d.entry, p ? p.id : '');
      if (!r) return;
      if (r.say && cfg.trpg.say) { if (!deskMode) director.ingest({ kind: 'game', text: r.say, mood: r.mood }); }
      else if (r.event && cfg.trpg.react) gameEvent(r.event, 'trpg');
    });
  }

  // ---------- 导播 ----------
  const director = makeDirector({
    pet,
    judge: async (state, qs) => {
      const p = pet(); if (!p || !p.models.canJudge || !p.models.canJudge()) return null;
      const q = {}; qs.forEach((text, i) => { q['c' + i] = { type: 'noul', instructions: text }; });
      const r = await p.models.judge(state, q);
      return qs.map((_, i) => Number(r && r['c' + i]) || 0);
    },
    show,
    use: () => (cfg.model && cfg.model.adapter ? { adapter: cfg.model.adapter, model: cfg.model.model || '', effort: cfg.model.effort || '' } : null),
    persona: () => pack().text,
    context: () => gameContext(),
    desk: () => deskMode,
    working: () => cfg.narrate.on && activity.busy(meId(), cfg.narrate),
    hold: () => deskMode && !!(api.hushed && api.hushed()),   // 朗读还在生成上一句、或者番茄钟专注时：先不想下一句
    cost: u => (api.costOf ? api.costOf(u.model, u.input, u.output) : null),
  }, cfg.director);
  // actAs 用 label 'live'：用量事件里 role 是 'live' 的就是直播花的；判断模型记成 judge，在直播的时候也算进来
  api.on('usage', u => { if (!u || !director.view().onAir) return; const p = pet(); if (p && u.pet !== p.id) return; if (u.role === 'live' || u.role === 'judge') director.usage(u); });

  // ---------- 弹幕源 ----------
  // 进来的弹幕、礼物先给直播间的弹幕栏看一眼（屏蔽词和想改她设定的不上屏），再交给导播
  const ROOM_KINDS = new Set(['dm', 'sc', 'gift', 'guard']);
  function take(ev) {
    const r = director.ingest(ev);
    if (ev && ROOM_KINDS.has(ev.kind)) {
      const box = ev.kind === 'dm' ? director.inbox[director.inbox.length - 1] : null;
      const hide = box && /屏蔽词|设定/.test(box.why || '');
      const text = String(ev.text || '').replace(/\s+/g, ' ').trim().slice(0, 60);
      if (!hide && (text || ev.kind !== 'dm')) overlay.dm({ kind: ev.kind, name: String((ev.user && ev.user.name) || '观众').slice(0, 20), text, gift: ev.gift || '', num: ev.num || 0, yuan: ev.yuan || 0 });
    }
    return r;
  }
  let session = null, srcStatus = 'idle', srcText = '', anchor = null, autoTimer = null, startedAt = 0;
  let deskMode = false;   // 这一场是不是「不接直播间，只在桌面上解说」（开始时定下来，中途不变）
  const setStatus = (s, text) => { srcStatus = s; srcText = text && typeof text !== 'object' ? String(text) : ''; if (s === 'live' && text && typeof text === 'object') anchor = text; push(); };
  let starting = false;   // 正在连直播间（还没算开始）：这期间不重复开始、也不让换来源
  async function goLive() {
    if (starting || director.view().onAir) return view();
    const p = pet(); if (!p) return { ok: false, text: '桌面上没有这个角色' };
    starting = true;
    try { return await goLive0(); } finally { starting = false; }
  }
  async function goLive0() {
    deskMode = cfg.source === 'none';
    if (deskMode) { setStatus('live', null); srcText = '没接直播间，她在桌面上边做边说'; }
    else if (cfg.source === 'bili') {
      const b = cfg.bili;
      const s = session = new bili.Session({
        appId: b.appId, code: b.code, keyId: getEnv(b.keyEnv), secret: getEnv(b.secretEnv), base: b.base || bili.BASE,
        onEvent: ev => take(ev), onStatus: setStatus, log: api.log,
      });
      try { const r = await s.start(); anchor = r.anchor; }
      catch (e) { if (session === s) { session = null; setStatus('error', e.message); } return { ok: false, text: e.message }; }
      if (session !== s) { try { await s.stop(); } catch {} return view(); }   // 连的时候点了「停下」：不开始了
    } else if (cfg.source === 'forward') { setStatus('live', null); srcText = cfg.forward.ws ? '在连转发工具…' : '等弹幕姬转发过来'; }
    else { setStatus('live', null); srcText = '彩排中（弹幕是你自己打的）'; }
    hello(); startedAt = Date.now();
    if (cfg.quietPet && !deskMode && api.setQuiet) api.setQuiet(true);
    director.start(); restartAuto(); connectWs();
    if (!deskMode && !music.start()) { const mv = music.view(); if (cfg.music.on && String(cfg.music.dir || '').trim()) director.log.push({ t: Date.now(), kind: 'err', text: `音乐没放起来：${mv.error || '曲库是空的'}` }); }
    push();
    return view();
  }
  async function stopLive() {
    const wasOn = director.view().onAir, wasDesk = deskMode;
    director.stop(); overlay.clear(); stopAuto(); closeWs(); music.stop();
    for (const r of waits.values()) r(); waits.clear();
    if (session) { const s = session; session = null; await s.stop(); }
    setStatus('idle', '');
    if (api.setQuiet) api.setQuiet(false);   // 只会关掉直播自己开的
    deskMode = false;
    if (wasOn && !wasDesk) writeDiary().catch(e => api.log('直播日记没写成', e.message));
    return view();
  }
  // 转发进来的弹幕：开着「转发」又在播时才收（没开播时收到的数一下，控制台里能看到工具连通了）
  let forwardSeen = 0, forwardLast = 0, wsConn = null, wsTimer = null;
  function forwardIn(list) {
    forwardSeen += list.length; forwardLast = Date.now();
    if (cfg.source !== 'forward' || !director.view().onAir) { push(); return 0; }
    let n = 0; for (const m of list) { const ev = bili.normalizeAny(m); if (ev && (take(ev), true)) n++; }
    push(); return n;
  }
  function connectWs() {
    closeWs();
    const url = String(cfg.forward.ws || '').trim();
    if (cfg.source !== 'forward' || !url || !director.view().onAir) return;
    if (!/^wss?:\/\//i.test(url)) { setStatus('error', '转发地址要以 ws:// 开头'); return; }
    let ws; try { ws = new WebSocket(url); } catch (e) { setStatus('error', e.message); return; }
    wsConn = ws;
    ws.onopen = () => { if (wsConn === ws) setStatus('live', null), srcText = `连着 ${url}`, push(); };
    ws.onmessage = e => { if (typeof e.data !== 'string') return; let j; try { j = JSON.parse(e.data); } catch { return; } forwardIn(Array.isArray(j) ? j : [j]); };
    ws.onclose = () => { if (wsConn !== ws) return; wsConn = null; setStatus('retry', '转发工具断开了，3 秒后重连'); wsTimer = setTimeout(connectWs, 3000); };
    ws.onerror = () => {};
  }
  function closeWs() { if (wsTimer) clearTimeout(wsTimer); wsTimer = null; const w = wsConn; wsConn = null; if (w) try { w.close(); } catch {} }
  const stopAuto = () => { if (autoTimer) clearInterval(autoTimer); autoTimer = null; };
  function restartAuto() {
    stopAuto();
    if (cfg.source !== 'rehearsal' || !cfg.auto.on || !director.view().onAir) return;
    if (cfg.auto.ai) crowd.refill();
    autoTimer = setInterval(() => {
      if (!cfg.auto.ai) return take(rehearsal.random());
      const c = crowd.next();
      if (c) take(rehearsal.make({ kind: 'dm', name: c.name, text: c.text }));
    }, Math.max(2, Number(cfg.auto.every) || 8) * 1000);
  }
  // AI 弹幕：一个便宜的模型扮几个观众
  const crowd = makeCrowd({
    llm: o => { const m = cfg.auto.model || {}; return api.models.llm('idle', { ...o, label: 'live-crowd', ...(m.adapter ? { use: { adapter: m.adapter, model: m.model || '' } } : {}) }); },
    context: () => ({ game: gameContext(), recent: director.recent(12).map(x => `${x.mine ? '主播' : x.who}：${x.text}`).join('\n') }),
    log: t => api.log(t),
  });

  // 下播：存一份这场的记录（只在本机），再让她写一篇直播日记（一次待机模型）
  async function writeDiary() {
    const tr = director.transcript.filter(x => x.t >= startedAt);
    if (!tr.length) return;
    const dir = path.join(api.dataDir, 'sessions'); fs.mkdirSync(dir, { recursive: true });
    const stamp = new Date(startedAt).toISOString().replace(/[:.]/g, '-').slice(0, 19);
    writeAtomic(path.join(dir, `${stamp}${cfg.source === 'rehearsal' ? '-彩排' : ''}.json`), JSON.stringify({ source: cfg.source, startedAt, endedAt: Date.now(), stats: director.view().stats, transcript: tr, danmaku: director.inbox.filter(x => x.t >= startedAt) }, null, 2));
    if (cfg.source === 'rehearsal' || tr.filter(x => x.mine).length < 3) return;
    const p = pet(); if (!p) return;
    // 插件记忆：每场一行（多久、多少弹幕），日记写好了再记一条（设置「角色与成长」→「插件记忆」能看，聊天时她读得到）
    const st = director.view().stats || {}, mins = Math.max(1, Math.round((Date.now() - startedAt) / 60000));
    const mem = (section, text) => { try { if (api.memory) api.memory.log(p, section, text, { max: 30 }); } catch (e) { api.log('插件记忆没写上', e.message); } };
    try { if (api.memory) api.memory.note(p, { keywords: ['直播', '开播', '下播', '弹幕', '观众'] }); } catch {}
    mem('最近几场', `${new Date(startedAt).toLocaleString('zh-CN', { hour12: false })} 播了 ${mins} 分钟，弹幕 ${st.dm || 0} 条、回了 ${st.replied || 0} 条${st.yuan ? `，礼物 ${Math.round(st.yuan)} 元` : ''}`);
    if (!cfg.diary) return;
    const r = await p.actAs({
      task: '你刚下播。用第一人称写一小段直播日记（100~200 字）：聊了什么、有什么好玩的事、印象深的观众（只写昵称，不写别的个人信息）。',
      content: tr.slice(-80).map(x => `${x.mine ? '我' : x.who}：${x.text}`).join('\n'),
      schema: { type: 'object', additionalProperties: false, required: ['diary', 'mood'], properties: { diary: { type: 'string' }, mood: { type: 'string' } } },
      useChat: false, sayKeys: ['diary'], label: 'live', persona: pack().text || undefined,
    });
    if (r && r.diary && p.noteRoom) p.noteRoom({ topic: '直播', summary: true, content: String(r.diary).slice(0, 600) });
    if (r && r.diary) mem('直播日记', `${new Date(startedAt).toLocaleDateString('zh-CN')}：${String(r.diary).slice(0, 580)}`);
  }

  // ---------- 控制台 ----------
  let pushT = null;
  function push() {
    if (pushT) return;
    pushT = setTimeout(() => { pushT = null; const w = api.window && api.window('console'); if (w && w.isOpen) w.send('live', view()); }, 150);
  }
  // 游戏插件等她在直播里把游戏里的话说完再往下玩：积压的句数变了就广播（她既是玩家又是主播）
  let backlogSent = -1;
  const sendBacklog = () => { const n = director.view().onAir ? director.gameBacklog() : 0; if (n !== backlogSent) { backlogSent = n; try { api.emit('live:backlog', { n, pet: (pet() || {}).id || '' }); } catch {} } };
  director.onChange(() => { sendBacklog(); push(); });
  function view() {
    const t = readTts(), b = cfg.bili;
    return {
      ...director.view(),
      cfg: { ...cfg, token: undefined, director: director.cfg },
      source: { status: srcStatus, text: srcText, anchor },
      overlay: { url: overlay.url(), room: overlay.url() ? overlay.url() + 'room' : '', clients: overlay.clients, error: listenErr },
      forward: { url: overlay.url() ? overlay.url() + 'danmaku' : '', seen: forwardSeen, last: forwardLast, ws: !!wsConn },
      tts: { engine: t.engine },
      game: gameContext(), desk: deskMode,
      live2d: (() => { const L = l2d(); return L ? { error: L.error || '', expressions: L.expressions || [], motions: L.motions || [], map: Object.fromEntries((charOf(pet()) ? Object.keys(charOf(pet()).moods || {}) : []).map(m => [m, exprFor(m)])) } : null; })(),
      persona: (() => { const k = pack(); return { dir: k.dir, files: k.files, chars: k.text.length, voice: !!k.voice, error: k.error }; })(),
      keys: { id: !!getEnv(b.keyEnv), secret: !!getEnv(b.secretEnv) },
      pets: api.pets.list().map(p => ({ id: p.id, name: p.name })),
      ...(() => { const providers = api.models.chatConnections(); return { providers, pick: api.models.pickInfo ? api.models.pickInfo(providers) : null }; })(),   // 选模型控件用：每个连接的模型和努力度；哪些算旧模型、列不列旧模型
      petName: (pet() || {}).name || '',
      samples: rehearsal.SAMPLES.length,
      crowd: crowd.view(),
      music: music.view(),
    };
  }
  const open = () => { api.openWindow({ id: 'console', page: 'console.html', title: '主播', width: 1040, height: 760, minWidth: 620, minHeight: 500 }); setTimeout(push, 300); };

  api.addMenuItem({ label: '主播', place: 'quick', order: 5, toggle: 'live', click: open });
  api.handle('open', () => { open(); return true; });
  api.handle('state', () => view());
  api.handle('start', () => goLive());
  api.handle('stop', () => stopLive());
  api.handle('pause', ({ on } = {}) => { director.pause(on); return view(); });
  api.handle('panic', () => { director.panic(); overlay.clear(); for (const r of waits.values()) r(); waits.clear(); return view(); });
  api.handle('skip', ({ seq } = {}) => { director.skip(Number(seq)); return view(); });
  // 彩排：自己打一条弹幕 / 礼物 / SC / 上舰
  api.handle('inject', (o = {}) => {
    if (!director.view().onAir) return { ok: false, text: '先点「开始」' };
    const ev = rehearsal.make(o);
    if (!ev) return { ok: false, text: '没写内容' };
    take(ev); return view();
  });
  api.handle('cfg', (patch = {}) => {
    if ((starting || director.view().onAir) && 'source' in patch && patch.source !== cfg.source) { patch = { ...patch }; delete patch.source; }   // 正在播：不换来源（界面上也拦了）
    for (const [k, v] of Object.entries(patch)) {
      if (k === 'director') director.setCfg(v);
      else if (k === 'bili' || k === 'auto' || k === 'forward' || k === 'model' || k === 'persona' || k === 'spire' || k === 'trpg' || k === 'narrate' || k === 'live2d' || k === 'room' || k === 'music') cfg[k] = { ...cfg[k], ...(v || {}) };
      else if (k in DEFAULTS && k !== 'token') cfg[k] = v;
    }
    cfg.director = { ...director.cfg };
    if (patch.bili && patch.bili.appId != null) cfg.bili.appId = String(patch.bili.appId).replace(/\D/g, '');
    if (patch.pet) hello();
    if (patch.persona) packCache = null;
    if (patch.live2d) { l2dCache = null; hello(); }
    if (patch.room) hello();
    if (patch.music) { if (patch.music.dir != null) music.rescan(); if (cfg.music.on === false || !String(cfg.music.dir || '').trim()) music.stop(); else { music.resend(); if (director.view().onAir) music.start(); } }
    save(); restartAuto(); if (patch.forward) connectWs(); push(); return view();
  });
  // 试一下开放平台的 key 和身份码（真的会开一局再马上结束；不发任何东西）
  api.handle('testBili', async () => {
    const b = cfg.bili;
    const s = new bili.Session({ appId: b.appId, code: b.code, keyId: getEnv(b.keyEnv), secret: getEnv(b.secretEnv), base: b.base || bili.BASE, log: api.log });
    try { const r = await s.start(); await s.stop(); return { ok: true, text: `连上了${r.anchor && r.anchor.name ? `：直播间是「${r.anchor.name}」的` : ''}` }; }
    catch (e) { try { await s.stop(); } catch {} return { ok: false, text: e.message }; }
  });
  // 开放平台的 access key：和「模型」页的连接里填的 key 一样，用系统加密存在本机（不同步、不导出），只进不出
  api.handle('setKey', ({ which, value } = {}) => {
    const name = which === 'secret' ? cfg.bili.secretEnv : cfg.bili.keyEnv;
    const keys = require('../../src/app/ctx').keys;
    if (!keys) return { ok: false, text: '还没准备好，过一会儿再填' };
    try { keys.set(name, String(value || '').trim()); require('../../src/core/env').clearEnvCache(); return { ok: true }; }
    catch (e) { return { ok: false, text: e.message }; }
  });
  // 音乐：下一首、暂停 / 接着放、重新读曲库
  api.handle('music', ({ op } = {}) => {
    if (op === 'next') music.skip();
    else if (op === 'pause') music.pause(true);
    else if (op === 'resume') music.pause(false);
    else if (op === 'rescan') music.rescan();
    else if (op === 'start' && director.view().onAir) music.start();
    else if (op === 'stop') music.stop();
    return view();
  });
  api.handle('preview', () => overlay.url() + '?preview=1');
  api.handle('roomPreview', () => (overlay.url() ? overlay.url() + 'room' : ''));
  // 按了老板键（手动免打扰）就先别说话；全屏打游戏引起的免打扰不算
  api.on('quiet', ({ on, why }) => { if (on && why === 'manual' && director.view().onAir) director.pause(true); });
  if (api.on) api.on('ready', hello);
};
module.exports.DEFAULTS = DEFAULTS;
module.exports.DIRECTOR_DEFAULTS = DIRECTOR_DEFAULTS;
