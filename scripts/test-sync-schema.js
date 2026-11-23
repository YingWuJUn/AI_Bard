// 同步数据包的格式检查（src/core/sync-schema.js）：白名单、长度上限、时间戳，加一轮随机畸形包的 fuzz。
// 最后在两个真的 Sync 实例之间，拿配对过的密钥发几种「签名对、内容不对」的请求，确认都被挡下、服务还活着。
// node scripts/test-sync-schema.js
const fs = require('fs'), path = require('path'), os = require('os'), http = require('http'), crypto = require('crypto');
const S = require('../src/core/sync-schema');
const { Sync, seal, unseal, keyOf } = require('../src/core/sync');
let failed = 0; const check = (name, ok) => { console.log((ok ? '通过 ' : '失败 ') + name); if (!ok) failed++; };
const now = Date.now();
const iv = crypto.randomBytes(12).toString('base64'), tag = crypto.randomBytes(16).toString('base64');

(async () => {
  // ---- 广播 ----
  const ann = o => S.announce(Buffer.from(JSON.stringify(o)));
  check('正常广播能过', !!ann({ xk: 'xiaoke-sync-1', id: 'abc123', name: 'PC', port: 47319 }));
  check('广播：端口不对、id 带怪字符、太大都丢',
    !ann({ xk: 'x', id: 'a', port: 70000 }) && !ann({ xk: 'x', id: '../a', port: 1 }) && !ann({ xk: 'x', id: 'a', port: 1, name: 'x'.repeat(600) }) && !S.announce(Buffer.from('null')));
  check('广播：多出来的字段不往下传', !('evil' in ann({ xk: 'x', id: 'a', port: 1, evil: 1 })));

  // ---- 信封 ----
  check('信封正常能过', !!S.envelope({ from: 'a1', box: { iv, ct: 'AAAA', tag } }));
  check('信封：iv / tag 长度不对、不是 base64、from 太长都拒',
    !S.envelope({ from: 'a1', box: { iv: 'AAAA', ct: '', tag } }) && !S.envelope({ from: 'a1', box: { iv, ct: '***', tag } })
    && !S.envelope({ from: 'x'.repeat(65), box: { iv, ct: '', tag } }) && !S.envelope({ from: 'a1', box: { iv, ct: '', tag: 5 } }));

  // ---- 时间戳 ----
  check('时间戳：缺、字符串、NaN、超过 2 分钟都不算新鲜',
    !S.freshTs(undefined) && !S.freshTs(String(now)) && !S.freshTs(NaN) && !S.freshTs(now - 121e3) && !S.freshTs(now + 121e3) && S.freshTs(now));
  check('请求里没有 ts 直接拒', !S.inner({ route: '/ping', body: {} }));
  check('回复里带 route 的拒（不能拿请求冒充回复）', !S.reply({ ts: now, route: '/ping' }));

  // ---- 每种请求的内容 ----
  check('/get：路径里有 .. 、反斜杠、绝对路径的被筛掉', JSON.stringify(S.body('/get', { paths: ['memory/a.md', '../x', 'memory\\a', '/etc/passwd', 'memory//a', 5] }).paths) === '["memory/a.md"]');
  check('/get：一次要太多直接拒', !S.body('/get', { paths: Array(201).fill('memory/a') }));
  const put = S.body('/put', { files: { 'memory/a.md': 'aGk=', '../x': 'aGk=', 'memory/b.md': 7, '__proto__': 'aGk=' }, mtimes: { 'memory/a.md': now, 'memory/c': 'x' }, evil: 1 });
  check('/put：坏路径、坏值、__proto__ 都丢掉，多的字段不传', Object.keys(put.files).join() === 'memory/a.md' && !('evil' in put) && Object.keys(put.mtimes).join() === 'memory/a.md' && Object.getPrototypeOf(put.files) === null);
  check('/put：expect 不是 sha1 的项丢掉、expect 整个不对就拒', Object.keys(S.body('/put', { files: {}, expect: { 'memory/a': 'zz', 'memory/b': 'a'.repeat(40) } }).expect).join() === 'memory/b' && !S.body('/put', { files: {}, expect: 'x' }));
  check('/put：文件太多拒', !S.body('/put', { files: Object.fromEntries(Array.from({ length: 401 }, (_, i) => ['memory/' + i, ''])) }));
  check('/become-host：成员格式不对的丢', S.body('/become-host', { members: [{ id: 'b', secret: 'AAAA', port: 1 }, { id: 'c' }, { id: 'd', secret: 'AAAA', port: -1 }] }).members.length === 1);
  check('/new-host、/rekey：类型不对拒', !S.body('/new-host', { id: 5 }) && !S.body('/new-host', { id: 'b', port: '1' }) && !S.body('/rekey', { pub: 'not base64!' }));
  check('不认识的路由拒', !S.body('/exec', {}) && !S.routes.includes('/exec'));

  // ---- fuzz：随机畸形输入，检查函数都不抛异常 ----
  let seed = 12345; const rnd = n => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };
  const atoms = [null, undefined, true, 0, -1, 1e308, NaN, '', 'a', '..', '/', '\u0000', 'x'.repeat(2000), '__proto__', 'constructor', [], {}];
  const junk = d => { const k = rnd(5); if (d > 3 || k === 0) return atoms[rnd(atoms.length)]; if (k === 1) return Array.from({ length: rnd(5) }, () => junk(d + 1));
    const o = {}; for (let i = rnd(5); i--;) o[['from', 'box', 'iv', 'ct', 'tag', 'route', 'ts', 'rid', 'to', 'body', 'paths', 'files', 'mtimes', 'expect', 'members', 'id', 'port', 'pub', '__proto__'][rnd(19)]] = junk(d + 1); return o; };
  let threw = 0;
  for (let i = 0; i < 5000; i++) {
    const j = junk(0);
    try { S.envelope(j); S.inner(j); S.reply(j); for (const r of S.routes) S.body(r, j); S.announce(Buffer.from(JSON.stringify(j) || 'x')); S.announce(crypto.randomBytes(rnd(600))); }
    catch (e) { threw++; if (threw === 1) console.log('  例子：', JSON.stringify(j), e.message); }
  }
  check('fuzz 5000 个随机畸形包，格式检查一次都没抛异常', threw === 0);

  // ---- 两个真实例：签名对、内容不对 ----
  const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'xk-schema-'));
  const mk = async id => {
    const dir = path.join(ROOT, id); fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'sync.json'), JSON.stringify({ id, name: id, enabled: true }));
    const s = new Sync({ dir }); s.server = http.createServer((q, r) => s.onRequest(q, r));
    await new Promise(r => s.server.listen(0, '127.0.0.1', r)); s.port = s.server.address().port; return s;
  };
  const A = await mk('aa'), B = await mk('bb');
  const secret = crypto.randomBytes(32).toString('base64');
  A.cfg.role = 'host'; A.cfg.peers = [{ id: 'bb', name: 'bb', host: '127.0.0.1', port: B.port, secret, v2: true }];
  B.cfg.role = 'member'; B.cfg.peers = [{ id: 'aa', name: 'aa', host: '127.0.0.1', port: A.port, secret, v2: true }];
  const key = keyOf(secret);
  const send = (route, inner) => new Promise((res, rej) => {
    const data = Buffer.from(JSON.stringify({ from: 'bb', box: seal(key, inner) }));
    const q = http.request({ host: '127.0.0.1', port: A.port, path: route, method: 'POST', headers: { 'content-type': 'application/json', 'content-length': data.length } }, s => {
      const cs = []; s.on('data', c => cs.push(c)); s.on('end', () => { try { const j = JSON.parse(Buffer.concat(cs).toString('utf8')); res(j.box ? unseal(key, j.box).body : j); } catch (e) { rej(e); } });
    }); q.on('error', rej); q.end(data);
  });
  const errOf = r => (r && r.error) || '';
  check('密钥对、但没带 ts 的请求被拒', /过期|格式/.test(errOf(await send('/ping', { route: '/ping', body: {} }))));
  check('密钥对、ts 是字符串的被拒', /过期|格式/.test(errOf(await send('/ping', { route: '/ping', ts: String(Date.now()), body: {} }))));
  check('密钥对、/get 一次要 1000 个文件被拒', /格式/.test(errOf(await send('/get', { route: '/get', ts: Date.now(), body: { paths: Array(1000).fill('memory/a') } }))));
  fs.mkdirSync(path.join(A.dir, 'memory'), { recursive: true });
  const r = await send('/put', { route: '/put', ts: Date.now(), body: { files: { '../../escape.txt': 'aGk=', 'memory/ok.md': 'aGk=' } } });
  check('密钥对、/put 里带 ../ 的路径没写出去，正常的写进去了', !fs.existsSync(path.join(ROOT, 'escape.txt')) && fs.readFileSync(path.join(A.dir, 'memory', 'ok.md'), 'utf8') === 'hi' && r.ok);
  const sameIv = { route: '/ping', ts: Date.now(), body: {} }, env = seal(key, sameIv);
  const raw = (body, route = '/ping') => new Promise(res => { const d = Buffer.from(JSON.stringify(body)); const q = http.request({ host: '127.0.0.1', port: A.port, path: route, method: 'POST', headers: { 'content-length': d.length } }, s => { let t = ''; s.on('data', c => t += c); s.on('end', () => res(t)); }); q.end(d); });
  await raw({ from: 'bb', box: env });
  check('同一个包原样再发一次（重放）被拒', /重复/.test(await raw({ from: 'bb', box: env })));
  check('不认识的路由不去解密直接拒', /不认识/.test(await raw({ from: 'bb', box: seal(key, { route: '/exec', ts: Date.now() }) }, '/exec')));
  check('这些之后服务还活着，正常请求照常回', (await send('/ping', { route: '/ping', ts: Date.now(), body: {} })).ok === true);

  A.server.close(); B.server.close(); fs.rmSync(ROOT, { recursive: true, force: true });
  console.log(failed ? `有 ${failed} 项失败` : '全部通过');
  process.exit(failed ? 1 : 0);
})().catch(e => { console.error('出错', e); process.exit(1); });
