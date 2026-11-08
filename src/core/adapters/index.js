// 适配器（连接类型）注册表。插件可以通过 registerAdapter 加新的。
const registry = new Map();
function registerAdapter(a) { registry.set(a.id, a); }
for (const m of ['codex-cli', 'jev', 'ollama', 'claude-api', 'openai-api', 'gemini-api', 'command']) {
  const mod = require('./' + m);
  for (const a of Array.isArray(mod) ? mod : [mod]) registerAdapter(a);
}
// 某个类型的默认参数
// 连接类型的分组顺序：命令行 → API → 本机 → JEV → 其他
const GROUP_ORDER = ['命令行工具（用账号登录）', 'API（key 放在环境变量里）', '本机', 'JEV 判断模型', '其他'];
const groupRank = g => { const i = GROUP_ORDER.indexOf(g); return i < 0 ? GROUP_ORDER.length : i; };
const defaults = a => Object.fromEntries((a.fields || []).filter(f => f.default !== undefined).map(f => [f.key, f.default]));
module.exports = { groupRank, registry, registerAdapter, get: id => registry.get(id), defaults };
