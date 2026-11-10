// 角色包管理（AI大家族 →「角色包」）：列出全部角色包、导入 zip、导出 zip、删除自己的包。
// 内置包在 <程序>/characters（只读），用户的包在 <数据文件夹>/characters。导入的 zip 当成不可信：
// 只收角色包会用到的文件类型，路径不能跑出包文件夹，大小有上限；先解到临时文件夹，检查完再挪进去。
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');
const zip = require('./zip');
const { safeId, safeJoin } = require('./safe');
const licenses = require('./licenses');
const { packFiles } = require('./export');

const readJSON = (p, d) => { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return d; } };
const isObj = v => !!v && typeof v === 'object' && !Array.isArray(v);
const EXT = new Set(['.json', '.md', '.txt', '.png', '.jpg', '.jpeg', '.webp', '.gif']);
const SKIP = /(^|\/)(__MACOSX|\.DS_Store|Thumbs\.db|desktop\.ini)(\/|$)/i;

function licenseOf(dir, meta) {
  let text = ''; for (const f of ['LICENSE.md', 'LICENSE']) { try { text = fs.readFileSync(path.join(dir, f), 'utf8'); break; } catch {} }
  return licenses.detect(meta, text.slice(0, 4000));
}

// 一个包的概要（给管理页面看）
function info(dir, { builtin = false } = {}) {
  const meta = readJSON(path.join(dir, 'character.json'));
  if (!isObj(meta)) return null;
  const moods = isObj(meta.moods) ? meta.moods : {}, states = isObj(meta.states) ? meta.states : {};
  const avatarRel = moods[states.idle] || meta.reference || Object.values(moods)[0];
  const avatarFile = typeof avatarRel === 'string' ? safeJoin(dir, avatarRel) : null;
  const lic = licenseOf(dir, meta);
  return {
    id: path.basename(dir), name: String(meta.name || path.basename(dir)), version: String(meta.version || ''), author: String(meta.author || ''),
    description: String(meta.description || ''), builtin, license: lic, licenseName: licenses.label(lic), moods: Object.keys(moods).length,
    basedOn: isObj(meta.basedOn) ? { id: String(meta.basedOn.id || ''), name: String(meta.basedOn.name || '') } : null,
    avatar: avatarFile && fs.existsSync(avatarFile) ? pathToFileURL(avatarFile).href : null, dir,
  };
}

// 全部角色包。用户文件夹里和内置同名的会盖过内置（和 Characters.list 一样）
function list({ builtinDir, userDir }) {
  const seen = new Map();
  for (const [d, builtin] of [[userDir, false], [builtinDir, true]]) {
    let names = []; try { names = fs.readdirSync(d); } catch {}
    for (const id of names) {
      if (!safeId(id) || seen.has(id)) continue;
      const x = info(path.join(d, id), { builtin }); if (x) seen.set(id, x);
    }
  }
  return [...seen.values()];
}

