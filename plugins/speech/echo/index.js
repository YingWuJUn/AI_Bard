// Echo：让她指挥家里的 Amazon Echo（Alexa）。
//   聊天里提到 Echo / Alexa / 音箱，并且是要她去办事（播报、放音乐、定时、调音量、执行例程……），
//   她把意思翻成日语交给 Echo（日本区的 Alexa 只懂日语），办完冒一句告诉你。
//   别的插件也能用：api.emit('echo:ask', { text })（一句中文的请求，走同样的判断）或 api.emit('echo:do', { kind, text, ... })。
// 和亚马逊说话的是本机的 Python 进程（sidecar/echo_sidecar.py，用 aioamazondevices，Home Assistant 官方 Alexa 集成用的同一个库）。
// 这是非官方接口，亚马逊随时可能改。
// 账号：密码只在登录那一次交给 Python 进程，不存盘；登录后拿到的令牌用系统加密（Windows DPAPI / Mac 钥匙串）存在插件数据文件夹，不同步。
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
let electron = null; try { electron = require('electron'); if (!electron || !electron.app) electron = null; } catch {}   // 测试时不在 Electron 里
const { writeAtomic } = require('../../../src/core/safe');
const proc = require('../../../src/core/proc');
const intent = require('./intent');

const DEFAULTS = {
  python: '',        // 装了 aioamazondevices 的 Python（3.13+）；空 = 系统的 python
  email: '',         // 只用来显示「登录的是哪个账号」
  device: '',        // 默认用哪台 Echo（序列号）；空 = 第一台在线的
  chat: true,        // 聊天里让她办 Echo 的事
  announce: false,   // 用「播报」（带提示音）代替「直接说」
};
const SCRIPT = process.env.XIAOKE_ECHO_SIDECAR || proc.unpacked(path.join(__dirname, 'sidecar', 'echo_sidecar.py'));   // 测试时换成假的
// -I 会忽略 PYTHONIOENCODING，所以用 -X utf8 让 Windows 上的管道也走 UTF-8
const LOG_SECTION = '最近让 Echo 办的事';

