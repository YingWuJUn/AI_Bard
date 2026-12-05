// 联机房间（src/core/lan.js）：两三个实例在本机上互相连，不用真的局域网。
// node scripts/test-lan.js
const fs = require('fs'), path = require('path'), os = require('os'), http = require('http');
const { Lan, cleanPets, cleanName } = require('../src/core/lan');
let failed = 0; const check = (name, ok, extra) => { console.log((ok ? '通过 ' : '失败 ') + name + (ok || extra === undefined ? '' : `：${JSON.stringify(extra)}`)); if (!ok) failed++; };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const until = async (fn, ms = 3000) => { const t = Date.now(); while (Date.now() - t < ms) { if (await fn()) return true; await sleep(20); } return false; };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lan-'));
const PNG = 'data:image/png;base64,iVBORw0KGgo=';
// port: 0 让系统随便给一个端口；discPort 用一个不常用的，免得和真的桌宠撞
const mk = (name, extra = {}) => new Lan({ file: path.join(tmp, name + '.json'), name, port: 0, discPort: 47399, pollMs: 400, retryMs: 30, ...extra });
const err = async p => { try { await p; return ''; } catch (e) { return e.message; } };
const raw = (port, route, body, headers = {}) => new Promise((resolve, reject) => {
  const data = Buffer.from(typeof body === 'string' ? body : JSON.stringify(body));
  const req = http.request({ host: '127.0.0.1', port, path: route, method: 'POST', headers: { 'content-length': data.length, ...headers } }, res => { const c = []; res.on('data', x => c.push(x)); res.on('end', () => { let j = null; try { j = JSON.parse(Buffer.concat(c).toString()); } catch {} resolve({ status: res.statusCode, body: j }); }); });
  req.on('error', reject); req.end(data);
});

