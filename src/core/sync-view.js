// 同步时连接列表怎么发、怎么收。不依赖 Electron，方便单测。
// 连接里这些填写项决定"请求发到哪、带哪个 key、在这台电脑上运行什么命令"，只属于这台电脑：不发给对方，也不接受对方发来的。
// 不然配对的另一台电脑（或者拿到同步密钥的人）就能让这台电脑运行任意命令，或者把 key 发到别的地址去。
const LOCAL_OPT = /url|host|addr|endpoint|proxy|command|cmd|args|exec|bin|path|dir|file|env|key|token|secret|password|shell|script|promptVia|^mode$/i;
const isObj = v => !!v && typeof v === 'object' && !Array.isArray(v);
const safeKey = k => typeof k === 'string' && k && !['__proto__', 'constructor', 'prototype'].includes(k);
const isPlain = v => v == null || ['string', 'number', 'boolean'].includes(typeof v);
function portableOptions(o) {
  const out = {};
  for (const [k, v] of Object.entries(isObj(o) ? o : {})) if (safeKey(k) && !LOCAL_OPT.test(k) && isPlain(v) && String(v ?? '').length <= 500) out[k] = v;
  return out;
}
const localOptions = o => Object.fromEntries(Object.entries(isObj(o) ? o : {}).filter(([k]) => LOCAL_OPT.test(k)));
// 发给对方的连接列表：id、类型、名字，加上不敏感的填写项（服务商、模型名之类）
const portableProviders = list => (list || []).map(p => ({ id: p.id, type: p.type, name: p.name, options: portableOptions(p.options) }));
// 把对方发来的连接列表合进这台电脑的：已有的连接保留这台电脑自己的地址 / 变量名 / 命令；
// 这台电脑没有的连接照样加进来（模型设置里引用得到），但敏感项留空用默认值，要运行命令的类型得在这台电脑上自己填
function mergeProviders(mine, theirs) {
  if (!Array.isArray(theirs)) return null;
  const old = new Map((mine || []).map(p => [p.id, p])), out = [], seen = new Set();
  for (const p of theirs) {
    if (!isObj(p) || typeof p.id !== 'string' || !p.id || p.id.length > 80 || typeof p.type !== 'string' || !p.type || p.type.length > 80 || seen.has(p.id)) continue;
    seen.add(p.id);
    const o = old.get(p.id), sameType = o && o.type === p.type;
    out.push({ id: p.id, type: p.type, name: typeof p.name === 'string' ? p.name.slice(0, 80) : (o && o.name) || p.type,
      options: { ...portableOptions(p.options), ...(sameType ? localOptions(o.options) : {}) } });
  }
  return out;
}

module.exports = { portableProviders, mergeProviders, portableOptions, localOptions, LOCAL_OPT, isObj, safeKey };
