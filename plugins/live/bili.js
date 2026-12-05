// B 站直播开放平台（互动玩法）：用主播的「身份码」开一局，连上长连接收弹幕、礼物、SC、上舰。
// 只读：不发弹幕、不开播关播，也不碰直播间设置。
//   开一局   POST /v2/app/start      { code: 身份码, app_id }  → game_id、长连接地址和鉴权包
//   保活     POST /v2/app/heartbeat  { game_id }               每 20 秒
//   结束     POST /v2/app/end        { app_id, game_id }
// 请求要签名：x-bili-* 这几个头按名字排序拼成「名:值」一行一个，用 access key secret 做 HMAC-SHA256。
// 长连接是 B 站直播的二进制包：16 字节包头（总长、头长、版本、操作码、序号），版本 2 是 zlib、3 是 brotli 压缩的一串包。
const crypto = require('crypto');
const zlib = require('zlib');

const BASE = 'https://live-open.biliapi.com';
const OP = { HEARTBEAT: 2, HEARTBEAT_REPLY: 3, MESSAGE: 5, AUTH: 7, AUTH_REPLY: 8 };

function sign(body, { keyId, secret, now = Date.now(), nonce } = {}) {
  const h = {
    'x-bili-accesskeyid': keyId,
    'x-bili-content-md5': crypto.createHash('md5').update(body).digest('hex'),
    'x-bili-signature-method': 'HMAC-SHA256',
    'x-bili-signature-nonce': nonce || crypto.randomBytes(12).toString('hex'),
    'x-bili-signature-version': '1.0',
    'x-bili-timestamp': String(Math.floor(now / 1000)),
  };
  const str = Object.keys(h).sort().map(k => `${k}:${h[k]}`).join('\n');
  return { ...h, Authorization: crypto.createHmac('sha256', secret).update(str).digest('hex'), Accept: 'application/json', 'Content-Type': 'application/json' };
}

async function call(path, payload, { keyId, secret, base = BASE, timeout = 10000 } = {}) {
  const body = JSON.stringify(payload);
  let r;
  try { r = await fetch(String(base).replace(/\/+$/, '') + path, { method: 'POST', headers: sign(body, { keyId, secret }), body, signal: AbortSignal.timeout(timeout) }); }
  catch (e) { throw new Error(`连不上 B 站开放平台：${e.message}`); }
  let j; try { j = await r.json(); } catch { throw new Error(`B 站开放平台返回了看不懂的内容（${r.status}）`); }
  if (!j || j.code !== 0) { const e = new Error(explain(j && j.code, j && j.message)); e.code = j && j.code; throw e; }
  return j.data || {};
}
// 常见的错误码说成人话（其余的原样显示 B 站给的说明）
function explain(code, msg) {
  const m = {
    4000: '参数不对（app_id 填对了吗？）', 4001: '签名不对：access key / secret 填错了，或者电脑时间差太多',
    4002: '时间戳过期了：电脑时间不准', 4004: 'access key 不存在', 4005: '签名方法不对',
    7001: '这一局还在冷却，等几秒再连', 7002: '这个身份码已经有一局在跑（之前的没结束，等一分钟或在控制台点「断开」）',
    7003: '心跳超时，这一局已经结束了', 7004: '身份码不对，去直播姬 / 直播间的「互动玩法」里重新复制', 7007: '身份码不对或者过期了',
    8002: '这个项目没上线或者没开通（去开放平台看项目状态）',
  }[code];
  return m ? `${m}（${code}）` : `B 站开放平台说：${msg || '出错了'}（${code}）`;
}