(async () => {
  // ---------- 格式检查 ----------
  check('名字去掉换行和控制字符、最多 40 个字', cleanName('小\n克 ！  ') === '小 克 ！' && cleanName('x'.repeat(99)).length === 40 && cleanName(null, '客人') === '客人');
  check('带来的角色：id、名字、头像都要像样', !!cleanPets([{ id: 'main', name: '小克', avatar: PNG }, { id: 'p1', name: '早苗' }]) && !cleanPets([{ id: '../x', name: 'a' }]) && !cleanPets([{ id: 'a', name: '' }])
    && !cleanPets([{ id: 'a', name: 'a', avatar: 'data:text/html;base64,AAAA' }]) && !cleanPets([{ id: 'a', name: 'a', avatar: 'data:image/svg+xml;base64,AAAA' }]) && !cleanPets([{ id: 'a', name: 'a' }, { id: 'a', name: 'b' }]) && !cleanPets(Array.from({ length: 9 }, (_, i) => ({ id: 'p' + i, name: 'n' }))));

  const host = mk('房主'), a = mk('阿明'), b = mk('小红');
  check('编号存下来，下次还是同一个（文件里只有编号和名字）', mk('房主').me.id === host.me.id && Object.keys(JSON.parse(fs.readFileSync(path.join(tmp, '房主.json'), 'utf8'))).sort().join() === 'id,name');
  const got = { host: [], a: [], b: [] };
  const say = d => (d && typeof d === 'object' && typeof d.text === 'string' && d.text.length <= 20 ? { text: d.text } : null);
  for (const [k, x] of [['host', host], ['a', a], ['b', b]]) { x.channel('room', say); x.on('msg', m => got[k].push(m)); }
  host.setPets([{ id: 'main', name: '小克', avatar: PNG }]); a.setPets([{ id: 'main', name: '早苗' }]);

  const st = await host.open();
  check('开房：有 6 位房间码、端口、自己在名单里', /^\d{6}$/.test(st.code) && st.port > 0 && st.role === 'host' && st.members.length === 1 && st.members[0].host && st.members[0].me);
  check('开着房间不能再开、也不能去加入别人', /已经开着/.test(await err(host.open())) && /先关掉/.test(await err(host.join({ address: '127.0.0.1', code: '123456' }))));
  const port = st.port, addr = '127.0.0.1:' + port;

  // ---------- 加入 ----------
  check('地址、房间码写得不对直接说', /6 位/.test(await err(a.join({ address: addr, code: '12' }))) && /地址不对/.test(await err(a.join({ address: 'http://x/y', code: '123456' }))) && /地址不对/.test(await err(a.join({ address: '', code: '123456' }))));
  const wrong = st.code === '000000' ? '111111' : '000000';
  check('房间码不对进不来', /房间码不对/.test(await err(a.join({ address: addr, code: wrong }))) && host.guests.size === 0 && a.role === null);
  const sa = await a.join({ address: addr, code: st.code });
  check('房间码对了就进来', sa.role === 'guest' && sa.host.name === '房主' && host.guests.size === 1);
  await b.join({ address: '127.0.0.1', port, code: st.code });
  check('名单发到每台电脑：三台、各自带的角色、头像', await until(() => a.members().length === 3 && b.members().length === 3 && a.members().find(m => m.host).pets[0].avatar === PNG && b.members().find(m => m.id === a.me.id).pets[0].name === '早苗'), a.members());
  check('名单里知道哪个是自己、哪个是房主', a.members().filter(m => m.me).length === 1 && a.members().find(m => m.me).id === a.me.id && b.members().find(m => m.host).id === host.me.id);
  b.setPets([{ id: 'x1', name: '灵梦' }]);
  check('中途换了带来的角色，大家的名单跟着变', await until(() => a.members().find(m => m.id === b.me.id).pets.map(p => p.name).join() === '灵梦' && host.members().find(m => m.id === b.me.id).pets.length === 1));
  check('界面拿到的状态里不带头像（太大），带房间码的只有房主', host.state().members.every(m => m.pets.every(p => !('avatar' in p))) && host.state().code && !('code' in a.state()) && a.state().host.address === '127.0.0.1');

  // ---------- 消息 ----------
  check('加入方发给房主', await a.send('room', { text: '你好', extra: '多余的' }) === true && got.host.length === 1 && got.host[0].from === a.me.id && JSON.stringify(got.host[0].data) === '{"text":"你好"}');
  check('格式不对的、没登记的频道、@ 开头的内部频道都不收', await a.send('room', { text: 'x'.repeat(21) }) === false && await a.send('nope', { text: 'a' }) === false && await a.send('@roster', { members: [] }) === false && got.host.length === 1);
  host.send('room', { text: '大家好' });
  check('房主发给所有人', await until(() => got.a.length === 1 && got.b.length === 1) && got.a[0].from === host.me.id && got.a[0].data.text === '大家好');
  host.send('room', { text: '只给阿明' }, a.me.id);
  check('房主只发给一台', await until(() => got.a.length === 2) && (await sleep(150), got.b.length === 1));
  for (let i = 0; i < 30; i++) host.send('room', { text: '第' + i });
  check('一口气发很多条：一条不丢、顺序不乱', await until(() => got.b.length === 31) && got.b.slice(1).map(m => m.data.text).join() === Array.from({ length: 30 }, (_, i) => '第' + i).join());
  await sleep(900);
  check('没消息的时候一直挂着也不掉线', a.role === 'guest' && b.role === 'guest' && host.guests.size === 2);

  // ---------- 冒充、重放、大包 ----------
  {
    // 抓到一条加入方发的请求，原样再发一遍：不收
    const s = a.session, { seal } = require('../src/core/sync');
    const body = { from: a.me.id, box: seal(s.key, { channel: 'room', data: { text: '重放' }, n: ++s.n, ts: Date.now(), route: '/msg' }) };
    // 发给 /msg 的密文先被人挪到 /leave 上：不认，人还在房间里，这个编号也没被占掉（原来的请求照样能用）
    const r0 = await raw(port, '/leave', body);
    check('发给 /msg 的请求挪到 /leave 上不认，也不占掉它的编号', r0.body.error === '请求过期了' && host.guests.has(a.me.id));
    const r1 = await raw(port, '/msg', body), r2 = await raw(port, '/msg', body);
    check('同一个请求再发一遍不收（防重放）', r1.body.box && r2.body.error === '请求过期了' && got.host.filter(m => m.data.text === '重放').length === 1);
    // 名单更新带版本号：旧的后到，不盖掉新的
    const me = v => raw(port, '/msg', { from: a.me.id, box: seal(s.key, { channel: '@me', data: { name: '版本' + v, pets: [], v }, n: ++s.n, ts: Date.now(), route: '/msg' }) });
    const v0 = host.guests.get(a.me.id).meV, nm = host.guests.get(a.me.id).name, pets0 = host.guests.get(a.me.id).pets;
    await me(v0 + 5); await me(v0 + 4);
    check('名单更新：旧版本后到，不盖掉新的', host.guests.get(a.me.id).name === '版本' + (v0 + 5));
    s.meV = v0 + 5; host.guests.get(a.me.id).name = nm; host.guests.get(a.me.id).pets = pets0;
    const old = { from: a.me.id, box: seal(s.key, { channel: 'room', data: { text: '旧的' }, n: ++s.n, ts: Date.now() - 10 * 60e3 }) };
    check('时间太旧的请求不收', (await raw(port, '/msg', old)).body.error === '请求过期了');
    const fake = { from: a.me.id, box: seal(require('crypto').randomBytes(32), { channel: 'room', data: { text: '假的' }, n: 9999, ts: Date.now() }) };
    check('不知道密钥的人冒充不了房间里的电脑', (await raw(port, '/msg', fake)).body.error === '请求解不开' && !got.host.some(m => m.data.text === '假的'));
    check('不在房间里的编号、不像样的请求都不理', (await raw(port, '/msg', { from: 'stranger', box: fake.box })).body.gone === true && (await raw(port, '/msg', '[]')).body.error === '请求格式不对' && (await raw(port, '/nothing', { from: 'x' })).body.error === '不认识的请求');
    // 时间对不上的电脑：加入时就说清楚原因（不然后面每个请求都是「请求过期了」，看不出为什么）
    {
      const { pake } = require('../src/core/sync'), crypto = require('crypto'), me = 'skewed01';
      const x = pake.priv(), X = pake.pub(pake.gen('lan-room:' + host.code), x), r1 = (await raw(port, '/join/start', { from: me, X })).body;
      const key = Buffer.from(crypto.hkdfSync('sha256', pake.key(pake.parse(r1.Y), x, r1.id, me, X, r1.Y), Buffer.from('xiaoke-lan'), 'room-v1', 32));
      const r2 = (await raw(port, '/join/finish', { from: me, sid: r1.sid, box: seal(key, { id: me, name: '表慢了', ts: Date.now() - 10 * 60e3 }) })).body;
      check('两台电脑的时间差太多：加入时直接说要校准时间，没进房间', /时间差了 2 分钟以上/.test(r2.error || '') && !host.guests.has(me), r2);
    }
    // 慢慢发请求占位置：没认证的最多占 12 个，已经在房间里的电脑照常收发
    {
      const net = require('net'), socks = [];
      for (let i = 0; i < 12; i++) { const s = net.connect(port, '127.0.0.1'); s.on('error', () => {}); s.write('POST /join/start HTTP/1.1\r\nHost: x\r\nContent-Type: application/json\r\nContent-Length: 100\r\n\r\n{'); socks.push(s); }
      await until(() => host.anon === 12);
      const full = await raw(port, '/join/start', { from: 'late', X: 'a' }).catch(e => ({ status: 0, e: e.message }));
      check('没认证的请求把位置占满了：再来的直接回「正忙」，房间里的电脑不受影响', host.anon === 12 && full.status === 503 && await a.send('room', { text: '挤得进' }) === true, full);
      socks.forEach(s => s.destroy());
      check('占位置的断开以后位置还回来', await until(() => host.anon === 0) && (await raw(port, '/join/start', { from: 'late', X: 'a' })).status === 200);
    }
    check('没认证的请求只收很小的包', (await raw(port, '/join/start', { from: 'big', X: 'A'.repeat(20000) })).status === 413 && (await raw(port, '/msg', { from: a.me.id, box: { iv: 'a', tag: 'b', ct: 'A'.repeat(20000) } })).status === 413);
  }

  // ---------- 请出去、离开、关房间 ----------
  const left = []; host.on('leave', x => left.push(x)); let aClosed = ''; a.on('closed', x => { aClosed = x.why; });
  check('房主把一台请出去：它那边知道，名单更新', host.kick(a.me.id) && await until(() => a.role === null && /不在这个房间/.test(aClosed)) && await until(() => b.members().length === 2) && left[0].id === a.me.id);
  check('被请出去以后发不了消息', a.send('room', { text: 'x' }) === false);
  b.leave();
  check('自己离开：房主那边马上少一台', await until(() => host.guests.size === 0) && b.role === null && left.some(x => x.id === b.me.id && x.why === '离开了'));
  await a.join({ address: addr, code: st.code });
  check('出去以后用房间码还能再进来', host.guests.size === 1 && a.role === 'guest');

  // 同一台电脑重启后重新加入（编号一样）：房主那边先算旧的离开、再算新的进来；别的地址顶着它的编号来就不让进
  {
    const seenEv = []; const onL = e => seenEv.push('leave:' + e.why), onJ = () => seenEv.push('join'); host.on('leave', onL); host.on('join', onJ);
    const a2 = mk('阿明'); a2.channel('room', say);
    await a2.join({ address: addr, code: host.code });
    check('同一个编号重新加入：先当旧的离开了，再进来，房间里还是一台', a2.me.id === a.me.id && seenEv.join() === 'leave:重新加入,join' && host.guests.size === 1 && await a2.send('room', { text: '回来了' }) === true, seenEv);
    await until(() => a.role === null);
    host.guests.get(a.me.id).address = '10.9.9.9';
    const e = await err(a.join({ address: addr, code: host.code }));
    check('旧的还在、新的从另一个地址来：不让进（防冒充）', /已经在房间里了/.test(e) && host.guests.size === 1, e);
    host.guests.get(a.me.id).address = '127.0.0.1'; a2.leave(); await until(() => host.guests.size === 0);
    await a.join({ address: addr, code: host.code });
    host.removeListener('leave', onL); host.removeListener('join', onJ);
  }
  // 连着输错 5 次：锁上，房主换码才能再进
  const c = mk('路人');
  for (let i = 0; i < 5; i++) await err(c.join({ address: addr, code: wrong }));
  const e6 = await err(c.join({ address: addr, code: host.code }));
  check('连着输错 5 次房间锁上，这时码对了也进不来，房主看到提醒', /锁上了/.test(e6) && host.state().locked && /换房间码/.test(host.state().warn) && host.guests.size === 1);
  check('已经在房间里的不受影响', await a.send('room', { text: '还在' }) === true);
  const oldCode = host.code; host.refreshCode();
  if (host.code !== oldCode) check('房主换了码，旧码作废', /房间码不对/.test(await err(c.join({ address: addr, code: oldCode }))));
  await c.join({ address: addr, code: host.code });
  check('用新码进来', c.role === 'guest' && host.guests.size === 2 && !host.state().locked);

  // 掉线：一台电脑不再来取消息，过一阵房主把它算作掉线
  {
    const h2 = mk('房主2', { goneMs: 300 }), g2 = mk('客人2');
    const s2 = await h2.open(); await g2.join({ address: '127.0.0.1', port: s2.port, code: s2.code });
    const sess = g2.session; g2.session = null; if (sess.req) sess.req.destroy();   // 假装断网：不再发任何请求
    await sleep(400); h2.sweep();
    check('很久没动静的电脑算掉线', h2.guests.size === 0);
    h2.close();
  }

  {
    // 开房要等端口：等的时候再点一次不会顶掉前一次
    const h3 = mk('连点开房'), rs = await Promise.allSettled([h3.open(), h3.open()]);
    check('连着点两次开房：只开出一个，后一次直接说正在开', rs.filter(r => r.status === 'fulfilled').length === 1 && rs.some(r => r.status === 'rejected' && /正在开房间/.test(r.reason.message)) && h3.role === 'host');
    // 没用密钥封的「你不在房间里」可能是路上别人塞的：一次不算，连着几次都这样才当成断开
    const g3 = mk('客人3'), s3 = h3.state(); await g3.join({ address: '127.0.0.1', port: s3.port, code: s3.code });
    let why3 = ''; g3.on('closed', x => { why3 = x.why; });
    const sess3 = g3.session; h3.guests.delete(g3.me.id);   // 房主那边没了这台电脑的记录（没法再用它的密钥回话）
    await until(() => sess3.fails >= 1, 3000);
    check('没封的「你不在房间里」：第一次不当成被请出去', g3.role === 'guest' && sess3.fails >= 1);
    check('连着几次都这样才断开，原因照房主说的显示', await until(() => g3.role === null, 4000) && /不在这个房间里/.test(why3), why3);
    h3.close();
  }

  const rooms = await mk('找房间的').scan(500);
  check('搜得到同一个网段里开着的房间（只有名字、地址、端口）', rooms.some(r => r.id === host.me.id && r.port === port && r.name === '房主') && rooms.every(r => Object.keys(r).sort().join() === 'address,id,name,port'), rooms);
  let cClosed = ''; c.on('closed', x => { cClosed = x.why; });
  host.close();
  check('房主关房间：大家都知道，各自回到没联机', await until(() => a.role === null && c.role === null, 5000) && /关了房间|断开/.test(cClosed) && host.role === null && host.state().members.length === 0);
  check('关了以后那个端口不再收请求', await raw(port, '/join/start', { from: 'x', X: 'a' }).then(() => false, () => true));
  const st2 = await host.open();
  check('可以再开，房间码是新的一次联机（旧的密钥进不来）', st2.role === 'host' && host.guests.size === 0);
  host.close();

  fs.rmSync(tmp, { recursive: true, force: true });
  console.log(failed ? `\n${failed} 项失败` : '\n全部通过');
  process.exit(failed ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
