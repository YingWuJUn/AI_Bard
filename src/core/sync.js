// 局域网同步：同一个网络里的两台（或几台）电脑互相同步她的记忆、角色包、学会的表情、AI大家族档案和设置。
// 不经过任何服务器。第一次用 6 位配对码配对，之后所有通信都用配对时生成的密钥加密（AES-256-GCM）。
//
// 同步什么：<用户数据>/memory、characters、learned 三个目录，加上设置和档案（去掉位置这类只属于这台电脑的项）。
// 不同步：连接里的 key（本来就不存，只存变量名）、插件数据、外部插件的信任列表、窗口位置。
//
// 几台电脑：星形结构（决策 #79）。一台是主机，其他电脑只和主机同步、互相不直接同步。发出配对码的那台当主机，
//   只有主机能配对新电脑；主机可以把位置交给另一台（先和所有电脑同步一遍，再把连接转过去）。
// 怎么合并：每台跟着主机的电脑负责发起和主机的同步，记着上次同步完每个文件的样子（base）。
//   只有一边改了 → 用改了的那边；两边都改了 → 日记这类一行一条的 .jsonl 文件按行三方合并（两边新加的都留，
//   任一边删掉的都删）；其他文件用后改的那份。主机有改动时会"敲一下"其他电脑，让它们马上来同步；
//   一台电脑传上来新东西后，主机马上敲其他电脑。
const fs = require('fs');
const path = require('path');
const os = require('os');
const http = require('http');
const dgram = require('dgram');
const crypto = require('crypto');
const { EventEmitter } = require('events');

const PORT = 47319, DISC_PORT = 47318, MAGIC = 'xiaoke-sync-1';
const DIRS = ['memory', 'characters', 'learned'];
const MAX_FILE = 20 * 1024 * 1024;
// 这一版能做的事，放在 /manifest 的回复里（键名不是合法路径，旧版会自动忽略）。
// big：清单里会列出超限文件（不列的旧版，缺项不能当成删除）；expect：/put 会核对接收端当前版本、逐个回报写成功的文件
const CAPS_KEY = '@caps', CAPS = { big: true, expect: true };
const sha = b => crypto.createHash('sha1').update(b).digest('hex');
const lineHash = l => sha(l).slice(0, 12);
const now = () => Date.now();

function seal(key, obj) {
  const iv = crypto.randomBytes(12), c = crypto.createCipheriv('aes-256-gcm', key, iv);
  const ct = Buffer.concat([c.update(JSON.stringify(obj), 'utf8'), c.final()]);
  return { iv: iv.toString('base64'), ct: ct.toString('base64'), tag: c.getAuthTag().toString('base64') };
}
function unseal(key, env) {
  const d = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(env.iv, 'base64'));
  d.setAuthTag(Buffer.from(env.tag, 'base64'));
  return JSON.parse(Buffer.concat([d.update(Buffer.from(env.ct, 'base64')), d.final()]).toString('utf8'));
}
const keyOf = secret => Buffer.from(crypto.hkdfSync('sha256', Buffer.from(secret, 'base64'), 'xiaoke-sync', 'v1', 32));
const codeKey = (code, salt) => crypto.scryptSync(String(code), Buffer.from(salt, 'base64'), 32, { N: 1 << 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });

// 日记行按时间排；解析不了的保持原来的相对顺序
function sortLines(lines) {
  return lines.map((l, i) => { let t = Infinity; try { t = JSON.parse(l).t ?? Infinity; } catch {} return { l, i, t: typeof t === 'number' ? t : Date.parse(t) || Infinity }; })
    .sort((a, b) => (a.t - b.t) || (a.i - b.i)).map(x => x.l);
}
// 三方合并：两边都有的留；只有一边有、且上次同步时没有的（新加的）留；上次有、现在某一边没了的（删掉的）丢
function mergeLines(localTxt, remoteTxt, baseSet) {
  const L = localTxt.split('\n').filter(Boolean), R = remoteTxt.split('\n').filter(Boolean);
  const Ls = new Set(L), Rs = new Set(R), base = baseSet ? new Set(baseSet) : null, out = new Set();
  for (const l of L) if (Rs.has(l) || !base || !base.has(lineHash(l))) out.add(l);
  for (const l of R) if (!out.has(l) && (Ls.has(l) || !base || !base.has(lineHash(l)))) out.add(l);
  const merged = sortLines([...out]);
  return merged.length ? merged.join('\n') + '\n' : '';
}

