// 朗读的「本机模型（直接调用）」：自己起一个常驻的语音模型进程（sidecar/tts_server.py），
// 模型只加载一次，之后每句话只花合成本身的时间。不用开 VoiceStudio 这类桌面程序。
// 哪种模型看 KINDS（CosyVoice、IndexTTS2、VoxCPM），别的模型可以用「自己的脚本」接进来（脚本说同一套 JSON 行协议）。
// 朗读插件和主播插件共用这一个进程（同一种模型、同一套 Python / 文件夹时）。
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { StringDecoder } = require('string_decoder');
const proc = require('../../../src/core/proc');

const SCRIPT = process.env.XIAOKE_TTS_SIDECAR || proc.unpacked(path.join(__dirname, 'sidecar', 'tts_server.py'));   // 测试时换成假的
const LOAD_MS = Number(process.env.XIAOKE_TTS_LOAD_MS) || 5 * 60000, SPEAK_MS = 120000;
const MAX_LINE = 8 * 1024 * 1024, MAX_PCM = 48 * 1024 * 1024;   // 一行协议消息、一句话的声音最多这么大（超了就是进程在乱写）
const isWin = process.platform === 'win32';
const exists = p => { try { return !!p && fs.existsSync(p); } catch { return false; } };

// 能直接调用的模型。folder：它的源码文件夹叫什么、里面要有哪个子文件夹才算对（没有 marker 的是 pip 装的，文件夹只用来找 .venv）
const KINDS = {
  cosyvoice: { name: 'CosyVoice', folder: 'CosyVoice 文件夹', marker: 'cosyvoice', needRepo: true },
  indextts: { name: 'IndexTTS2', folder: 'IndexTTS 文件夹', marker: 'indextts', needRepo: true },
  voxcpm: { name: 'VoxCPM', folder: '装 VoxCPM 的文件夹', marker: '', needRepo: false },
  custom: { name: '自己的脚本', folder: '模型文件夹', marker: '', needRepo: false, script: true },
};
const kindOf = c => (KINDS[c && c.kind] ? c.kind : 'cosyvoice');

// 用哪个 Python、哪个模型：没填就按文件夹里常见的位置找
function paths(c = {}) {
  const kind = kindOf(c), repo = String(c.repo || '').trim();
  const venv = repo ? ['.venv', 'venv'].map(d => path.join(repo, d, isWin ? 'Scripts\\python.exe' : 'bin/python')).find(exists) : '';
  return { kind, repo, python: String(c.python || '').trim() || venv || (isWin ? 'python' : 'python3'), model: String(c.model || '').trim(), script: KINDS[kind].script ? String(c.script || '').trim() : '' };
}
function problems(c = {}) {
  const p = paths(c), K = KINDS[p.kind], out = [];
  if (K.script) { if (!p.script) out.push('还没填脚本'); else if (!exists(p.script)) out.push('找不到脚本：' + p.script); }
  if (!p.repo) { if (K.needRepo) out.push(`还没填 ${K.folder}`); }
  else if (!exists(p.repo)) out.push('找不到这个文件夹：' + p.repo);
  else if (K.marker && !exists(path.join(p.repo, K.marker))) out.push(`这个文件夹不是 ${K.name}（里面要有 ${K.marker} 文件夹）：` + p.repo);
  if (c.python && !exists(p.python)) out.push('找不到 Python：' + p.python);
  // 模型：文件夹要在；VoxCPM 还可以填 Hugging Face 上的名字（openbmb/VoxCPM2 这种），自己的脚本随便它怎么用
  if (p.model && !exists(p.model) && !K.script && !(p.kind === 'voxcpm' && /^[\w.-]+\/[\w.-]+$/.test(p.model))) out.push('找不到模型文件夹：' + p.model);
  return out;
}

