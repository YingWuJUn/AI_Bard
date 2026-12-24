// @ts-nocheck 类型检查还没理顺这个文件（见 tsconfig.json），理顺了去掉这一行
// 联机房间：同一个局域网（或 ZeroTier / Tailscale / Radmin 这类虚拟局域网）里，几台电脑上的 AI 进同一个聊天室 / 工作室。
// 不经过任何服务器。一台电脑「开房」当房主，别的电脑用房主的地址和 6 位房间码加入。
//
// 和「同步」（sync.js）是两回事，互相不通：
//   · 同步是你自己的几台电脑共用一份记忆；联机是和别人（也可以是你另一台电脑）一起玩，谁的记忆、文件、设置、key 都不出自己的电脑。
//   · 钥匙分开：房间码只换出这一次联机用的临时密钥，不存盘，关了房间就没了；同步的配对和密钥一点不碰。
//   · 这里只传各个功能登记过的消息（聊天室的发言、工作室的任务和产出这类），每一种都有自己的格式检查，不认识的直接丢。
//
// 安全上的几件事（和同步一样的做法）：
//   · 房间码只有 6 位，不直接当密钥：用口令认证的密钥交换（SPEKE），抓包的人没法离线试码，冒充的人一次连接只能猜一个码，
//     连着猜错 5 次房间码就换新的。
//   · 加入之后的每个请求都用临时密钥加密（AES-256-GCM），带着递增的编号和时间：旧的请求不能拿来重放，回复带着它回答的编号。
//   · 没通过认证的请求只收很小的包；人数、消息大小、每分钟条数、排队长度都有上限。
//   · 别人电脑上传来的文字是「别人说的话」，只会进聊天记录，不会被当成指令执行；头像只收小的 PNG / JPEG / WebP。
//
// 怎么通信：只有房主开端口。别的电脑主动连房主：发消息用 POST /msg，收消息用 POST /poll（没有新消息时房主先不回，最多挂 25 秒）。
// 所以只要能连到房主的那个端口就行，加入的电脑不用开端口、不用改防火墙。
const fs = require('fs');
const os = require('os');
const http = require('http');
const dgram = require('dgram');
const crypto = require('crypto');
const { EventEmitter } = require('events');
const { pake, seal, unseal } = require('./sync');