class Sync extends EventEmitter {
  // dir：用户数据目录。virtual：{ '@settings': { read() → 对象, write(对象) }, ... } 不是文件、但也要同步的东西
  constructor({ dir, virtual = {} }) {
    super();
    Object.assign(this, { dir, virtual });
    this.file = path.join(dir, 'sync.json');
    this.seen = new Map();      // 局域网里看到的其他小克：id → { name, host, port, t }
    this.hashCache = new Map(); // 文件路径 → { m, size, h }
    this.busy = new Set();      // 正在和谁同步
    this.ivs = new Map();       // 防重放：最近收到的 iv
    this.code = null;
    this.load();
  }

  load() {
    let d = {}; try { d = JSON.parse(fs.readFileSync(this.file, 'utf8')); } catch {}
    this.cfg = { enabled: false, id: crypto.randomBytes(8).toString('hex'), name: os.hostname().replace(/\.local$/, ''), peers: [], base: {}, vt: {}, ...d };
    if (!d.id) this.save();
    return this;
  }
  save() { try { fs.writeFileSync(this.file, JSON.stringify(this.cfg, null, 1)); } catch (e) { console.error('[sync]', e.message); } }
  peer(id) { return this.cfg.peers.find(p => p.id === id); }
  // 这台在星形结构里的位置：host 主机 / member 跟着主机 / null 还没配对。
  // 旧版配对的（没记角色）：两两之间 id 小的那台当主机，和以前"id 小的发起"保持一致
  role() {
    if (this.cfg.role && this.cfg.peers.length) return this.cfg.role;
    if (!this.cfg.peers.length) return null;
    return this.cfg.peers.every(p => this.cfg.id < p.id) ? 'host' : 'member';
  }
  hostPeer() { return this.role() === 'member' ? this.cfg.peers[0] : null; }
  initiates(p) { return this.role() === 'member' || (!this.cfg.role && this.cfg.id < p.id); }

  // ---------- 开关 ----------
  setEnabled(on) { this.cfg.enabled = !!on; this.save(); on ? this.start() : this.stop(); }
  setName(name) { this.cfg.name = String(name || '').trim().slice(0, 40) || os.hostname(); this.save(); }
  start() {
    if (!this.cfg.enabled || this.server) return;
    this.server = http.createServer((q, s) => this.onRequest(q, s));
    this.server.on('error', e => {
      if (e.code === 'EADDRINUSE' && this.port !== 0) { this.port = 0; this.server.listen(0); }
      else { this.lastError = '同步服务没开起来：' + e.message; this.emit('status'); }
    });
    this.server.on('listening', () => { this.port = this.server.address().port; this.announce(); });
    this.port = PORT; this.server.listen(PORT, '0.0.0.0');
    try {
      this.udp = dgram.createSocket({ type: 'udp4', reuseAddr: true });
      this.udp.on('message', (m, r) => this.onAnnounce(m, r));
      this.udp.on('error', e => console.error('[sync] udp', e.message));
      this.udp.bind(DISC_PORT, () => { try { this.udp.setBroadcast(true); } catch {} this.announce(); });
    } catch (e) { console.error('[sync] udp', e.message); }
    this.timers = [setInterval(() => this.announce(), 15e3), setInterval(() => this.tick(), 60e3)];
    setTimeout(() => this.tick(), 5e3);
  }
  stop() {
    for (const t of this.timers || []) clearInterval(t); this.timers = [];
    try { this.server && this.server.close(); } catch {} this.server = null;
    try { this.udp && this.udp.close(); } catch {} this.udp = null;
  }

