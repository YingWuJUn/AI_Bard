// 同步的回归测试（纯 Node，不开 Electron）：两个 Sync 实例在本机互相同步。
// 覆盖 issue #1（同步途中新写的日记）、#5（收到 null 不崩）、#6（文件超过 20 MiB 不删对端副本，含新旧版本混用）、
// #9（对端在清单之后写的日记）、#10（对端写入失败）。
// node scripts/test-sync.js
const fs = require('fs'), path = require('path'), os = require('os'), http = require('http'), crypto = require('crypto');
const { Sync } = require('../src/core/sync');
const { Sync: OldSync } = require('./fixtures/sync-0.12.0');
let failed = 0; const check = (name, ok) => { console.log((ok ? '通过 ' : '失败 ') + name); if (!ok) failed++; };
const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'xk-sync-'));

async function pairOf(tag, { oldA, oldB } = {}) {
  const mk = async (id, Cls) => {
    const dir = path.join(ROOT, tag, id); fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'sync.json'), JSON.stringify({ id, name: id, enabled: true }));
    const s = new Cls({ dir });
    s.server = http.createServer((q, r) => s.onRequest(q, r));
    await new Promise(r => s.server.listen(0, '127.0.0.1', r)); s.port = s.server.address().port;
    return s;
  };
  const A = await mk('a0000000', oldA ? OldSync : Sync), B = await mk('b0000000', oldB ? OldSync : Sync), secret = crypto.randomBytes(32).toString('base64');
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
  // #9：B 读完清单后、处理 /put 之前，B 自己又记了一条
  {
    const { A, B, pa, close } = await pairOf('i9'), rel = 'memory/diary.jsonl';
    write(A, rel, line(1)); write(B, rel, line(1));
    await A.syncWith(pa);
    fs.appendFileSync(file(A, rel), line(2));
    const call = A.call.bind(A);
    A.call = async (peer, route, body) => { if (route === '/put') fs.appendFileSync(file(B, rel), line(3)); return call(peer, route, body); };
    await A.syncWith(pa);
    A.call = call;
    await A.syncWith(pa);
    check('#9 对端在清单之后写的日记没丢：两边都有 1、2、3', ts(read(A, rel)).join() === '1,2,3' && ts(read(B, rel)).join() === '1,2,3');
    close();
  }
  // #10：B 暂时写不进去（memory 被一个普通文件占着）→ A 不能把它当成功，挪开障碍后重试要传过去
  {
    const { A, B, pa, close } = await pairOf('i10'), rel = 'memory/only.txt';
    write(A, rel, '唯一的副本');
    fs.rmSync(path.join(B.dir, 'memory'), { recursive: true, force: true }); fs.writeFileSync(path.join(B.dir, 'memory'), '挡路');
    await A.syncWith(pa);
    check('#10 对端没写成：报出来了', !!pa.lastError && read(A, rel) === '唯一的副本');
    fs.rmSync(path.join(B.dir, 'memory'));
    await A.syncWith(pa);
    check('#10 障碍挪开后重试：两边都有这个文件', read(A, rel) === '唯一的副本' && read(B, rel) === '唯一的副本' && !pa.lastError);
    close();
  }
  // #6 新旧混用：新版 A 发起，旧版 B 的文件长到超限 → A 原来的副本不能被删
  {
    const { A, B, pa, close } = await pairOf('i6-newA', { oldB: true }), rel = 'memory/big.bin';
    write(B, rel, 'small'); await A.syncWith(pa);
    fs.writeFileSync(file(B, rel), Buffer.alloc(20 * 1024 * 1024 + 1, 1));
    await A.syncWith(pa);
    check('#6 新版发起、旧版那边文件超限：新版这边的副本还在', read(A, rel) === 'small' && pa.old === true);
    write(B, 'memory/other.md', '旧版新写的'); await A.syncWith(pa);
    check('#6 和旧版之间其他文件照常同步', read(A, 'memory/other.md') === '旧版新写的');
    close();
  }
  // #6 新旧混用：旧版 A 发起，新版 B 有超限文件 → A 不会下载这个大文件，也不删 B 的
  {
    const { A, B, pa, close } = await pairOf('i6-oldA', { oldA: true }), rel = 'memory/big.bin';
    write(B, rel, 'small'); await A.syncWith(pa);
    fs.writeFileSync(file(B, rel), Buffer.alloc(20 * 1024 * 1024 + 1, 1));
    await A.syncWith(pa); await A.syncWith(pa);
    check('#6 旧版发起、新版那边文件超限：旧版没下载大文件，新版的大文件还在', read(A, rel) === 'small' && fs.statSync(file(B, rel)).size === 20 * 1024 * 1024 + 1);
    close();
  }
  fs.rmSync(ROOT, { recursive: true, force: true });
  console.log(failed ? `有 ${failed} 项失败` : '全部通过'); process.exit(failed ? 1 : 0);
})().catch(e => { console.error('出错', e); process.exit(1); });