function pack(op, body = '') {
  const b = Buffer.from(typeof body === 'string' ? body : JSON.stringify(body));
  const h = Buffer.alloc(16);
  h.writeUInt32BE(16 + b.length, 0); h.writeUInt16BE(16, 4); h.writeUInt16BE(0, 6); h.writeUInt32BE(op, 8); h.writeUInt32BE(1, 12);
  return Buffer.concat([h, b]);
}
// 拆包：返回 [{ op, body }]，body 是解析好的 JSON（心跳回复是人气数字）
function unpack(buf, out = [], depth = 0) {
  let i = 0;
  while (i + 16 <= buf.length) {
    const len = buf.readUInt32BE(i), hl = buf.readUInt16BE(i + 4), ver = buf.readUInt16BE(i + 6), op = buf.readUInt32BE(i + 8);
    if (len < hl || i + len > buf.length) break;
    const body = buf.subarray(i + hl, i + len);
    if ((ver === 2 || ver === 3) && depth < 3) {
      try { unpack(ver === 2 ? zlib.inflateSync(body) : zlib.brotliDecompressSync(body), out, depth + 1); } catch {}
    } else if (op === OP.HEARTBEAT_REPLY) out.push({ op, body: body.length >= 4 ? body.readUInt32BE(0) : 0 });
    else { let j = null; try { j = JSON.parse(body.toString('utf8')); } catch {} out.push({ op, body: j }); }
    i += len;
  }
  return out;
}

// 开放平台的消息 → 插件自己的格式
//   { kind: 'dm' | 'gift' | 'sc' | 'guard' | 'like' | 'enter' | 'end' | 'live', id, user: { id, name, guard, medal }, text, gift, num, yuan }
const GUARD = { 1: '总督', 2: '提督', 3: '舰长' };
function normalize(msg) {
  if (!msg || typeof msg.cmd !== 'string') return null;
  const d = msg.data || {};
  const user = (u = d) => ({ id: String(u.open_id || u.uid || u.uname || ''), name: String(u.uname || '').slice(0, 30), guard: Number(u.guard_level) || 0, medal: Number(u.fans_medal_level) || 0, face: String(u.uface || '') });
  const id = String(d.msg_id || '');
  switch (msg.cmd) {
    case 'LIVE_OPEN_PLATFORM_DM':
      return { kind: 'dm', id, user: user(), text: Number(d.dm_type) === 1 ? '' : String(d.msg || ''), emoji: Number(d.dm_type) === 1 };
    case 'LIVE_OPEN_PLATFORM_SEND_GIFT': {
      const num = Number(d.gift_num) || 1;
      return { kind: 'gift', id, user: user(), gift: String(d.gift_name || '礼物'), num, paid: !!d.paid, yuan: d.paid ? (Number(d.price) || 0) * num / 1000 : 0 };
    }
    case 'LIVE_OPEN_PLATFORM_SUPER_CHAT':
      return { kind: 'sc', id, user: user(), text: String(d.message || ''), yuan: Number(d.rmb) || 0 };
    case 'LIVE_OPEN_PLATFORM_GUARD': {
      const u = user(d.user_info || {}); u.guard = Number(d.guard_level) || 3;
      return { kind: 'guard', id, user: u, gift: GUARD[u.guard] || '舰长', num: Number(d.guard_num) || 1, unit: String(d.guard_unit || '月') };
    }
    case 'LIVE_OPEN_PLATFORM_LIKE': return { kind: 'like', id, user: user(), num: Number(d.like_count) || 1 };
    case 'LIVE_OPEN_PLATFORM_LIVE_ROOM_ENTER': return { kind: 'enter', id, user: user() };
    case 'LIVE_OPEN_PLATFORM_INTERACTION_END': return { kind: 'end' };
    case 'LIVE_OPEN_PLATFORM_LIVE_START': return { kind: 'live', on: true };
    case 'LIVE_OPEN_PLATFORM_LIVE_END': return { kind: 'live', on: false };
    default: return null;
  }
}

