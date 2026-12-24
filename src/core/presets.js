// 「一键套用预设」：从用户已经添加的连接里，按档次给四个模型位置各挑一个（用户 2026-11-11）。
// 只看连接自带的常用模型列表，不联网。认不出档次的模型只用列表里的第一个，当中档。
// providers：设置页用的连接列表（type、kinds、models、imageModels、available）。

// 档次：3 好 / 2 中 / 1 便宜。按模型名匹配，先匹配到的算
/** @type {Array<[RegExp, number]>} */
const TIERS = [
  [/fable|mythos/i, -1],   // 最强也最贵，不自动选
  [/opus/i, 3], [/sonnet/i, 2], [/haiku/i, 1],
  // Gemini 4（2026-11-25）：Carbon 最强，Neon / Argon 中档，Hydrogen / Helium 便宜；反重力的模型名带 -high / -medium / -low
  [/carbon(-x?high)?$/i, 3], [/carbon|neon|argon/i, 2], [/hydrogen|helium/i, 1], [/pro/i, 2], [/flash|lite/i, 1],
  [/-mini\b|turbo|nano/i, 1], [/-max\b/i, 3], [/plus/i, 2],
  // Codex CLI（按公开单价排，见 prices.js）：astra 是很贵的审查模型，不自动选
  [/^gpt-6\.2-sol$/i, 3], [/^gpt-6\.1-sol$|^gpt-6-sol$|^gpt-6\.1-terra$/i, 2], [/^gpt-6-luna$/i, 1], [/astra/i, -1],
];
const tierOf = m => { for (const [re, t] of TIERS) if (re.test(m)) return t; return 0; };
// 本机模型（Ollama）看不出开没开、也多半较弱：只有没有别的连接时才选
// 花费方式：命令行走订阅额度，API 按量收费。同档次时先用不另外花钱的
const costOf = p => (/^cli-|^codex-cli$|^command$/.test(p.type) ? 1 : 2);
const LOCAL = new Set(['ollama']);
// 能画图：有画图模型列表的，或者 Codex CLI（用聊天模型画）。只标着能画、却没有画图模型的（千问、智谱这类 OpenAI 兼容服务）不算
const canDraw = p => (p.imageModels || []).length > 0 || p.type === 'codex-cli';

const PRESETS = {
  save:     { label: '省钱', desc: '聊天用中档，待机和判断都用最便宜的。', chat: 2, idle: 1, judge: 1 },
  balanced: { label: '均衡', desc: '聊天用最好的，待机和判断用便宜的。', chat: 3, idle: 1, judge: 1 },
  best:     { label: '效果优先', desc: '聊天用最好的，待机用中档，判断用便宜的。', chat: 3, idle: 2, judge: 1 },
};

function candidates(providers, kind) {
  const out = [];
  for (const p of providers) {
    if (!(p.kinds || []).includes(kind)) continue;
    if (kind === 'image' && !canDraw(p)) continue;
    const ms = (kind === 'image' ? ((p.imageModels || []).length ? p.imageModels : (p.models || []).slice(0, 1)) : p.models) || [];
    ms.forEach((m, i) => { let t = tierOf(m); if (!t && i === 0) t = 2; if (t > 0) out.push({ p, model: m, tier: t, cost: costOf(p), local: LOCAL.has(p.type) ? 1 : 0, avail: p.available !== false ? 0 : 1 }); });
  }
  return out;
}
// 选最接近目标档次的；先选能用的、不是本机的，一样近时先选不另外花钱的、档次高的
function pick(list, want) {
  return [...list].sort((a, b) => a.avail - b.avail || a.local - b.local || Math.abs(a.tier - want) - Math.abs(b.tier - want) || a.cost - b.cost || b.tier - a.tier)[0] || null;
}

function plan(providers, key) {
  const pr = PRESETS[key]; if (!pr) return null;
  const llm = candidates(providers, 'llm'), out = {};
  for (const role of ['chat', 'idle']) { const c = pick(llm, pr[role]); if (c) out[role] = { adapter: c.p.id, model: c.model }; }
  // 判断：有能用的 JEV 就用 JEV（只返回概率，最省），没有就挑便宜的语言模型。key 没配好的 JEV 不选，不然判断全报错
  const jev = providers.find(p => (p.kinds || []).includes('judge') && p.available !== false);
  if (jev) out.judge = { adapter: jev.id, model: (jev.models || [])[0] || '' };
  else { const c = pick(llm, pr.judge); if (c) out.judge = { adapter: c.p.id, model: c.model }; }
  // 绘图不分档次：还没选的话选一个能画的（画不画、画几张由「表情与台词」页的自动生成开关决定）
  const img = candidates(providers, 'image').sort((a, b) => a.avail - b.avail || a.cost - b.cost)[0];
  if (img) out.image = { adapter: img.p.id, model: (img.p.imageModels || [])[0] || img.model };
  return out;
}

const plans = providers => Object.entries(PRESETS).map(([key, pr]) => ({ key, label: pr.label, desc: pr.desc, models: plan(providers, key) || {} }));

module.exports = { PRESETS, plan, plans, tierOf };
