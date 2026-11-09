// 同步的回归测试（纯 Node，不开 Electron）：两个 Sync 实例在本机互相同步。
// 覆盖 issue #1（同步途中新写的日记）、#5（收到 null 不崩）、#6（文件超过 20 MiB 不删对端副本）。
// node scripts/test-sync.js
const fs = require('fs'), path = require('path'), os = require('os'), http = require('http'), crypto = require('crypto');
const { Sync } = require('../src/core/sync');
let failed = 0; const check = (name, ok) => { console.log((ok ? '通过 ' : '失败 ') + name); if (!ok) failed++; };
const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'xk-sync-'));

async function pairOf(tag) {
  const mk = async id => {
    const dir = path.join(ROOT, tag, id); fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'sync.json'), JSON.stringify({ id, name: id, enabled: true }));
    const s = new Sync({ dir });
    s.server = http.createServer((q, r) => s.onRequest(q, r));
    await new Promise(r => s.server.listen(0, '127.0.0.1', r)); s.port = s.server.address().port;
    return s;
  };
  const A = await mk('a0000000'), B = await mk('b0000000'), secret = crypto.randomBytes(32).toString('base64');
  A.addPeer({ id: B.cfg.id, name: 'B', host: '127.0.0.1', port: B.port, secret });
  B.addPeer({ id: A.cfg.id, name: 'A', host: '127.0.0.1', port: A.port, secret });
  return { A, B, pa: A.peer(B.cfg.id), close: () => { A.server.close(); B.server.close(); } };
}
const file = (s, rel) => path.join(s.dir, ...rel.split('/'));
const write = (s, rel, txt) => { fs.mkdirSync(path.dirname(file(s, rel)), { recursive: true }); fs.writeFileSync(file(s, rel), txt); };
const read = (s, rel) => { try { return fs.readFileSync(file(s, rel), 'utf8'); } catch { return null; } };
const line = t => JSON.stringify({ t, text: '第' + t + '条' }) + '\n';
const ts = txt => (txt || '').split('\n').filter(Boolean).map(l => JSON.parse(l).t);

(async () => {
  // #1：A 拉取时（/get 还没返回）本地又追加了一条
  {
    const { A, B, pa, close } = await pairOf('i1'), rel = 'memory/diary.jsonl';
    write(A, rel, line(1)); write(B, rel, line(1));
    await A.syncWith(pa);
    fs.appendFileSync(file(B, rel), line(2));
    const call = A.call.bind(A);
    A.call = async (peer, route, body) => { const r = await call(peer, route, body); if (route === '/get') fs.appendFileSync(file(A, rel), line(3)); return r; };
    await A.syncWith(pa);
    A.call = call;
    await A.syncWith(pa);
    check('#1 同步途中新写的日记没丢：两边都有 1、2、3', ts(read(A, rel)).join() === '1,2,3' && ts(read(B, rel)).join() === '1,2,3');
    close();
  }
  // #5：收到 JSON null、数组、缺字段，服务都不崩，之后还能正常同步
  {
    const { A, B, pa, close } = await pairOf('i5');
    for (const body of ['null', '[]', '{"from":"x"}', '{"from":"a0000000","box":null}', '"x"']) {
      const r = await new Promise(res => { const q = http.request({ host: '127.0.0.1', port: B.port, path: '/manifest', method: 'POST' }, s => { let d = ''; s.on('data', c => d += c); s.on('end', () => res(d)); }); q.on('error', e => res('ERR ' + e.message)); q.end(body); });
      if (!/请求格式不对|还没配对|解不开/.test(r)) { check(`#5 发 ${body} 得到错误回复`, false); }
    }
    const pr = await new Promise(res => { const q = http.request({ host: '127.0.0.1', port: B.port, path: '/pair', method: 'POST' }, s => { let d = ''; s.on('data', c => d += c); s.on('end', () => res(d)); }); q.on('error', e => res('ERR ' + e.message)); q.end('null'); });
    check('#5 发 null 到 /manifest、/pair 都只回错误，服务还活着', /请求格式不对/.test(pr));
    write(A, 'memory/x.md', 'hi');
    await A.syncWith(pa);
    check('#5 之后照常同步', read(B, 'memory/x.md') === 'hi');
    close();
  }
  // #6：同步过的小文件长到 20 MiB + 1 字节，对端的副本不能被删；真的删除仍然会传过去
  {
    const { A, B, pa, close } = await pairOf('i6'), rel = 'memory/big.bin';
    write(A, rel, 'small'); write(A, 'memory/gone.md', 'bye');
    await A.syncWith(pa);
    fs.writeFileSync(file(A, rel), Buffer.alloc(20 * 1024 * 1024 + 1, 1));
    const r = await A.syncWith(pa);
    check('#6 超过上限的文件：对端原来的副本还在', read(B, rel) === 'small' && fs.statSync(file(A, rel)).size === 20 * 1024 * 1024 + 1);
    check('#6 状态里列出了没同步的大文件', r.tooBig === 1 && A.status().peers[0].tooBig.includes(rel));
    fs.rmSync(file(A, 'memory/gone.md'));
    await A.syncWith(pa);
    check('#6 真正删掉的文件照样同步删除', read(B, 'memory/gone.md') === null);
    fs.writeFileSync(file(A, rel), 'small again');
    await A.syncWith(pa);
    check('#6 文件变小后恢复同步', read(B, rel) === 'small again');
    close();
  }
  fs.rmSync(ROOT, { recursive: true, force: true });
  console.log(failed ? `有 ${failed} 项失败` : '全部通过'); process.exit(failed ? 1 : 0);
})().catch(e => { console.error('出错', e); process.exit(1); });
