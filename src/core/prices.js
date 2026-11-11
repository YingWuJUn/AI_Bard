// 模型单价：按各家公开的 API 报价（美元 / 百万 token，输入 / 输出）。
// 用来给每次调用估一个"如果按 API 付费要多少钱"——用订阅制工具（Codex、反重力、Claude Code 订阅）时也按这个折算。
// 只按标准价算：不含缓存命中、批量、夜间等折扣，所以一般会偏高一点。
// 价格会变：每条都写了来源和核对日期；有计划中的调价就写成多段，按调用时间选。
// 用户可以在设置里补充或改（settings.prices：{ 模型名: [输入, 输出] }），用户填的优先。
const SOURCES = {
  anthropic: { name: 'Anthropic 官方模型文档', checked: '2026-11-11' },
  openai: { name: 'morphllm.com / cloudzero.com 汇总的 OpenAI 标准价', checked: '2026-11-11' },
  google: { name: 'benchlm.ai / justinmckelvey.com 汇总的 Gemini API 价（对照 ai.google.dev）', checked: '2026-11-11' },
  deepseek: { name: 'benchlm.ai / nxcode.io 汇总的 DeepSeek 价（高峰时段价）', checked: '2026-11-11' },
  typesafe: { name: 'OpenRouter 上 TypeSafe: Jev 1.13 的报价（只收输入，输出免费）', checked: '2026-11-09' },
};
// [输入, 输出]，或者 [[生效日期, 输入, 输出], …]（按日期从早到晚）
const BUILTIN = {
  // Anthropic
  'claude-fable-5-2': [8, 40], 'claude-fable-5-1': [10, 50], 'claude-fable-5': [10, 50],
  'claude-opus-5-5': [4, 20], 'claude-opus-5': [5, 25], 'claude-opus-4-8': [5, 25],
  'claude-sonnet-5-5': [2, 10], 'claude-sonnet-5': [2, 10],
  'claude-haiku-5-5': [0.1, 0.5], 'claude-haiku-4-5': [1, 5],
  // OpenAI
  'gpt-6-astra': [10, 50], 'gpt-6.1-sol': [2, 10], 'gpt-6-sol': [2, 10], 'gpt-6.1-terra': [1, 5], 'gpt-6-luna': [0.1, 0.5],
  'gpt-5.6-sol': [4, 20], 'gpt-5.6-terra': [2, 12], 'gpt-5.6-luna': [0.2, 1.2],
  // Google
  'gemini-4-argon': [['2000-01-01', 2, 10], ['2026-12-01', 4, 20]],
  'gemini-3.8-flash': [['2000-01-01', 0.75, 3.75], ['2027-01-01', 1.5, 7.5]],
  'gemini-3.7-flash': [['2000-01-01', 0.75, 3.75], ['2027-01-01', 1.5, 7.5]],   // 3.7 是指向 3.8 的旧别名
  'gemini-3.6-flash': [['2000-01-01', 0.75, 3.75], ['2027-01-01', 1.5, 7.5]],
  'gemini-3.5-flash': [1.5, 9],
  'gemini-3.5-flash-lite': [0.3, 2.5], 'gemini-3.1-pro': [2, 12], 'gemini-3.1-flash-lite': [0.25, 1.5],
  'gemini-2.5-pro': [1.25, 10], 'gemini-2.5-flash-lite': [0.1, 0.4], 'gemini-2.5-flash': [0.3, 2.5],
  // DeepSeek
  'deepseek-v4-pro': [1.32, 3.96], 'deepseek-flash': [0.3, 1.2], 'deepseek-v4.1-flash': [0.3, 1.2], 'deepseek-v4-flash': [0.3, 1.2],
  // TypeSafe JEV（判断模型）：jev-latest、jev-preview 等按最长前缀落到 jev
  'jev-1.13': [0.042, 0], 'jev': [0.042, 0],
};
const sourceOf = k => k.startsWith('claude') ? 'anthropic' : k.startsWith('gpt') ? 'openai' : k.startsWith('gemini') ? 'google' : k.startsWith('deepseek') ? 'deepseek' : k.startsWith('jev') ? 'typesafe' : null;

// 统一模型名：去掉 "openai/"、"anthropic." 这样的前缀，"[1m]" 后缀，大小写
const norm = model => String(model || '').trim().toLowerCase().replace(/^.*\//, '').replace(/^(anthropic|google|openai|deepseek)\./, '').replace(/\[.*\]$/, '');
const at = (v, t) => { if (!Array.isArray(v[0])) return v; let p = v[0]; for (const x of v) if (new Date(x[0]).getTime() <= t) p = x; return [p[1], p[2]]; };
const valid = v => Array.isArray(v) && v.length === 2 && v.every(x => typeof x === 'number' && x >= 0);

// 找单价：先完全一样的，再找最长的前缀（gemini-4-argon-high → gemini-4-argon）。返回 [输入, 输出] 或 null
function priceOf(model, extra = {}, t = Date.now()) {
  const m = norm(model); if (!m) return null;
  const user = {}; for (const [k, v] of Object.entries(extra || {})) if (valid(v)) user[norm(k)] = v;
  const table = { ...BUILTIN, ...user };
  const k = table[m] ? m : Object.keys(table).sort((a, b) => b.length - a.length).find(k => m.startsWith(k));
  return k ? at(table[k], t) : null;
}
function costOf(model, input = 0, output = 0, extra, t) {
  const p = priceOf(model, extra, t); if (!p) return null;
  return (input * p[0] + output * p[1]) / 1e6;
}
// 给设置页看：每个模型现在的价格、来源、计划中的调价；用户改过的标出来
function list(extra = {}, t = Date.now()) {
  const out = Object.keys(BUILTIN).map(k => { const s = SOURCES[sourceOf(k)], v = BUILTIN[k]; return { model: k, price: at(v, t), source: s ? `${s.name}，${s.checked} 核对` : '', next: Array.isArray(v[0]) ? v.find(x => new Date(x[0]).getTime() > t) || null : null }; });
  for (const [k, v] of Object.entries(extra || {})) {
    if (!valid(v)) continue;
    const i = out.findIndex(x => x.model === norm(k)), row = { model: norm(k), price: v, source: '你填的', user: true };
    if (i >= 0) out[i] = { ...out[i], ...row, builtin: out[i].price }; else out.push(row);
  }
  return out;
}
module.exports = { priceOf, costOf, list, norm, valid, BUILTIN, SOURCES };
