// 模型单价：按各家公开的 API 报价（美元 / 百万 token，输入 / 输出）。
// 用来给每次调用估一个"如果按 API 付费要多少钱"——用订阅制工具（Codex、反重力、Claude Code 订阅）时也按这个折算。
// 只按标准价算：不含缓存命中、批量、夜间等折扣，所以一般会偏高一点。
// 价格会变：每家都写了来源和核对日期（界面上只写厂商和核对日期，来源放在「!」里）；有计划中的调价就写成多段，按调用时间选。
// 用户可以在设置里补充或改（settings.prices：{ 模型名: [输入, 输出] }），用户填的优先。
const SOURCES = {
  anthropic: { vendor: 'Anthropic', name: 'Anthropic 官方模型文档（platform.claude.com/docs/en/models/overview）', checked: '2026-12-24' },
  openai: { vendor: 'OpenAI', name: 'OpenAI 官方 API 价格页（developers.openai.com/api/docs/pricing，272K 以内的标准价）', checked: '2026-12-24' },
  google: { vendor: 'Google', name: 'Google 官方 Gemini API 价格页（aistudio.google.com/docs/pricing，标准付费价）', checked: '2026-12-24' },
  deepseek: { vendor: 'DeepSeek', name: 'DeepSeek 官方价格页（api-docs.deepseek.com，高峰时段价；闲时半价）', checked: '2026-12-24' },
  typesafe: { vendor: 'TypeSafe', name: 'TypeSafe 官方模型页（docs.typesafe.ai/models，只收输入，输出免费）', checked: '2026-12-24' },
};
// [输入, 输出]，或者 [[生效日期, 输入, 输出], …]（按日期从早到晚）
const BUILTIN = {
  // Anthropic
  'claude-fable-5-2': [8, 40], 'claude-fable-5-1': [10, 50], 'claude-fable-5': [10, 50],
  'claude-opus-5-6': [4, 20], 'claude-opus-5-5': [4, 20], 'claude-opus-5': [5, 25], 'claude-opus-4-8': [5, 25],
  'claude-sonnet-5-6': [2, 10], 'claude-sonnet-5-5': [2, 10], 'claude-sonnet-5': [2, 10],
  'claude-haiku-5-5': [0.1, 0.5], 'claude-haiku-4-5': [1, 5],
  'claude-opus-4-7': [5, 25], 'claude-opus-4-6': [5, 25], 'claude-opus-4-5': [5, 25], 'claude-sonnet-4-6': [3, 15], 'claude-sonnet-4-5': [3, 15],
  // OpenAI
  'gpt-6.3-astra': [8, 40], 'gpt-6.2-astra': [8, 40], 'gpt-6.2-sol': [2, 10],
  'gpt-6-astra': [10, 50], 'gpt-6.1-sol': [2, 10], 'gpt-6-sol': [2, 10], 'gpt-6.1-terra': [1, 5], 'gpt-6-luna': [0.1, 0.5],
  'gpt-5.6-sol': [5, 30], 'gpt-5.6-terra': [2, 12], 'gpt-5.6-luna': [0.2, 1.2],
  'gpt-5.5': [5, 30], 'gpt-5.4': [2.5, 15], 'gpt-5.4-mini': [0.75, 4.5], 'gpt-5.4-nano': [0.2, 1.25],
  // Google
  'gemini-4-carbon': [['2000-01-01', 2, 10], ['2026-12-01', 4, 20]],
  'gemini-4-argon': [['2000-01-01', 2, 10], ['2026-12-01', 4, 20]],   // 2026-12-04：已弃用，请求转给 Carbon、按 Carbon 的价钱算（两个价钱一样）
  'gemini-4-neon': [3, 15], 'gemini-4-hydrogen': [1.5, 7.5],
  'gemini-helium': [1.5, 7.5],   // 2026-12-18 发布，接替 Hydrogen，名字里没有版本号
  'gemini-3.8-flash': [['2000-01-01', 0.75, 3.75], ['2027-01-01', 1.5, 7.5]],
  'gemini-3.7-flash': [['2000-01-01', 0.75, 3.75], ['2027-01-01', 1.5, 7.5]],   // 3.7 是指向 3.8 的旧别名
  'gemini-3.6-flash': [['2000-01-01', 0.75, 3.75], ['2027-01-01', 1.5, 7.5]],
  'gemini-3.5-flash': [1.5, 9],
  'gemini-3.5-flash-lite': [0.3, 2.5], 'gemini-3.1-pro': [2, 12], 'gemini-3.1-flash-lite': [0.25, 1.5],
  'gemini-2.5-pro': [1.25, 10], 'gemini-2.5-flash-lite': [0.1, 0.4], 'gemini-2.5-flash': [0.3, 2.5],
  // DeepSeek
  'deepseek-v4-pro': [1.32, 3.96], 'deepseek-flash': [0.3, 1.2], 'deepseek-v4.1-flash': [0.3, 1.2], 'deepseek-v4-flash': [0.3, 1.2],
  // TypeSafe JEV（判断模型）：jev-latest（现在是 1.14）等按最长前缀落到 jev；jev-preview 现在是 1.16，2026 年内半价
  'jev-1.16': [['2000-01-01', 0.021, 0], ['2027-01-01', 0.042, 0]], 'jev-preview': [['2000-01-01', 0.021, 0], ['2027-01-01', 0.042, 0]],
  'jev-1.14': [0.042, 0], 'jev-1.13': [0.042, 0], 'jev': [0.042, 0],
};
const sourceOf = k => k.startsWith('claude') ? 'anthropic' : k.startsWith('gpt') ? 'openai' : k.startsWith('gemini') ? 'google' : k.startsWith('deepseek') ? 'deepseek' : k.startsWith('jev') ? 'typesafe' : null;

