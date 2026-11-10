// 文件和路径的安全小工具：id 检查、路径不能跑出指定文件夹（包括经过符号链接）、原子写入、读坏文件时保留现场。
// 不依赖 Electron，方便在 Node 里单测。
const fs = require('fs');
const path = require('path');

// 角色包 id、档案 id 这类要拼进路径的名字：字母数字（含中文）开头，后面可以有 _ . -，不能有路径分隔符，也不能是 . 或 ..
const ID_RE = /^[\p{L}\p{N}][\p{L}\p{N}_.-]{0,63}$/u;
const safeId = id => typeof id === 'string' && ID_RE.test(id) && !id.includes('..');

// 对象路径里不能出现的键（会改到原型上）
const BAD_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const badKey = k => BAD_KEYS.has(k);

// rel 拼到 root 下面之后还在 root 里面才返回完整路径，否则返回 null（只看字符串，不看符号链接）
function within(root, rel) {
  if (typeof rel !== 'string' || !rel || rel.includes('\0') || path.isAbsolute(rel)) return null;
  const base = path.resolve(root), full = path.resolve(base, rel);
  return full.startsWith(base + path.sep) ? full : null;
}

// 真实路径：文件还不存在时，取最近一层已存在的上级的真实路径再拼回去
function realOf(p) {
  let cur = path.resolve(p); const rest = [];
  for (;;) {
    try { return path.join(fs.realpathSync.native(cur), ...rest.reverse()); } catch {}
    const up = path.dirname(cur);
    if (up === cur) return path.resolve(p);
    rest.push(path.basename(cur)); cur = up;
  }
}
// full 的真实位置是不是还在 root 的真实位置里面（防符号链接、Windows 目录联接把路径带到外面）
function realInside(root, full) {
  const r = realOf(root), f = realOf(full);
  return f === r || f.startsWith(r + path.sep);
}
// 沿路有没有符号链接 / 目录联接（从 root 往下到 full，每一级都看）
function hasLink(root, full) {
  const base = path.resolve(root), rel = path.relative(base, path.resolve(full));
  if (rel.startsWith('..') || path.isAbsolute(rel)) return true;
  let cur = base;
  for (const part of rel.split(path.sep).filter(Boolean)) {
    cur = path.join(cur, part);
    let st; try { st = fs.lstatSync(cur); } catch { return false; }   // 还不存在的那一段不会是链接
    if (st.isSymbolicLink()) return true;
  }
  return false;
}
// 常用组合：rel 在 root 里面，而且真实位置也在里面。返回完整路径或 null
function safeJoin(root, rel) {
  const full = within(root, rel);
  return full && realInside(root, full) ? full : null;
}

// 先写临时文件再改名：断电、进程被杀也不会留下写了一半的文件
function writeAtomic(file, data) {
  const tmp = `${file}.${process.pid}.${Date.now().toString(36)}.tmp`;
  try { fs.writeFileSync(tmp, data); fs.renameSync(tmp, file); }
  catch (e) { try { fs.rmSync(tmp, { force: true }); } catch {} throw e; }
}

// 读坏了的文件留在原地改个名，不悄悄当成新用户。problems 里记着这次启动发现的坏文件，界面上会提醒
const problems = [];
// 读 JSON：文件不存在 → fallback；内容坏了 → 把坏文件另存成 <名字>.corrupt-<时间>，记一条，返回 fallback
function readJSON(file, fallback, { what = '' } = {}) {
  let txt;
  try { txt = fs.readFileSync(file, 'utf8'); } catch { return fallback; }
  try { return JSON.parse(txt.replace(/^\uFEFF/, '')); }
  catch (e) {
    const keep = `${file}.corrupt-${Date.now().toString(36)}`;
    try { fs.copyFileSync(file, keep); } catch {}
    problems.push({ file, keep, what: what || path.basename(file) });
    console.error(`[数据] ${file} 读不出来（${e.message}），原文件另存为 ${keep}`);
    return fallback;
  }
}

// 写进日志、存进文件之前：把看起来像密钥的东西盖掉，太长的截短
function redact(text, max = 300) {
  let s = String(text == null ? '' : text);
  s = s.replace(/\b(sk|rk|pk|key|xai|gsk|AIza)[-_A-Za-z0-9]{16,}\b/g, '$1…（已隐藏）')
    .replace(/(authorization|x-api-key|api[-_]?key|token|secret|password)(["'\s:=]+)(bearer\s+)?[^\s"',;]{8,}/gi, '$1$2（已隐藏）');
  return s.length > max ? s.slice(0, max) + '…' : s;
}

module.exports = { safeId, badKey, within, realInside, hasLink, safeJoin, writeAtomic, readJSON, problems, redact };