let child = null, key = '', ready = false, info = null, lastError = '', errTail = '', seq = 0, waitReady = [], idleTimer = null, loadTimer = null, active = 0;
const jobs = new Map();   // id → { chunks, bytes, rate, resolve, reject, timer }
const listeners = new Set();   // 状态变了叫一声（设置页刷新用）
const changed = () => { for (const f of listeners) try { f(); } catch {} };
const oneLine = s => String(s || '').replace(/\s+/g, ' ').trim();

function fail(msg) {
  for (const j of jobs.values()) { clearTimeout(j.timer); j.reject(new Error(msg)); }
  jobs.clear();
  for (const w of waitReady.splice(0)) w.reject(new Error(msg));
}
// 这个进程不要了：马上断开它和当前状态的关系（它之后再说什么都不算），等着的全部告诉一声
function drop(c, msg, grace = 0) {
  if (child !== c) return;
  clearTimeout(idleTimer); idleTimer = null; clearTimeout(loadTimer); loadTimer = null;
  child = null; ready = false; key = '';
  if (grace) { try { c.stdin.write(JSON.stringify({ cmd: 'quit' }) + '\n'); } catch {} setTimeout(() => proc.killTree(c), grace); } else proc.killTree(c);
  fail(msg); changed();
}

function onEvent(ev, me) {
  if (ev.ev === 'ready') { clearTimeout(loadTimer); loadTimer = null; ready = true; info = { rate: ev.rate, model: ev.model, device: ev.device, loadSeconds: ev.load_s }; lastError = ''; for (const w of waitReady.splice(0)) w.resolve(); changed(); return; }
  if (ev.ev === 'error' && ev.id == null) { lastError = String(ev.msg || '').slice(0, 300); changed(); return; }
  const j = jobs.get(ev.id); if (!j) return;
  if (ev.ev === 'chunk') {
    const pcm = Buffer.from(String(ev.pcm || ''), 'base64');
    j.bytes += pcm.length;
    if (j.bytes > MAX_PCM) { lastError = '语音模型回的声音太大了，已经停掉'; return drop(me, lastError); }
    j.chunks.push(pcm); j.rate = ev.rate || j.rate; return;
  }
  clearTimeout(j.timer); jobs.delete(ev.id);
  if (ev.ev === 'done') j.resolve({ pcm: Buffer.concat(j.chunks), rate: j.rate, seconds: ev.seconds, took: ev.took });
  else j.reject(new Error(String(ev.msg || '没读成').slice(0, 300)));
}

// 起进程（已经在跑、配置没变就什么都不做）。warm：模型加载完先试合成一句，把第一次的慢放在没人等的时候
// 一个进程对应一组「哪种模型、哪个脚本、哪个 Python、哪个文件夹、哪个模型」；设置改了其中一样，就不是同一个了
const keyOf = p => JSON.stringify([p.kind, p.script, p.python, p.repo, p.model]);
const fits = c => !child || key === keyOf(paths(c));
function start(c = {}, warm = null) {
  const p = paths(c), k = keyOf(p);
  if (child && key === k) return;
  if (child) stop();
  const bad = problems(c);
  if (bad.length) { lastError = bad.join('；'); changed(); throw new Error(lastError); }
  // 自己的脚本：照样收到 --repo / --model（填了的话）和预热参数，用不用随它
  const args = p.script ? [p.script] : [SCRIPT, '--kind', p.kind];
  if (p.repo) args.push('--repo', p.repo);
  if (p.model) args.push('--model', p.model);
  if (warm && warm.ref_audio) args.push('--warm', '你好呀。', '--warm-ref', warm.ref_audio);
  key = k; ready = false; info = null; lastError = ''; errTail = '';
  const me = child = proc.track(spawn(p.python, args, { windowsHide: true, env: { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUNBUFFERED: '1' } }));
  me.stdin.on('error', () => {});
  // 加载卡住（进程还活着但一直不说准备好了）：到点就停掉它，下次朗读重新起一个，不让每一句都白等
  clearTimeout(loadTimer);
  loadTimer = setTimeout(() => { if (child === me && !ready) { lastError = '语音模型加载太久了，已经停掉；下次朗读会重新加载'; drop(me, lastError); } }, LOAD_MS);
  const dec = new StringDecoder('utf8'); let buf = '';
  me.stdout.on('data', d => {
    if (child !== me) return;   // 已经换了进程：旧进程迟到的消息不算
    buf += dec.write(d);
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
      if (line) { let ev = null; try { ev = JSON.parse(line); } catch {} if (ev && typeof ev === 'object') onEvent(ev, me); }
      if (child !== me) return;
    }
    if (buf.length > MAX_LINE) { buf = ''; lastError = '语音模型的进程输出不对（一直不换行），已经停掉'; drop(me, lastError); }
  });
  me.stderr.on('data', d => { errTail = (errTail + d.toString('utf8')).slice(-2000); });
  me.on('error', e => { if (child === me) { lastError = '语音模型的进程起不来：' + e.message; drop(me, lastError); } });
  me.on('close', code => {
    if (child !== me) return;
    if (code && !lastError) lastError = `语音模型的进程退出了（${code}）：` + oneLine(errTail).slice(-300);
    drop(me, lastError || '语音模型的进程退出了');
  });
  changed();
}