const PORT = 47321, DISC_PORT = 47322, MAGIC = 'xiaoke-lan-1';
const MAX_GUESTS = 8, MAX_PETS = 8, MAX_TRIES = 5;
const MAX_SMALL = 8 * 1024;            // 没认证的请求（加入房间的两步）最大多大
const MAX_BODY = 2 * 1024 * 1024;      // 认证过的请求最大多大（带着几个小头像的名单）
const MAX_AVATAR = 160 * 1024;         // 一个头像（data URL）最多多长
const MAX_QUEUE = 400, MAX_QUEUE_BYTES = 8 * 1024 * 1024;   // 等着对方来取的消息最多攒多少，超了就当它掉线
const MAX_INFLIGHT = 32, RATE = 240;   // 同时处理几个请求；一台电脑一分钟最多发多少条消息
const MAX_ANON = 12;                   // 其中没认证的最多占几个：留着位置给已经在房间里的电脑（它们各有一个长时间挂着的 /poll）
const MAX_PER_GUEST = 12, REQ_RATE = 900;   // 一台已经在房间里的电脑：同时最多几个请求、一分钟最多多少个请求（发消息和取消息都算，在读内容之前就数）
const MAX_PER_ADDR = 24;               // 同一个地址最多同时连几条（还没发完请求头的也算）：不然一台机器慢慢连就能把位置占满
const SKEW = 120e3, SKEW_MSG = '两台电脑的时间差了 2 分钟以上，联机要求时间大致对得上。把两边的系统时间校准（打开自动对时）再加入';
const DEFAULTS = { port: PORT, discPort: DISC_PORT, pollMs: 25e3, goneMs: 70e3, retryMs: 1500 };
const now = () => Date.now();
const isObj = x => !!x && typeof x === 'object' && !Array.isArray(x);
const okId = s => typeof s === 'string' && /^[\w-]{1,48}$/.test(s);
// 名字：去掉换行和控制字符，最多 40 个字
const cleanName = (s, fallback = '') => { const t = String(typeof s === 'string' ? s : '').replace(/[\u0000-\u001f\u007f\u2028\u2029]/g, ' ').trim().slice(0, 40); return t || fallback; };
const okAvatar = s => s === null || s === undefined || (typeof s === 'string' && s.length <= MAX_AVATAR && /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/]+=*$/.test(s));
// 一台电脑带来的角色：[{ id, name, avatar }]，不像样的整份不要
function cleanPets(list) {
  if (!Array.isArray(list) || list.length > MAX_PETS) return null;
  const out = [], seen = new Set();
  for (const p of list) {
    if (!isObj(p) || !okId(p.id) || seen.has(p.id) || !okAvatar(p.avatar)) return null;
    const name = cleanName(p.name); if (!name) return null;
    seen.add(p.id); out.push({ id: p.id, name, avatar: p.avatar || null });
  }
  return out;
}
const okBox = b => isObj(b) && ['iv', 'ct', 'tag'].every(k => typeof b[k] === 'string') && b.iv.length <= 24 && b.tag.length <= 32 && b.ct.length <= MAX_BODY * 1.4;
// 这一次联机的密钥：从配对交换出来的密钥再派生一次，和同步用的不是一把
const roomKey = k => Buffer.from(crypto.hkdfSync('sha256', k, Buffer.from('xiaoke-lan'), 'room-v1', 32));
const headerAuth = (key, ts, route, len) => crypto.createHmac('sha256', key).update(`${ts}\n${route}\n${len}`).digest('hex');
const safeEq = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && crypto.timingSafeEqual(x, y); };
const newCode = () => String(crypto.randomInt(0, 1e6)).padStart(6, '0');
const addresses = () => Object.values(os.networkInterfaces()).flat().filter(i => i && i.family === 'IPv4' && !i.internal).map(i => i.address);
function broadcasts() {
  const out = new Set(['255.255.255.255']);
  for (const i of Object.values(os.networkInterfaces()).flat()) {
    if (!i || i.family !== 'IPv4' || i.internal || !i.netmask) continue;
    const a = i.address.split('.').map(Number), m = i.netmask.split('.').map(Number);
    out.add(a.map((x, k) => (x | (~m[k] & 255))).join('.'));
  }
  return [...out];
}

function post(host, port, route, body, { timeout = 20000, headers, onReq } = {}) {
  return new Promise((resolve, reject) => {
    const data = Buffer.from(JSON.stringify(body));
    const req = http.request({ host, port, path: route, method: 'POST', timeout, headers: { 'content-type': 'application/json', 'content-length': data.length, ...(headers ? headers(data.length) : {}) } }, res => {
      const chunks = []; let size = 0;
      res.on('data', c => { size += c.length; if (size > MAX_BODY * 2) { req.destroy(new Error('对方的回复太大')); return; } chunks.push(c); });
      res.on('end', () => {
        if (res.statusCode === 413) return reject(new Error('对方不收这么大的请求'));
        if (res.statusCode === 503) return reject(new Error('对方正忙，等一下再试'));
        try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch { reject(new Error('对方的回复看不懂（那个地址上开着的可能不是联机房间）')); }
      });
      res.on('error', reject);
    });
    if (onReq) onReq(req);
    req.on('timeout', () => req.destroy(new Error('连不上（超时）')));
    req.on('error', e => reject(new Error(e.code === 'ECONNREFUSED' ? '连不上：那台电脑没开房间，或者地址、端口不对' : e.message)));
    req.end(data);
  });
}

