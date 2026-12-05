// 「审视自身」的回归测试（纯 Node）：用真的 Memory 和 Reflector，模型用替身。
// 覆盖 issue #2（审视途中换角色，模型成功或出错）、#7（写模糊记忆失败时什么都不能丢）、
// #11（聊天等回复时换角色）、#12（审视途中清空记忆），以及「审视不动重点记忆」（用户 2026-12-05）。
// node scripts/test-reflect.js
const fs = require('fs'), path = require('path'), os = require('os');
const { Memory } = require('../src/core/memory');
const { Reflector } = require('../src/core/reflect');
// Brain 会引用 Electron 的图片处理，这里用不到，换成空的
const Module = require('module'), load0 = Module._load;
Module._load = function (r, ...a) { if (/imagetools$/.test(r) || r === 'electron') return {}; return load0.call(this, r, ...a); };
const { Brain } = require('../src/core/brain');
const { Characters } = require('../src/core/character');
const { Settings } = require('../src/core/settings');
let failed = 0; const check = (name, ok) => { console.log((ok ? '通过 ' : '失败 ') + name); if (!ok) failed++; };
const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'xk-reflect-'));
const sleep = ms => new Promise(r => setTimeout(r, ms));
const settings = { get: () => ({ autoReview: false, reviewAt: 100000, compressedSize: 1000 }) };
const brain = { persona: () => '我是测试角色', char: { memoryRulesText: '记重要的事' } };

// 模型替身：hooks 里可以让某一步变慢或抛错
function fakeModels(hooks = {}) {
  return {
    isSet: () => true,
    async llm(role, { schema, messages }) {
      const text = messages[0].content;
      if (schema && schema.required.includes('important')) { if (hooks.extract) await hooks.extract(); return { important: [{ section: '关于你', text: '新事：' + text.slice(-6) }], minor: '次要：' + text.slice(-6), traits: [] }; }
      if (schema) { if (hooks.pers) hooks.pers(); return { personality: [] }; }
      if (hooks.compress) return hooks.compress(text);
      return '压缩：' + text.replace(/\s+/g, ' ').slice(0, 200);
    },
    async judge(state, qs) { return Object.fromEntries(Object.keys(qs).map(k => [k, 0.95])); },
  };
}

