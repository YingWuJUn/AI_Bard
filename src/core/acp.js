// 常驻的 ACP 服务（Agent Client Protocol，反重力的 agy acp）：进程一直开着，每次问话新开一段对话，问完关掉。
// 用户 2026-11-27：「agyCLI这么慢的吗？有没有什么加快速度的方法」。在用户电脑上实测：agy -p 每次光启动（登录、拉模型列表、开插件）
// 就要 5 秒左右，爬塔一步中位数 21 秒；常驻以后同样长的问题约 9 秒。
// 协议：一行一个 JSON-RPC 2.0 消息。initialize → session/new → session/set_model → session/prompt（回答在 session/update 的
// agent_message_chunk 里一段段流回来）→ session/close。它要权限（跑命令、改文件）一律不给。
const { spawn } = require('child_process');
const { which, launchSpec, track, killTree } = require('./proc');

const IDLE_MS = 10 * 60e3;   // 这么久没人问就关掉，下次再开
const pool = new Map();

function send(s, msg) { try { s.child.stdin.write(JSON.stringify(msg) + '\n'); } catch {} }

function call(s, method, params, timeout = 30000) {
  if (s.dead) return Promise.reject(new Error(s.dead));
  return new Promise((resolve, reject) => {
    const id = ++s.id;
    const timer = setTimeout(() => { s.wait.delete(id); reject(new Error(`ACP ${method} 超时`)); }, timeout);
    s.wait.set(id, { resolve: v => { clearTimeout(timer); resolve(v); }, reject: e => { clearTimeout(timer); reject(e); } });
    send(s, { jsonrpc: '2.0', id, method, params });
  });
}

function onLine(s, line) {
  if (!line.trim()) return;
  let m; try { m = JSON.parse(line); } catch { return; }
  if (m.id != null && !m.method) {
    const w = s.wait.get(m.id); if (!w) return;
    s.wait.delete(m.id);
    if (m.error) w.reject(Object.assign(new Error(String(m.error.message || 'ACP 出错')), { acp: m.error })); else w.resolve(m.result);
    return;
  }
  if (m.method === 'session/update') {
    const p = m.params || {}, x = s.sessions.get(p.sessionId), u = p.update || {};
    if (x && u.sessionUpdate === 'agent_message_chunk' && u.content && typeof u.content.text === 'string') x.text += u.content.text;
    return;
  }
  if (m.method && m.id != null) {   // 它来问我们的：权限一律不给，别的不支持
    if (m.method === 'session/request_permission') send(s, { jsonrpc: '2.0', id: m.id, result: { outcome: { outcome: 'cancelled' } } });
    else send(s, { jsonrpc: '2.0', id: m.id, error: { code: -32601, message: 'not supported' } });
  }
}

function start(cmd, args, cwd, env) {
  const spec = launchSpec(which(cmd) || cmd, args);
  const child = track(spawn(spec.file, spec.args, { cwd, env: { ...process.env, ...env, ...(spec.env || {}) }, windowsHide: true, detached: process.platform !== 'win32', ...spec.options }));
  const s = { child, id: 0, wait: new Map(), sessions: new Map(), buf: '', err: '', dead: '', busy: 0, idle: null, ready: null };
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', d => { s.buf += d; let i; while ((i = s.buf.indexOf('\n')) >= 0) { const line = s.buf.slice(0, i); s.buf = s.buf.slice(i + 1); onLine(s, line); } });
  child.stderr.on('data', d => { s.err = (s.err + d).slice(-2000); });
  child.stdin.on('error', () => {});
  const die = why => { if (s.dead) return; s.dead = why; for (const w of s.wait.values()) w.reject(new Error(why)); s.wait.clear(); };
  child.on('error', e => die(`${cmd} acp 没开起来：${e.message}`));
  child.on('exit', code => die(`${cmd} acp 退出了（${code}）${s.err ? '：' + s.err.trim().slice(-300) : ''}`));
  s.ready = call(s, 'initialize', { protocolVersion: 1, clientCapabilities: {} }, 60000);
  s.ready.catch(() => {});
  return s;
}

function stop(key) { const s = pool.get(key); if (!s) return; pool.delete(key); clearTimeout(s.idle); s.dead = s.dead || '已关掉'; killTree(s.child); }

// 问一句。返回 { text, usage }。cmd：命令（agy）；args：开 ACP 服务的参数；cwd：对话待的文件夹；model：模型名（空 = 它的默认）
async function chat({ cmd, args = ['acp'], cwd, env, model, prompt, timeout = 180000 }) {
  const key = `${which(cmd) || cmd}|${args.join(' ')}|${cwd}`;
  let s = pool.get(key);
  if (!s || s.dead) { s = start(cmd, args, cwd, env); pool.set(key, s); }
  clearTimeout(s.idle); s.busy++;
  try {
    await s.ready;
    let ses;
    // 刚开起来的第一段对话偶尔报「Failed to start Antigravity conversation」，等一下再开就好了（2026-11-27 实测）
    try { ses = await call(s, 'session/new', { cwd, mcpServers: [] }); }
    catch (e) { if (s.dead) throw e; await new Promise(r => setTimeout(r, 1500)); ses = await call(s, 'session/new', { cwd, mcpServers: [] }); }
    const sid = ses && ses.sessionId; if (!sid) throw new Error('ACP 没给对话 id');
    const x = { text: '' }; s.sessions.set(sid, x);
    try {
      if (model) await call(s, 'session/set_model', { sessionId: sid, modelId: model }, 15000);
      const modes = ((ses.modes || {}).availableModes || []).map(m => m && m.id);
      if (modes.includes('plan')) await call(s, 'session/set_mode', { sessionId: sid, modeId: 'plan' }, 15000).catch(() => {});   // 只回答、不改文件
      let r;
      try { r = await call(s, 'session/prompt', { sessionId: sid, prompt: [{ type: 'text', text: String(prompt) }] }, timeout); }
      catch (e) { send(s, { jsonrpc: '2.0', method: 'session/cancel', params: { sessionId: sid } }); throw e; }
      if (r && r.stopReason === 'refusal') throw new Error('模型拒绝回答');
      if (!x.text.trim()) throw new Error(`没有回答（${(r && r.stopReason) || '?'}）`);
      return { text: x.text, usage: (r && r.usage) || null };
    } finally {
      s.sessions.delete(sid);
      call(s, 'session/close', { sessionId: sid }, 10000).catch(() => {});
    }
  } finally {
    s.busy--;
    if (!s.busy && !s.dead) { s.idle = setTimeout(() => stop(key), IDLE_MS); if (s.idle.unref) s.idle.unref(); }
    if (s.dead && pool.get(key) === s) pool.delete(key);
  }
}

const closeAll = () => { for (const k of [...pool.keys()]) stop(k); };

module.exports = { chat, closeAll, _pool: pool };