  // ---------- 发现 ----------
  broadcasts() {
    const out = new Set(['255.255.255.255']);
    for (const list of Object.values(os.networkInterfaces())) for (const i of list || []) {
      if (i.family !== 'IPv4' || i.internal || !i.netmask) continue;
      const a = i.address.split('.').map(Number), m = i.netmask.split('.').map(Number);
      out.add(a.map((x, k) => (x | (~m[k] & 255))).join('.'));
    }
    return [...out];
  }
  announce() {
    if (!this.udp || !this.server || !this.port) return;
    const msg = Buffer.from(JSON.stringify({ xk: MAGIC, id: this.cfg.id, name: this.cfg.name, port: this.port }));
    for (const b of this.broadcasts()) this.udp.send(msg, DISC_PORT, b, () => {});
  }
  onAnnounce(buf, rinfo) {
    let m; try { m = JSON.parse(buf.toString('utf8')); } catch { return; }
    if (!m || m.xk !== MAGIC || !m.id || m.id === this.cfg.id || !Number.isInteger(m.port)) return;
    const fresh = !this.seen.has(m.id);
    this.seen.set(m.id, { id: m.id, name: String(m.name || '').slice(0, 40), host: rinfo.address, port: m.port, t: now() });
    const p = this.peer(m.id);
    if (p && (p.host !== rinfo.address || p.port !== m.port)) { p.host = rinfo.address; p.port = m.port; this.save(); }
    if (fresh) {
      // 新看到的电脑：直接回它一声，免得要等下一轮广播（15 秒）它才知道我们
      if (this.udp && this.port) this.udp.send(Buffer.from(JSON.stringify({ xk: MAGIC, id: this.cfg.id, name: this.cfg.name, port: this.port })), DISC_PORT, rinfo.address, () => {});
      this.emit('status'); if (p) this.tick();
    }
  }

  // ---------- 配对 ----------
  // 被配对的一方：生成 6 位码，5 分钟有效，最多试错 5 次
  newCode() {
    if (this.role() === 'member') throw new Error(`这台跟着「${this.hostPeer().name}」同步，新电脑要在主机上配对`);
    this.code = { code: String(crypto.randomInt(0, 1e6)).padStart(6, '0'), until: now() + 5 * 60e3, tries: 0 };
    return { code: this.code.code, until: this.code.until };
  }
  // 发起配对的一方：host 是对方的地址（从发现列表里选，或手动输入 IP）
  // prefer：第一次同步时两边内容不一样的文件听谁的。'them' = 用对方的（这台是新装的，默认），'me' = 用这台的
  async pair(host, port, code, prefer = 'them') {
    code = String(code || '').replace(/\D/g, '');
    if (code.length !== 6) throw new Error('配对码是 6 位数字');
    if (this.role() === 'member') throw new Error(`这台已经跟着「${this.hostPeer().name}」同步了，要换主机先取消配对`);
    if (this.role() === 'host') throw new Error('这台是主机，已经连着别的电脑。要加入别的主机，先把这里的配对都取消（或者把主机交给别的电脑）');
    const secret = crypto.randomBytes(32).toString('base64'), salt = crypto.randomBytes(16).toString('base64');
    const key = codeKey(code, salt);
    const res = await this.raw(host, port || PORT, '/pair', { from: this.cfg.id, salt, box: seal(key, { secret, id: this.cfg.id, name: this.cfg.name, port: this.port || PORT, prefer, ts: now() }) });
    if (res.error) throw new Error(res.error);
    let r; try { r = unseal(key, res.box); } catch { throw new Error('对方的回复解不开，配对码可能不对'); }
    this.addPeer({ id: r.id, name: r.name, host, port: port || PORT, secret, winner: prefer === 'me' ? this.cfg.id : r.id });
    this.cfg.role = 'member'; this.save(); this.emit('status');
    this.tick();
    return { id: r.id, name: r.name };
  }
  addPeer(p) {
    this.cfg.peers = this.cfg.peers.filter(x => x.id !== p.id);
    this.cfg.peers.push({ ...p, paired: now(), lastSync: null });
    delete this.cfg.base[p.id]; this.save(); this.emit('status');
  }
  unpair(id) { this.cfg.peers = this.cfg.peers.filter(p => p.id !== id); delete this.cfg.base[id]; if (!this.cfg.peers.length) delete this.cfg.role; this.save(); this.emit('status'); }