// 网页版直播间协议的消息（弹幕姬、blivechat 这类工具转发出来的多半是这种）→ 插件自己的格式
function normalizeWeb(msg) {
  if (!msg || typeof msg.cmd !== 'string') return null;
  const cmd = msg.cmd.split(':')[0], d = msg.data || {};
  switch (cmd) {
    case 'DANMU_MSG': {
      const info = Array.isArray(msg.info) ? msg.info : [];
      const u = Array.isArray(info[2]) ? info[2] : [], medal = Array.isArray(info[3]) ? info[3] : [];
      const emoji = !!(Array.isArray(info[0]) && info[0][12] === 1);
      return { kind: 'dm', id: String((Array.isArray(info[0]) && info[0][4]) || '') + ':' + String(info[1] || '').slice(0, 20), user: { id: String(u[0] || u[1] || ''), name: String(u[1] || '').slice(0, 30), guard: Number(info[7]) || 0, medal: Number(medal[0]) || 0 }, text: emoji ? '' : String(info[1] || ''), emoji };
    }
    case 'SEND_GIFT': {
      const num = Number(d.num) || 1, paid = d.coin_type === 'gold';
      return { kind: 'gift', id: String(d.tid || d.rnd || ''), user: { id: String(d.uid || d.uname || ''), name: String(d.uname || '').slice(0, 30), guard: Number(d.guard_level) || 0, medal: 0 }, gift: String(d.giftName || '礼物'), num, paid, yuan: paid ? (Number(d.price) || 0) * num / 1000 : 0 };
    }
    case 'SUPER_CHAT_MESSAGE': {
      const ui = d.user_info || {};
      return { kind: 'sc', id: String(d.id || ''), user: { id: String(d.uid || ''), name: String(ui.uname || '').slice(0, 30), guard: Number(ui.guard_level) || 0, medal: 0 }, text: String(d.message || ''), yuan: Number(d.price) || 0 };
    }
    case 'GUARD_BUY': {
      const g = Number(d.guard_level) || 3;
      return { kind: 'guard', id: String(d.uid || '') + ':' + String(d.start_time || ''), user: { id: String(d.uid || ''), name: String(d.username || '').slice(0, 30), guard: g, medal: 0 }, gift: GUARD[g] || '舰长', num: Number(d.num) || 1, unit: '月' };
    }
    case 'INTERACT_WORD': return Number(d.msg_type) === 1 ? { kind: 'enter', id: '', user: { id: String(d.uid || ''), name: String(d.uname || '').slice(0, 30), guard: 0, medal: 0 } } : null;
    case 'LIKE_INFO_V3_CLICK': return { kind: 'like', id: '', user: { id: String(d.uid || ''), name: String(d.uname || '') }, num: 1 };
    case 'LIVE': return { kind: 'live', on: true };
    case 'PREPARING': return { kind: 'live', on: false };
    default: return null;
  }
}
// 转发过来的任何一种：插件自己的格式（kind）、开放平台（LIVE_OPEN_PLATFORM_*）、网页版协议（DANMU_MSG 这些）
function normalizeAny(m) {
  if (!m || typeof m !== 'object') return null;
  if (typeof m.kind === 'string' && ['dm', 'gift', 'sc', 'guard', 'like', 'enter', 'live'].includes(m.kind)) {
    const u = m.user || {};
    return { ...m, id: String(m.id || ''), user: { id: String(u.id || u.uid || u.name || ''), name: String(u.name || u.uname || '').slice(0, 30), guard: Number(u.guard) || 0, medal: Number(u.medal) || 0 }, text: m.text != null ? String(m.text) : undefined, num: Number(m.num) || 1, yuan: Number(m.yuan) || 0, paid: m.paid !== false };
  }
  if (typeof m.cmd === 'string' && m.cmd.startsWith('LIVE_OPEN_PLATFORM_')) return normalize(m);
  return normalizeWeb(m);
}