module.exports = function activate(api) {
  fs.mkdirSync(api.dataDir, { recursive: true });
  const cfgFile = path.join(api.dataDir, 'config.json'), loginFile = path.join(api.dataDir, 'login.bin'), libDir = path.join(api.dataDir, 'alexa');
  let cfg = { ...DEFAULTS };
  try { cfg = { ...cfg, ...JSON.parse(fs.readFileSync(cfgFile, 'utf8').replace(/^\uFEFF/, '')) }; } catch {}   // 手写的文件可能带 BOM（PowerShell 的 UTF8）
  const save = () => { try { writeAtomic(cfgFile, JSON.stringify(cfg, null, 2)); } catch (e) { api.log('Echo 设置没存上', e.message); } };

  // ---------- 登录数据：系统加密后存盘 ----------
  const crypto = electron && electron.safeStorage;
  const canEncrypt = () => {
    if (!electron) return !!process.env.XIAOKE_ECHO_TEST;   // 测试：允许用不加密的假存储
    try { return crypto.isEncryptionAvailable() && !(process.platform === 'linux' && crypto.getSelectedStorageBackend && crypto.getSelectedStorageBackend() === 'basic_text'); } catch { return false; }
  };
  function readLogin() {
    try {
      const buf = fs.readFileSync(loginFile);
      const text = electron ? crypto.decryptString(buf) : buf.toString('utf8');
      const d = JSON.parse(text); return d && typeof d === 'object' ? d : null;
    } catch { return null; }
  }
  let memLogin = null;   // 不能加密保存时只放在内存里，重启要重新登录
  function writeLogin(data) {
    memLogin = data;
    if (!canEncrypt()) return false;
    try { const text = JSON.stringify(data); writeAtomic(loginFile, electron ? crypto.encryptString(text) : Buffer.from(text, 'utf8')); return true; } catch (e) { api.log('Echo 登录数据没存上', e.message); return false; }
  }
  const clearLogin = () => { memLogin = null; try { fs.unlinkSync(loginFile); } catch {} };
  const storedLogin = () => memLogin || readLogin();

  // ---------- Python 进程 ----------
  let child = null, ready = null, libVersion = '', lastError = '', errTail = '', seq = 0, stopping = false;
  const waits = new Map();
  let loggedIn = false, devices = [], routines = [], domain = '';
  const python = () => cfg.python || (process.platform === 'win32' ? 'python' : 'python3');

  function start() {
    if (child && stopping) { const c = child; return new Promise(r => c.once('close', r)).then(() => start()); }   // 旧进程还在退出：等它退完再起新的
    if (child) return ready;
    errTail = ''; stopping = false;
    let me;
    try { me = proc.track(spawn(python(), ['-I', '-X', 'utf8', SCRIPT, '--data-dir', libDir], { windowsHide: true, env: { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUNBUFFERED: '1' } })); }
    catch (e) { lastError = '语音进程起不来：' + e.message; return Promise.resolve(false); }
    child = me;
    me.stdin.on('error', () => {});   // 进程已经退了还往管道里写（EPIPE）：不能让它变成主进程的未捕获异常
    ready = new Promise(resolve => {
      let buf = '';
      me.stdout.setEncoding('utf8'); me.stderr.setEncoding('utf8');   // 按流解码：汉字被切在两块里也不会乱码
      me.stdout.on('data', d => {
        buf += d; let i;
        while ((i = buf.indexOf('\n')) >= 0) { const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1); if (!line) continue; let m; try { m = JSON.parse(line); } catch { continue; } onMessage(m, resolve); }
      });
      me.stderr.on('data', d => { errTail = (errTail + d).slice(-2000); });
      me.on('error', e => { lastError = /ENOENT/.test(e.message) ? `找不到 Python：${python()}` : 'Echo 进程起不来：' + e.message; resolve(false); });
      me.on('close', code => {
        if (child === me) { child = null; ready = null; loggedIn = false; }
        for (const [, w] of waits) w({ ok: false, code: 'gone', error: 'Echo 进程退出了' });
        waits.clear();
        if (!stopping && code) { lastError = lastError || `Echo 进程意外退出（${code}）：` + errTail.replace(/\s+/g, ' ').slice(-300); }
        resolve(false); api.refreshSettings();
      });
      setTimeout(() => resolve(false), 20000);
    });
    return ready;
  }
  function onMessage(m, resolveReady) {
    if (m.ev === 'ready') { if (m.ok) { libVersion = m.version || ''; resolveReady(true); } else { lastError = intent.explain('import') + `（现在用的是：${python()}）`; api.log('Echo', m.error); resolveReady(false); const msg = lastError; stop(); lastError = msg; } return; }   // 缺库时退掉，装好后下一次会重新起
    if (m.ev === 'login-data') { if (m.data && typeof m.data === 'object') writeLogin(m.data); return; }
    if (m.ev === 'log') { api.log('Echo', m.msg); return; }
    if (m.id != null && waits.has(m.id)) { const w = waits.get(m.id); waits.delete(m.id); w(m); }
  }
  async function call(cmd, args = {}, timeout = 100000) {
    if (!(await start()) || !child) return { ok: false, code: 'start', error: lastError || 'Echo 进程没起来' };
    const id = ++seq;
    return new Promise(resolve => {
      const t = setTimeout(() => { if (waits.delete(id)) resolve({ ok: false, code: 'timeout', error: '亚马逊太久没回应' }); }, timeout);
      waits.set(id, m => { clearTimeout(t); resolve(m); });
      if (child.stdin.writable) child.stdin.write(JSON.stringify({ id, cmd, ...args }) + '\n');
      else { waits.delete(id); clearTimeout(t); resolve({ ok: false, code: 'gone', error: 'Echo 进程退出了' }); }
    });
  }
  function stop() {
    if (!child) return;
    stopping = true; const c = child;
    try { if (c.stdin.writable) c.stdin.write(JSON.stringify({ cmd: 'quit' }) + '\n'); } catch {}
    setTimeout(() => { if (child === c) proc.killTree(c); }, 1500);
  }
  const failText = r => r.code === 'start' ? (lastError || 'Echo 进程没起来') : intent.explain(r.code, r.error);

  // ---------- 登录 ----------
  function took(r) {
    loggedIn = true; devices = Array.isArray(r.devices) ? r.devices : []; domain = r.domain || '';
    lastError = '';
    if (cfg.device && !devices.some(d => d.serial === cfg.device)) cfg.device = '';
    note(); api.refreshSettings();
  }
  async function restore() {
    const data = storedLogin(); if (!data) return false;
    const r = await call('restore', { data, email: cfg.email });
    if (r.ok) { took(r); loadRoutines(); return true; }
    lastError = failText(r); loggedIn = false; note(); api.refreshSettings();
    return false;
  }
  async function loadRoutines() { const r = await call('routines'); if (r.ok) routines = (r.routines || []).map(String).slice(0, 100); return routines; }
  async function login({ email, password, otp } = {}) {
    email = String(email || '').trim(); password = String(password || ''); otp = String(otp || '').replace(/\s+/g, '');
    if (!email || !password) return { ok: false, text: intent.explain('missing-credentials') };
    if (!/^\d{6}$/.test(otp)) return { ok: false, text: '验证码是验证器 App 里的 6 位数字（亚马逊要开「验证器 App」两步验证）。' };
    const r = await call('login', { email, password, otp }, 150000);
    if (!r.ok) { lastError = failText(r); api.refreshSettings(); return { ok: false, text: lastError }; }
    cfg.email = email; save(); took(r); loadRoutines();
    const kept = canEncrypt();
    return { ok: true, text: `登录好了，找到 ${devices.length} 台设备。` + (kept ? '' : '这台电脑上没法加密保存登录，重启后要重新登录。') };
  }
  async function logout() {
    await call('logout'); clearLogin(); loggedIn = false; devices = []; routines = []; cfg.email = ''; cfg.device = ''; save(); note(); stop();
    try { fs.rmSync(libDir, { recursive: true, force: true }); } catch {}
    return { ok: true, text: '退出了，登录数据删掉了。' };
  }

  // ---------- 办事 ----------
  const deviceName = serial => (devices.find(d => d.serial === serial) || {}).name || '';
  async function act(a) {
    if (!loggedIn && !(await restore())) return { ok: false, text: lastError || intent.explain('not-logged-in') };
    const payload = { ...a, device: a.device || cfg.device || '' };
    if (payload.kind === 'speak' && cfg.announce) payload.kind = 'announce';
    const r = await call('act', payload);
    if (!r.ok) return { ok: false, text: failText(r) };
    return { ok: true, device: r.device || deviceName(payload.device) };
  }
  const describe = a => ({
    announce: `播报「${a.text}」`, speak: `说「${a.text}」`, command: `对 Alexa 说「${a.text}」`, music: `放「${a.text}」`,
    volume: `音量调到 ${a.level}`, media: { play: '继续播放', pause: '暂停', stop: '停下', next: '下一首', previous: '上一首' }[a.op] || a.op,
    routine: `执行例程「${a.text}」`, info: `播报${{ weather: '天气', time: '时间', date: '日期', news: '新闻', joke: '笑话', goodmorning: '早安', goodnight: '晚安', calendar: '今天的日程' }[a.text] || a.text}`,
  }[a.kind] || a.kind);
  function remember(a) {
    const d = new Date(), p = n => String(n).padStart(2, '0');
    try { api.memory.log('main', LOG_SECTION, `${d.getMonth() + 1}/${d.getDate()} ${p(d.getHours())}:${p(d.getMinutes())} 让 Echo ${describe(a)}`, { max: 12 }); } catch {}
  }
  // 一句中文请求 → 问模型要不要办、怎么办 → 办
  let asking = false;
  async function ask(text, { reply = true } = {}) {
    if (asking) return { ok: false, skip: 'busy', say: '上一件 Echo 的事还在办，等一下再说。' };
    asking = true;
    try {
      let name = '她'; try { name = api.character().name || name; } catch {}
      if (loggedIn && !routines.length) await loadRoutines();
      const r = await api.models.llm('chat', { system: intent.systemPrompt({ routines, name }), messages: [{ role: 'user', content: `<request>\n${String(text).slice(0, 2000)}\n</request>` }], schema: intent.SCHEMA, label: 'Echo' });
      const a = intent.normalize(r, { routines });
      if (a.skip) { if (reply && a.say && a.skip !== 'none') api.say(a.say, null, 6000); return { ok: false, skip: a.skip, say: a.say }; }
      const res = await act(a);
      const done = a.say || `好，让 Echo ${describe(a)}了。`;
      if (res.ok) { remember(a); if (reply) api.say(done, null, 6000); return { ok: true, action: a, say: done }; }
      if (reply) api.say(res.text, null, 8000);
      return { ok: false, text: res.text, say: res.text, action: a };
    } catch (e) {
      api.log('Echo', e.message);
      return { ok: false, text: e.message, say: 'Echo 那边出错了：' + String(e.message).slice(0, 80) };
    } finally { asking = false; }
  }

  // 聊天里提到 Echo：她正常回话的同时，这边判断要不要去办
  api.on('chat', d => {
    if (!cfg.chat || !d || (d.pet && d.pet !== 'main')) return;
    if (!intent.mentionsEcho(d.text)) return;
    if (!loggedIn && !storedLogin()) return;
    ask(d.text);
  });
  // d.done(结果) 办完回调；d.accepted 同步设成 true，发事件的插件据此知道有人接了（语音助手用）
  api.on('echo:ask', d => {
    if (!d || !d.text) return;
    if (!loggedIn && !storedLogin()) return;
    d.accepted = true;
    ask(String(d.text), { reply: d.reply !== false }).then(r => { if (typeof d.done === 'function') d.done(r); });
  });
  api.on('echo:do', d => {
    if (!d || typeof d !== 'object') return;
    const a = intent.normalize({ act: d.kind, text: d.text, level: d.level, op: d.op, say: '' }, { routines });
    if (!a.skip) act(a).then(r => { if (r.ok) remember(a); else api.log('Echo', r.text); });
  });

  // 她的记忆里带一句：知道自己能叫 Echo 办事，聊天时就不会说「我做不到」
  function note() {
    try {
      api.memory.note('main', {
        keywords: ['Echo', 'Alexa', 'アレクサ', '音箱'],
        brief: loggedIn && cfg.chat
          ? '我连着家里的 Amazon Echo（日本区 Alexa，只会日语）。用户在聊天里让我叫 Echo 播报、放音乐、定时、设闹钟、调音量、执行例程时，Echo 插件会在旁边替我去办，办完单独冒一句报告结果。所以我直接答应就好，不用说做不到，也不用把日语指令念出来。下单、打电话这类事我不替用户对 Echo 说。'
          : '',
      });
    } catch {}
  }

  // ---------- 菜单、设置页 ----------
  api.addMenuItem({ label: '让 Echo 停下', mainOnly: true, order: 60, click: async () => { if (!loggedIn && !storedLogin()) { api.say('Echo 还没登录，到设置里打开「Echo」页（在「语音」下面）登录一下～', null, 6000); return; } const r = await act({ kind: 'media', op: 'stop' }); if (!r.ok) api.say(r.text, null, 8000); } });
  api.addSettingsPage({ id: 'main', title: 'Echo', icon: 'speaker', script: 'page.js' });
  api.handle('state', () => ({ cfg, loggedIn, saved: !!storedLogin(), canEncrypt: canEncrypt(), devices, routines, domain, lastError, libVersion, running: !!child, python: python() }));
  api.handle('setConfig', patch => {
    for (const [k, v] of Object.entries(patch || {})) if (k in DEFAULTS && k !== 'email') cfg[k] = v;
    save(); note();
    if ('python' in (patch || {})) { stop(); lastError = ''; }
    return cfg;
  });
  api.handle('login', args => login(args));
  api.handle('logout', () => logout());
  api.handle('reconnect', async () => { lastError = ''; const ok = await restore(); return { ok, text: ok ? `连上了，${devices.length} 台设备。` : lastError }; });
  api.handle('refresh', async () => { const r = await call('devices'); if (!r.ok) return { ok: false, text: failText(r) }; devices = r.devices || []; await loadRoutines(); api.refreshSettings(); return { ok: true, text: `${devices.length} 台设备、${routines.length} 个例程。` }; });
  api.handle('test', async ({ kind, text, level, op } = {}) => {
    const a = intent.normalize({ act: kind, text, level, op, say: '' }, { routines });
    if (a.skip) return { ok: false, text: '这个动作不对' };
    const r = await act(a);
    return r.ok ? { ok: true, text: `发给 ${r.device || 'Echo'} 了。` } : r;
  });
  api.handle('check', async () => {
    const ok = await start();
    return ok ? { ok: true, text: `Python 和 aioamazondevices ${libVersion} 都在。` } : { ok: false, text: lastError || 'Echo 进程没起来' };
  });

  api.on('ready', () => { note(); if (storedLogin()) restore(); });
  if (electron) electron.app.on('will-quit', () => stop());
  return { _test: { ask, act, login, logout, restore, cfg: () => cfg, get loggedIn() { return loggedIn; }, get devices() { return devices; }, get child() { return child; }, stop } };
};