  // 把主机交给另一台（决策 #79）：所有电脑都要在线。先和每台同步一遍，再让新主机接手其他电脑的连接，
  // 告诉其他电脑换主机，最后这台变成跟着新主机的电脑。
  async handover(toId) {
    if (this.role() !== 'host') throw new Error('只有主机能把主机交给别的电脑');
    const to = this.peer(toId); if (!to) throw new Error('找不到这台电脑');
    // 先和每台都同步一遍；有一台连不上就整个不换（什么都还没改）
    for (const p of this.cfg.peers) {
      while (this.busy.has(p.id)) await new Promise(r => setTimeout(r, 200));
      try { await this.syncWith(p); } catch (e) { throw new Error(`「${p.name}」连不上（${e.message}）。换主机时所有电脑都要开着同步`); }
    }
    const others = this.cfg.peers.filter(p => p.id !== toId);
    await this.call(to, '/become-host', { members: others.map(({ id, name, host, port, secret }) => ({ id, name, host, port, secret })) });
    const failed = [];
    for (const p of others) {
      try { await this.call(p, '/new-host', { id: to.id, name: to.name, host: to.host, port: to.port }); }
      catch (e) { failed.push(p.name); }
    }
    this.cfg.peers = [to]; for (const p of others) delete this.cfg.base[p.id];
    this.cfg.role = 'member'; this.save(); this.emit('status');
    return { ok: true, failed };
  }