// 统一模型名：去掉 "openai/"、"anthropic." 这样的前缀，"[1m]" 后缀，大小写
const norm = model => String(model || '').trim().toLowerCase().replace(/^.*\//, '').replace(/^(anthropic|google|openai|deepseek)\./, '').replace(/\[.*\]$/, '');
const at = (v, t) => { if (!Array.isArray(v[0])) return v; let p = v[0]; for (const x of v) if (new Date(x[0]).getTime() <= t) p = x; return [p[1], p[2]]; };
const valid = v => Array.isArray(v) && v.length === 2 && v.every(x => typeof x === 'number' && x >= 0);

// 合并好的单价表。用量统计一次要查几万条，每次都合并、排序太慢（5 万条要两秒多，卡住主进程）：
// 用户填的单价没变就接着用，每个模型名查到哪个键也记下来
let memo = { sig: null };
function tableOf(extra) {
  const sig = JSON.stringify(extra || {});
  if (memo.sig !== sig) {
    const user = Object.create(null); for (const [k, v] of Object.entries(extra || {})) if (valid(v)) user[norm(k)] = v;   // 没有原型：名字叫 __proto__ 的也只是普通的一项
    const table = Object.assign(Object.create(null), BUILTIN, user);
    memo = { sig, table, keys: Object.keys(table).sort((a, b) => b.length - a.length), hit: new Map() };
  }
  return memo;
}
// 找单价：先完全一样的，再找最长的前缀（gemini-4-argon-high → gemini-4-argon）。返回 [输入, 输出] 或 null
function priceOf(model, extra = {}, t = Date.now()) {
  const m = norm(model); if (!m) return null;
  const c = tableOf(extra);
  let k = c.hit.get(m);
  if (k === undefined) {
    k = c.table[m] ? m : c.keys.find(x => m.startsWith(x)) || null;
    if (m.length > 200) return k ? at(c.table[k], t) : null;   // 长得离谱的名字照样查价，但不记（几条就能占掉几十 MB）
    if (c.hit.size >= 5000) c.hit.clear();   // 模型名是有限的，这只是防万一
    c.hit.set(m, k);
  }
  return k ? at(c.table[k], t) : null;
}
function costOf(model, input = 0, output = 0, extra, t) {
  const p = priceOf(model, extra, t); if (!p) return null;
  return (input * p[0] + output * p[1]) / 1e6;
}
// 带缓存的输入折算成「按原价算的输入」：读缓存按 1/10；写 1 小时缓存按 2 倍，写 5 分钟缓存按 1.25 倍（各家官方价格页）。
// cache：{ read, write, write1h }。没有 write1h 的旧记录全按 1 小时算（以前只有 Claude Code 记了写缓存，它默认写 1 小时的）
function cachedInput(input, c) {
  const num = v => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0);
  const r = num(c && c.read), w = num(c && c.write);
  // write1h 不是像样的数字（NaN、无穷大、不是数字）就当没给，按旧口径全算 1 小时；给了就夹在 0 和写入总量之间
  const w1 = c && typeof c.write1h === 'number' && Number.isFinite(c.write1h) ? Math.min(w, Math.max(0, c.write1h)) : w;
  return Math.max(0, num(input) - r - w) + r * 0.1 + (w - w1) * 1.25 + w1 * 2;
}
// 给设置页看：每个模型现在的价格、来源、计划中的调价；用户改过的标出来
function list(extra = {}, t = Date.now()) {
  /** @type {Array<{ model: string, price: number[], vendor: string, checked?: string, source: string, next?: any, user?: boolean, builtin?: number[] }>} */
  const out = Object.keys(BUILTIN).map(k => { const s = SOURCES[sourceOf(k)], v = BUILTIN[k]; return { model: k, price: at(v, t), vendor: s ? s.vendor : '', checked: s ? s.checked : '', source: s ? s.name : '', next: Array.isArray(v[0]) ? v.find(x => new Date(x[0]).getTime() > t) || null : null }; });
  for (const [k, v] of Object.entries(extra || {})) {
    if (!valid(v)) continue;
    const i = out.findIndex(x => x.model === norm(k)), s = SOURCES[sourceOf(norm(k))], row = { model: norm(k), price: v, vendor: s ? s.vendor : '', source: '你填的', user: true };
    if (i >= 0) out[i] = { ...out[i], ...row, builtin: out[i].price }; else out.push(row);
  }
  return out;
}
// 哪一家的模型（界面上按厂商分组用）；认不出的返回 ''
const vendorOf = model => { const s = SOURCES[sourceOf(norm(model))]; return s ? s.vendor : ''; };
// 记了多少个模型名的查找结果（测试用）
const cached = () => (memo.hit ? memo.hit.size : 0);
module.exports = { priceOf, costOf, cachedInput, cached, list, norm, valid, vendorOf, BUILTIN, SOURCES };