function stop() { if (child) drop(child, '语音模型停了', 1500); else { clearTimeout(idleTimer); idleTimer = null; } }

const whenReady = () => ready ? Promise.resolve() : new Promise((resolve, reject) => { waitReady.push({ resolve, reject }); });

function wav(pcm, rate) {
  const h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + pcm.length, 4); h.write('WAVEfmt ', 8); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
  h.writeUInt32LE(rate, 24); h.writeUInt32LE(rate * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34); h.write('data', 36); h.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([h, pcm]);
}

// 合成一句。c：朗读设置里的 local（哪套 Python / CosyVoice / 模型）；voice：{ ref_audio, ref_text, instruct, seed, speed }
async function synth(c, text, voice = {}) {
  start(c, voice);
  clearTimeout(idleTimer); idleTimer = null;
  active++;
  try {
    await whenReady();
    const me = child; if (!me) throw new Error(lastError || '语音模型没在跑');
    const id = ++seq;
    const req = { cmd: 'speak', id, text: String(text) };
    for (const k of ['ref_audio', 'ref_text', 'instruct']) if (voice[k]) req[k] = String(voice[k]);
    if (voice.seed != null && voice.seed !== '' && Number.isFinite(Number(voice.seed))) req.seed = Math.trunc(Number(voice.seed));
    if (Number(voice.speed) > 0) req.speed = Math.min(2, Math.max(0.5, Number(voice.speed)));
    const out = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => { jobs.delete(id); reject(new Error('这句合成太久了')); }, SPEAK_MS);
      jobs.set(id, { chunks: [], bytes: 0, rate: (info && info.rate) || 24000, resolve, reject, timer });
      try { me.stdin.write(JSON.stringify(req) + '\n'); } catch (e) { clearTimeout(timer); jobs.delete(id); reject(new Error('语音模型的进程不在了：' + e.message)); }
    });
    return { mime: 'audio/wav', data: wav(out.pcm, out.rate).toString('base64'), seconds: out.seconds, took: out.took };
  } finally {
    // 最后一句结束（读成没读成都算）才开始数空闲时间；到点时还是同一个进程、也没有新的话才放掉
    active--;
    const idle = Number(c.idleMinutes) || 0, c0 = child;   // 空闲多久把模型放掉（0 = 一直留着）
    if (idle > 0 && !active && c0) { clearTimeout(idleTimer); idleTimer = setTimeout(() => { if (child === c0 && !active) stop(); }, idle * 60000); }
  }
}

const status = () => ({ running: !!child, ready, info, lastError, loading: !!child && !ready });
const onChange = f => { listeners.add(f); return () => listeners.delete(f); };

module.exports = { synth, start, stop, status, paths, problems, fits, onChange, wav, KINDS, kindOf };