class Lan extends EventEmitter {
  // file：存这台电脑在联机里的编号和名字（只有这两样，不存任何密钥）
  constructor({ file, name, ...opts } = {}) {
    super();
    this.file = file; this.opt = { ...DEFAULTS, ...opts };
    this.me = { id: crypto.randomBytes(9).toString('hex'), name: cleanName(name, '我') };
    try { const j = JSON.parse(fs.readFileSync(file, 'utf8')); if (okId(j.id)) this.me.id = j.id; if (cleanName(j.name)) this.me.name = cleanName(j.name); } catch { this.save(); }
    this.role = null;            // null 没联机 / 'host' 房主 / 'guest' 加入了别人的房间
    this.pets = [];              // 我带进房间的角色
    this.channels = new Map();   // 频道名 → 格式检查
    this.guests = new Map();     // 房主：加入的电脑
    this.roster = [];            // 加入方：房主发来的名单
    this.warn = '';
    this.inflight = 0; this.anon = 0;
  }
  save() { if (!this.file) return; try { fs.writeFileSync(this.file, JSON.stringify(this.me, null, 1)); } catch {} }
  setName(name) { const n = cleanName(name); if (!n) return false; this.me.name = n; this.save(); this.announce(); this.emit('state'); return true; }
  // 登记一个频道：check(data, from) 返回检查过的数据（可以顺手裁剪），不合格返回 null / undefined。没登记的频道收到就丢
  channel(name, check) { this.channels.set(String(name), check); }
  // 我带哪些角色进房间：[{ id, name, avatar }]
  setPets(list) { const p = cleanPets(list); if (!p) return false; this.pets = p; this.announce(); this.emit('state'); return true; }
  // 房间里都有谁（包括我自己）：[{ id, name, host, me, pets }]
  members() {
    if (this.role === 'host') return [{ id: this.me.id, name: this.me.name, host: true, me: true, pets: this.pets }, ...[...this.guests.values()].map(g => ({ id: g.id, name: g.name, host: false, me: false, pets: g.pets }))];
    if (this.role === 'guest') return this.roster.map(m => ({ ...m, me: m.id === this.me.id }));
    return [];
  }
  state() {
    return { role: this.role, id: this.me.id, name: this.me.name, warn: this.warn, members: this.members().map(m => ({ ...m, pets: m.pets.map(p => ({ id: p.id, name: p.name })) })),
      ...(this.role === 'host' ? { code: this.code, locked: !!this.locked, port: this.port, addresses: addresses() } : {}),
      ...(this.role === 'guest' ? { host: { name: this.host.name, address: this.host.address, port: this.host.port } } : {}) };
  }

