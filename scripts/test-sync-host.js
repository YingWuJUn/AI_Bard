// 同步的主机结构（决策 #79，纯 Node）：三台电脑，一台主机，配对规则、同时改日记、主机转发、换主机。
// node scripts/test-sync-host.js
const fs = require('fs'), path = require('path'), os = require('os'), http = require('http');
const { Sync } = require('../src/core/sync');
let failed = 0; const check = (name, ok) => { console.log((ok ? '通过 ' : '失败 ') + name); if (!ok) failed++; };
const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'xk-host-'));
const sleep = ms => new Promise(r => setTimeout(r, ms));
const mk = async id => {
  const dir = path.join(ROOT, id); fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'sync.json'), JSON.stringify({ id, name: id.toUpperCase(), enabled: true }));
  const s = new Sync({ dir });
  s.server = http.createServer((q, r) => s.onRequest(q, r));
  await new Promise(r => s.server.listen(0, '127.0.0.1', r)); s.port = s.server.address().port;
  return s;
};
const file = (s, rel) => path.join(s.dir, ...rel.split('/'));
const add = (s, rel, t) => { fs.mkdirSync(path.dirname(file(s, rel)), { recursive: true }); fs.appendFileSync(file(s, rel), JSON.stringify({ t, text: s.cfg.name + t }) + '\n'); };
const read = (s, rel) => { try { return fs.readFileSync(file(s, rel), 'utf8'); } catch { return ''; } };
const ts = s => read(s, DIARY).split('\n').filter(Boolean).map(l => JSON.parse(l).t).join(',');
const throws = async fn => { try { await fn(); return null; } catch (e) { return e.message; } };
const DIARY = 'memory/xiaoke/diary/2026-11-09.jsonl', NOTE = 'memory/xiaoke/core.json';

(async () => {
  // 让 c 的 id 最小：证明主机不是按 id 定的，而是按谁发配对码
  const A = await mk('m-a'), B = await mk('m-b'), C = await mk('m-0');
  const pairTo = async (host, guest) => { const { code } = host.newCode(); return guest.pair('127.0.0.1', host.port, code, 'them'); };
  await pairTo(A, B); await pairTo(A, C); await sleep(1500);
  check('发配对码的 A 是主机，B、C 跟着 A', A.role() === 'host' && B.role() === 'member' && C.role() === 'member' && A.cfg.peers.length === 2);
  check('C 的 id 比 A 小也照样跟着 A 发起同步', C.initiates(C.peer(A.cfg.id)) && !A.initiates(A.peer(C.cfg.id)));
  check('B 不是主机，不能发配对码', /主机/.test(await throws(() => B.newCode()) || ''));
  check('B 已经跟着 A，不能再配别的', /取消配对/.test(await throws(() => B.pair('127.0.0.1', C.port, '123456')) || ''));
  const D = await mk('m-d');
  check('A 是主机，不能去加入别人', /主机/.test(await throws(async () => { const { code } = D.newCode(); await A.pair('127.0.0.1', D.port, code); }) || ''));
  const r = await D.raw('127.0.0.1', B.port, '/pair', { from: D.cfg.id, salt: 'AAAA', box: { iv: 'a', ct: 'b', tag: 'c' } });
  check('B 收到配对请求直接拒绝', /不是主机/.test(r.error || ''));

  // 三台同时写同一天的日记，B、C 先后和主机同步，再同步一轮，大家一样
  add(A, DIARY, 1); add(B, DIARY, 2); add(C, DIARY, 3);
  await B.syncWith(B.peer(A.cfg.id)); await C.syncWith(C.peer(A.cfg.id)); await B.syncWith(B.peer(A.cfg.id));
  check('三台同时写的日记都合在一起', ts(A) === '1,2,3' && ts(B) === '1,2,3' && ts(C) === '1,2,3');
  // 普通文件：后改的赢
  fs.mkdirSync(path.dirname(file(B, NOTE)), { recursive: true }); fs.writeFileSync(file(B, NOTE), '{"v":"B"}');
  await B.syncWith(B.peer(A.cfg.id)); await sleep(1200);
  check('B 改的文件经过主机自动转给 C（主机敲 C 来同步）', read(C, NOTE) === '{"v":"B"}');
  await sleep(50); fs.writeFileSync(file(C, NOTE), '{"v":"C"}');
  await C.syncWith(C.peer(A.cfg.id)); await sleep(1200);
  check('C 后改的覆盖到主机和 B', read(A, NOTE) === '{"v":"C"}' && read(B, NOTE) === '{"v":"C"}');

  // 换主机：A → B
  add(A, DIARY, 4);
  const h = await A.handover(B.cfg.id);
  check('换主机成功', h.ok && !h.failed.length);
  check('B 成了主机，连着 A 和 C', B.role() === 'host' && B.cfg.peers.map(p => p.id).sort().join() === [A.cfg.id, C.cfg.id].sort().join());
  check('A、C 都跟着 B', A.role() === 'member' && A.hostPeer().id === B.cfg.id && C.role() === 'member' && C.hostPeer().id === B.cfg.id);
  check('换之前先同步了一遍（B 有 A 刚写的）', ts(B) === '1,2,3,4');
  add(C, DIARY, 5);
  await C.syncWith(C.peer(B.cfg.id)); await A.syncWith(A.peer(B.cfg.id));
  check('换主机后 C 能和新主机同步（沿用原来的密钥），A 也拿到了', ts(B) === '1,2,3,4,5' && ts(A) === '1,2,3,4,5');
  check('旧主机 A 不能再发配对码', /主机/.test(await throws(() => A.newCode()) || ''));

  // 有一台连不上就不换
  C.server.close(); await sleep(100);
  const e = await throws(() => B.handover(A.cfg.id));
  check('有电脑不在线时不换主机，什么都不改', /连不上/.test(e || '') && B.role() === 'host' && A.role() === 'member');

  // 取消全部配对后回到没配对
  B.unpair(A.cfg.id); B.unpair(C.cfg.id);
  check('主机取消全部配对后不再是主机', B.role() === null);

  for (const s of [A, B, D]) try { s.server.close(); } catch {}
  fs.rmSync(ROOT, { recursive: true, force: true });
  console.log(failed ? `${failed} 项失败` : '全部通过');
  process.exit(failed ? 1 : 0);
})();
