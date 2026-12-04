// 朗读的「本机模型（直接调用）」：自己起一个常驻的 CosyVoice 进程（sidecar/cosyvoice_server.py），
// 模型只加载一次，之后每句话只花合成本身的时间。不用开 VoiceStudio 这类桌面程序。
// 朗读插件和主播插件共用这一个进程（同一套 Python / CosyVoice / 模型时）。
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const proc = require('../../../src/core/proc');

const SCRIPT = process.env.XIAOKE_TTS_SIDECAR || proc.unpacked(path.join(__dirname, 'sidecar', 'cosyvoice_server.py'));   // 测试时换成假的
const LOAD_MS = 5 * 60000, SPEAK_MS = 120000;
const isWin = process.platform === 'win32';
const exists = p => { try { return !!p && fs.existsSync(p); } catch { return false; } };

// 用哪个 Python、哪个模型：没填就按 CosyVoice 文件夹里常见的位置找
function paths(c = {}) {
  const repo = String(c.repo || '').trim();
  const venv = repo ? ['.venv', 'venv'].map(d => path.join(repo, d, isWin ? 'Scripts\\python.exe' : 'bin/python')).find(exists) : '';
  return { repo, python: String(c.python || '').trim() || venv || (isWin ? 'python' : 'python3'), model: String(c.model || '').trim() };
}
function problems(c = {}) {
  const p = paths(c), out = [];
  if (!p.repo) out.push('还没填 CosyVoice 文件夹');
  else if (!exists(path.join(p.repo, 'cosyvoice'))) out.push('这个文件夹不是 CosyVoice（里面要有 cosyvoice 文件夹）：' + p.repo);
  if (c.python && !exists(p.python)) out.push('找不到 Python：' + p.python);
  if (p.model && !exists(p.model)) out.push('找不到模型文件夹：' + p.model);
  return out;
}

let child = null, key = '', ready = false, info = null, lastError = '', errTail = '', seq = 0, waitReady = [], idleTimer = null;
const jobs = new Map();   // id → { chunks, rate, resolve, reject, timer }
const listeners = new Set();   // 状态变了叫一声（设置页刷新用）
const changed = () => { for (const f of listeners) try { f(); } catch {} };
const oneLine = s => String(s || '').replace(/\s+/g, ' ').trim();

function fail(msg) {
  for (const j of jobs.values()) { clearTimeout(j.timer); j.reject(new Error(msg)); }
  jobs.clear();
  for (const w of waitReady.splice(0)) w.reject(new Error(msg));
}

function onEvent(ev) {
  if (ev.ev === 'ready') { ready = true; info = { rate: ev.rate, model: ev.model, device: ev.device, loadSeconds: ev.load_s }; lastError = ''; for (const w of waitReady.splice(0)) w.resolve(); changed(); return; }
  if (ev.ev === 'error' && ev.id == null) { lastError = String(ev.msg || '').slice(0, 300); changed(); return; }
  const j = jobs.get(ev.id); if (!j) return;
  if (ev.ev === 'chunk') { j.chunks.push(Buffer.from(String(ev.pcm || ''), 'base64')); j.rate = ev.rate || j.rate; return; }
  clearTimeout(j.timer); jobs.delete(ev.id);
  if (ev.ev === 'done') j.resolve({ pcm: Buffer.concat(j.chunks), rate: j.rate, seconds: ev.seconds, took: ev.took });
  else j.reject(new Error(String(ev.msg || '没读成').slice(0, 300)));
}

// 起进程（已经在跑、配置没变就什么都不做）。warm：模型加载完先试合成一句，把第一次的慢放在没人等的时候
function start(c = {}, warm = null) {
  const p = paths(c), k = JSON.stringify([p.python, p.repo, p.model]);
  if (child && key === k) return;
  if (child) stop();
  const bad = problems(c);
  if (bad.length) { lastError = bad.join('；'); changed(); throw new Error(lastError); }
  const args = [SCRIPT, '--repo', p.repo];
  if (p.model) args.push('--model', p.model);
  if (warm && warm.ref_audio) args.push('--warm', '你好呀。', '--warm-ref', warm.ref_audio);
  key = k; ready = false; info = null; lastError = ''; errTail = '';
  const me = child = proc.track(spawn(p.python, args, { windowsHide: true, env: { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUNBUFFERED: '1' } }));
  me.stdin.on('error', () => {});
  let buf = '';
  me.stdout.on('data', d => { buf += d.toString('utf8'); let i; while ((i = buf.indexOf('\n')) >= 0) { const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1); if (line) { try { onEvent(JSON.parse(line)); } catch {} } } });
  me.stderr.on('data', d => { errTail = (errTail + d.toString('utf8')).slice(-2000); });
  me.on('error', e => { if (child === me) { child = null; ready = false; lastError = '语音模型的进程起不来：' + e.message; fail(lastError); changed(); } });
  me.on('close', code => {
    if (child !== me) return;
    child = null; ready = false;
    if (code && !lastError) lastError = `语音模型的进程退出了（${code}）：` + oneLine(errTail).slice(-300);
    fail(lastError || '语音模型的进程退出了'); changed();
  });
  changed();
}

function stop() {
  clearTimeout(idleTimer); idleTimer = null;
  const c = child; if (!c) return;
  child = null; ready = false; key = '';
  try { c.stdin.write(JSON.stringify({ cmd: 'quit' }) + '\n'); } catch {}
  setTimeout(() => proc.killTree(c), 1500);
  fail('语音模型停了'); changed();
}

const whenReady = () => ready ? Promise.resolve() : new Promise((resolve, reject) => {
  const w = { resolve: () => { clearTimeout(t); resolve(); }, reject: e => { clearTimeout(t); reject(e); } };
  const t = setTimeout(() => { waitReady = waitReady.filter(x => x !== w); reject(new Error('语音模型加载太久了')); }, LOAD_MS);
  waitReady.push(w);
});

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
  await whenReady();
  const me = child; if (!me) throw new Error(lastError || '语音模型没在跑');
  const id = ++seq;
  const req = { cmd: 'speak', id, text: String(text) };
  for (const k of ['ref_audio', 'ref_text', 'instruct']) if (voice[k]) req[k] = String(voice[k]);
  if (voice.seed != null && voice.seed !== '' && Number.isFinite(Number(voice.seed))) req.seed = Math.trunc(Number(voice.seed));
  if (Number(voice.speed) > 0) req.speed = Math.min(2, Math.max(0.5, Number(voice.speed)));
  const out = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => { jobs.delete(id); reject(new Error('这句合成太久了')); }, SPEAK_MS);
    jobs.set(id, { chunks: [], rate: (info && info.rate) || 24000, resolve, reject, timer });
    try { me.stdin.write(JSON.stringify(req) + '\n'); } catch (e) { clearTimeout(timer); jobs.delete(id); reject(new Error('语音模型的进程不在了：' + e.message)); }
  });
  const idle = Number(c.idleMinutes) || 0;   // 空闲多久把模型放掉（0 = 一直留着）
  if (idle > 0 && !jobs.size) idleTimer = setTimeout(() => { if (!jobs.size) stop(); }, idle * 60000);
  return { mime: 'audio/wav', data: wav(out.pcm, out.rate).toString('base64'), seconds: out.seconds, took: out.took };
}

const status = () => ({ running: !!child, ready, info, lastError, loading: !!child && !ready });
const onChange = f => { listeners.add(f); return () => listeners.delete(f); };

module.exports = { synth, start, stop, status, paths, problems, onChange, wav };
