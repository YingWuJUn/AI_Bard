// @ts-nocheck 类型检查还没理顺这个文件（见 tsconfig.json），理顺了去掉这一行
// 局域网同步：同一个网络里的两台（或几台）电脑互相同步她的记忆、角色包、学会的表情、AI大家族档案和设置。
// 不经过任何服务器。第一次用 6 位配对码配对，之后所有通信都用配对时生成的密钥加密（AES-256-GCM）。
//
// 安全上的几件事（beta 0.1 按 Astra 审查改的）：
//   · 配对码只有 6 位，不能直接拿它当密钥加密东西（同网段的人抓到一次配对的包，就能在自己电脑上把 100 万个码试一遍）。
//     现在用「口令认证的密钥交换」（SPEKE，2048 位素数群）：抓包的人什么都验证不了，冒充的人每次连接只能猜一个码，猜错 5 次作废。
//   · 每个回复都带着它回答的那个请求的编号，旧的回复不能拿来冒充新的。
//   · 局域网广播没有认证，所以广播里的地址不能直接信：对方用密钥答上话了，才把已配对电脑的地址改过去。
//   · 换主机后，其他电脑会和新主机重新协商一把密钥，旧主机手里那把就作废了。
//   · 同步来的路径不许经过符号链接 / 目录联接；没通过认证的请求只收很小的包。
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
const safe = require('./safe');
const schema = require('./sync-schema');   // 收到的包先过格式检查（白名单、长度和数量上限、时间戳）

const PORT = 47319, DISC_PORT = 47318, MAGIC = 'xiaoke-sync-1';
const DIRS = ['memory', 'characters', 'learned'];
const MAX_FILE = 20 * 1024 * 1024;
const BATCH = 16 * 1024 * 1024;        // 一次请求里文件内容加起来不超过这么多（单个文件再大也自己占一批）
const MAX_BODY = 64 * 1024 * 1024;     // 认证过的请求最大多大（一个 20 MiB 的文件两层 base64 之后约 36 MiB）
const MAX_SMALL = 64 * 1024;           // 没认证的请求（配对、旧版之外）最大多大
const MAX_INFLIGHT = 6;                // 同时处理几个请求
const MAX_IVS = 20000;                 // 防重放：最多记住多少个最近用过的 iv（3 分钟内）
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
const isObj = x => !!x && typeof x === 'object' && !Array.isArray(x);
// 请求头里的认证：让服务端在读请求内容之前就知道是不是配对过的电脑发的（不是的话只收很小的包）
const headerAuth = (key, ts, route, len) => crypto.createHmac('sha256', key).update(`${ts}\n${route}\n${len}`).digest('hex');
const safeEq = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && crypto.timingSafeEqual(x, y); };

// ---- 配对用的口令认证密钥交换（SPEKE）----
// 两边用配对码算出同一个底数 g，各自出一个随机数做指数交换，得到只有输对了码才一样的密钥。
// 抓包的人拿不到任何能用来"试码"的东西；冒充一方的人每次连接只能赌一个码。
const P = BigInt('0x' + crypto.getDiffieHellman('modp14').getPrime().toString('hex'));   // RFC 3526 的 2048 位安全素数
const toBuf = n => Buffer.from(n.toString(16).padStart(512, '0'), 'hex');
const toBig = b => BigInt('0x' + (Buffer.from(b).toString('hex') || '0'));
function modpow(b, e, m) { let r = 1n; b %= m; while (e > 0n) { if (e & 1n) r = r * b % m; b = b * b % m; e >>= 1n; } return r; }
const pake = {
  // 底数：把配对码散列进群里再平方（落在大素数阶的子群里）
  gen: code => modpow(toBig(Buffer.from(crypto.hkdfSync('sha512', Buffer.from(String(code)), Buffer.from('xiaoke-pair-v2'), 'generator', 256))) % P, 2n, P),
  priv: () => toBig(crypto.randomBytes(48)) + 2n,
  pub: (g, x) => toBuf(modpow(g, x, P)).toString('base64'),
  // 对方发来的数必须是群里正常的元素（不能是 0、1、p-1 这种让密钥可预测的值）
  parse: b64 => { if (typeof b64 !== 'string' || b64.length > 400) return null; const n = toBig(Buffer.from(b64, 'base64')); return n > 1n && n < P - 1n ? n : null; },
  // 会话密钥：把两边的身份和交换的数都绑进去
  key: (peerPub, x, hostId, joinId, X, Y) => { const k = modpow(peerPub, x, P); if (k <= 1n || k === P - 1n) return null; const salt = crypto.createHash('sha256').update(['xiaoke-pair-v2', hostId, joinId, X, Y].join('\n')).digest(); return Buffer.from(crypto.hkdfSync('sha256', toBuf(k), salt, 'session', 32)); },
};

// 换主机后的新密钥：临时密钥交换的结果 + 原来的密钥 + 两边的身份
const rekeyed = (dh, oldSecret, hostId, memberId) => Buffer.from(crypto.hkdfSync('sha256', dh, keyOf(oldSecret), `xiaoke-rekey\n${hostId}\n${memberId}`, 32)).toString('base64');

// 把一串路径分批：每批最多 40 个、内容加起来不超过 BATCH（单个就超的自己一批）
function batches(list, sizeOf) {
  const out = []; let cur = [], n = 0;
  for (const p of list) { const sz = sizeOf(p) || 0; if (cur.length && (cur.length >= 40 || n + sz > BATCH)) { out.push(cur); cur = []; n = 0; } cur.push(p); n += sz; }
  if (cur.length) out.push(cur);
  return out;
}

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