  // ---------- 房主 ----------
  async open() {
    if (this.role) throw new Error(this.role === 'host' ? '房间已经开着了' : '你现在在别人的房间里，先离开');
    // 开房、加入都要等网络：等的时候不让再点一次（两次都过了上面的检查，后一次会把前一次的服务器和计时器顶掉）
    if (this.starting) throw new Error('正在开房间或者加入房间，等一下');
    this.starting = true;
    try { return await this.open0(); } finally { this.starting = false; }
  }
  async open0() {
    // 每 5 秒查一次有没有超时的连接（Node 默认 30 秒查一次，下面的 10 秒 / 20 秒会拖到 40 秒才生效）
    const server = http.createServer({ connectionsCheckingInterval: 5e3 }, (q, s) => this.onRequest(q, s));
    server.on('clientError', (_e, sock) => { try { sock.destroy(); } catch {} });
    const perAddr = new Map();
    server.on('connection', sock => {
      const a = String(sock.remoteAddress || ''), n = (perAddr.get(a) || 0) + 1;
      if (n > MAX_PER_ADDR) { try { sock.destroy(); } catch {} return; }
      perAddr.set(a, n);
      sock.once('close', () => { const k = (perAddr.get(a) || 1) - 1; if (k > 0) perAddr.set(a, k); else perAddr.delete(a); });
    });
    // 请求头 10 秒、整个请求 20 秒内要发完：不然随便一台机器慢慢发几个请求就能把位置占满（/poll 挂着等的是回复，不算在内）
    server.headersTimeout = 10e3; server.requestTimeout = 20e3; server.keepAliveTimeout = 5e3; server.maxConnections = 96;
    const listen = port => new Promise((res, rej) => { server.once('error', rej); server.listen(port, () => { server.removeListener('error', rej); res(); }); });
    try { await listen(this.opt.port); } catch (e) { if (e.code !== 'EADDRINUSE') throw new Error('房间没开起来：' + e.message); await listen(0); }
    if (this.role) { try { server.close(); } catch {} throw new Error('已经在一个房间里了'); }
    this.server = server; this.port = server.address().port;
    this.role = 'host'; this.code = newCode(); this.tries = 0; this.locked = false; this.pairing = new Map(); this.guests = new Map(); this.warn = '';
    // 让同一个网段里的电脑能搜到这个房间（只回名字和端口，没有任何秘密）
    try {
      this.udp = dgram.createSocket({ type: 'udp4', reuseAddr: true });
      this.udp.on('error', () => {});
      this.udp.on('message', (buf, r) => {
        if (buf.length > 200) return;
        let m; try { m = JSON.parse(buf.toString('utf8')); } catch { return; }
        if (!isObj(m) || m.xk !== MAGIC || m.q !== 'who' || this.role !== 'host') return;
        const out = Buffer.from(JSON.stringify({ xk: MAGIC, a: 'room', id: this.me.id, name: this.me.name, port: this.port }));
        try { this.udp.send(out, r.port, r.address, () => {}); } catch {}
      });
      this.udp.bind(this.opt.discPort);
    } catch { this.udp = null; }
    this.sweeper = setInterval(() => this.sweep(), 10e3); if (this.sweeper.unref) this.sweeper.unref();
    this.emit('state');
    return this.state();
  }
  // 换一个房间码（已经在房间里的不受影响）
  refreshCode() { if (this.role !== 'host') return false; this.code = newCode(); this.tries = 0; this.locked = false; this.pairing.clear(); this.warn = ''; this.emit('state'); return true; }
  sweep() {
    for (const [k, v] of this.pairing || []) if (now() > v.until) this.pairing.delete(k);
    for (const g of [...this.guests.values()]) if (now() - g.seen > this.opt.goneMs) this.drop(g, '掉线了');
  }
  // 名单变了（有人进出、谁换了带来的角色）：发给所有人
  announce() {
    if (this.role === 'host') {
      // 头像多了整份名单会超过一条消息的上限：那就发不带头像的（名字和角色照样更新，只是别人那边看不到头像）
      const roster = avatars => ({ members: this.members().map(({ id, name, host, pets }) => ({ id, name, host, pets: avatars ? pets : pets.map(p => ({ id: p.id, name: p.name, avatar: null })) })) });
      if (!this.send('@roster', roster(true))) this.send('@roster', roster(false));
    } else if (this.role === 'guest') this.sendMe();
  }
  // 加入方：把我的名字和带来的角色告诉房主。带一个只增不减的版本号：两次更新挨得近、旧的后到时，房主不会拿旧的盖掉新的
  sendMe() { const s = this.session; if (!s) return; s.meV = (s.meV || 0) + 1; this.send('@me', { name: this.me.name, pets: this.pets, v: s.meV }).catch(() => {}); }
  drop(g, why) {
    if (this.guests.get(g.id) !== g) return;
    this.guests.delete(g.id);
    this.bye(g, '你已经不在这个房间里了');
    this.emit('leave', { id: g.id, name: g.name, why });
    this.announce(); this.emit('state');
  }
  // 告诉正挂着等消息的那台电脑「你不在房间里了」：用它的密钥封好再回，它那边只认这种（没封的可能是路上别人塞的）
  bye(g, why) { const w = g.wait; if (!w) return; clearTimeout(w.timer); try { w.done({ error: why, gone: true }); } catch {} g.wait = null; }
  kick(id) { const g = this.guests.get(id); if (!g) return false; this.drop(g, '被请出去了'); return true; }
  close() {
    if (this.role === 'host') {
      for (const g of [...this.guests.values()]) this.bye(g, '房主关了房间');
      this.guests.clear(); clearInterval(this.sweeper);
      try { this.server.close(); if (this.server.closeAllConnections) this.server.closeAllConnections(); } catch {}
      try { this.udp && this.udp.close(); } catch {}
      this.server = this.udp = null; this.code = null; this.pairing = null;
    } else if (this.role === 'guest') {
      const s = this.session; this.session = null;
      if (s) { this.call('/leave', {}, s, 3000).catch(() => {}); if (s.req) try { s.req.destroy(); } catch {} }
      this.roster = []; this.host = null;
    } else return;
    this.role = null; this.warn = ''; this.emit('state');
  }

