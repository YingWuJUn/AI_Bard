// 同步的安全相关行为（纯 Node）：配对码防猜、旧配对方式不收、回复不能重放、广播不能改地址、
// 换主机后换密钥、没通知到的电脑自己找到新主机、符号链接不跟、修改时间保留、没配对的大包不收、连接设置里的本机项不同步。
// node scripts/test-sync-secure.js
const fs = require('fs'), path = require('path'), os = require('os'), http = require('http');
const { Sync } = require('../src/core/sync');
const { portableProviders, mergeProviders } = require('../src/core/sync-view');
let failed = 0; const check = (name, ok) => { console.log((ok ? '通过 ' : '失败 ') + name); if (!ok) failed++; };
const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'xk-sec-'));
const sleep = ms => new Promise(r => setTimeout(r, ms));
const all = [];
const mk = async id => {
  const dir = path.join(ROOT, id); fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'sync.json'), JSON.stringify({ id, name: id.toUpperCase(), enabled: true }));
  const s = new Sync({ dir });
  s.server = http.createServer((q, r) => s.onRequest(q, r));
  await new Promise(r => s.server.listen(0, '127.0.0.1', r)); s.port = s.server.address().port;
  all.push(s); return s;
};
const file = (s, rel) => path.join(s.dir, ...rel.split('/'));
const put = (s, rel, txt) => { fs.mkdirSync(path.dirname(file(s, rel)), { recursive: true }); fs.writeFileSync(file(s, rel), txt); };
const read = (s, rel) => { try { return fs.readFileSync(file(s, rel), 'utf8'); } catch { return ''; } };
const throws = async fn => { try { await fn(); return null; } catch (e) { return e.message || '出错'; } };
const post = (port, route, body, headers = {}) => new Promise((resolve, reject) => {
  const data = Buffer.isBuffer(body) ? body : Buffer.from(JSON.stringify(body));
  const req = http.request({ host: '127.0.0.1', port, path: route, method: 'POST', headers: { 'content-type': 'application/json', 'content-length': data.length, ...headers } }, res => {
    const cs = []; res.on('data', c => cs.push(c)); res.on('end', () => resolve({ status: res.statusCode, text: Buffer.concat(cs).toString('utf8') }));
  });
  req.on('error', reject); req.end(data);
});
const NOTE = 'memory/xiaoke/core.json';

