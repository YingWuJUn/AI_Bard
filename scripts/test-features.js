// 0.1.6 新功能的单元测试：同步时记忆合并、key 加密保存、子进程卡住检测和退出清理、全屏判断
const assert = require('assert');
const fs = require('fs'), os = require('os'), path = require('path');
let failed = 0; const check = (name, fn) => Promise.resolve().then(fn).then(() => console.log('通过 ' + name)).catch(e => { failed++; console.log('失败 ' + name + '：' + e.message); });

(async () => {
  // ---- 同步：两台都改了记忆 ----
  const { mergeMemState } = require('../src/core/sync');
  const since = 1000;
  const newer = { core: [{ id: 'a', text: '旧的 A', t: 500 }, { id: 'b', text: 'B 改过（新的那台）', t: 1500 }, { id: 'n1', text: '新那台新记的', t: 1600 }], compressed: '新', changes: [], patches: [], forgotten: ['x'] };
  const older = { core: [{ id: 'a', text: '旧的 A', t: 500 }, { id: 'b', text: 'B 旧版', t: 400 }, { id: 'n2', text: '旧那台新记的', t: 1200 }, { id: 'old', text: '新那台删掉了的', t: 300 }, { id: 'x', text: '忘掉了的', t: 1300 }], compressed: '旧', changes: [{ id: 'c1', t: 1100 }], patches: [] };
  await check('记忆合并：两边新记的都留下，删掉的和忘掉的不回来', () => {
    const m = mergeMemState(JSON.stringify(newer), JSON.stringify(older), since), o = JSON.parse(m.text), ids = o.core.map(c => c.id).sort();
    assert.deepStrictEqual(ids, ['a', 'b', 'n1', 'n2']);
    assert.strictEqual(o.core.find(c => c.id === 'b').text, 'B 改过（新的那台）');
    assert.strictEqual(o.compressed, '新');
    assert.ok(o.changes.some(c => c.id === 'c1'));
    assert.ok(m.added >= 2);
  });
  await check('记忆合并：较旧那台后来又改过的条目用它的', () => {
    const a = { core: [{ id: 'b', text: '新那台很早改的', t: 800 }] }, b = { core: [{ id: 'b', text: '旧那台刚改的', t: 1900 }] };
    assert.strictEqual(JSON.parse(mergeMemState(JSON.stringify(a), JSON.stringify(b), since).text).core[0].text, '旧那台刚改的');
  });
  await check('记忆合并：内容坏了返回 null（交给谁后改听谁的）', () => assert.strictEqual(mergeMemState('{坏', '{}', 0), null));

  // ---- key 加密保存 ----
  const { KeyStore } = require('../src/core/keystore');
  const env = require('../src/core/env');
  const fake = { isEncryptionAvailable: () => true, getSelectedStorageBackend: () => 'gnome_libsecret', encryptString: s => Buffer.from('ENC:' + Buffer.from(s).toString('hex')), decryptString: b => Buffer.from(String(b).slice(4), 'hex').toString() };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xk-keys-'));
  await check('key：存进去是加密的，读出来是原文；getEnv 先用这里的', () => {
    const ks = new KeyStore(dir, fake); ks.set('XK_TEST_KEY', ' sk-abc123 ');
    const raw = fs.readFileSync(path.join(dir, 'keys.json'), 'utf8');
    assert.ok(!raw.includes('sk-abc123'));
    const ks2 = new KeyStore(dir, fake); assert.strictEqual(ks2.get('XK_TEST_KEY'), 'sk-abc123');
    env.setKeyStore(ks2); process.env.XK_TEST_KEY = 'from-env';
    assert.strictEqual(env.getEnv('XK_TEST_KEY'), 'sk-abc123');
    ks2.remove('XK_TEST_KEY'); assert.strictEqual(env.getEnv('XK_TEST_KEY'), 'from-env');
    env.setKeyStore(null);
  });
  await check('key：没法加密时不收、变量名不对不收', () => {
    const ks = new KeyStore(dir, { ...fake, isEncryptionAvailable: () => false });
    assert.throws(() => ks.set('A_KEY', 'x'), /没法加密/);
    const ks2 = new KeyStore(dir, fake);
    assert.throws(() => ks2.set('bad name', 'x'), /变量名/);
    assert.throws(() => ks2.set('A_KEY', 'a\nb'), /不像/);
    if (process.platform === 'linux') assert.strictEqual(new KeyStore(dir, { ...fake, getSelectedStorageBackend: () => 'basic_text' }).available(), false);
  });

  // ---- 子进程 ----
  const proc = require('../src/core/proc');
  await check('子进程很久没输出：按卡住停掉', async () => {
    const t0 = Date.now();
    await assert.rejects(proc.run(process.execPath, ['-e', 'setTimeout(()=>{}, 20000)'], { stallMs: 800, timeout: 15000 }), /没有任何输出/);
    assert.ok(Date.now() - t0 < 5000);
  });
  await check('子进程一直有输出就不算卡住', async () => {
    const r = await proc.run(process.execPath, ['-e', 'let n=0;const t=setInterval(()=>{process.stdout.write(".");if(++n>5){clearInterval(t)}},300)'], { stallMs: 1000, timeout: 15000 });
    assert.ok(r.out.length >= 5);
  });
  await check('退出时一起结束还在跑的子进程', async () => {
    const p = proc.run(process.execPath, ['-e', 'setTimeout(()=>{}, 30000)'], { timeout: 60000 }).catch(e => e);
    await new Promise(r => setTimeout(r, 300));
    assert.strictEqual(proc.running(), 1);
    proc.killAll();
    await p; await new Promise(r => setTimeout(r, 200));
    assert.strictEqual(proc.running(), 0);
  });

  console.log(failed ? `${failed} 项失败` : '全部通过');
  process.exit(failed ? 1 : 0);
})();