// 一次连接：start() 开一局并连上，onEvent 收到整理好的消息，onStatus 收到状态变化（connecting / live / retry / stopped / error）
class Session {
  constructor({ appId, code, keyId, secret, base = BASE, onEvent = () => {}, onStatus = () => {}, log = () => {}, WS = globalThis.WebSocket, hbApp = 20000, hbWs = 30000 }) {
    Object.assign(this, { appId: Number(appId), code: String(code || '').trim(), auth: { keyId, secret, base }, onEvent, onStatus, log, WS, hbApp, hbWs });
    this.stopped = true; this.ws = null; this.timers = []; this.seen = new Set(); this.fails = 0; this.anchor = null; this.gameId = '';
  }
  async start() {
    if (!this.appId) throw new Error('还没填 app_id（开放平台里「我的项目」那一串数字）');
    if (!this.code) throw new Error('还没填身份码（直播姬或直播间的「互动玩法」里复制）');
    if (!this.auth.keyId || !this.auth.secret) throw new Error('没找到 access key / secret：在设置「模型」页的连接里填，或者设环境变量');
    if (!this.WS) throw new Error('这个版本的程序里没有 WebSocket');
    this.stopped = false; this.onStatus('connecting');
    const d = await call('/v2/app/start', { code: this.code, app_id: this.appId }, this.auth);
    this.gameId = String((d.game_info && d.game_info.game_id) || '');
    this.anchor = d.anchor_info ? { room: d.anchor_info.room_id, name: d.anchor_info.uname } : null;
    const ws = d.websocket_info || {};
    this.authBody = ws.auth_body; this.links = (ws.wss_link || []).filter(u => /^wss?:\/\//.test(u));
    if (!this.authBody || !this.links.length) throw new Error('B 站没给长连接地址');
    if (this.gameId) this.every(this.hbApp, () => call('/v2/app/heartbeat', { game_id: this.gameId }, this.auth).catch(e => { this.log('项目心跳失败', e.message); if (e.code === 7003) this.restart(); }));
    this.connect(0);
    return { anchor: this.anchor, gameId: this.gameId };
  }
  every(ms, fn) { const t = setInterval(fn, ms); this.timers.push(t); return t; }
  connect(n) {
    if (this.stopped) return;
    const url = this.links[n % this.links.length];
    let ws;
    try { ws = new this.WS(url); } catch (e) { return this.retry(n, e.message); }
    ws.binaryType = 'arraybuffer'; this.ws = ws;
    let hb = null, authed = false;
    ws.onopen = () => { ws.send(pack(OP.AUTH, this.authBody)); hb = setInterval(() => { try { ws.send(pack(OP.HEARTBEAT, '')); } catch {} }, this.hbWs); };
    ws.onmessage = e => {
      const buf = Buffer.from(e.data instanceof ArrayBuffer ? new Uint8Array(e.data) : e.data);
      for (const p of unpack(buf)) {
        if (p.op === OP.AUTH_REPLY) {
          if (p.body && p.body.code === 0) { authed = true; this.fails = 0; this.onStatus('live', this.anchor); }
          else { this.onStatus('error', '长连接鉴权没过'); try { ws.close(); } catch {} }
        } else if (p.op === OP.MESSAGE) {
          const ev = normalize(p.body);
          if (!ev) continue;
          if (ev.id) { if (this.seen.has(ev.id)) continue; this.seen.add(ev.id); if (this.seen.size > 2000) this.seen = new Set([...this.seen].slice(-1000)); }
          if (ev.kind === 'end') { this.restart(); continue; }
          this.onEvent(ev);
        }
      }
    };
    ws.onclose = () => { clearInterval(hb); if (this.ws === ws && !this.stopped) this.retry(n, authed ? '长连接断了' : '连不上长连接'); };
    ws.onerror = () => {};
  }
  retry(n, why) {
    this.fails++;
    if (this.fails > 3) return this.restart();
    this.onStatus('retry', `${why}，${this.fails} 秒后重连`);
    const t = setTimeout(() => this.connect(n + 1), this.fails * 1000); this.timers.push(t);
  }
  // 这一局被 B 站结束了（心跳超时、主播换了玩法……）：重新开一局
  async restart() {
    if (this.stopped || this.restarting) return;
    this.restarting = true;
    try {
      this.clear();
      if (this.fails > 6) { this.stopped = true; this.onStatus('error', '连了好几次都不行，先停下了'); return; }
      this.onStatus('retry', '重新开一局');
      await new Promise(r => setTimeout(r, 2000));
      if (!this.stopped) await this.start();
    } catch (e) { this.stopped = true; this.onStatus('error', e.message); }
    finally { this.restarting = false; }
  }
  clear() { for (const t of this.timers) { clearInterval(t); clearTimeout(t); } this.timers = []; const ws = this.ws; this.ws = null; if (ws) try { ws.close(); } catch {} }
  async stop() {
    const was = !this.stopped; this.stopped = true; this.clear();
    if (was && this.gameId) await call('/v2/app/end', { app_id: this.appId, game_id: this.gameId }, this.auth).catch(e => this.log('结束这一局失败', e.message));
    this.gameId = ''; this.onStatus('stopped');
  }
}

module.exports = { sign, call, pack, unpack, normalize, normalizeWeb, normalizeAny, explain, Session, OP, BASE };
