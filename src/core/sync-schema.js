// 局域网同步：收到的数据包先过这里的格式检查，再交给 sync.js 处理。
//
// 加密和签名保证"是配对过的电脑发的"，但不保证内容长得对（对方版本有 bug、或者密钥泄露后被人拿来乱发）。
// 所以每一层都按白名单检查：类型、长度、数量都有上限；不认识的字段直接丢掉，不往下传。
// 不合格的返回 null，调用方回一句「请求格式不对」，不抛异常、不写盘。
//
//   announce(buf)        局域网广播（UDP，没有认证）
//   envelope(msg)        HTTP 外层：{ from, box: { iv, ct, tag } }
//   inner(obj)           解密后的请求：{ route, ts, rid?, to?, body }
//   reply(obj)           解密后的回复：{ ts, re?, body }
//   body(route, obj)     每种请求自己的内容
//   freshTs(ts, now)     时间戳是有限数字、而且在前后 2 分钟内（防重放的第一道；第二道是 sync.js 里记住用过的 iv）

const MAX_ANNOUNCE = 512;          // 广播包最多多少字节（正常的不到 150）
const SKEW = 120e3;                // 两台电脑允许差多少毫秒
const MAX_ID = 64, MAX_NAME = 80, MAX_PATH = 512, MAX_HOST = 64;
const MAX_PATHS = 200;             // /get 一次最多要几个文件
const MAX_FILES = 400;             // /put 一次最多几个文件
const MAX_MEMBERS = 64;            // 交主机时最多带几台电脑
const MAX_SECRET = 128;            // 配对密钥（base64）最长多少
const MAX_PUB = 200;               // X25519 公钥（spki der，base64）大约 60 个字符

const isObj = x => !!x && typeof x === 'object' && !Array.isArray(x);
const str = (x, max, min = 1) => typeof x === 'string' && x.length >= min && x.length <= max;
const B64 = /^[A-Za-z0-9+/]*={0,2}$/;
const b64 = (x, max, min = 1) => str(x, max, min) && B64.test(x);
const ID = /^[A-Za-z0-9_-]+$/;
const id = x => str(x, MAX_ID) && ID.test(x);
const port = x => Number.isInteger(x) && x > 0 && x < 65536;
// 同步的路径：正斜杠分隔，不许有控制字符、反斜杠、空段、. 和 ..（真正的落盘检查还在 sync.js 的 resolve 里）
// 「@」开头的是设置这类虚拟项
const relPath = x => str(x, MAX_PATH) && !/[\u0000-\u001f\\]/.test(x) && !x.startsWith('/') && x.split('/').every(s => s && s !== '.' && s !== '..');
const freshTs = (ts, t = Date.now()) => typeof ts === 'number' && Number.isFinite(ts) && Math.abs(ts - t) <= SKEW;
// 只留认识的字段，而且对象本身不能是 __proto__ 这类东西
const pick = (o, keys) => { const out = {}; for (const k of keys) if (Object.prototype.hasOwnProperty.call(o, k)) out[k] = o[k]; return out; };
// 作为 map 用的对象（键是路径）：去掉原型，键必须是合法路径
const pathMap = (o, okVal, max) => {
  if (!isObj(o)) return null;
  const keys = Object.keys(o); if (keys.length > max) return null;
  const out = Object.create(null);
  for (const k of keys) { if (!relPath(k) || !okVal(o[k])) continue; out[k] = o[k]; }
  return out;
};

function announce(buf) {
  if (!Buffer.isBuffer(buf) || buf.length > MAX_ANNOUNCE) return null;
  let m; try { m = JSON.parse(buf.toString('utf8')); } catch { return null; }
  if (!isObj(m) || typeof m.xk !== 'string' || !id(m.id) || !port(m.port)) return null;
  if (m.name !== undefined && typeof m.name !== 'string') return null;
  return { xk: m.xk, id: m.id, name: String(m.name || '').slice(0, 40), port: m.port };
}

function envelope(msg, { needFrom = true } = {}) {
  if (!isObj(msg) || !isObj(msg.box)) return null;
  if (needFrom && !id(msg.from)) return null;
  const { iv, ct, tag } = msg.box;
  // AES-GCM：12 字节 iv（base64 16 个字符）、16 字节 tag（24 个字符）；ct 的大小已经被请求大小上限管住了
  if (!b64(iv, 16, 16) || !b64(tag, 24, 24) || !b64(ct, Infinity, 0)) return null;
  return { from: msg.from, box: { iv, ct, tag } };
}

function inner(o) {
  if (!isObj(o) || !str(o.route, 64) || typeof o.ts !== 'number') return null;
  if (o.rid !== undefined && !b64(o.rid, 32)) return null;
  if (o.to !== undefined && !id(o.to)) return null;
  if (o.body !== undefined && !isObj(o.body)) return null;
  return { ...pick(o, ['route', 'ts', 'rid', 'to']), body: o.body || {} };
}

function reply(o) {
  if (!isObj(o) || typeof o.ts !== 'number') return null;
  if (o.re !== undefined && !b64(o.re, 32)) return null;
  if (o.route !== undefined) return null;            // 回复里不该有 route（防止拿请求冒充回复）
  return pick(o, ['ts', 're', 'body']);
}

const member = m => isObj(m) && id(m.id) && b64(m.secret, MAX_SECRET)
  && (m.name === undefined || typeof m.name === 'string')
  && (m.host === undefined || str(m.host, MAX_HOST, 0))
  && (m.port === undefined || port(m.port));

// 每种请求的内容。返回清理过的对象；整体不对返回 null
const BODIES = {
  '/manifest': () => ({}),
  '/ping': () => ({}),
  '/role': () => ({}),
  '/kick': () => ({}),
  '/get': b => {
    if (!Array.isArray(b.paths) || b.paths.length > MAX_PATHS) return null;
    return { paths: b.paths.filter(relPath) };
  },
  '/put': b => {
    const files = pathMap(b.files, v => v === null || b64(v, Infinity, 0), MAX_FILES);
    if (!files) return null;
    const mtimes = b.mtimes === undefined ? Object.create(null) : pathMap(b.mtimes, v => typeof v === 'number' && Number.isFinite(v) && v >= 0, MAX_FILES);
    const expect = b.expect === undefined || b.expect === null ? null : pathMap(b.expect, v => v === null || (typeof v === 'string' && /^[0-9a-f]{40}$/.test(v)), MAX_FILES);
    if (!mtimes || expect === null && b.expect != null) return null;
    return { files, mtimes, expect };
  },
  '/rekey': b => (b64(b.pub, MAX_PUB) ? { pub: b.pub } : null),
  '/become-host': b => {
    if (!Array.isArray(b.members) || b.members.length > MAX_MEMBERS) return null;
    return { members: b.members.filter(member).map(m => pick(m, ['id', 'name', 'host', 'port', 'secret'])) };
  },
  '/new-host': b => {
    if (!id(b.id) || (b.port !== undefined && !port(b.port)) || (b.host !== undefined && !str(b.host, MAX_HOST, 0)) || (b.name !== undefined && typeof b.name !== 'string')) return null;
    return pick(b, ['id', 'name', 'host', 'port']);
  },
};
function body(route, b) {
  const f = BODIES[route];
  if (!f) return null;
  return f(isObj(b) ? b : {});
}

// 配对时收到的共享密钥：32 字节随机数的 base64
const secret = x => b64(x, MAX_SECRET);

module.exports = { secret, port, id, announce, envelope, inner, reply, body, freshTs, relPath, routes: Object.keys(BODIES), MAX_ANNOUNCE, SKEW };
