// 发 beta 版之前跑一次：node scripts/check-models.js
// 检查「模型」页、连接、工作室里列出的模型是不是都有单价（使用量页靠它估钱），以及单价的核对日期是不是太旧。
// 有问题就列出来并以 1 退出。核对的时候：到各家官方页面（或 prices.js 里写的来源）看最新的模型和价格，
// 改 src/core/adapters/*.js 里的模型列表、plugins/studio/harness.js 的 models、src/core/prices.js 的单价和 checked 日期。
// 不放进 CI：日期过期会让测试随时间变红；这是发版前的人工检查（用户 2026-11-11）。
const { registry } = require('../src/core/adapters');
const { priceOf, SOURCES } = require('../src/core/prices');
const { HARNESSES } = require('../plugins/studio/harness');

const MAX_AGE_DAYS = Number(process.argv[2]) || 14;
const PRICED = /^(claude|gpt|gemini|deepseek|jev)/i;   // 这些按 API 价估钱；CLI 别名（sonnet、auto……）和本机模型不管
const problems = [], seen = new Map();
const add = (where, list) => { for (const m of list || []) if (typeof m === 'string' && !m.includes('image') && PRICED.test(m.replace(/^.*\//, ''))) seen.set(m, [...(seen.get(m) || []), where]); };
for (const a of registry.values()) {
  add(`连接「${a.name}」`, a.models);
  // 中转站（硅基流动、OpenRouter……）按它们自己的价收费，不查；只查 OpenAI 官方
  for (const [k, p] of Object.entries(a.PRESETS || {})) if (k === 'openai') add(`连接「${a.name} · ${p.label || k}」`, p.models);
}
for (const [id, h] of Object.entries(HARNESSES)) { add(`工作室「${h.name || id}」`, h.models); add(`工作室「${h.name || id}」估价`, [h.priceModel]); }

console.log('列出的模型和单价（美元 / 百万 token，输入 / 输出）：');
for (const [m, where] of [...seen].sort()) {
  const p = priceOf(m);
  console.log(`  ${p ? '  ' : '✗ '}${m.padEnd(34)} ${p ? `${p[0]} / ${p[1]}` : '没有单价'}    ${where.join('、')}`);
  if (!p) problems.push(`${m} 没有单价（${where.join('、')}）`);
}
console.log('\n单价来源：');
const now = Date.now();
for (const [k, s] of Object.entries(SOURCES)) {
  const age = Math.floor((now - new Date(s.checked).getTime()) / 86400e3);
  console.log(`  ${age > MAX_AGE_DAYS ? '✗ ' : '  '}${k.padEnd(10)} ${s.checked}（${age} 天前）  ${s.name}`);
  if (age > MAX_AGE_DAYS) problems.push(`${k} 的单价 ${age} 天没核对了（超过 ${MAX_AGE_DAYS} 天）`);
}
if (problems.length) { console.log('\n发版前要处理：\n' + problems.map(x => '- ' + x).join('\n')); process.exit(1); }
console.log('\n都是最新的。别忘了也看一眼各家有没有出新模型（这个脚本查不到还没写进列表的）。');
