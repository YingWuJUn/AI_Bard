// 各家最新模型的列表（用户 2026-11-11）：模型下拉默认只列最新的，旧模型藏起来，设置里打开「显示旧模型」才列。
// 主要是给 OpenCode Zen、OpenRouter 这类聚合中转站用：它们的 /models 一拉就是几十上百个，新旧混在一起。
// 只管认得出是哪一家的模型（下面 FAMILIES 里的）；比列表里还新的版本也算最新；认不出的（Llama、Mistral、本机模型……）不算旧，照常列在「其他」里。
// 每次发 beta 版都要核对这里（见 docs/RELEASE.md、scripts/check-models.js）。
const CHECKED = '2026-12-24';
// 2026-12-04：gemini-4-argon 已弃用（12-15 起 AI Studio 里选不到，API 请求转给 gemini-4-carbon、按 Carbon 的价钱算），从最新一代里拿掉。
// 2026-12-24：gemini-helium 接替 gemini-4-hydrogen，Hydrogen 没有停用日期，两个都列。
// Claude 5.5 也先留着：Antigravity 里的 Claude 最新只到 5.5，算成旧的就会被藏起来。同一型号新的写前面（别名 opus / sonnet 取第一个）。
// family：怎么认出是这一家；latest：现在的最新一代（写基础名，带 -high、-preview、日期之类后缀的也算）
const FAMILIES = [
  { id: 'anthropic', name: 'Claude', test: /^claude-/, latest: ['claude-fable-5-2', 'claude-opus-5-6', 'claude-sonnet-5-6', 'claude-haiku-5-5', 'claude-opus-5-5', 'claude-sonnet-5-5'] },
  { id: 'openai', name: 'OpenAI GPT', test: /^(gpt-|o\d)/, latest: ['gpt-6.2-sol', 'gpt-6.3-astra', 'gpt-6.1-terra', 'gpt-6-luna'] },
  { id: 'google', name: 'Gemini', test: /^gemini-/, latest: ['gemini-4-carbon', 'gemini-4-neon', 'gemini-helium', 'gemini-4-hydrogen', 'gemini-3.8-flash', 'gemini-3.5-flash-lite', 'gemini-3.1-pro'] },
  { id: 'deepseek', name: 'DeepSeek', test: /^deepseek/, latest: ['deepseek-v4-pro', 'deepseek-v4.1-flash', 'deepseek-flash'] },
];
// 统一写法：去掉 "anthropic/"、"openai." 这样的前缀，"[1m]"、":free" 之类的后缀，末尾的日期（-20261001、-2026-10-01），大小写；
// OpenRouter 把 Claude 的版本号写成 4.5 这样，换成 4-5
const norm = id => {
  let m = String(id || '').trim().toLowerCase().replace(/^.*\//, '').replace(/^(anthropic|google|openai|deepseek)\./, '').replace(/\[.*\]$/, '').replace(/:[a-z-]+$/, '').replace(/-(\d{8}|\d{4}-\d{2}-\d{2})$/, '');
  if (m.startsWith('claude-')) m = m.replace(/(\d)\.(\d)/g, '$1-$2');
  return m;
};
const familyOf = id => { const m = norm(id); return FAMILIES.find(f => f.test.test(m)) || null; };
// 'latest' 最新 / 'old' 旧 / 'other' 认不出是哪家的
// 版本号和型号：claude-opus-5-5 → 5.5 / opus，gpt-6.1-sol → 6.1 / sol，gemini-3.5-flash-lite → 3.5 / flash-lite
const VARIANT = /-(preview|latest|exp|high|medium|low|thinking|instruct|chat)$/;
function parse(m) {
  const body = m.replace(/^(claude|gpt|gemini|deepseek|o(?=\d))-?/, '');
  const v = body.match(/v?(\d+)(?:[.-](\d)(?!\d))?/);
  if (!v) return null;
  let line = body.replace(v[0], '').replace(/^-+|-+$/g, '').replace(/--+/g, '-');
  while (VARIANT.test('-' + line) && line) line = ('-' + line).replace(VARIANT, '').replace(/^-/, '');
  return { ver: Number(v[1]) + Number(v[2] || 0) / 10, line };
}
// 'latest' 最新 / 'old' 旧 / 'other' 认不出是哪家的、或者看不出版本的（deepseek-chat 这种别名）
// 列表里没有、但版本号比列表里同型号的还新的（比如以后出的 claude-opus-6），也算最新，不会被藏起来
// 画图模型不分新旧（各家画图模型的版本号和聊天模型不是一套），都算 other
function classify(id) {
  const m = norm(id);
  if (/image|imagen|dall-e|nano-banana/.test(m)) return 'other';
  const f = FAMILIES.find(x => x.test.test(m));
  if (!f) return 'other';
  if (f.latest.some(l => m === l || m.startsWith(l + '-'))) return 'latest';
  const p = parse(m); if (!p) return 'other';
  const known = f.latest.map(parse).filter(Boolean), same = known.filter(k => k.line === p.line);
  const top = Math.max(...(same.length ? same : known).map(k => k.ver));
  return p.ver > top ? 'latest' : 'old';
}
const tags = ids => Object.fromEntries([...new Set(ids || [])].map(id => [id, classify(id)]));
// 给设置页的「各家最新模型」看
const catalog = () => ({ checked: CHECKED, families: FAMILIES.map(({ id, name, latest }) => ({ id, name, latest })) });
// 别名在界面上怎么写：Claude Code 的 opus / sonnet / haiku / fable 指的是这一家现在最新的那一代，写成「Opus 5.5」（跟着上面的 latest 走）
const { modelName } = require('../renderer/model-pick');
const ALIAS = /^(opus|sonnet|haiku|fable)$/;
function aliasNames(ids) {
  const out = {}, claude = FAMILIES.find(f => f.id === 'anthropic').latest;
  for (const id of ids || []) { const m = String(id); if (!ALIAS.test(m)) continue; const l = claude.find(x => x.startsWith(`claude-${m}-`)); if (l) out[m] = modelName(l); }
  return out;
}
module.exports = { classify, tags, catalog, familyOf, norm, aliasNames, modelName, FAMILIES, CHECKED };