// 记忆的 state.json（重点记忆、模糊记忆……）两台电脑都改了：以后改的那份为准，另一份里「上次同步以后」新加或改过的
// 重点记忆补进来（按条目 id），这样两边各记的事都不丢；上次同步以前就有、现在新的那份里没了的，是被删掉的，不补回来。
// 让她忘掉的（forgotten 里的 id）不补。解析不了返回 null（交给「谁后改听谁的」）
const isMemState = p => /^memory\/(.+\/)?state\.json$/.test(p);
// 合并记忆时，旧的一边的模糊记忆会不会被新的一边盖掉
function memLoses(newerTxt, olderTxt) {
  // 对话记录不用管：每句话也写进了日记（.jsonl 按行合并，不会丢）；模糊记忆只在这里有
  try { const a = JSON.parse(newerTxt), b = JSON.parse(olderTxt); return !!b.compressed && JSON.stringify(a.compressed ?? null) !== JSON.stringify(b.compressed ?? null); } catch { return false; }
}
function mergeMemState(newerTxt, olderTxt, since) {
  let a, b; try { a = JSON.parse(newerTxt); b = JSON.parse(olderTxt); } catch { return null; }
  if (!isObj(a) || !isObj(b) || !Array.isArray(a.core) || !Array.isArray(b.core)) return null;
  const gone = new Set([...(a.forgotten || []), ...(b.forgotten || [])]), byId = new Map(a.core.filter(isObj).map(c => [c.id, c]));
  let added = 0;
  for (const c of b.core) {
    if (!isObj(c) || !c.id || gone.has(c.id) || !(Number(c.t) > since)) continue;
    const mine = byId.get(c.id);
    if (!mine) { a.core.push(c); byId.set(c.id, c); added++; }
    else if (Number(c.t) > Number(mine.t || 0)) { Object.assign(mine, c); added++; }
  }
  a.core = a.core.filter(c => !isObj(c) || !gone.has(c.id));
  if (gone.size) a.forgotten = [...gone].slice(-2000);
  // 修改记录、性格申请：按 id 合在一起（都带时间，留最近的）
  for (const k of ['changes', 'patches']) {
    if (!Array.isArray(a[k]) || !Array.isArray(b[k])) continue;
    const ids = new Set(a[k].filter(isObj).map(x => x.id));
    for (const x of b[k]) if (isObj(x) && x.id && !ids.has(x.id) && Number(x.t) > since) { a[k].push(x); added++; }
    a[k].sort((x, y) => (Number(y && y.t) || 0) - (Number(x && x.t) || 0)); if (k === 'changes') a[k] = a[k].slice(0, 500);
  }
  return { text: JSON.stringify(a, null, 2), added };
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
    this.pairing = new Map();   // 正在进行的配对：sid → { key, until }
    this.verifying = new Set(); // 正在核实新地址的电脑
    this.inflight = 0;          // 正在处理的请求数
    this.load();
  }

  load() {
    // 配对信息读坏了不悄悄当成"没配对过"：坏文件另存一份（safe.readJSON 会记下来提醒）
    let d = safe.readJSON(this.file, {}, { what: '同步配对信息' }); if (!isObj(d)) d = {};
    this.cfg = { enabled: false, id: crypto.randomBytes(8).toString('hex'), name: os.hostname().replace(/\.local$/, ''), peers: [], base: {}, vt: {}, ...d };
    if (!Array.isArray(this.cfg.peers)) this.cfg.peers = [];
    this.cfg.peers = this.cfg.peers.filter(p => isObj(p) && typeof p.id === 'string' && typeof p.secret === 'string');
    for (const k of ['base', 'vt']) if (!isObj(this.cfg[k])) this.cfg[k] = {};
    if (!Array.isArray(this.cfg.moved)) delete this.cfg.moved;
    if (!d.id) this.save();
    return this;
  }
  save() { try { safe.writeAtomic(this.file, JSON.stringify(this.cfg, null, 1)); } catch (e) { console.error('[sync] 配对信息没存上：', e.message); } }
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
    this.server.requestTimeout = 120e3; this.server.headersTimeout = 20e3; this.server.maxConnections = 32;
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
    const m = schema.announce(buf);   // 大小、字段类型都不对的广播直接丢
    if (!m || m.xk !== MAGIC || m.id === this.cfg.id) return;
    const fresh = !this.seen.has(m.id);
    if (!this.seen.has(m.id) && this.seen.size >= 256) this.seen.delete(this.seen.keys().next().value);   // 有人狂发假广播也撑不爆
    this.seen.set(m.id, { id: m.id, name: m.name, host: rinfo.address, port: m.port, t: now() });
    const p = this.peer(m.id);
    // 广播谁都能发，里面的地址不能直接信：让对方用密钥答一句话，答对了才把已配对电脑的地址改过去
    if (p && (p.host !== rinfo.address || p.port !== m.port)) this.verifyAddress(p, rinfo.address, m.port);
    if (fresh) {
      // 新看到的电脑：直接回它一声，免得要等下一轮广播（15 秒）它才知道我们
      if (this.udp && this.port) this.udp.send(Buffer.from(JSON.stringify({ xk: MAGIC, id: this.cfg.id, name: this.cfg.name, port: this.port })), DISC_PORT, rinfo.address, () => {});
      this.emit('status'); if (p) this.tick();
    }
  }

  async verifyAddress(p, host, port) {
    if (this.verifying.has(p.id) || !(port > 0 && port < 65536)) return;
    this.verifying.add(p.id);
    try {
      const probe = { ...p, host, port };
      await this.callInner(probe, '/ping', {});   // 解得开、对得上请求编号就说明那头确实拿着密钥（旧版不认识 /ping，但回复一样是用密钥封的）
      const cur = this.peer(p.id);
      if (cur) { cur.host = host; cur.port = port; if (probe.v2) cur.v2 = true; this.save(); this.emit('status'); this.tick(); }
    } catch {} finally { this.verifying.delete(p.id); }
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
    port = port || PORT;
    // 第一步：交换。两边用配对码算底数，各出一个随机数
    const g = pake.gen(code), x = pake.priv(), X = pake.pub(g, x);
    const r1 = await this.raw(host, port, '/pair2/start', { from: this.cfg.id, X });
    if (r1.error) throw new Error(/请求格式不对/.test(r1.error) ? '对方的版本太旧，配对方式不一样。两台电脑都更新到最新版再配对' : r1.error);
    const Yn = pake.parse(r1.Y);
    if (!Yn || typeof r1.sid !== 'string' || typeof r1.id !== 'string') throw new Error('对方的回复不对，没配上');
    const key = pake.key(Yn, x, r1.id, this.cfg.id, X, r1.Y);
    if (!key) throw new Error('对方的回复不对，没配上');
    // 第二步：用交换出来的密钥把以后通信用的长期密钥发过去。码不对的话两边密钥不一样，对方解不开
    const secret = crypto.randomBytes(32).toString('base64');
    const r2 = await this.raw(host, port, '/pair2/finish', { from: this.cfg.id, sid: r1.sid, box: seal(key, { secret, id: this.cfg.id, name: this.cfg.name, port: this.port || PORT, prefer, ts: now() }) });
    if (r2.error) throw new Error(r2.error);
    let r; try { r = unseal(key, r2.box); } catch { throw new Error('对方的回复解不开，配对码可能不对'); }
    if (!isObj(r) || r.id !== r1.id) throw new Error('对方的回复不对，没配上');
    this.addPeer({ id: r.id, name: String(r.name || '').slice(0, 40), host, port, secret, v2: true, winner: prefer === 'me' ? this.cfg.id : r.id });
    this.cfg.role = 'member'; this.save(); this.emit('status');
    this.tick();
    return { id: r.id, name: r.name };
  }
  addPeer(p) {
    this.cfg.peers = this.cfg.peers.filter(x => x.id !== p.id);
    this.cfg.peers.push({ ...p, paired: now(), lastSync: null });
    delete this.cfg.base[p.id]; this.save(); this.emit('status');
  }
  unpair(id) { this.cfg.peers = this.cfg.peers.filter(p => p.id !== id); delete this.cfg.base[id]; if (this.cfg.moved) this.cfg.moved = this.cfg.moved.filter(m => m.id !== id); if (!this.cfg.peers.length) { delete this.cfg.role; delete this.cfg.handover; } this.save(); this.emit('status'); }

  // 把主机交给另一台（决策 #79）：所有电脑都要在线。先和每台同步一遍，再让新主机接手其他电脑的连接，
  // 告诉其他电脑换主机，最后这台变成跟着新主机的电脑。
  // 中途断了也要能接上：开始前先记一笔（cfg.handover）。新主机到底接手了没有，问它一句（/role）就知道；
  // 没通知到的电脑记在 cfg.moved 里，它们下次连过来、或者这台下次连上它们时，再告诉它们换主机了。
  async handover(toId) {
    if (this.role() !== 'host') throw new Error('只有主机能把主机交给别的电脑');
    const to = this.peer(toId); if (!to) throw new Error('找不到这台电脑');
    if (this.cfg.handover) throw new Error('上一次换主机还没收尾，等一会儿再试');
    // 先和每台都同步一遍；有一台连不上就整个不换（什么都还没改）
    for (const p of this.cfg.peers) {
      while (this.busy.has(p.id)) await new Promise(r => setTimeout(r, 200));
      try { await this.syncWith(p); } catch (e) { throw new Error(`「${p.name}」连不上（${e.message}）。换主机时所有电脑都要开着同步`); }
    }
    const others = this.cfg.peers.filter(p => p.id !== toId);
    this.cfg.handover = { to: toId, t: now() }; this.save();
    try { await this.call(to, '/become-host', { members: others.map(({ id, name, host, port, secret }) => ({ id, name, host, port, secret })) }); }
    catch (e) {
      // 对方明确拒绝了：什么都没变。连接断了：不知道它接没接，问一句
      const took = e.remote ? false : await this.askTook(to);
      if (took === false) { delete this.cfg.handover; this.save(); throw e; }
      if (took == null) throw new Error(`和「${to.name}」的连接断了，不确定它有没有接手。等它连上后会自动接着办，不用重新点`);
    }
    return this.finishHandover(toId);
  }
  // 新主机接手了没有：true / false / null（问不到）
  async askTook(to) {
    for (let i = 0; i < 3; i++) {
      try { const r = await this.call(to, '/role', {}); return r.role === 'host'; } catch (e) { if (e.remote) return false; }
      await new Promise(r => setTimeout(r, 1500));
    }
    return null;
  }
  // 新主机已经接手：通知其他电脑，这台变成跟着新主机
  async finishHandover(toId) {
    const to = this.peer(toId), others = this.cfg.peers.filter(p => p.id !== toId), failed = [];
    const info = { id: to.id, name: to.name, host: to.host, port: to.port };
    for (const p of others) {
      try { await this.call(p, '/new-host', info); }
      catch (e) { failed.push(p); }
    }
    this.cfg.moved = [...(this.cfg.moved || []).filter(m => !others.some(p => p.id === m.id)), ...failed.map(({ id, name, host, port, secret }) => ({ id, name, host, port, secret, to: info, t: now() }))];
    if (!this.cfg.moved.length) delete this.cfg.moved;
    this.cfg.peers = [to]; for (const p of others) delete this.cfg.base[p.id];
    this.cfg.role = 'member'; delete this.cfg.handover; this.save(); this.emit('status');
    return { ok: true, failed: failed.map(p => p.name) };
  }
  // 上次换主机没办完的事接着办
  async resume() {
    if (this.resuming) return; this.resuming = true;
    try {
      const h = this.cfg.handover;
      if (h && this.role() === 'host') {
        const to = this.peer(h.to);
        if (!to) { delete this.cfg.handover; this.save(); }
        else { const took = await this.askTook(to); if (took) await this.finishHandover(h.to); else if (took === false) { delete this.cfg.handover; this.save(); this.emit('status'); } }
      }
      for (const m of [...(this.cfg.moved || [])]) {
        // 30 天还没通知到的不再记着
        if (now() - (m.t || 0) > 30 * 86400e3) { this.cfg.moved = this.cfg.moved.filter(x => x !== m); this.save(); continue; }
        try { await this.call(m, '/new-host', m.to); this.cfg.moved = (this.cfg.moved || []).filter(x => x.id !== m.id); if (!this.cfg.moved.length) delete this.cfg.moved; this.save(); this.emit('status'); } catch {}
      }
    } finally { this.resuming = false; }
  }
  // 换了主机：以后跟着新主机。密钥先沿用和旧主机之间的那把（新主机已经从旧主机那里拿到了），连上后马上换一把新的（rekey）
  applyNewHost(old, info) {
    if (!isObj(info) || typeof info.id !== 'string' || info.id === this.cfg.id) throw new Error('新主机信息不对');
    this.cfg.peers = [{ id: info.id, name: String(info.name || '').slice(0, 40), host: String(info.host || ''), port: Number(info.port) || PORT, secret: old.secret, rekey: true, v2: !!old.v2, paired: now(), lastSync: null }];
    this.cfg.base = {}; this.cfg.role = 'member'; this.save(); this.emit('status'); this.emit('host-changed', { host: info.id });
    setTimeout(() => this.tick(), 1000);
  }
  // 和新主机换一把只有两边知道的新密钥：各出一个临时密钥对交换（X25519），旧主机就算记着原来那把，也算不出新的
  async rekey(peer) {
    const { publicKey, privateKey } = crypto.generateKeyPairSync('x25519');
    const r = await this.call(peer, '/rekey', { pub: publicKey.export({ type: 'spki', format: 'der' }).toString('base64') });
    if (!schema.body('/rekey', r)) throw new Error('对方的新密钥格式不对');
    const theirs = crypto.createPublicKey({ key: Buffer.from(String(r.pub || ''), 'base64'), type: 'spki', format: 'der' });
    if (theirs.asymmetricKeyType !== 'x25519') throw new Error('密钥类型不对');
    peer.secret = rekeyed(crypto.diffieHellman({ privateKey, publicKey: theirs }), peer.secret, peer.id, this.cfg.id);
    delete peer.rekey; this.save();
    await this.call(peer, '/ping', {});   // 用新密钥说一句话，新主机收到后旧密钥就作废了
  }

  // ---------- 网络 ----------
  raw(host, port, route, body, timeout = 20000, headers = {}) {
    return new Promise((resolve, reject) => {
      const data = Buffer.from(JSON.stringify(body));
      const h = typeof headers === 'function' ? headers(data.length) : headers;
      const req = http.request({ host, port, path: route, method: 'POST', timeout, headers: { 'content-type': 'application/json', 'content-length': data.length, ...h } }, res => {
        const chunks = []; let size = 0;
        // 回复也有上限：对方（或者冒充它的人）发个没完没了的回复，不能把内存吃光
        res.on('data', c => { size += c.length; if (size > MAX_BODY * 1.5) { req.destroy(new Error('对方的回复太大')); return; } chunks.push(c); });
        res.on('end', () => { if (res.statusCode === 413) return reject(new Error('对方不收这么大的请求')); if (res.statusCode === 503) return reject(new Error('对方正忙，等一下再试')); try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch { reject(new Error('对方回复看不懂')); } });
        res.on('error', e => reject(e));
      });
      req.on('timeout', () => req.destroy(new Error('连不上（超时）')));
      req.on('error', e => reject(new Error(e.code === 'ECONNREFUSED' ? '对方没开同步' : e.message)));
      req.end(data);
    });
  }
  // 发一个加密请求，返回解开的回复（{ ts, body, re }）。回复必须对得上这次请求的编号（rid）：
  // 抓到的旧回复、别的请求的回复都不能拿来冒充。旧版的回复不带编号，只对还没见过新版回复的电脑放行
  async callInner(peer, route, body) {
    const key = keyOf(peer.secret), rid = crypto.randomBytes(12).toString('base64');
    const res = await this.raw(peer.host, peer.port, route, { from: this.cfg.id, box: seal(key, { route, ts: now(), body, rid, to: peer.id }) }, 60000,
      len => { const ts = now(); return { 'x-xk-from': this.cfg.id, 'x-xk-auth': `${ts}:${headerAuth(key, ts, route, len)}` }; });
    if (res.error) throw new Error(res.error);
    if (!schema.envelope(res, { needFrom: false })) throw new Error('对方的回复格式不对');
    let r; try { r = schema.reply(unseal(key, res.box)); } catch { throw new Error('对方的回复解不开'); }
    if (!r) throw new Error('对方的回复不对');
    if (!schema.freshTs(r.ts)) throw new Error('两台电脑的时间差太多（超过 2 分钟），先校准系统时间');
    if (r.re !== undefined || peer.v2) {
      if (r.re !== rid) throw new Error('对方的回复对不上这次请求');
      if (!peer.v2) { peer.v2 = true; this.save(); }
    }
    return r;
  }
  // 对方在回复里报了错就抛出来（e.remote = 是对方明确说不行，不是网络问题）
  async call(peer, route, body) {
    const r = await this.callInner(peer, route, body), b = r.body;
    // 旧主机告诉我们：主机已经换了（上次没通知到）。只听自己现在的主机说的
    if (isObj(b) && b.moved && schema.body('/new-host', b.moved) && this.role() === 'member' && this.hostPeer() && this.hostPeer().id === peer.id) { this.applyNewHost(peer, b.moved); throw Object.assign(new Error('主机换了，正在连新主机'), { remote: true }); }
    if (isObj(b) && b.error) throw Object.assign(new Error(String(b.error)), { remote: true });
    return b;
  }
  // 没读内容之前先看请求头：是不是配对过的电脑发的。返回这次请求最多收多大
  limitOf(q) {
    if (String(q.url).startsWith('/pair')) return MAX_SMALL;
    const from = q.headers['x-xk-from'], auth = String(q.headers['x-xk-auth'] || '');
    const cands = [this.peer(from), ...(this.cfg.moved || []).filter(m => m.id === from)].filter(Boolean);
    const [ts, mac] = auth.split(':'), len = Number(q.headers['content-length']);
    if (cands.length && mac && Math.abs(Number(ts) - now()) < 120e3 && Number.isFinite(len)) {
      for (const p of cands) for (const sec of [p.secret, p.next].filter(Boolean)) if (safeEq(mac, headerAuth(keyOf(sec), ts, q.url, len))) return MAX_BODY;
    }
    // 旧版不带这个请求头：只要还配着没升级的电脑，就得照旧收大包
    return this.cfg.peers.some(p => !p.v2) ? MAX_BODY : MAX_SMALL;
  }
  onRequest(q, s) {
    const reply = obj => { const b = Buffer.from(JSON.stringify(obj)); s.writeHead(200, { 'content-type': 'application/json', 'content-length': b.length }); s.end(b); };
    const refuse = code => { try { s.writeHead(code, { connection: 'close' }); s.end(); } catch {} q.resume(); };
    if (q.method !== 'POST') return refuse(404);
    if (this.inflight >= MAX_INFLIGHT) return refuse(503);
    const max = this.limitOf(q);
    if (Number(q.headers['content-length']) > max) return refuse(413);
    this.inflight++; let done = false; const release = () => { if (!done) { done = true; this.inflight--; } };
    s.on('close', release);
    const chunks = []; let size = 0, over = false;
    q.on('data', c => { if (over) return; size += c.length; if (size > max) { over = true; chunks.length = 0; refuse(413); } else chunks.push(c); });
    q.on('error', release);
    q.on('end', () => { if (over) return; this.handle(q, chunks, reply).catch(() => { try { reply({ error: '处理请求出错' }); } catch {} }); });
  }
  async handle(q, chunks, reply) {
    {
      let msg; try { msg = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { return reply({ error: '请求格式不对' }); }
      // JSON 能解析不代表是我们要的样子（比如 null、数组）：先检查信封
      const host = String(q.socket.remoteAddress || '').replace(/^::ffff:/, '');
      if (q.url === '/pair2/start') return reply(isObj(msg) ? this.onPairStart(msg) : { error: '请求格式不对' });
      if (q.url === '/pair2/finish') return reply(isObj(msg) && isObj(msg.box) ? this.onPairFinish(msg, host) : { error: '请求格式不对' });
      if (!isObj(msg) || !isObj(msg.box)) return reply({ error: '请求格式不对' });
      // 旧版的配对方式（配对码直接当密钥）能被离线猜码，不再接受
      if (q.url === '/pair') return reply({ error: this.role() === 'member' ? '这台不是主机。请在主机上生成配对码' : '那台电脑的版本太旧，配对方式不安全。两台电脑都更新到最新版再配对' });
      // 信封：from 是正常的编号，iv / tag / 密文都是长度对的 base64；不认识的路由不用去解密
      if (!schema.routes.includes(q.url)) return reply({ error: '不认识的请求' });
      msg = schema.envelope(msg);
      if (!msg) return reply({ error: '请求格式不对' });
      const peer = this.peer(msg.from), moved = peer ? null : (this.cfg.moved || []).find(m => m.id === msg.from);
      if (!peer && !moved) return reply({ error: '还没配对' });
      const who = peer || moved;
      // 换主机后新密钥还没确认时（peer.next），两把都认；对方第一次用新密钥说话，旧的就作废
      let key = keyOf(who.secret), inner, usedNext = false;
      try { inner = unseal(key, msg.box); }
      catch {
        if (!who.next) return reply({ error: '解不开，可能需要重新配对' });
        key = keyOf(who.next);
        try { inner = unseal(key, msg.box); usedNext = true; } catch { return reply({ error: '解不开，可能需要重新配对' }); }
      }
      inner = schema.inner(inner);
      if (!inner) return reply({ error: '请求格式不对' });
      // 时间戳必须是数字、而且在前后 2 分钟内（以前少了 ts 时 NaN 比较会放过去）
      if (inner.route !== q.url || !schema.freshTs(inner.ts)) return reply({ error: '请求过期了，检查两台电脑的系统时间' });
      if (inner.to !== undefined && inner.to !== this.cfg.id) return reply({ error: '这个请求不是发给这台电脑的' });
      if (this.ivs.has(msg.box.iv)) return reply({ error: '重复的请求' });
      for (const [k, t] of this.ivs) if (now() - t > 180e3) this.ivs.delete(k);
      if (this.ivs.size >= MAX_IVS) return reply({ error: '请求太多了，等一会儿' });   // 记不下就不收，免得重放检查失效
      this.ivs.set(msg.box.iv, now());
      // 回复带上请求的编号（re），发起方靠它确认这个回复是答这次请求的
      const answer = body => reply({ box: seal(key, { ts: now(), body, ...(inner.rid !== undefined ? { re: inner.rid } : {}) }) });
      if (moved) return answer({ moved: moved.to });
      if (usedNext) { peer.secret = peer.next; delete peer.next; delete peer.rekey; }
      if (inner.rid !== undefined && !peer.v2) peer.v2 = true;
      if (peer.host !== host || usedNext) { peer.host = host; this.save(); }
      // 每种请求的内容按白名单清理：类型、数量、路径格式不对的整个拒绝，多出来的字段丢掉
      const body = schema.body(q.url, inner.body);
      if (!body) return answer({ error: '请求内容格式不对' });
      try { answer(await this.serve(peer, q.url, body)); }
      catch (e) { answer({ error: e.message }); }
    }
  }
  // 配对第一步（主机这边）：对方发来它的数 X，回我们的数 Y。每来一次算一次尝试，5 次作废
  onPairStart(msg) {
    const c = this.code;
    if (this.role() === 'member') return { error: '这台不是主机。请在主机上生成配对码' };
    if (!c || now() > c.until) return { error: '对方现在没在等配对。在那台电脑的「同步」页点「让别的电脑来配对」' };
    if (c.tries >= 5) { this.code = null; this.pairing.clear(); return { error: '配对码试错太多次，请重新生成' }; }
    const Xn = pake.parse(msg.X);
    if (!Xn || typeof msg.from !== 'string' || !msg.from || msg.from.length > 64 || msg.from === this.cfg.id) return { error: '配对信息不完整' };
    c.tries++;
    const y = pake.priv(), Y = pake.pub(pake.gen(c.code), y), key = pake.key(Xn, y, this.cfg.id, msg.from, msg.X, Y);
    if (!key) return { error: '配对信息不完整' };
    for (const [k, v] of this.pairing) if (now() > v.until) this.pairing.delete(k);
    const sid = crypto.randomBytes(12).toString('base64');
    this.pairing.set(sid, { key, from: msg.from, until: now() + 60e3 });
    return { Y, sid, id: this.cfg.id };
  }
  // 配对第二步：对方用交换出来的密钥封了长期密钥发过来。解得开 = 它知道配对码
  onPairFinish(msg, host) {
    const c = this.code, p = typeof msg.sid === 'string' ? this.pairing.get(msg.sid) : null;
    if (this.role() === 'member') return { error: '这台不是主机。请在主机上生成配对码' };
    if (!c || now() > c.until) return { error: '对方现在没在等配对。在那台电脑的「同步」页点「让别的电脑来配对」' };
    if (!p || now() > p.until || p.from !== msg.from) return { error: '这次配对已经过期了，再点一次「配对」' };
    this.pairing.delete(msg.sid);   // 一次交换只能用来试一次
    let r; try { r = unseal(p.key, msg.box); } catch { return { error: c.tries >= 5 ? '配对码不对。试错太多次，请重新生成配对码' : '配对码不对' }; }
    if (!isObj(r) || !schema.secret(r.secret) || r.id !== p.from || !schema.freshTs(r.ts) || (r.port !== undefined && !schema.port(r.port))) return { error: '配对信息不完整' };
    this.code = null; this.pairing.clear();
    this.addPeer({ id: r.id, name: String(r.name || '').slice(0, 40), host, port: Number(r.port) || PORT, secret: r.secret, v2: true, winner: r.prefer === 'me' ? r.id : this.cfg.id });
    this.cfg.role = 'host'; this.save(); this.emit('status');
    this.emit('paired', { id: r.id, name: r.name });
    return { box: seal(p.key, { id: this.cfg.id, name: this.cfg.name }) };
  }
  async serve(peer, route, body) {
    if (route === '/manifest') return { ...this.manifest(), [CAPS_KEY]: { h: 'caps', ...CAPS } };
    // 超过上限的文件不给（旧版发起方看到清单里的 big 项会来要，给了就把大文件传过去了）
    // 一次回复里内容加起来有上限：超了的这次不给（发起方会留到下一轮再要）
    if (route === '/get') {
      const out = {}; let total = 0;
      for (const p of (Array.isArray(body.paths) ? body.paths : []).slice(0, 200)) {
        if (typeof p !== 'string') continue;
        const b = this.readItem(p);
        if (b && b.length <= MAX_FILE && (total === 0 || total + b.length <= BATCH * 2)) { out[p] = b.toString('base64'); total += b.length; } else out[p] = null;
      }
      return out;
    }
    if (route === '/ping') return { ok: true };
    if (route === '/role') return { role: this.role(), host: this.hostPeer() ? this.hostPeer().id : null };
    // 换主机后，跟着这台的电脑来换新密钥：各出一个临时密钥对。新密钥先记成"待确认"（peer.next），对方用它说了第一句话才正式换
    if (route === '/rekey') {
      if (this.role() !== 'host') throw new Error('只有主机能换密钥');
      const theirs = crypto.createPublicKey({ key: Buffer.from(String(body.pub || ''), 'base64'), type: 'spki', format: 'der' });
      if (theirs.asymmetricKeyType !== 'x25519') throw new Error('密钥类型不对');
      const { publicKey, privateKey } = crypto.generateKeyPairSync('x25519');
      peer.next = rekeyed(crypto.diffieHellman({ privateKey, publicKey: theirs }), peer.secret, this.cfg.id, peer.id); this.save();
      return { pub: publicKey.export({ type: 'spki', format: 'der' }).toString('base64') };
    }
    if (route === '/put') {
      // expect：发起方以为这边现在是哪一版（null = 没有这个文件）。不一样说明这边在清单之后又改了，先不写，等下一轮合并（issue #9）
      const changed = [], done = [], expect = body.expect || null;
      for (const [p, v] of Object.entries(isObj(body.files) ? body.files : {})) {
        if (v != null && typeof v !== 'string') continue;
        if (expect && p in expect) { const cur = this.readItem(p); if ((cur ? sha(cur) : null) !== expect[p]) continue; }
        const data = v == null ? null : Buffer.from(v, 'base64');
        if (data && data.length > MAX_FILE) continue;   // 超过单个文件上限的不收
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
        this.cfg.peers.push({ id: m.id, name: String(m.name || '').slice(0, 40), host: String(m.host || ''), port: Number(m.port) || PORT, secret: m.secret, rekey: true, paired: now(), lastSync: null });   // rekey：等它来换新密钥
        delete this.cfg.base[m.id];
      }
      this.cfg.role = 'host'; this.save(); this.emit('status'); this.emit('host-changed', { host: this.cfg.id });
      return { ok: true };
    }
    // 主机换了：以后跟着新主机
    if (route === '/new-host') {
      if (this.role() !== 'member' || this.hostPeer().id !== peer.id) throw new Error('只有现在的主机能通知换主机');
      this.applyNewHost(this.hostPeer(), body);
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
    if (!full.startsWith(path.resolve(this.dir, top) + path.sep)) return null;
    // 路上有符号链接 / 目录联接的不碰：不然对方能通过它读写到同步文件夹外面
    return safe.hasLink(this.dir, full) ? null : full;
  }
  walk() {
    const out = [];
    const rec = (abs, rel) => {
      let list; try { list = fs.readdirSync(abs, { withFileTypes: true }); } catch { return; }
      for (const e of list) {
        if (e.name.startsWith('.') || e.name.endsWith('.tmp') || e.name.includes('.corrupt-')) continue;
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
      files[rel] = { h, m: Math.round(st.mtimeMs), s: st.size };
    }
    for (const name of Object.keys(this.virtual)) {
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
  // 冲突时输掉的那份：存到 <数据文件夹>/sync-conflicts/<日期>/，保留 30 天
  keepConflict(p, data, who) {
    try {
      const day = new Date().toISOString().slice(0, 10), dir = path.join(this.dir, 'sync-conflicts', day);
      const name = p.replace(/\//g, '__').replace(/(\.[^.]+)?$/, m => `.${String(who).replace(/[^\w\u4e00-\u9fff-]/g, '_').slice(0, 30)}-${Date.now().toString(36)}${m}`);
      fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, name), data);
      this.conflicts = [{ path: p, who, t: now() }, ...(this.conflicts || [])].slice(0, 20);
      this.emit('conflict', { path: p, who });
      const root = path.join(this.dir, 'sync-conflicts'), cut = new Date(now() - 30 * 86400e3).toISOString().slice(0, 10);
      for (const d of fs.readdirSync(root)) if (/^\d{4}-\d\d-\d\d$/.test(d) && d < cut) fs.rmSync(path.join(root, d), { recursive: true, force: true });
    } catch (e) { console.error('[sync] 另存冲突文件失败', p, e.message); }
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
      fs.writeFileSync(tmp, data);
      // 保留原来的修改时间：「谁后改听谁的」看的是这个，不能让"刚同步过来"冒充"刚改过"
      if (Number.isFinite(mtime) && mtime > 0) { try { fs.utimesSync(tmp, new Date(mtime), new Date(mtime)); } catch {} }
      // Windows 上文件正被别的程序打开（比如刚画完的图还在写）时会 EBUSY / EPERM：等一下再试两次，还不行就留到下一轮
      for (let i = 0; ; i++) {
        try { fs.renameSync(tmp, f); break; }
        catch (e) { if (i >= 2 || !['EBUSY', 'EPERM', 'EACCES'].includes(e.code)) { try { fs.rmSync(tmp, { force: true }); } catch {} throw e; } Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 150); }
      }
      return true;
    } catch (e) { console.error('[sync] 写入失败', p, e.message); return false; }
  }

  // ---------- 同步 ----------
  reachable(p) { const s = this.seen.get(p.id); return !!(p.host && (s ? now() - s.t < 90e3 : true)); }
  tick() {
    if (!this.cfg.enabled) return;
    if (this.cfg.handover || (this.cfg.moved && this.cfg.moved.length)) this.resume().catch(() => {});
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
      // 换过主机：先和新主机换一把新密钥（旧版主机不会，照旧用原来的）
      if (peer.rekey && !peer.rekeyTried && this.role() === 'member') { peer.rekeyTried = true; try { await this.rekey(peer); } catch (e) { if (!e.remote) delete peer.rekeyTried; } }
      const local = this.manifest(), remote = await this.call(peer, '/manifest', {});
      if (!isObj(remote)) throw new Error('对方的清单不对');
      const caps = remote[CAPS_KEY] || {}; delete remote[CAPS_KEY];
      peer.old = !caps.big;   // 对方是旧版：它的清单不列超限文件，缺项不能当成删除（issue #6）
      const base = this.cfg.base[peer.id] || {};
      const pull = [], push = [], delLocal = [], delRemote = [], merge = [], same0 = [], tooBig = [], conflict = [];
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
        else if (B && isMemState(p)) merge.push(p);   // 两边都改了记忆：合在一起
        else { const toPull = remote[p].m > local[p].m; (toPull ? pull : push).push(p); if (B && !this.virtual[p]) conflict.push(p); }  // 两边都改了：后改的赢，输的那份另存
      }
      // 从对方拿内容（分批，免得一次太大）
      const got = {};
      const need = [...new Set([...pull, ...merge, ...conflict])];
      for (const part of batches(need, p => (remote[p] && remote[p].s) || 256 * 1024)) Object.assign(got, await this.call(peer, '/get', { paths: part }));
      // ok：这一轮确认两边一样了的文件 → 那份内容（null = 两边都没有了）。只有这些推进基线，跳过的保留原来的基线
      const changed = [], toRemote = {}, mtimes = {}, ok = new Map(), failedPut = [];
      // 写之前再确认一次本地文件没在这期间被改过（她可能刚记了一句日记），改过就留到下一轮
      const same = p => { const cur = this.readItem(p); return (cur ? sha(cur) : undefined) === (local[p] && local[p].h); };
      for (const p of need) if (got[p] != null && typeof got[p] !== 'string') delete got[p];
      // 两边都改过、只能留一份的：输的那份存进 sync-conflicts/（这台电脑上，不再同步），以后还能找回来
      for (const p of conflict) {
        if (got[p] == null) continue;
        const loser = pull.includes(p) ? this.readItem(p) : Buffer.from(got[p], 'base64');
        if (loser) this.keepConflict(p, loser, pull.includes(p) ? this.cfg.name || '这台电脑' : peer.name || '另一台电脑');
      }
      for (const p of pull) if (got[p] != null && same(p) && this.writeItem(p, Buffer.from(got[p], 'base64'), remote[p] && remote[p].m)) { changed.push(p); ok.set(p, Buffer.from(got[p], 'base64')); }
      for (const p of delLocal) if (same(p) && this.writeItem(p, null)) { changed.push(p); ok.set(p, null); }
      for (const p of merge) {
        if (got[p] == null || !same(p)) continue;
        const lt = this.readItem(p).toString('utf8'), rt = Buffer.from(got[p], 'base64').toString('utf8');
        let merged;
        if (p.endsWith('.jsonl')) merged = Buffer.from(mergeLines(lt, rt, base[p] && base[p].lines));
        else {
          // since 往前放 10 分钟：两台电脑的时钟可能差一点，刚加的记忆别因为时间戳略早被漏掉（多算进来的只会是两边都有的，按 id 去重）
          const rNewer = remote[p].m > local[p].m, m = mergeMemState(rNewer ? rt : lt, rNewer ? lt : rt, Math.max(0, (Number(peer.lastSync) || 0) - 600e3));
          // 核心记忆合在一起了，但模糊记忆还是新的一边说了算：旧的一边不一样就另存一份，免得悄悄没了
          if (m && memLoses(rNewer ? rt : lt, rNewer ? lt : rt)) this.keepConflict(p, Buffer.from(rNewer ? lt : rt), rNewer ? this.cfg.name || '这台电脑' : peer.name || '另一台电脑');
          if (!m) { this.keepConflict(p, Buffer.from(rNewer ? lt : rt), rNewer ? this.cfg.name || '这台电脑' : peer.name || '另一台电脑'); merged = Buffer.from(rNewer ? rt : lt); }
          else merged = Buffer.from(m.text);
          if (m && m.added) this.emit('merged', { path: p, added: m.added });
        }
        if (!this.writeItem(p, merged)) continue;
        changed.push(p); toRemote[p] = merged.toString('base64'); ok.set(p, merged);
      }
      for (const p of push) { const b = this.readItem(p); if (b) { toRemote[p] = b.toString('base64'); mtimes[p] = local[p].m; ok.set(p, b); } }
      for (const p of delRemote) { toRemote[p] = null; ok.set(p, null); }
      const keys = Object.keys(toRemote);
      for (const ks of batches(keys, k => (toRemote[k] ? toRemote[k].length * 0.75 : 0))) {
        const part = {}; for (const k of ks) part[k] = toRemote[k];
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
      moving: (this.cfg.moved || []).map(m => m.name), handover: !!this.cfg.handover, conflicts: this.conflicts || [],
      peers: this.cfg.peers.map(p => ({ id: p.id, name: p.name, host: p.host, lastSync: p.lastSync, lastError: p.lastError || null, tooBig: p.tooBig || [], old: !!p.old, online: this.seen.has(p.id) && now() - this.seen.get(p.id).t < 90e3, initiator: this.initiates(p) })),
      seen: [...this.seen.values()].filter(s => now() - s.t < 90e3 && !this.peer(s.id)).map(({ id, name, host, port }) => ({ id, name, host, port })),
      lastError: this.lastError || null,
    };
  }
}

module.exports = { Sync, mergeLines, mergeMemState, PORT, pake, seal, unseal, keyOf };
