// 她自己写的小工具（用户 2026-11-14："允许AI自己写工具来记录和提升决策"）
//
// 工具是她在复盘时写的一小段 JavaScript（函数体）：每次画面变了就跑一下，拿到 state（这个画面的原始数据）和 memory（这个工具自己的小本子），
// 返回 { text, memory }：text 会在她下次想的时候放进提示里（「你的工具」），memory 存起来下次再给它。比如数每个敌人出了几次重击、记这局拿过哪些牌、算这回合最多能挡多少伤害。
//
// 安全（2026-11-15 安全测试后加固：锁住 Error.prepareStackTrace、Promise 回调算进超时、runner 用严格模式；scripts/test-sandbox.js 里有往外爬的尝试）：
//   - 跑在单独的 worker 线程里的 vm 新环境中：没有 require、process、网络、文件，数据进出都是 JSON 字符串（拿不到程序本身的对象）；每次最多 200 毫秒，内存上限 32MB。
//   - 写进来先做静态检查（不许出现 require / import / process / eval / Function / constructor 之类），再拿最近的画面试跑一次，出错就不收。
//   - 默认要你在窗口里点「启用」才会跑（cfg.toolApproval = 'ask'）；连着出错 3 次自动停用。
const fs = require('fs');
const { Worker } = require('worker_threads');
const { writeAtomic } = require('../../../src/core/safe');

const MAX_TOOLS = 8, MAX_CODE = 4000, MAX_MEM = 4096, MAX_TEXT = 300, TIMEOUT = 200;
const BANNED = /\b(require|import|process|globalThis|global|Function|eval|constructor|__proto__|prototype|prepareStackTrace|captureStackTrace|stackTraceLimit|getThis|getFunction|Reflect|Proxy|WebAssembly|Atomics|SharedArrayBuffer|setTimeout|setInterval|setImmediate|queueMicrotask|fetch|XMLHttpRequest|Buffer|module|exports|async|await|while\s*\(\s*true\s*\))\b/;

// worker 里跑的代码：每个工具在新的 vm 环境里执行，输入输出都是字符串
const RUNNER = `'use strict';
const { parentPort } = require('worker_threads');
const vm = require('vm');
parentPort.on('message', ({ id, code, state, memory }) => {
  let out;
  try {
    // microtaskMode：Promise 的回调也算在 timeout 里（不然 then 里的死循环要等外面 2 秒的看门狗）
    const ctx = vm.createContext(Object.create(null), { codeGeneration: { strings: false, wasm: false }, microtaskMode: 'afterEvaluate' });
    // 先锁住错误堆栈的钩子：Error.prepareStackTrace 能拿到调用栈上每一层的对象，是 vm 里往外爬的老路子
    vm.runInContext('Object.defineProperty(Error, "prepareStackTrace", { value: undefined, writable: false, configurable: false }); Object.defineProperty(Error, "captureStackTrace", { value: undefined, writable: false, configurable: false }); Object.defineProperty(Error, "stackTraceLimit", { value: 0, writable: false, configurable: false });', ctx);
    const src = '(function(){ "use strict"; const state = JSON.parse(S), memory = JSON.parse(M); const r = (function(state, memory){ ' + code + '\\n })(state, memory); return JSON.stringify(r === undefined ? null : r); })()';
    ctx.S = state; ctx.M = memory;
    out = { id, ok: true, result: vm.runInContext(src, ctx, { timeout: ${TIMEOUT} }) };
  } catch (e) { out = { id, ok: false, error: String(e && e.message || e).slice(0, 200) }; }
  parentPort.postMessage(out);
});`;

function check(code) {
  const c = String(code || '');
  if (!c.trim()) return '代码是空的';
  if (c.length > MAX_CODE) return `代码太长（最多 ${MAX_CODE} 字）`;
  const m = c.match(BANNED); if (m) return `不能用「${m[0]}」`;
  return '';
}

