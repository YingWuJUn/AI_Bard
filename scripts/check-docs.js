// 文档和代码对不对得上。文档里写错的东西比没写更糟：人和 AI 都会照着错的做。
// node scripts/check-docs.js
//
// 1. 文档里提到的仓库文件（src/… plugins/… scripts/… docs/… mods/…）要真的存在。
// 2. docs/PLUGINS.md 的接口说明和插件真正拿到的 api 两边一致：代码里有、文档没写的，文档里写了、代码里没有的，都报出来。
// 3. docs/PLUGINS.md 的权限表和 src/core/plugin-review.js 的 PERMS / GATES 一致。
// 4. 代码注释里引用的「决策 #N」都在 DECISIONS.md 里；package.json 的版本号写进了 CHANGELOG。
// 5. AGENTS.md（每次都会整份进智能体的上下文）不超过预算，里面写的 npm 命令都存在。
const fs = require('fs'), path = require('path'), os = require('os'), { execFileSync } = require('child_process');
const ROOT = path.join(__dirname, '..');
const AGENTS_BUDGET = 4096;   // 字节。超了先想想哪句能变成检查脚本
const read = f => fs.readFileSync(path.join(ROOT, f), 'utf8');
const problems = [];
const bad = (file, msg) => problems.push(`${file}  ${msg}`);