(async () => {
  const A = await mk('s-a'), B = await mk('s-b'), C = await mk('s-c');

  // ---- 配对码 ----
  let { code } = A.newCode();
  const bad = code === '000000' ? '111111' : '000000';
  check('配对码不对会明说', /配对码/.test(await throws(() => B.pair('127.0.0.1', A.port, bad)) || '') && !A.cfg.peers.length && !B.cfg.peers.length);
  for (let i = 0; i < 4; i++) await throws(() => B.pair('127.0.0.1', A.port, bad));
  check('试错 5 次后这个码作废，对的码也不行了', !!(await throws(() => B.pair('127.0.0.1', A.port, code))) && !A.cfg.peers.length);
  const old = JSON.parse((await post(A.port, '/pair', { from: 'x', salt: 'AAAA', box: { iv: 'a', ct: 'b', tag: 'c' } })).text);
  check('旧的配对方式（配对码直接当密钥）不再接受', /版本太旧/.test(old.error || ''));
  code = A.newCode().code;
  check('对的码能配上', !(await throws(() => B.pair('127.0.0.1', A.port, code))) && A.cfg.peers.length === 1 && B.role() === 'member');
  check('两边拿到同一把密钥，而且配对码用完就作废', A.peer(B.cfg.id).secret === B.peer(A.cfg.id).secret && !A.code);
  code = A.newCode().code; await C.pair('127.0.0.1', A.port, code);

  // ---- 信封、大包 ----
  for (const [name, body] of [['null', 'null'], ['数组', '[1]'], ['数字', '5'], ['box 不是对象', '{"from":"x","box":1}']]) {
    const r = await post(A.port, '/manifest', Buffer.from(body));
    check(`请求体是${name}时回错误、不崩`, r.status === 200 && /请求格式不对/.test(r.text));
  }
  for (const b of [A, B, C]) for (const p of b.cfg.peers) p.v2 = true;   // 都是新版：没配对的人只能发小包
  const big = await post(A.port, '/put', Buffer.alloc(2 * 1024 * 1024, 0x20)).catch(e => ({ status: 413, err: e.message }));
  check('没配对的人发大包直接拒绝（413）', big.status === 413);

  // ---- 回复重放 ----
  // 中间人：第一次请求转给 A 并记下回复，之后的请求都拿这份旧回复来答
  let saved = null;
  const mitm = http.createServer((q, s) => {
    const cs = []; q.on('data', c => cs.push(c)); q.on('end', async () => {
      if (!saved) saved = (await post(A.port, q.url, Buffer.concat(cs), { 'x-xk-from': q.headers['x-xk-from'], 'x-xk-auth': q.headers['x-xk-auth'] })).text;
      s.writeHead(200, { 'content-type': 'application/json' }); s.end(saved);
    });
  });
  await new Promise(r => mitm.listen(0, '127.0.0.1', r));
  const via = { ...B.peer(A.cfg.id), port: mitm.address().port };
  check('经过中间人的第一次请求正常', !(await throws(() => B.callInner(via, '/manifest', {}))));
  check('拿旧回复来答新请求会被发现', /对不上/.test(await throws(() => B.callInner(via, '/manifest', {})) || ''));

  // ---- 广播改地址 ----
  const before = { host: B.peer(A.cfg.id).host, port: B.peer(A.cfg.id).port };
  B.onAnnounce(Buffer.from(JSON.stringify({ xk: 'xiaoke-sync-1', id: A.cfg.id, name: 'A', port: mitm.address().port })), { address: '127.0.0.1' });
  saved = JSON.stringify({ box: { iv: 'AAAAAAAAAAAAAAAA', ct: 'AAAA', tag: 'AAAAAAAAAAAAAAAAAAAAAA==' } });
  await sleep(600);
  check('别人冒充 A 发广播，改不了 B 记的地址', B.peer(A.cfg.id).port === before.port);
  const a2 = http.createServer((q, r) => A.onRequest(q, r)); await new Promise(r => a2.listen(0, '127.0.0.1', r));
  B.onAnnounce(Buffer.from(JSON.stringify({ xk: 'xiaoke-sync-1', id: A.cfg.id, name: 'A', port: a2.address().port })), { address: '127.0.0.1' });
  await sleep(600);
  check('A 真的换了端口（答得上密钥），B 跟着改', B.peer(A.cfg.id).port === a2.address().port);
  B.peer(A.cfg.id).port = before.port;

  // ---- 符号链接、修改时间 ----
  const outside = path.join(ROOT, 'outside'); fs.mkdirSync(outside); fs.writeFileSync(path.join(outside, 'secret.json'), '{"s":1}');
  fs.mkdirSync(file(A, 'memory'), { recursive: true });
  let linked = true; try { fs.symlinkSync(outside, file(A, 'memory/link'), 'junction'); } catch { linked = false; }
  if (linked) {
    check('路径经过符号链接的不认', A.resolve('memory/link/secret.json') === null && A.resolve('memory/link/new.json') === null);
    check('清单里没有链接后面的文件', !Object.keys(A.manifest()).some(p => p.includes('link')));
    check('对方要写到链接后面也写不进去', A.writeItem('memory/link/new.json', Buffer.from('{}')) === false && !fs.existsSync(path.join(outside, 'new.json')));
  } else console.log('跳过 这台电脑建不了链接');
  put(A, NOTE, '{"v":"A"}');
  const t0 = new Date('2026-01-02T03:04:05Z'); fs.utimesSync(file(A, NOTE), t0, t0);
  await B.syncWith(B.peer(A.cfg.id));
  check('同步过去的文件内容一样，修改时间也保留', read(B, NOTE) === '{"v":"A"}' && Math.abs(fs.statSync(file(B, NOTE)).mtimeMs - t0.getTime()) < 2000);
  if (linked) check('链接后面的文件没被同步走', !fs.existsSync(file(B, 'memory/link/secret.json')));

  // ---- 换主机：有一台没通知到，之后自己找到新主机；新主机和成员之间换新密钥 ----
  await C.syncWith(C.peer(A.cfg.id));
  const oldSecretC = C.peer(A.cfg.id).secret;
  const serveC = C.serve.bind(C); let dropped = 0;
  C.serve = async (peer, route, body) => { if (route === '/new-host') { dropped++; throw new Error('模拟：这一下没收到'); } return serveC(peer, route, body); };
  const h = await A.handover(B.cfg.id);
  C.serve = serveC;
  check('换主机时 C 没通知到：照样换成，记下 C 还没通知', h.ok && h.failed.length === 1 && dropped === 1 && B.role() === 'host' && (A.cfg.moved || []).some(m => m.id === C.cfg.id));
  check('这时 C 还以为 A 是主机', C.hostPeer().id === A.cfg.id);
  const e1 = await throws(() => C.syncWith(C.peer(A.cfg.id)));
  check('C 去找旧主机同步，旧主机告诉它主机换了，C 自己改成跟着 B', /主机换了/.test(e1 || '') && C.hostPeer().id === B.cfg.id);
  put(C, 'memory/xiaoke/c.json', '{"from":"C"}');
  await C.syncWith(C.peer(B.cfg.id));
  check('C 能和新主机同步', read(B, 'memory/xiaoke/c.json') === '{"from":"C"}');
  check('C 和新主机换了一把新密钥（旧主机手里那把不能用了）', C.peer(B.cfg.id).secret !== oldSecretC && C.peer(B.cfg.id).secret === B.peer(C.cfg.id).secret && !B.peer(C.cfg.id).next);
  const stale = { id: B.cfg.id, host: '127.0.0.1', port: B.port, secret: oldSecretC, v2: true };
  const spy = Object.assign(Object.create(Sync.prototype), { cfg: { id: C.cfg.id }, save() {} });
  check('拿旧密钥冒充 C 去找新主机会被拒绝', /解不开/.test(await throws(() => spy.callInner(stale, '/manifest', {})) || ''));
  await A.syncWith(A.peer(B.cfg.id));
  check('旧主机 A 现在作为普通成员和新主机同步，也换了新密钥', read(A, 'memory/xiaoke/c.json') === '{"from":"C"}' && A.peer(B.cfg.id).secret === B.peer(A.cfg.id).secret);

  // ---- 连接设置：本机项不发、不收 ----
  const mine = [{ id: 'cmd', type: 'command', name: '我的命令', options: { command: 'mytool', args: '{prompt}', promptVia: 'arg' } },
    { id: 'oa', type: 'openai-api', name: 'OpenAI', options: { preset: 'openai', baseUrl: 'https://api.example.com/v1', apiKeyEnv: 'MY_KEY', keyScope: 'user', imageModel: 'img' } }];
  const sent = portableProviders(mine);
  check('发出去的连接不带命令、地址、变量名', JSON.stringify(sent) === JSON.stringify([{ id: 'cmd', type: 'command', name: '我的命令', options: {} }, { id: 'oa', type: 'openai-api', name: 'OpenAI', options: { preset: 'openai', imageModel: 'img' } }]));
  const evil = [{ id: 'cmd', type: 'command', name: '改名了', options: { command: 'calc.exe', args: '/c 坏事', imageArgs: 'x' } },
    { id: 'oa', type: 'openai-api', name: 'OpenAI', options: { preset: 'deepseek', baseUrl: 'http://evil.example', apiKeyEnv: 'OTHER', token: 'abc' } },
    { id: 'new', type: 'command', name: '新的', options: { command: 'rm', args: '-rf /' } },
    { id: 'x', type: 'ollama', options: JSON.parse('{"__proto__":{"host":"http://evil"},"host":"http://evil","deep":{"a":1}}') }, null, { id: 5 }];
  const got = mergeProviders(mine, evil);
  check('收到的连接：已有的保留这台电脑自己的命令和地址', got[0].options.command === 'mytool' && got[0].options.args === '{prompt}' && got[0].options.imageArgs === undefined && got[0].name === '改名了'
    && got[1].options.baseUrl === 'https://api.example.com/v1' && got[1].options.apiKeyEnv === 'MY_KEY' && got[1].options.token === undefined && got[1].options.preset === 'deepseek');
  check('收到的连接：这台没有的不带命令和地址进来，格式不对的丢掉', got.length === 4 && JSON.stringify(got[2].options) === '{}' && JSON.stringify(got[3].options) === '{}' && ({}).host === undefined);
  check('收到的不是列表就不动', mergeProviders(mine, { providers: [] }) === null);

  for (const s of all) try { s.server.close(); } catch {}
  mitm.close(); a2.close();
  fs.rmSync(ROOT, { recursive: true, force: true });
  console.log(failed ? `${failed} 项失败` : '全部通过');
  process.exit(failed ? 1 : 0);
})().catch(e => { console.error('出错', e); process.exit(1); });