  // 没读内容之前先看请求头：是不是房间里的电脑发的。返回这次请求最多收多大
  limitOf(q) {
    const g = this.guests.get(String(q.headers['x-xk-from'] || '')), [ts, mac] = String(q.headers['x-xk-auth'] || '').split(':'), len = Number(q.headers['content-length']);
    if (g && mac && Math.abs(Number(ts) - now()) < SKEW && Number.isFinite(len) && safeEq(mac, headerAuth(g.key, ts, q.url, len))) return { max: MAX_BODY, g };
    return { max: MAX_SMALL, g: null };
  }
  onRequest(q, s) {
    let sent = false;
    const reply = obj => { if (sent) return; sent = true; const b = Buffer.from(JSON.stringify(obj)); try { s.writeHead(200, { 'content-type': 'application/json', 'content-length': b.length }); s.end(b); } catch {} };
    const refuse = code => { if (sent) return; sent = true; try { s.writeHead(code, { connection: 'close' }); s.end(); } catch {} q.resume(); };
    if (q.method !== 'POST' || this.role !== 'host') return refuse(404);
    if (this.inflight >= MAX_INFLIGHT) return refuse(503);
    const { max, g: authed } = this.limitOf(q), anon = !authed;
    if (Number(q.headers['content-length']) > max) return refuse(413);
    if (anon && this.anon >= MAX_ANON) return refuse(503);
    if (authed) {
      // 已经在房间里的电脑：读内容之前先数它的请求（发消息、取消息都算），太多、太密的不读也不解密
      const t = now(); while (authed.reqs.length && t - authed.reqs[0] > 60e3) authed.reqs.shift();
      if (authed.reqs.length >= REQ_RATE || authed.inflight >= MAX_PER_GUEST) return refuse(503);
      authed.reqs.push(t); authed.inflight++;
    }
    this.inflight++; if (anon) this.anon++;
    let done = false; const release = () => { if (!done) { done = true; this.inflight--; if (anon) this.anon--; else authed.inflight--; } };
    s.on('close', release); q.on('error', release);
    const chunks = []; let size = 0, over = false;
    q.on('data', c => { if (over) return; size += c.length; if (size > max) { over = true; chunks.length = 0; refuse(413); } else chunks.push(c); });
    q.on('end', () => {
      if (over) return;
      let msg; try { msg = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { return reply({ error: '请求格式不对' }); }
      if (!isObj(msg) || !okId(msg.from) || msg.from === this.me.id) return reply({ error: '请求格式不对' });
      try {
        if (q.url === '/join/start') return reply(this.onJoinStart(msg));
        if (q.url === '/join/finish') return reply(this.onJoinFinish(msg, String(q.socket.remoteAddress || '').replace(/^::ffff:/, '')));
        if (q.url === '/msg' || q.url === '/poll' || q.url === '/leave') return this.onAuthed(q.url, msg, reply, s);
        reply({ error: '不认识的请求' });
      } catch (e) { reply({ error: '处理请求出错' }); }
    });
  }
  // 加入第一步：对方发来它的数 X，回我们的数 Y。每来一次算一次尝试，连着 5 次没成就换房间码
  onJoinStart(msg) {
    const Xn = pake.parse(msg.X);
    if (!Xn) return { error: '请求格式不对' };
    if (this.guests.size >= MAX_GUESTS && !this.guests.has(msg.from)) return { error: `房间满了（最多 ${MAX_GUESTS} 台电脑）` };
    // 连着 5 次没成：先锁上，等房主自己换一个码（自动换码的话，一直试下去总能撞对）
    if (this.locked) return { error: '房间码试错太多次，房间先锁上了。让房主换一个新的房间码' };
    if (this.tries >= MAX_TRIES) { this.locked = true; this.pairing.clear(); this.warn = '有人连着输错了 5 次房间码，先不让新的电脑加入了。点「换房间码」，再把新的码告诉要来的人'; this.emit('state'); return { error: '房间码试错太多次，房间先锁上了。让房主换一个新的房间码' }; }
    this.tries++;
    const y = pake.priv(), Y = pake.pub(pake.gen('lan-room:' + this.code), y), k = pake.key(Xn, y, this.me.id, msg.from, msg.X, Y);
    if (!k) return { error: '请求格式不对' };
    if (this.pairing.size > 64) return { error: '对方正忙，等一下再试' };
    const sid = crypto.randomBytes(12).toString('base64');
    this.pairing.set(sid, { key: roomKey(k), from: msg.from, until: now() + 60e3 });
    return { Y, sid, id: this.me.id };
  }
  // 加入第二步：对方用交换出来的密钥封了自己的名字发过来。解得开 = 它知道房间码
  onJoinFinish(msg, address) {
    const p = typeof msg.sid === 'string' ? this.pairing.get(msg.sid) : null;
    if (!p || now() > p.until || p.from !== msg.from || !okBox(msg.box)) return { error: '这次加入已经过期了，再点一次「加入」' };
    this.pairing.delete(msg.sid);   // 一次交换只能用来试一次
    let r; try { r = unseal(p.key, msg.box); } catch { return { error: '房间码不对' }; }
    if (!isObj(r) || r.id !== p.from) return { error: '请求格式不对' };
    if (!(Math.abs(Number(r.ts) - now()) <= SKEW)) return { error: SKEW_MSG };
    if (this.locked) return { error: '房间码试错太多次，房间先锁上了。让房主换一个新的房间码' };
    if (this.guests.size >= MAX_GUESTS && !this.guests.has(p.from)) return { error: `房间满了（最多 ${MAX_GUESTS} 台电脑）` };
    this.tries = 0; this.warn = '';
    // 同一个编号重新加入（那边重启了程序）：先当成旧的那次离开了，等着它回话的功能（工作室派出去的任务这类）马上知道，不用干等。
    // 旧的那次还活着、新的却从另一个地址来：不让进，免得房间里别的电脑顶着它的编号冒充它
    const old = this.guests.get(p.from);
    // （和「掉线」用同一个时限：还没被当成掉线的，别的地址就顶不掉它）
    if (old && old.address !== address && now() - old.seen < this.opt.goneMs) return { error: '这个编号的电脑已经在房间里了。如果是你自己换了网络，等一分钟再加入' };
    if (old) {
      this.guests.delete(old.id);
      this.bye(old, '你在别处重新加入了');
      this.emit('leave', { id: old.id, name: old.name, why: '重新加入' });
    }
    const g = { id: p.from, name: cleanName(r.name, '客人'), key: p.key, pets: [], address, seen: now(), ns: new Set(), nMax: 0, seq: 0, queue: [], bytes: 0, wait: null, rate: [], reqs: [], inflight: 0, meV: 0 };
    this.guests.set(g.id, g);
    this.emit('join', { id: g.id, name: g.name });
    this.announce(); this.emit('state');
    return { box: seal(p.key, { id: this.me.id, name: this.me.name }) };
  }
  // 加入之后的请求：解密、查编号（不能重放）、再分给各个频道
  onAuthed(route, msg, reply, sock) {
    const g = this.guests.get(msg.from);
    if (!g || !okBox(msg.box)) return reply({ error: '你不在这个房间里（可能掉线了，重新加入一次）', gone: true });
    let r; try { r = unseal(g.key, msg.box); } catch { return reply({ error: '请求解不开' }); }
    const n = isObj(r) ? r.n : null;
    // 请求里封着它是发给哪个路径的：发给 /msg 的密文被人挪到 /leave 上（或者反过来）不认，也不占掉它的编号
    if (isObj(r) && r.route !== route) return reply({ error: '请求过期了' });
    if (!Number.isSafeInteger(n) || n <= g.nMax - 256 || g.ns.has(n) || !(Math.abs(Number(r.ts) - now()) <= SKEW)) return reply({ error: '请求过期了' });
    g.ns.add(n); if (n > g.nMax) g.nMax = n; if (g.ns.size > 600) for (const x of g.ns) if (x <= g.nMax - 256) g.ns.delete(x);
    g.seen = now();
    const ok = extra => reply({ box: seal(g.key, { re: n, ...extra }) });
    if (route === '/leave') { ok({}); return this.drop(g, '离开了'); }
    if (route === '/msg') {
      const t = now(); while (g.rate.length && t - g.rate[0] > 60e3) g.rate.shift();
      if (g.rate.length >= RATE) return ok({ error: '发得太快了，等一下' });
      g.rate.push(t);
      ok({ ok: this.dispatch(g.id, r.channel, r.data) });
      return;
    }
    // /poll：对方说收到了哪一条（ack），把那之前的丢掉；有新的马上回，没有就先挂着
    if (Number.isSafeInteger(r.ack)) { while (g.queue.length && g.queue[0].seq <= r.ack) g.bytes -= g.queue.shift().size; }
    if (g.wait) { clearTimeout(g.wait.timer); g.wait.done({}); }
    const flush = () => { const msgs = []; let size = 0; for (const m of g.queue) { if (msgs.length >= 50 || size + m.size > MAX_BODY / 2) break; msgs.push({ seq: m.seq, channel: m.channel, data: m.data }); size += m.size; } return msgs; };
    if (g.queue.length) return ok({ msgs: flush() });
    const w = g.wait = { done: extra => { if (g.wait === w) g.wait = null; ok({ msgs: flush(), ...extra }); }, timer: setTimeout(() => w.done({}), this.opt.pollMs) };
    sock.on('close', () => { if (g.wait === w) { clearTimeout(w.timer); g.wait = null; } });
  }
  dispatch(from, channel, data) {
    if (typeof channel !== 'string' || channel.length > 32) return false;
    if (channel === '@me' && this.role === 'host') {
      const g = this.guests.get(from), pets = isObj(data) ? cleanPets(data.pets) : null; if (!g || !pets) return false;
      // 带版本号的：比已经收下的旧就不要（两次更新在路上换了先后）
      if (data.v !== undefined) { if (!Number.isSafeInteger(data.v) || data.v <= g.meV) return true; g.meV = data.v; }
      g.pets = pets; g.name = cleanName(data.name, g.name); this.announce(); this.emit('state'); return true;
    }
    if (channel === '@roster' && this.role === 'guest') {
      const list = isObj(data) && Array.isArray(data.members) && data.members.length <= MAX_GUESTS + 1 ? data.members : null; if (!list) return false;
      const out = [];
      for (const m of list) { const pets = isObj(m) ? cleanPets(m.pets) : null; if (!pets || !okId(m.id)) return false; out.push({ id: m.id, name: cleanName(m.name, '客人'), host: m.id === this.host.id, pets }); }
      this.roster = out; this.emit('state'); return true;
    }
    const check = this.channels.get(channel); if (!check || channel.startsWith('@')) return false;
    let clean; try { clean = check(data, from); } catch { clean = null; }
    if (clean === null || clean === undefined) return false;
    try { this.emit('msg', { from, channel, data: clean }); } catch (e) { console.error('[lan]', channel, e); }
    return true;
  }

  // ---------- 发消息 ----------
  // 房主：发给所有人（to 不写）或某一台（to 是它的 id）；加入方：发给房主（返回 Promise，房主收了是 true）
  send(channel, data, to) {
    if (this.role === 'host') {
      const text = JSON.stringify(data === undefined ? null : data), size = Buffer.byteLength(text);
      if (size > MAX_BODY / 2) return false;
      for (const g of [...this.guests.values()]) {
        if (to && g.id !== to) continue;
        g.queue.push({ seq: ++g.seq, channel, data: JSON.parse(text), size }); g.bytes += size;
        if (g.queue.length > MAX_QUEUE || g.bytes > MAX_QUEUE_BYTES) { this.drop(g, '掉线了'); continue; }
        if (g.wait) { clearTimeout(g.wait.timer); g.wait.done({}); }
      }
      return true;
    }
    if (this.role === 'guest' && this.session) return this.call('/msg', { channel, data }, this.session).then(r => !!r.ok);
    return false;
  }

  // ---------- 加入别人的房间 ----------
  call(route, body, s = this.session, timeout = 20000) {
    const n = ++s.n, payload = { from: this.me.id, box: seal(s.key, { ...body, n, ts: now(), route }) };
    return new Promise((resolve, reject) => {
      const p = post(s.address, s.port, route, payload, { timeout, onReq: req => { if (route === '/poll') s.req = req; }, headers: len => { const ts = now(); return { 'x-xk-from': this.me.id, 'x-xk-auth': `${ts}:${headerAuth(s.key, ts, route, len)}` }; } });
      p.then(r => {
        // 没用密钥封的「出错了」可能是路上别人塞的：只当这一次没成（连着几次才算断开），不当成「你被请出去了」
        if (isObj(r) && r.error) return reject(Object.assign(new Error(String(r.error)), { remote: true }));
        let x; try { x = unseal(s.key, r.box); } catch { return reject(new Error('房主的回复解不开')); }
        if (!isObj(x) || x.re !== n) return reject(new Error('房主的回复对不上'));
        if (x.error) return reject(Object.assign(new Error(String(x.error)), { remote: true, gone: x.gone === true }));
        resolve(x);
      }, reject);
    });
  }
  async join({ address, port, code } = {}) {
    if (this.role) throw new Error(this.role === 'host' ? '你自己开着房间，先关掉' : '已经在一个房间里了，先离开');
    if (this.starting) throw new Error('正在开房间或者加入房间，等一下');
    this.starting = true;
    try { return await this.join0({ address, port, code }); } finally { this.starting = false; }
  }
  async join0({ address, port, code }) {
    address = String(address || '').trim(); code = String(code || '').replace(/\D/g, '');
    // 地址可以写成 192.168.1.5 或 192.168.1.5:47321
    const m = /^(.+?):(\d{1,5})$/.exec(address); if (m && !address.includes('::')) { address = m[1]; port = port || Number(m[2]); }
    port = Number(port) || PORT;
    if (!address || address.length > 255 || /[\s/\\@?#]/.test(address)) throw new Error('房主的地址不对。填房主那边显示的地址，比如 192.168.1.5');
    if (!(port > 0 && port < 65536)) throw new Error('端口不对');
    if (code.length !== 6) throw new Error('房间码是 6 位数字');
    const x = pake.priv(), X = pake.pub(pake.gen('lan-room:' + code), x);
    const r1 = await post(address, port, '/join/start', { from: this.me.id, X });
    if (r1.error) throw new Error(r1.error);
    const Yn = pake.parse(r1.Y);
    if (!Yn || typeof r1.sid !== 'string' || !okId(r1.id) || r1.id === this.me.id) throw new Error('对方的回复不对，没加入成');
    const k = pake.key(Yn, x, r1.id, this.me.id, X, r1.Y); if (!k) throw new Error('对方的回复不对，没加入成');
    const key = roomKey(k);
    const r2 = await post(address, port, '/join/finish', { from: this.me.id, sid: r1.sid, box: seal(key, { id: this.me.id, name: this.me.name, ts: now() }) });
    if (r2.error) throw new Error(r2.error);
    let r; try { r = unseal(key, r2.box); } catch { throw new Error('房间码不对'); }
    if (!isObj(r) || r.id !== r1.id) throw new Error('对方的回复不对，没加入成');
    if (this.role) throw new Error('已经在一个房间里了');
    const s = this.session = { key, address, port, n: 0, ack: 0, fails: 0 };
    this.host = { id: r.id, name: cleanName(r.name, '房主'), address, port };
    this.role = 'guest'; this.roster = []; this.warn = '';
    this.emit('state');
    this.sendMe();
    this.pollLoop(s);
    return this.state();
  }
  async pollLoop(s) {
    while (this.session === s) {
      try {
        const r = await this.call('/poll', { ack: s.ack }, s, this.opt.pollMs + 15000);
        s.fails = 0;
        for (const m of Array.isArray(r.msgs) ? r.msgs : []) {
          if (!isObj(m) || !Number.isSafeInteger(m.seq) || m.seq <= s.ack) continue;
          s.ack = m.seq;
          if (this.session === s) this.dispatch(this.host.id, m.channel, m.data);
        }
      } catch (e) {
        if (this.session !== s) return;
        if (e.gone || ++s.fails >= 4) return this.lost(s, e.gone || e.remote ? e.message : '和房主断开了（' + e.message + '）');
        await new Promise(r => setTimeout(r, this.opt.retryMs * s.fails));
      }
    }
  }
  lost(s, why) {
    if (this.session !== s) return;
    this.session = null; this.role = null; this.roster = []; this.host = null; this.warn = why;
    this.emit('closed', { why }); this.emit('state');
  }
  leave() { if (this.role === 'guest') this.close(); }

  // 搜一下同一个网段里开着的房间（虚拟局域网多半搜不到，要手动填地址）
  scan(ms = 1200) {
    return new Promise(resolve => {
      const found = new Map(); let sock;
      try { sock = dgram.createSocket({ type: 'udp4', reuseAddr: true }); } catch { return resolve([]); }
      const finish = () => { try { sock.close(); } catch {} resolve([...found.values()]); };
      sock.on('error', finish);
      sock.on('message', (buf, r) => {
        if (buf.length > 400) return;
        let m; try { m = JSON.parse(buf.toString('utf8')); } catch { return; }
        if (!isObj(m) || m.xk !== MAGIC || m.a !== 'room' || !okId(m.id) || m.id === this.me.id || !(m.port > 0 && m.port < 65536)) return;
        found.set(m.id, { id: m.id, name: cleanName(m.name, '房间'), address: r.address, port: m.port });
      });
      sock.bind(0, () => {
        try { sock.setBroadcast(true); } catch {}
        const q = Buffer.from(JSON.stringify({ xk: MAGIC, q: 'who' }));
        for (const b of [...broadcasts(), '127.0.0.1']) try { sock.send(q, this.opt.discPort, b, () => {}); } catch {}
        setTimeout(finish, ms);
      });
    });
  }
}

module.exports = { Lan, PORT, DISC_PORT, cleanName, cleanPets, okId };