const tracked = (() => { try { return execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard'], { cwd: ROOT, encoding: 'utf8' }).split('\n').filter(Boolean); } catch { return []; } })();
// CHANGELOG 是历史记录，提到后来删掉的文件是正常的
const DOCS = tracked.filter(f => /\.md$/i.test(f) && f !== 'CHANGELOG.md' && !f.startsWith('characters/'));

// ---------- 1. 提到的文件存在 ----------
const PATH_RE = /(?<![\w/.-])((?:src|plugins|scripts|docs|mods|assets)\/[\w\-./]*[\w-])/g;
for (const f of DOCS) {
  const s = read(f);
  for (const m of s.matchAll(PATH_RE)) {
    const p = m[1].replace(/[.,;:]+$/, '');
    if (/[<>*{}…]/.test(s.slice(m.index, m.index + m[0].length + 1))) continue;   // 占位：plugins/<插件名>/、scripts/test-*.js
    const cands = [path.join(ROOT, p), path.join(ROOT, path.dirname(f), p)];
    if (!cands.some(c => fs.existsSync(c))) bad(`${f}:${s.slice(0, m.index).split('\n').length}`, `提到的 ${p} 不存在`);
  }
}

// ---------- 2. 插件 api 和文档一致 ----------
{
  const Module = require('module'), load0 = Module._load;
  const stub = new Proxy(function () {}, { get: (t, k) => (k === 'getPath' ? () => os.tmpdir() : stub), apply: () => stub });
  Module._load = function (r, ...a) { return r === 'electron' ? stub : load0.call(this, r, ...a); };
  let api, handle;
  try {
    const ctx = require('../src/app/ctx'); ctx.UD = () => os.tmpdir();
    const P = require('../src/app/plugin-api');
    api = P.makePluginApi({ id: 'doc-check', dir: ROOT, name: 'x' }, { menuItems: [], on() {}, emit() {}, pages: [], rpc: {} });
    handle = P.handleOf({ id: 'main', isMain: true, characters: {}, brain: {}, memory: {}, models: {}, profile: () => ({}), name: () => '', settings: { get: () => ({}) }, win: null });
  } finally { Module._load = load0; }
  const doc = read('docs/PLUGINS.md');
  // 文档里点名的接口：api.xxx 和 api.xxx.yyy；桌宠句柄和 api.desktop 的写在各自的段落里
  const named = new Set([...doc.matchAll(/\bapi\.([A-Za-z_]\w*)/g)].map(m => m[1]));
  // 刻意不写进文档的：程序内部或只给自带插件用的
  const INTERNAL = new Set(['id', 'dir', 'setQuiet', 'quietWhy', 'setMenuToggles', 'models', 'lan', 'actAs']);
  for (const k of Object.keys(api)) if (!named.has(k) && !INTERNAL.has(k)) bad('docs/PLUGINS.md', `api.${k} 在代码里有，文档没写（不想公开就加进 check-docs.js 的 INTERNAL）`);
  const real = new Set([...Object.keys(api), ...Object.getOwnPropertyNames(api)]);
  for (const k of named) if (!real.has(k)) bad('docs/PLUGINS.md', `文档写了 api.${k}，代码里没有`);
  // 桌宠句柄：文档「桌宠句柄」那几段列的名字（`name(` 或 `name`）
  const hsec = doc.slice(doc.indexOf('**桌宠句柄**'), doc.indexOf('## 桌面'));
  const hnamed = new Set([...hsec.matchAll(/`([a-zA-Z]\w*)(?:\(|`)/g)].map(m => m[1]).filter(k => !['true', 'false', 'null'].includes(k)));
  for (const line of doc.split('\n').filter(l => /^- 桌宠句柄/.test(l))) for (const m of line.matchAll(/`([a-zA-Z]\w*)\(/g)) hnamed.add(m[1]);
  const HANDLE_INTERNAL = new Set(['activity', 'avatarData', 'isMain', 'id']);
  for (const k of Object.keys(handle)) if (!hnamed.has(k) && !HANDLE_INTERNAL.has(k)) bad('docs/PLUGINS.md', `桌宠句柄的 ${k} 在代码里有，文档没写`);
  const hreal = new Set(Object.getOwnPropertyNames(handle));
  for (const k of hnamed) if (!hreal.has(k) && !['idle', 'happy', 'talk', 'think', 'drag', 'sleep', 'hop', 'walk', 'jump', 'fall', 'instant', 'left', 'right', 'mine', 'text', 'say', 'mood', 'style', 'speed', 'partner', 'history', 'content', 'app', 'title', 'image', 'use', 'observation', 'remembered'].includes(k)) bad('docs/PLUGINS.md', `文档的桌宠句柄写了 ${k}，代码里没有`);
  // api.desktop 表
  const dsec = doc.slice(doc.indexOf('## 桌面'), doc.indexOf('## 插件自己的窗口'));
  const dnamed = new Set([...dsec.matchAll(/^\| ([^|]*)\|/gm)].flatMap(r => [...r[1].matchAll(/`(\w+)\(/g)].map(m => m[1])));
  for (const k of Object.keys(api.desktop)) if (!dnamed.has(k)) bad('docs/PLUGINS.md', `api.desktop.${k} 在代码里有，文档没写`);
  for (const k of dnamed) if (!(k in api.desktop)) bad('docs/PLUGINS.md', `文档写了 api.desktop.${k}，代码里没有`);
}

// ---------- 3. 权限表 ----------
{
  const { PERMS } = require('../src/core/plugin-review');
  const src = read('src/core/plugin-review.js');
  const GATES = Function(`return ${/const GATES = (\{[^\n]*\});/.exec(src)[1]}`)();
  const doc = read('docs/PLUGINS.md');
  const rows = [...doc.matchAll(/^\| (`[a-z]+`(?: \/ `[a-z]+`)*) \| ([^\n]*)\|$/gm)];
  const inTable = new Map();
  for (const r of rows) for (const p of r[1].matchAll(/`([a-z]+)`/g)) inTable.set(p[1], r[2]);
  for (const p of Object.keys(PERMS)) if (!inTable.has(p)) bad('docs/PLUGINS.md', `权限 ${p} 不在权限表里`);
  for (const p of inTable.keys()) if (!PERMS[p]) bad('docs/PLUGINS.md', `权限表写了 ${p}，代码里没有这个权限`);
  for (const [p, keys] of Object.entries(GATES)) for (const k of keys) if (inTable.has(p) && !inTable.get(p).includes(`api.${k}`)) bad('docs/PLUGINS.md', `权限 ${p} 管着 api.${k}，表里那一行没写`);
}

// ---------- 3b. 代码注释里引用的决策编号都在 DECISIONS.md 里；版本号写进了 CHANGELOG ----------
{
  const dec = read('DECISIONS.md');
  const have = new Set([...dec.matchAll(/#(\d+)\b/g)].map(m => m[1]));
  for (const f of tracked.filter(f => /^(src|plugins|scripts)\/.*\.(js|html|py)$/.test(f))) {
    const s = read(f);
    for (const m of s.matchAll(/(?<!原)(?:DECISIONS|决策)\s*#(\d+)/g)) if (!have.has(m[1])) bad(`${f}:${s.slice(0, m.index).split('\n').length}`, `引用的决策 #${m[1]} 在 DECISIONS.md 里找不到`);
  }
  const v = require('../package.json').version;
  if (!read('CHANGELOG.md').includes(v.replace(/-beta$/, ''))) bad('CHANGELOG.md', `package.json 的版本 ${v} 在 CHANGELOG 里没有`);
}

// ---------- 4. AGENTS.md ----------
if (fs.existsSync(path.join(ROOT, 'AGENTS.md'))) {
  const s = read('AGENTS.md'), size = Buffer.byteLength(s);
  if (size > AGENTS_BUDGET) bad('AGENTS.md', `${size} 字节，超过预算 ${AGENTS_BUDGET}：它每次都整份进上下文，先看哪句能变成检查脚本`);
  const scripts = require('../package.json').scripts || {};
  for (const m of s.matchAll(/npm (?:run )?([\w:-]+)/g)) if (!['install', 'ci', 'run'].includes(m[1]) && !scripts[m[1]] && m[1] !== 'test') bad('AGENTS.md', `npm ${m[1]} 在 package.json 里没有`);
  if (/npm test/.test(s) && !scripts.test) bad('AGENTS.md', 'npm test 在 package.json 里没有');
}

if (require.main === module) {
  for (const p of problems) console.log('✗ ' + p);
  console.log(problems.length ? `\n${problems.length} 处文档和代码对不上` : '文档和代码对得上');
  process.exit(problems.length ? 1 : 0);
}
module.exports = { problems };
