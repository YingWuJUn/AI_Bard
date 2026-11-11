// 「一键套用预设」：从用户已经添加的连接里，按档次给四个模型位置各挑一个（用户 2026-11-11）。
// 只看连接自带的常用模型列表，不联网。认不出档次的模型只用列表里的第一个，当中档。
// providers：设置页用的连接列表（type、kinds、models、imageModels、available）。

// 档次：3 好 / 2 中 / 1 便宜。按模型名匹配，先匹配到的算
const TIERS = [
  [/opus/i, 3], [/sonnet/i, 2], [/haiku/i, 1],
  [/argon-high|gemini-4-argon$/i, 3], [/argon-medium|pro/i, 2], [/argon-low|flash|lite/i, 1],
  [/-mini\b|turbo|nano/i, 1], [/-max\b/i, 3], [/plus/i, 2],
  [/^gpt-5\.5$/i, 3],
];
const tierOf = m => { for (const [re, t] of TIERS) if (re.test(m)) return t; return 0; };
// 花费方式：本机不要钱，命令行走订阅额度，API 按量收费。同档次时先用不另外花钱的
const COST = { ollama: 0 };
const costOf = p => (p.type in COST ? COST[p.type] : /^cli-|^codex-cli$|^command$/.test(p.type) ? 1 : 2);

const PRESETS = {
  save:     { label: '省钱', desc: '聊天用中档，待机和判断都用最便宜的。', chat: 2, idle: 1, judge: 1 },
  balanced: { label: '均衡', desc: '聊天用最好的，待机和判断用便宜的。', chat: 3, idle: 1, judge: 1 },
  best:     { label: '效果优先', desc: '聊天用最好的，待机用中档，判断用便宜的。', chat: 3, idle: 2, judge: 1 },
};

function candidates(providers, kind) {
  const out = [];
  for (const p of providers) {
    if (!(p.kinds || []).includes(kind)) continue;
    if (kind === 'image' && p.type === 'command') continue;  // 自定义命令要自己填画图参数，不自动选
    const ms = (kind === 'image' ? ((p.imageModels || []).length ? p.imageModels : (p.models || []).slice(0, 1)) : p.models) || [];
    ms.forEach((m, i) => { let t = tierOf(m); if (!t && i === 0) t = 2; if (t) out.push({ p, model: m, tier: t, cost: costOf(p), avail: p.available !== false ? 0 : 1 }); });
  }
  return out;
}
// 选最接近目标档次的；一样近时先选能用的、不另外花钱的、档次高的
function pick(list, want) {
  return [...list].sort((a, b) => a.avail - b.avail || Math.abs(a.tier - want) - Math.abs(b.tier - want) || a.cost - b.cost || b.tier - a.tier)[0] || null;
}

function plan(providers, key) {
  const pr = PRESETS[key]; if (!pr) return null;
  const llm = candidates(providers, 'llm'), out = {};
  for (const role of ['chat', 'idle']) { const c = pick(llm, pr[role]); if (c) out[role] = { adapter: c.p.id, model: c.model }; }
  // 判断：有 JEV 就用 JEV（只返回概率，最省），没有就挑便宜的语言模型
  const jev = providers.find(p => (p.kinds || []).includes('judge') && p.available !== false) || providers.find(p => (p.kinds || []).includes('judge'));
  if (jev) out.judge = { adapter: jev.id, model: (jev.models || [])[0] || '' };
  else { const c = pick(llm, pr.judge); if (c) out.judge = { adapter: c.p.id, model: c.model }; }
  // 绘图不分档次：还没选的话选一个能画的（画不画、画几张由「自动生成」页决定）
  const img = candidates(providers, 'image').sort((a, b) => a.avail - b.avail || a.cost - b.cost)[0];
  if (img) out.image = { adapter: img.p.id, model: (img.p.imageModels || [])[0] || img.model };
  return out;
}

const plans = providers => Object.entries(PRESETS).map(([key, pr]) => ({ key, label: pr.label, desc: pr.desc, models: plan(providers, key) || {} }));

module.exports = { PRESETS, plan, plans, tierOf };