  // ---------- 网络 ----------
  raw(host, port, route, body, timeout = 20000) {
    return new Promise((resolve, reject) => {
      const data = Buffer.from(JSON.stringify(body));
      const req = http.request({ host, port, path: route, method: 'POST', timeout, headers: { 'content-type': 'application/json', 'content-length': data.length } }, res => {
        const chunks = []; res.on('data', c => chunks.push(c));
        res.on('end', () => { try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch { reject(new Error('对方回复看不懂')); } });
      });
      req.on('timeout', () => req.destroy(new Error('连不上（超时）')));
      req.on('error', e => reject(new Error(e.code === 'ECONNREFUSED' ? '对方没开同步' : e.message)));
      req.end(data);
    });
  }
  async call(peer, route, body) {
    const key = keyOf(peer.secret);
    const res = await this.raw(peer.host, peer.port, route, { from: this.cfg.id, box: seal(key, { route, ts: now(), body }) }, 60000);
    if (res.error) throw new Error(res.error);
    const r = unseal(key, res.box);
    if (Math.abs(r.ts - now()) > 120e3) throw new Error('两台电脑的时间差太多（超过 2 分钟），先校准系统时间');
    return r.body;
  }
  onRequest(q, s) {
    const reply = obj => { const b = Buffer.from(JSON.stringify(obj)); s.writeHead(200, { 'content-type': 'application/json', 'content-length': b.length }); s.end(b); };
    if (q.method !== 'POST') { s.writeHead(404); return s.end(); }
    const chunks = []; let size = 0;
    q.on('data', c => { size += c.length; if (size > 200 * 1024 * 1024) q.destroy(); else chunks.push(c); });
    q.on('end', () => this.handle(q, chunks, reply).catch(() => { try { reply({ error: '处理请求出错' }); } catch {} }));
  }
  async handle(q, chunks, reply) {
    {
      let msg; try { msg = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { return reply({ error: '请求格式不对' }); }
      // JSON 能解析不代表是我们要的样子（比如 null、数组）：先检查信封
      const isObj = x => !!x && typeof x === 'object' && !Array.isArray(x);
      if (!isObj(msg) || !isObj(msg.box) || (q.url !== '/pair' && typeof msg.from !== 'string')) return reply({ error: '请求格式不对' });
      const host = String(q.socket.remoteAddress || '').replace(/^::ffff:/, '');
      if (q.url === '/pair') return reply(this.onPair(msg, host));
      const peer = this.peer(msg.from);
      if (!peer) return reply({ error: '还没配对' });
      const key = keyOf(peer.secret);
      let inner; try { inner = unseal(key, msg.box); } catch { return reply({ error: '解不开，可能需要重新配对' }); }
      if (!isObj(inner)) return reply({ error: '请求格式不对' });
      if (inner.route !== q.url || Math.abs(inner.ts - now()) > 120e3) return reply({ error: '请求过期了，检查两台电脑的系统时间' });
      if (this.ivs.has(msg.box.iv)) return reply({ error: '重复的请求' });
      this.ivs.set(msg.box.iv, now()); for (const [k, t] of this.ivs) if (now() - t > 180e3) this.ivs.delete(k);
      if (peer.host !== host) { peer.host = host; this.save(); }
      try { reply({ box: seal(key, { ts: now(), body: await this.serve(peer, q.url, inner.body || {}) }) }); }
      catch (e) { reply({ box: seal(key, { ts: now(), body: { error: e.message } }) }); }
    }
  }
  onPair(msg, host) {
    const c = this.code;
    if (this.role() === 'member') return { error: '这台不是主机。请在主机上生成配对码' };
    if (!c || now() > c.until) return { error: '对方现在没在等配对。在那台电脑的「同步」页点「让别的电脑来配对」' };
    if (c.tries >= 5) { this.code = null; return { error: '配对码试错太多次，请重新生成' }; }
    let r; const key = codeKey(c.code, msg.salt || '');
    try { r = unseal(key, msg.box); } catch { c.tries++; return { error: '配对码不对' }; }
    if (!r || typeof r !== 'object' || !r.secret || !r.id || r.id === this.cfg.id) return { error: '配对信息不完整' };
    this.code = null;
    this.addPeer({ id: r.id, name: String(r.name || '').slice(0, 40), host, port: r.port || PORT, secret: r.secret, winner: r.prefer === 'me' ? r.id : this.cfg.id });
    this.cfg.role = 'host'; this.save(); this.emit('status');
    this.emit('paired', { id: r.id, name: r.name });
    return { box: seal(key, { id: this.cfg.id, name: this.cfg.name }) };
  }
  async serve(peer, route, body) {
    if (route === '/manifest') return { ...this.manifest(), [CAPS_KEY]: { h: 'caps', ...CAPS } };
    // 超过上限的文件不给（旧版发起方看到清单里的 big 项会来要，给了就把大文件传过去了）
    if (route === '/get') { const out = {}; for (const p of body.paths || []) { const b = this.readItem(p); out[p] = b && b.length <= MAX_FILE ? b.toString('base64') : null; } return out; }
    if (route === '/put') {
      // expect：发起方以为这边现在是哪一版（null = 没有这个文件）。不一样说明这边在清单之后又改了，先不写，等下一轮合并（issue #9）
      const changed = [], done = [], expect = body.expect || null;
      for (const [p, v] of Object.entries(body.files || {})) {
        if (expect && p in expect) { const cur = this.readItem(p); if ((cur ? sha(cur) : null) !== expect[p]) continue; }
        const data = v == null ? null : Buffer.from(v, 'base64');
        const r = this.writeItem(p, data, body.mtimes && body.mtimes[p]);
        if (r) changed.push(p);
        // 写成功、或者要删的本来就没有，才算这一项完成（issue #10）
        if (r || (data == null && !this.virtual[p] && this.resolve(p) && !fs.existsSync(this.resolve(p)))) done.push(p);
      }
      peer.lastSync = now(); this.save();
      if (changed.length) this.emit('changed', changed);
      this.emit('status');
      // 主机收到新东西：马上敲其他电脑来拿
      if (changed.length && this.role() === 'host') setTimeout(() => { for (const q of this.cfg.peers) if (q.id !== peer.id && this.reachable(q)) this.kickIfChanged(q).catch(() => {}); }, 300);
      return { ok: true, n: changed.length, done };
    }
    if (route === '/kick') { setTimeout(() => this.syncWith(peer).catch(() => {}), 500); return { ok: true }; }
    // 旧主机把位置交给这台：接手其他电脑的连接（用它们和旧主机之间的密钥），旧主机变成跟着这台
    if (route === '/become-host') {
      if (this.role() !== 'member' || this.hostPeer().id !== peer.id) throw new Error('只有现在的主机能把主机交过来');
      for (const m of Array.isArray(body.members) ? body.members : []) {
        if (!m || typeof m.id !== 'string' || typeof m.secret !== 'string' || m.id === this.cfg.id) continue;
        this.cfg.peers = this.cfg.peers.filter(x => x.id !== m.id);
        this.cfg.peers.push({ id: m.id, name: String(m.name || '').slice(0, 40), host: m.host, port: m.port, secret: m.secret, paired: now(), lastSync: null });
        delete this.cfg.base[m.id];
      }
      this.cfg.role = 'host'; this.save(); this.emit('status'); this.emit('host-changed', { host: this.cfg.id });
      return { ok: true };
    }
    // 主机换了：以后跟着新主机（密钥沿用这台和旧主机之间的那把，新主机已经从旧主机那里拿到了）
    if (route === '/new-host') {
      if (this.role() !== 'member' || this.hostPeer().id !== peer.id) throw new Error('只有现在的主机能通知换主机');
      if (typeof body.id !== 'string' || body.id === this.cfg.id) throw new Error('新主机信息不对');
      const old = this.hostPeer();
      this.cfg.peers = [{ id: body.id, name: String(body.name || '').slice(0, 40), host: body.host, port: body.port, secret: old.secret, paired: now(), lastSync: null }];
      this.cfg.base = {}; this.cfg.role = 'member'; this.save(); this.emit('status'); this.emit('host-changed', { host: body.id });
      setTimeout(() => this.tick(), 1000);
      return { ok: true };
    }
    throw new Error('不认识的请求 ' + route);
  }

  // ---------- 文件 ----------
  // 只允许这几个目录下的相对路径（/ 分隔），防止对方写到别的地方
  resolve(rel) {
    if (typeof rel !== 'string' || rel.includes('\0') || rel.includes('\\')) return null;
    const top = rel.split('/')[0];
    if (!DIRS.includes(top) || rel.split('/').some(x => x === '..' || x === '' || x === '.')) return null;
    const full = path.resolve(this.dir, ...rel.split('/'));
    return full.startsWith(path.resolve(this.dir, top) + path.sep) ? full : null;
  }
  walk() {
    const out = [];
    const rec = (abs, rel) => {
      let list; try { list = fs.readdirSync(abs, { withFileTypes: true }); } catch { return; }
      for (const e of list) {
        if (e.name.startsWith('.') || e.name.endsWith('.tmp')) continue;
        const a = path.join(abs, e.name), r = rel + '/' + e.name;
        if (e.isDirectory()) rec(a, r); else if (e.isFile()) out.push([r, a]);
      }
    };
    for (const d of DIRS) rec(path.join(this.dir, d), d);
    return out;
  }
  manifest() {
    const files = {};
    for (const [rel, abs] of this.walk()) {
      let st; try { st = fs.statSync(abs); } catch { continue; }
      // 太大的文件不传，但要留在清单里（标成 big），不然对方会以为这边把它删了
      if (st.size > MAX_FILE) { files[rel] = { h: `big:${st.size}:${Math.round(st.mtimeMs)}`, m: Math.round(st.mtimeMs), big: true }; continue; }
      const c = this.hashCache.get(abs);
      let h = c && c.m === st.mtimeMs && c.size === st.size ? c.h : null;
      if (!h) { try { h = sha(fs.readFileSync(abs)); } catch { continue; } this.hashCache.set(abs, { m: st.mtimeMs, size: st.size, h }); }
      files[rel] = { h, m: Math.round(st.mtimeMs) };
    }
    for (const [name, v] of Object.entries(this.virtual)) {
      const h = sha(this.readItem(name)), vt = this.cfg.vt[name];
      if (!vt || vt.h !== h) { this.cfg.vt[name] = { h, m: vt ? now() : 0 }; this.save(); }  // 第一次见到时记成 0，让对方已有的设置优先
      files[name] = { h, m: this.cfg.vt[name].m };
    }
    return files;
  }
  readItem(p) {
    if (this.virtual[p]) return Buffer.from(JSON.stringify(this.virtual[p].read()));
    const f = this.resolve(p); if (!f) return null;
    try { return fs.readFileSync(f); } catch { return null; }
  }
  // 写入（data 为 null 是删除）；返回是否真的改了
  writeItem(p, data, mtime) {
    if (this.virtual[p]) {
      if (data == null) return false;
      let obj; try { obj = JSON.parse(data.toString('utf8')); } catch { return false; }
      this.virtual[p].write(obj);
      this.cfg.vt[p] = { h: sha(this.readItem(p)), m: mtime || now() }; this.save();
      return true;
    }
    const f = this.resolve(p); if (!f) return false;
    try {
      if (data == null) { if (!fs.existsSync(f)) return false; fs.rmSync(f, { force: true }); return true; }
      fs.mkdirSync(path.dirname(f), { recursive: true });
      const tmp = f + '.' + process.pid + '.tmp';
      fs.writeFileSync(tmp, data); fs.renameSync(tmp, f);
      return true;
    } catch (e) { console.error('[sync] 写入失败', p, e.message); return false; }
  }

  // ---------- 同步 ----------
  reachable(p) { const s = this.seen.get(p.id); return !!(p.host && (s ? now() - s.t < 90e3 : true)); }
  tick() {
    if (!this.cfg.enabled) return;
    for (const p of this.cfg.peers) {
      if (!this.reachable(p)) continue;
      if (this.initiates(p)) this.syncWith(p).catch(() => {});
      else this.kickIfChanged(p).catch(() => {});
    }
  }
  // 本地有改动时，让负责发起的那台来同步
  async kickIfChanged(p) {
    const sig = sha(JSON.stringify(this.manifest()));
    if (sig === p.lastSig) return;
    await this.call(p, '/kick', {}); p.lastSig = sig; this.save();
  }
  // 立即同步（设置页的按钮）：自己是发起方就直接同步，否则让对方来
  async syncNow(id) {
    const list = id ? [this.peer(id)].filter(Boolean) : this.cfg.peers;
    const out = [];
    for (const p of list) {
      try { if (this.initiates(p)) out.push({ name: p.name, ...(await this.syncWith(p)) }); else { await this.call(p, '/kick', {}); out.push({ name: p.name, kicked: true }); } }
      catch (e) { out.push({ name: p.name, error: e.message }); }
    }
    return out;
  }

  async syncWith(peer) {
    if (this.busy.has(peer.id)) return { skipped: true };
    this.busy.add(peer.id);
    try {
      const local = this.manifest(), remote = await this.call(peer, '/manifest', {});
      if (remote.error) throw new Error(remote.error);
      const caps = remote[CAPS_KEY] || {}; delete remote[CAPS_KEY];
      peer.old = !caps.big;   // 对方是旧版：它的清单不列超限文件，缺项不能当成删除（issue #6）
      const base = this.cfg.base[peer.id] || {};
      const pull = [], push = [], delLocal = [], delRemote = [], merge = [], same0 = [], tooBig = [];
      for (const p of new Set([...Object.keys(local), ...Object.keys(remote), ...Object.keys(base)])) {
        if (!this.virtual[p] && !this.resolve(p)) continue;
        // 任一边超过大小上限：这一轮不碰它（不传、不删），基线也不动
        if ((local[p] && local[p].big) || (remote[p] && remote[p].big)) { tooBig.push(p); continue; }
        const L = local[p] && local[p].h, R = remote[p] && remote[p].h, B = base[p] && base[p].h;
        if (L === R) { if (L) same0.push(p); continue; }
        if (B && L === B) { if (R) pull.push(p); else if (!peer.old) delLocal.push(p); else tooBig.push(p); continue; }
        if (B && R === B) { L ? push.push(p) : delRemote.push(p); continue; }
        // 两边都变了（或第一次同步、两边不一样）
        if (!L) { pull.push(p); continue; }
        if (!R) { push.push(p); continue; }
        if (p.endsWith('.jsonl')) merge.push(p);
        else if (!B && peer.winner) (peer.winner === this.cfg.id ? push : pull).push(p);  // 第一次同步：听配对时选的那台
        else (remote[p].m > local[p].m ? pull : push).push(p);
      }
      // 从对方拿内容（分批，免得一次太大）
      const got = {};
      const need = [...pull, ...merge];
      for (let i = 0; i < need.length; i += 40) Object.assign(got, await this.call(peer, '/get', { paths: need.slice(i, i + 40) }));
      // ok：这一轮确认两边一样了的文件 → 那份内容（null = 两边都没有了）。只有这些推进基线，跳过的保留原来的基线
      const changed = [], toRemote = {}, mtimes = {}, ok = new Map(), failedPut = [];
      // 写之前再确认一次本地文件没在这期间被改过（她可能刚记了一句日记），改过就留到下一轮
      const same = p => { const cur = this.readItem(p); return (cur ? sha(cur) : undefined) === (local[p] && local[p].h); };
      for (const p of pull) if (got[p] != null && same(p) && this.writeItem(p, Buffer.from(got[p], 'base64'), remote[p] && remote[p].m)) { changed.push(p); ok.set(p, Buffer.from(got[p], 'base64')); }
      for (const p of delLocal) if (same(p) && this.writeItem(p, null)) { changed.push(p); ok.set(p, null); }
      for (const p of merge) {
        if (got[p] == null || !same(p)) continue;
        const merged = Buffer.from(mergeLines(this.readItem(p).toString('utf8'), Buffer.from(got[p], 'base64').toString('utf8'), base[p] && base[p].lines));
        if (!this.writeItem(p, merged)) continue;
        changed.push(p); toRemote[p] = merged.toString('base64'); ok.set(p, merged);
      }
      for (const p of push) { const b = this.readItem(p); if (b) { toRemote[p] = b.toString('base64'); mtimes[p] = local[p].m; ok.set(p, b); } }
      for (const p of delRemote) { toRemote[p] = null; ok.set(p, null); }
      const keys = Object.keys(toRemote);
      for (let i = 0; i < keys.length; i += 40) {
        const part = {}; for (const k of keys.slice(i, i + 40)) part[k] = toRemote[k];
        const expect = {}; for (const k of Object.keys(part)) expect[k] = remote[k] ? remote[k].h : null;
        const r = await this.call(peer, '/put', { files: part, mtimes, expect });
        if (r && r.error) throw new Error(r.error);
        // 对方没写成的（写失败、或者它那边刚改过）不推进基线，下一轮重来（issue #9 #10）。旧版不回报 done，只能当都成了
        if (r && Array.isArray(r.done)) { const ok2 = new Set(r.done); for (const k of Object.keys(part)) if (!ok2.has(k)) { ok.delete(k); failedPut.push(k); } }
      }
      // 记下这次同步完的样子，下次用来判断谁改了什么
      // 只用"确认两边一样"的版本推进基线：本轮跳过的（写之前本地又变了）保留原来的基线，下一轮才会正确合并
      const nb = { ...base };
      const entry = (p, b) => { const e = { h: this.virtual[p] ? sha(b) : sha(b) }; if (p.endsWith('.jsonl')) e.lines = b.toString('utf8').split('\n').filter(Boolean).map(lineHash); return e; };
      for (const p of same0) {   // 本来就一样：用清单里的哈希；.jsonl 要行列表，读到的内容必须还是那一版
        if (!p.endsWith('.jsonl')) { nb[p] = { h: local[p].h }; continue; }
        const b = this.readItem(p); if (b && sha(b) === local[p].h) nb[p] = entry(p, b);
      }
      for (const [p, b] of ok) { if (b == null) delete nb[p]; else nb[p] = entry(p, b); }
      for (const p of Object.keys(nb)) if (!(p in local) && !(p in remote) && !ok.has(p)) delete nb[p];
      this.cfg.base[peer.id] = nb;
      peer.tooBig = tooBig.slice(0, 20);
      peer.notWritten = failedPut.slice(0, 20);
      peer.lastSync = now(); peer.lastError = failedPut.length ? `对方有 ${failedPut.length} 个文件没写成，下次再试：${failedPut.slice(0, 3).join('、')}` : null; delete peer.winner; this.save();
      if (changed.length) this.emit('changed', changed);
      this.emit('status');
      return { pulled: pull.length + delLocal.length, pushed: push.length + delRemote.length, merged: merge.length, tooBig: tooBig.length };
    } catch (e) {
      peer.lastError = e.message; this.save(); this.emit('status');
      throw e;
    } finally { this.busy.delete(peer.id); }
  }

  status() {
    return {
      enabled: this.cfg.enabled, id: this.cfg.id, name: this.cfg.name, port: this.port || null,
      role: this.role(), host: this.hostPeer() ? this.hostPeer().name : null,
      addresses: Object.values(os.networkInterfaces()).flat().filter(i => i && i.family === 'IPv4' && !i.internal).map(i => i.address),
      code: this.code && now() < this.code.until ? { code: this.code.code, until: this.code.until } : null,
      peers: this.cfg.peers.map(p => ({ id: p.id, name: p.name, host: p.host, lastSync: p.lastSync, lastError: p.lastError || null, tooBig: p.tooBig || [], old: !!p.old, online: this.seen.has(p.id) && now() - this.seen.get(p.id).t < 90e3, initiator: this.initiates(p) })),
      seen: [...this.seen.values()].filter(s => now() - s.t < 90e3 && !this.peer(s.id)).map(({ id, name, host, port }) => ({ id, name, host, port })),
      lastError: this.lastError || null,
    };
  }
}

module.exports = { Sync, mergeLines, PORT };
