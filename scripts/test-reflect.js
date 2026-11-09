// 「审视自身」的回归测试（纯 Node）：用真的 Memory 和 Reflector，模型用替身。
// 覆盖 issue #2（审视途中换角色）、#7（压缩失败时降级的重点记忆不能丢）。
// node scripts/test-reflect.js
const fs = require('fs'), path = require('path'), os = require('os');
const { Memory } = require('../src/core/memory');
const { Reflector } = require('../src/core/reflect');
let failed = 0; const check = (name, ok) => { console.log((ok ? '通过 ' : '失败 ') + name); if (!ok) failed++; };
const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'xk-reflect-'));
const sleep = ms => new Promise(r => setTimeout(r, ms));
const settings = { get: () => ({ autoReview: false, reviewAt: 100000, coreCap: 3000, compressedSize: 1000 }) };
const brain = { persona: () => '我是测试角色', char: { memoryRulesText: '记重要的事' } };

// 模型替身：hooks 里可以让某一步变慢或抛错
function fakeModels(hooks = {}) {
  return {
    isSet: () => true,
    async llm(role, { schema, messages }) {
      const text = messages[0].content;
      if (schema && schema.required.includes('important')) { if (hooks.extract) await hooks.extract(); return { important: [{ section: '关于你', text: '新事：' + text.slice(-6) }], minor: '次要：' + text.slice(-6), traits: [] }; }
      if (schema) { const id = (text.match(/^(\w+)｜/m) || [])[1]; return { ops: [{ op: 'add', id: '', section: '关于你', text: '新增条目', reason: 'r' }, ...(id ? [{ op: 'demote', id, section: '关于你', text: '', reason: '不重要了' }] : [])], personality: [] }; }
      if (hooks.compress) return hooks.compress(text);
      return '压缩：' + text.replace(/\s+/g, ' ').slice(0, 200);
    },
    async judge(state, qs) { return Object.fromEntries(Object.keys(qs).map(k => [k, 0.95])); },
  };
}

(async () => {
  // #7：降级 + 压缩失败 → 重点记忆、压缩记忆都不能丢，日记还在；重试成功后降级条目进了压缩记忆、不重复
  {
    const m = new Memory(path.join(ROOT, 'i7')).load('A');
    m.addCore('关于你', '旧的重点：喜欢猫');
    m.add('user', '今天说了一件事');
    let fail = true;
    const r = new Reflector({ settings, brain, memory: m, models: fakeModels({ compress: t => { if (fail) throw new Error('压缩模型挂了'); return '压缩：' + t; } }) });
    let err = null; try { await r.run(); } catch (e) { err = e; }
    const m2 = new Memory(path.join(ROOT, 'i7')).load('A');
    check('#7 压缩失败：降级的那条还在重点记忆里', !!err && m2.data.core.some(c => c.text === '旧的重点：喜欢猫') && m2.data.core.length === 1);
    check('#7 压缩失败：日记没被归档，下次还能审', m2.diaryDays().length === 1);
    fail = false;
    await r.run();
    const m3 = new Memory(path.join(ROOT, 'i7')).load('A');
    check('#7 重试成功：降级的条目进了压缩记忆，重点记忆里没了', m3.data.compressed.includes('旧的重点：喜欢猫') && !m3.data.core.some(c => c.text === '旧的重点：喜欢猫'));
    check('#7 重试成功：新增条目只加了一次', m3.data.core.filter(c => c.text === '新增条目').length === 1 && m3.diaryDays().length === 0);
  }
  // #2：A 审视到一半换成 B → B 的记忆不被写入，B 的日记不被归档；A 的日记留着下次审
  {
    const root = path.join(ROOT, 'i2');
    const b0 = new Memory(root).load('B'); b0.add('user', 'B 的日记'); b0.addCore('关于你', 'B 的重点');
    const m = new Memory(root).load('A'); m.add('user', 'A 的日记');
    let release; const gate = new Promise(r => { release = r; });
    const r = new Reflector({ settings, brain, memory: m, models: fakeModels({ extract: () => gate }) });
    const p = r.run().then(() => null, e => e);
    await sleep(50);
    m.load('B');                      // 主程序换角色时就是这样做的
    release();
    const err = await p;
    const A = new Memory(root).load('A'), B = new Memory(root).load('B');
    check('#2 换角色后这次审视取消了', !!(err && err.cancelled) && !r.running);
    check('#2 B 的记忆没被写进 A 的内容', !B.data.compressed && B.data.core.length === 1 && B.data.core[0].text === 'B 的重点' && B.data.reviews.length === 0);
    check('#2 B 的日记没被归档，A 的日记也还在', B.diaryDays().length === 1 && A.diaryDays().length === 1);
  }
  fs.rmSync(ROOT, { recursive: true, force: true });
  console.log(failed ? `有 ${failed} 项失败` : '全部通过'); process.exit(failed ? 1 : 0);
})().catch(e => { console.error('出错', e); process.exit(1); });