module.exports = function makeTools({ file, cfg, log }) {
  let db = { tools: [] }; try { db = { tools: [], ...JSON.parse(fs.readFileSync(file, 'utf8')) }; } catch {}
  const save = () => { try { writeAtomic(file, JSON.stringify(db, null, 1)); } catch {} };
  let worker = null, seq = 0; const waiting = new Map();
  function ensure() {
    if (worker) return worker;
    worker = new Worker(RUNNER, { eval: true, resourceLimits: { maxOldGenerationSizeMb: 32, maxYoungGenerationSizeMb: 8 } });
    worker.on('message', m => { const w = waiting.get(m.id); if (w) { waiting.delete(m.id); w(m); } });
    worker.on('error', e => { for (const w of waiting.values()) w({ ok: false, error: '工具线程出错：' + e.message }); waiting.clear(); worker = null; });
    worker.on('exit', () => { for (const w of waiting.values()) w({ ok: false, error: '工具线程退出了' }); waiting.clear(); worker = null; });
    worker.unref();
    return worker;
  }
  // 跑一个工具；死循环之类被 vm 的 timeout 打断；整个线程卡死时 2 秒后重建
  function run(code, state, memory) {
    return new Promise(resolve => {
      const id = ++seq, w = ensure();
      const t = setTimeout(() => { if (waiting.has(id)) { waiting.delete(id); try { w.terminate(); } catch {} worker = null; resolve({ ok: false, error: '跑太久了' }); } }, 2000);
      waiting.set(id, m => { clearTimeout(t); resolve(m); });
      w.postMessage({ id, code, state: JSON.stringify(state ?? null), memory: JSON.stringify(memory ?? {}) });
    });
  }
  const parse = res => {
    if (!res.ok) return { error: res.error };
    let r; try { r = JSON.parse(res.result); } catch { return { error: '返回的不是 JSON' }; }
    if (!r || typeof r !== 'object') return { text: '', memory: undefined };
    const text = String(r.text ?? '').replace(/\s+/g, ' ').trim().slice(0, MAX_TEXT);
    let memory = r.memory;
    if (memory !== undefined) { const s = JSON.stringify(memory); if (s && s.length > MAX_MEM) return { error: `memory 太大（${s.length} 字，最多 ${MAX_MEM}）` }; }
    return { text, memory };
  };

  // 她写 / 改一个工具：检查、试跑，过了就存（要你同意的话先是 pending）
  async function propose({ name, purpose, code }, sample) {
    const n = String(name || '').trim().slice(0, 30), bad = check(code);
    if (!n) return { ok: false, text: '工具没有名字' };
    if (bad) return { ok: false, text: `工具「${n}」没收：${bad}` };
    const r = parse(await run(String(code), sample || null, {}));
    if (r.error) return { ok: false, text: `工具「${n}」试跑出错，没收：${r.error}` };
    const old = db.tools.find(t => t.name === n);
    if (old && old.code === code) return { ok: true, text: `工具「${n}」没变` };
    if (!old && db.tools.length >= MAX_TOOLS) return { ok: false, text: `工具已经 ${MAX_TOOLS} 个了，先删掉不用的` };
    const status = cfg().toolApproval === 'auto' ? 'on' : 'pending';
    const t = { name: n, purpose: String(purpose || '').trim().slice(0, 120), code: String(code), status, memory: old ? old.memory : {}, last: r.text, error: '', errors: 0, runs: 0, t: Date.now(), v: (old ? old.v || 1 : 0) + 1 };
    db.tools = [...db.tools.filter(x => x.name !== n), t]; save();
    return { ok: true, text: `${old ? '改了' : '写了'}工具「${n}」${status === 'pending' ? '（等你点启用）' : '（已启用）'}：${t.purpose}` };
  }

  // 画面变了：跑一遍启用的工具，更新 last / memory
  let running = false;
  async function onState(state) {
    if (running) return; running = true;
    try {
      for (const t of db.tools.filter(x => x.status === 'on')) {
        const r = parse(await run(t.code, state, t.memory));
        t.runs++;
        if (r.error) { t.error = r.error; t.errors++; if (t.errors >= 3) { t.status = 'off'; log && log(`工具「${t.name}」连着出错 3 次，先停用了：${r.error}`); } }
        else { t.errors = 0; t.error = ''; t.last = r.text; if (r.memory !== undefined) t.memory = r.memory; }
      }
      if (db.tools.some(x => x.status === 'on')) save();
    } finally { running = false; }
  }
  return {
    check, propose, onState, run: (code, state, memory) => run(code, state, memory).then(parse),
    // 想的时候带上：启用的工具最近一次说的话
    hint: () => db.tools.filter(t => t.status === 'on' && t.last).map(t => `- ${t.name}：${t.last}`).join('\n'),
    // 复盘时给她看：每个工具是干什么的、最近输出、出过什么错（方便她改）
    review: () => db.tools.map(t => `- ${t.name}（${({ on: '启用', off: '停用', pending: '等用户同意' })[t.status]}，第 ${t.v || 1} 版）：${t.purpose}\n  最近输出：${t.last || '（无）'}${t.error ? `\n  出错：${t.error}` : ''}\n  代码：${t.code.replace(/\n/g, ' ').slice(0, 600)}`).join('\n'),
    list: () => db.tools.map(({ memory, ...t }) => ({ ...t, memSize: JSON.stringify(memory || {}).length })),
    setStatus: (name, status) => { const t = db.tools.find(x => x.name === name); if (!t || !['on', 'off'].includes(status)) return false; t.status = status; t.errors = 0; save(); return true; },
    remove: name => { const n = db.tools.length; db.tools = db.tools.filter(x => x.name !== name); save(); return db.tools.length < n; },
    stop: () => { if (worker) worker.terminate(); worker = null; },
  };
};
module.exports.check = check;
