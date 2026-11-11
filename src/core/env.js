// 读环境变量。scope：auto（先看进程，再看用户变量、系统变量）、user（只看用户变量）、system（只看系统变量）。
// Windows 上程序可能是在设置变量之前启动的进程拉起来的，process.env 里没有新变量，所以去注册表读。
const { execFileSync } = require('child_process');
const cache = new Map();
const KEYS = { user: 'HKCU\\Environment', system: 'HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment' };

function fromRegistry(scope, name) {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) return undefined;
  const id = scope + ':' + name;
  const hit = cache.get(id);
  if (hit && Date.now() - hit.t < 30000) return hit.v;  // 30 秒内复用，改了变量很快就能读到新值
  let v;
  try {
    const out = execFileSync('reg', ['query', KEYS[scope], '/v', name], { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    const m = out.match(new RegExp(`${name}\\s+REG_(?:EXPAND_)?SZ\\s+(.*)`, 'i'));
    if (m) v = m[1].trim();
  } catch {}
  cache.set(id, { v, t: Date.now() });
  return v;
}

// macOS / Linux：从程序坞或 Finder 打开的程序拿不到 ~/.zshrc 里 export 的变量，去登录 shell 里读一次
let shellCache = null;
function loginEnv() {
  if (shellCache && Date.now() - shellCache.t < 30000) return shellCache.v;
  const v = {};
  try {
    const out = execFileSync(process.env.SHELL || '/bin/zsh', ['-ilc', "printf '__XK_ENV__'; env -0"], { encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] });
    const body = out.slice(out.indexOf('__XK_ENV__') + 10);
    for (const kv of body.split('\0')) { const i = kv.indexOf('='); if (i > 0) v[kv.slice(0, i)] = kv.slice(i + 1); }
  } catch {}
  shellCache = { v, t: Date.now() };
  return v;
}
// 启动时调用：把登录 shell 的 PATH 合进来，这样 claude、codex、node 这些 CLI 才找得到
function fixPath() {
  if (process.platform === 'win32') return;
  const p = loginEnv().PATH; if (!p) return;
  const have = new Set((process.env.PATH || '').split(':'));
  process.env.PATH = [...p.split(':').filter(x => x && !have.has(x)), ...(process.env.PATH || '').split(':')].filter(Boolean).join(':');
}

// 设置里填过的 key（加密存在本机，见 keystore.js）：同名的先用它
let keyStore = null;
function setKeyStore(ks) { keyStore = ks; }
function getEnv(name, scope = 'auto') {
  if (!name) return undefined;
  if (keyStore && keyStore.has(name)) { const v = keyStore.get(name); if (v) return v; }
  if (process.platform !== 'win32') return process.env[name] || (/^[A-Za-z_][A-Za-z0-9_]*$/.test(name) ? loginEnv()[name] : undefined);
  if (scope === 'user' || scope === 'system') return fromRegistry(scope, name);
  return process.env[name] || fromRegistry('user', name) || fromRegistry('system', name);
}
function clearEnvCache() { cache.clear(); shellCache = null; }

// 给 API 类连接用的两个通用字段
const keyFields = defaultEnv => [
  { key: 'apiKeyEnv', label: 'Key 的变量名', default: defaultEnv, env: true,
    tip: '这里只填变量名，不要填 key 本身。key 有两种放法：\n1. 直接在下面的「Key」里填，程序用系统自带的加密存在这台电脑上，不同步、不导出。\n2. 放进环境变量（适合已经设好的人）。设置方法：开始菜单搜"编辑系统环境变量"→ 环境变量 → 在"用户变量"或"系统变量"里新建，名字填这里的变量名，值填 key。\nMac：在 ~/.zshrc 里加一行 export 变量名="key"，保存后重开桌宠。' },
  { key: 'keyScope', label: '变量位置', type: 'select', default: 'auto',
    options: [['auto', '自动'], ['user', '只找用户变量'], ['system', '只找系统变量']],
    tip: '自动：先找用户变量，找不到再找系统变量。\n用户变量只对当前 Windows 账号有效，系统变量对所有账号有效。不确定就选"自动"。Mac 上这一项不起作用。' },
];
module.exports = { getEnv, clearEnvCache, keyFields, fixPath, setKeyStore };