// 读 zip，找出角色包的文件：character.json 在根目录，或者在唯一一层文件夹里（直接压缩文件夹的情况）
function unpack(buf) {
  const entries = zip.read(buf).map(e => ({ ...e, name: e.name.replace(/\\/g, '/').replace(/^\.\//, '') })).filter(e => !SKIP.test(e.name));
  const metas = entries.filter(e => /(^|\/)character\.json$/i.test(e.name)).sort((a, b) => a.name.split('/').length - b.name.split('/').length);
  if (!metas.length) throw new Error('zip 里没有 character.json，不像角色包');
  const prefix = metas[0].name.slice(0, -'character.json'.length);
  if (prefix.split('/').length > 2) throw new Error('character.json 藏得太深了：要放在 zip 根目录，或者只包一层文件夹');
  const files = [], skipped = [];
  for (const e of entries) {
    if (!e.name.startsWith(prefix)) { skipped.push(e.name); continue; }
    const rel = e.name.slice(prefix.length);
    const parts = rel.split('/');
    if (!rel || rel.startsWith('/') || /^[a-z]:/i.test(rel) || parts.some(p => !p || p === '.' || p === '..' || /[<>:"|?*\x00-\x1f]/.test(p))) throw new Error(`zip 里有不安全的路径：${e.name}`);
    if (!EXT.has(path.extname(rel).toLowerCase())) { skipped.push(rel); continue; }
    files.push({ rel, data: e.data });
  }
  let meta; try { meta = JSON.parse(files.find(f => f.rel === 'character.json').data.toString('utf8').replace(/^﻿/, '')); } catch { throw new Error('character.json 读不出来（不是正确的 JSON）'); }
  if (!isObj(meta)) throw new Error('character.json 格式不对');
  const folder = prefix.replace(/\/$/, '');
  return { meta, files, skipped, folder };
}

const pickId = (meta, folder) => (safeId(meta.id) ? meta.id : safeId(folder) ? folder : '');

// 看一眼 zip：是什么包、会不会和已有的重名（不写任何文件）
function preview(buf, { builtinDir, userDir }) {
  const { meta, files, skipped, folder } = unpack(buf);
  const id = pickId(meta, folder) || 'pack';
  const all = list({ builtinDir, userDir }), same = all.find(x => x.id === id);
  return { id, name: String(meta.name || id), version: String(meta.version || ''), author: String(meta.author || ''), licenseName: licenses.label(licenses.detect(meta, (files.find(f => /^LICENSE(\.md)?$/i.test(f.rel)) || { data: Buffer.alloc(0) }).data.toString('utf8').slice(0, 4000))),
    files: files.length, skipped: skipped.length, conflict: same ? { builtin: same.builtin, name: same.name } : null };
}

// 导入。mode：'new'（重名就另起一个 id，默认）/ 'replace'（替换同名的用户包；内置包不能替换）
function importZip(buf, { builtinDir, userDir, mode = 'new' }) {
  const { meta, files, folder } = unpack(buf);
  const all = list({ builtinDir, userDir }), taken = new Set(all.map(x => x.id));
  let id = pickId(meta, folder) || 'pack';
  const same = all.find(x => x.id === id);
  if (same && mode === 'replace' && same.builtin) throw new Error('内置角色包不能被替换，选「另存一份」吧');
  if (same && mode !== 'replace') { const base = id.replace(/-\d+$/, ''); for (let i = 2; taken.has(id); i++) id = `${base}-${i}`; }
  fs.mkdirSync(userDir, { recursive: true });
  const tmp = path.join(userDir, `.import-${Date.now().toString(36)}-${process.pid}`);
  try {
    for (const f of files) {
      const to = safeJoin(tmp, f.rel); if (!to) throw new Error(`zip 里有不安全的路径：${f.rel}`);
      fs.mkdirSync(path.dirname(to), { recursive: true }); fs.writeFileSync(to, f.data);
    }
    meta.id = id;
    fs.writeFileSync(path.join(tmp, 'character.json'), JSON.stringify(meta, null, 2));
    const dest = path.join(userDir, id);
    if (fs.existsSync(dest)) { if (mode !== 'replace') throw new Error('同名的角色包已经有了'); fs.rmSync(dest, { recursive: true, force: true }); }
    fs.renameSync(tmp, dest);
    return { id, name: String(meta.name || id), dir: dest };
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}

// 打包成 zip：只带 character.json 里提到的文件和许可、说明（和导出一样，草稿和备份不带）
function exportZip(dir) {
  const meta = readJSON(path.join(dir, 'character.json'));
  if (!isObj(meta)) throw new Error('这个角色包的 character.json 读不出来');
  const rels = [...new Set(['character.json', ...packFiles(dir, meta)])];
  return zip.write(rels.map(rel => ({ name: rel.replace(/\\/g, '/'), data: fs.readFileSync(path.join(dir, rel)) })));
}

// 删除用户自己的包（内置包删不了）
function remove(userDir, id) {
  if (!safeId(id)) throw new Error('角色包 id 不对');
  const dir = safeJoin(userDir, id);
  if (!dir || !fs.existsSync(path.join(dir, 'character.json'))) throw new Error('只能删除自己导入或做的角色包');
  fs.rmSync(dir, { recursive: true, force: true });
  return true;
}

module.exports = { list, info, preview, importZip, exportZip, remove, licenseOf, unpack };
