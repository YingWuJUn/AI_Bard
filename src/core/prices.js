// 模型单价（美元 / 百万 token，输入 / 输出）。只收录确认过的；查不到的返回 null，界面上只显示 token 数。
// 用户可以在设置里补充（settings.prices：{ 模型名: [输入, 输出] }）。
const BUILTIN = {
  'claude-fable-5-1': [10, 50], 'claude-fable-5': [10, 50],
  'claude-opus-5-5': [4, 20], 'claude-opus-5': [5, 25], 'claude-opus-4-8': [5, 25],
  'claude-sonnet-5-5': [2, 10], 'claude-sonnet-5': [2, 10],
  'claude-haiku-5-5': [0.1, 0.5], 'claude-haiku-4-5': [1, 5],
};
function priceOf(model, extra = {}) {
  if (!model) return null;
  const m = String(model).toLowerCase().replace(/^anthropic\./, '').replace(/\[.*\]$/, '');
  const table = { ...BUILTIN, ...extra };
  if (table[m]) return table[m];
  const k = Object.keys(table).sort((a, b) => b.length - a.length).find(k => m.startsWith(k));
  return k ? table[k] : null;
}
function costOf(model, input = 0, output = 0, extra) {
  const p = priceOf(model, extra); if (!p) return null;
  return (input * p[0] + output * p[1]) / 1e6;
}
module.exports = { priceOf, costOf, BUILTIN };