(async () => {
  // #7：写模糊记忆失败 → 重点记忆、模糊记忆都不变，日记还在；重试成功后这次值得记住的事进了模糊记忆
  {
    const m = new Memory(path.join(ROOT, 'i7')).load('A');
    m.addCore('关于你', '她以前记的：喜欢猫'); m.addCore('关于你', '你写的：生日在三月', { by: 'user' });
    m.add('user', '今天说了一件事');
    let fail = true, persAsked = 0;
    const r = new Reflector({ settings, brain, memory: m, models: fakeModels({ pers: () => persAsked++, compress: t => { if (fail) throw new Error('压缩模型挂了'); return '压缩：' + t; } }) });
    let err = null; try { await r.run(); } catch (e) { err = e; }
    const m2 = new Memory(path.join(ROOT, 'i7')).load('A');
    check('#7 压缩失败：重点记忆、模糊记忆都没动', !!err && m2.data.core.length === 2 && !m2.data.compressed);
    check('#7 压缩失败：日记没被归档，下次还能审', m2.diaryDays().length === 1);
    fail = false;
    const brief = await r.run();
    const m3 = new Memory(path.join(ROOT, 'i7')).load('A');
    check('#7 重试成功：这次值得记住的事进了模糊记忆，日记归档了', /新事：/.test(m3.data.compressed) && brief.kept === 1 && m3.diaryDays().length === 0, m3.data.compressed);
    check('审视不动重点记忆：她以前记的、你写的都原样，也没有新的修改记录', JSON.stringify(m3.data.core.map(c => [c.text, c.by])) === JSON.stringify([['她以前记的：喜欢猫', 'her'], ['你写的：生日在三月', 'user']]) && m3.data.changes.length === m2.data.changes.length, m3.data.core);
    check('没有性格观察时不多问模型那一次', persAsked === 0);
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
  // #2 第二种情况：换角色后 A 的模型调用出错 → B 也不能多出 A 的失败简报
  {
    const root = path.join(ROOT, 'i2b');
    const b0 = new Memory(root).load('B'); b0.add('user', 'B 的日记');
    const m = new Memory(root).load('A'); m.add('user', 'A 的日记');
    let fail; const gate = new Promise((_, rej) => { fail = rej; });
    const r = new Reflector({ settings, brain, memory: m, models: fakeModels({ extract: () => gate }) });
    const p = r.run().then(() => null, e => e);
    await sleep(50); m.load('B'); fail(new Error('A-provider-error'));
    const err = await p, B = new Memory(root).load('B');
    check('#2 换角色后 A 的模型出错：B 没有多出失败简报', !!err && B.data.reviews.length === 0 && !r.running);
  }
  // #12：等压缩时清空记忆，再写一条新日记 → 旧内容不回来，新日记还在待审视
  {
    const root = path.join(ROOT, 'i12');
    const m = new Memory(root).load('A'); m.addCore('关于你', '清空前的秘密'); m.add('user', '清空前的日记');
    let release; const gate = new Promise(r => { release = r; });
    const r = new Reflector({ settings, brain, memory: m, models: fakeModels({ compress: async t => { await gate; return '压缩：' + t; } }) });
    const p = r.run().then(() => null, e => e);
    await sleep(50); m.clear(); m.add('user', '清空后的新日记'); release();
    const err = await p, A = new Memory(root).load('A');
    check('#12 审视途中清空：旧内容没回来', !!(err && err.cancelled) && !A.data.compressed && A.data.core.length === 0);
    check('#12 审视途中清空：新日记还在待审视', A.diaryDays().length === 1 && A.readDiary(A.diaryDays()[0]).some(x => x.content === '清空后的新日记'));
  }
  // 性格观察：有观察才问一次；把握够的写成申请。模型就算顺带回了要改重点记忆的操作，也没有入口
  {
    const m = new Memory(path.join(ROOT, 'pers')).load('A'); m.add('user', '最近她话变多了');
    let asked = 0;
    const models = fakeModels(); const llm0 = models.llm;
    models.llm = async (role, o) => {
      if (o.schema && o.schema.required.includes('important')) return { important: [], minor: '', traits: [{ observation: '话变多了', quotes: ['我今天有好多想说的'] }] };
      if (o.schema) { asked++; return { personality: [{ from: '', to: '话多了一点', reason: 'r', evidence: ['e'] }], ops: [{ op: 'add', id: '', section: '关于你', text: '模型硬塞的重点', reason: 'r' }] }; }
      return llm0(role, o);
    };
    const brief = await new Reflector({ settings, brain, memory: m, models }).run();
    const A = new Memory(path.join(ROOT, 'pers')).load('A');
    check('有性格观察：问一次，把握够的写成申请', asked === 1 && brief.requests === 1 && A.data.patches.some(x => x.to === '话多了一点' && x.status === 'pending'), A.data.patches);
    check('模型回了要改重点记忆的操作也不理', A.data.core.length === 0 && brief.kept === 0);
  }
  // #11：A 说「忘掉所有记忆」，等回复时切到 B，模型回 forget:'ALL' → B 的数据一点不动
  for (const kind of ['plain', 'remember', 'forgetAll']) {
    const root = path.join(ROOT, 'i11-' + kind), UD = path.join(root, 'ud'); fs.mkdirSync(UD, { recursive: true });
    const st = new Settings(UD).load(); st.apply({ moderation: { politics: false, r18: false } }, { record: false });
    const chars = new Characters(path.join(__dirname, '..', 'characters'), path.join(UD, 'characters'), path.join(UD, 'learned')); chars.load('xiaoke');
    const b0 = new Memory(path.join(UD, 'memory')).load('B'); b0.add('user', 'B 的日记'); b0.addCore('关于你', 'B 的重点');
    const mem = new Memory(path.join(UD, 'memory')).load('A');
    let release; const gate = new Promise(r => { release = r; });
    const models = { isSet: () => true, async llm() { await gate; return { say: ['好的'], mood: '', new_mood_desc: '', settings: [], remember: kind === 'remember' ? [{ section: '关于你', text: 'A 让记的' }] : [], forget: kind === 'forgetAll' ? 'ALL' : '' }; }, async judge() { return {}; } };
    const b = new Brain({ settings: st, models, characters: chars, memory: mem, dataDir: UD });
    const p = b.chat(kind === 'forgetAll' ? '忘掉所有记忆' : '记住这个');
    await sleep(30); mem.load('B'); release();
    const out = await p, B = new Memory(path.join(UD, 'memory')).load('B');
    check(`#11 等回复时换角色（${kind}）：B 的记忆没被 A 的回复改动`, out.say[0] === '好的' && B.data.core.length === 1 && B.data.core[0].text === 'B 的重点' && B.data.recent.length === 1 && B.diaryDays().length === 1);
  }
  // 0.1.5（Carbon 审查）：自动画图关着时不让模型起新表情名；同名的图还在待审核时不再画一张
  {
    const UD = path.join(ROOT, 'gen15'); fs.mkdirSync(UD, { recursive: true });
    const st = new Settings(UD).load(); st.apply({ moderation: { politics: false, r18: false } }, { record: false });
    const chars = new Characters(path.join(__dirname, '..', 'characters'), path.join(UD, 'characters'), path.join(UD, 'learned')); chars.load('xiaoke');
    const mem = new Memory(path.join(UD, 'memory')).load('A');
    let sys = '', drew = 0;
    const models = { isSet: () => true, canJudge: () => true, async llm(role, o) { sys = o.system || ''; return { say: ['嗯'], mood: '', new_mood_desc: '', settings: [], remember: [], forget: '' }; }, async judge() { return {}; }, async image() { drew++; } };
    const b = new Brain({ settings: st, models, characters: chars, memory: mem, dataDir: UD });
    await b.chat('你好');
    check('自动画图关着：提示词让她只从现有表情里选', /不要起新的表情名/.test(sys) && !/系统会为你画出来/.test(sys));
    st.apply({ 'autoGen.images': true }); await b.chat('你好');
    check('自动画图开着：可以起新表情名', /系统会为你画出来/.test(sys));
    const dir = path.join(chars.current.learnedDir, 'sprites'); fs.mkdirSync(dir, { recursive: true });
    const f = path.join(dir, 'x.png'); fs.writeFileSync(f, 'png'); chars.addMood('啃西瓜', f, { pending: true });
    const r = await b.generateMood('啃西瓜', 'eating watermelon');
    check('同名的图还在待审核：不再画、不占次数', r.ok === false && drew === 0 && b.imagesToday().n === 0);
  }
  fs.rmSync(ROOT, { recursive: true, force: true });
  console.log(failed ? `有 ${failed} 项失败` : '全部通过'); process.exit(failed ? 1 : 0);
})().catch(e => { console.error('出错', e); process.exit(1); });
