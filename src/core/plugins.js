// 插件：放在 <用户数据>/plugins/<名字>/，里面有 plugin.json 和入口 JS。
// 插件跑在主进程里。自带插件直接信任；外部插件要先经 AI 审查、你看过报告点「信任」才运行（决策 #77），
// 而且只能用 plugin.json 里 permissions 声明过的接口。插件文件一改就要重新审。
// 自带插件可以是「一个插件装几个部件」（plugin.json 里写 parts）：比如「语音」里有朗读、语音助手、Echo。
// 每个部件在自己的子文件夹里，有自己的 id：数据文件夹、设置页、页面调用、插件记忆都按部件 id 走，
// 所以几个插件合成一个时用户的数据不用搬；可以整个停用，也可以只停其中一个部件。
const fs = require('fs');
const path = require('path');
const review = require('./plugin-review');
const { safeId, safeJoin, hasLink } = require('./safe');
const OFF = '外部插件的总开关没开（在这一页最上面）';
const STATUS = { none: '新插件：先让 AI 审查', stale: '插件文件改过了，要重新审查', rejected: 'AI 没法审这个插件，不能运行', reviewed: '审查完了，看过报告后勾选信任，重启生效', trusted: '已信任，重启后生效' };

class Plugins {
  constructor({ dirs, settings, makeApi, builtinDir, reviewsFile }) {
    this.dirs = dirs; this.builtinDir = builtinDir; this.settings = settings; this.makeApi = makeApi; this.reviewsFile = reviewsFile;
    this.loaded = []; this.menuItems = []; this.handlers = {}; this.pages = []; this.rpc = {};
    this.menuGroup = new Map();   // 菜单项 → 它那个插件的菜单分组名（plugin.json 的 menu），右键和托盘菜单里收成一个子菜单
  }
  scan() {
    const out = [], seen = new Set();
    // 自带的插件组（games、speech、family 这种，里面分几个部件）的 id 留给自带的：0.2 之前没有这几个 id，
    // 用户文件夹里碰巧有个同名的外部插件的话，不能让它把整组自带功能（跑团、爬塔、星露谷…）挤掉。
    // 部件自己的 id（spire、tts…）还是老规矩：用户文件夹里有同名的，用用户的
    const groups = new Set();
    try {
      for (const name of fs.readdirSync(this.builtinDir)) {
        try { const m = JSON.parse(fs.readFileSync(path.join(this.builtinDir, name, 'plugin.json'), 'utf8').replace(/^﻿/, '')); if (Array.isArray(m.parts) && m.parts.length) groups.add(m.id || name); } catch {}
      }
    } catch {}
    for (const d of this.dirs) {
      try {
        for (const name of fs.readdirSync(d)) {
          const dir = path.join(d, name), manifest = path.join(dir, 'plugin.json');
          if (!fs.existsSync(manifest)) continue;
          try {
            const m = JSON.parse(fs.readFileSync(manifest, 'utf8').replace(/^﻿/, '')), id = m.id || name;
            if (d !== this.builtinDir && groups.has(id)) { console.error('插件 id 和自带的插件组重名，跳过', dir); continue; }
            if (seen.has(id)) { console.error('插件 id 重复，跳过', dir); continue; }  // 同名插件只加载第一个（用户文件夹优先）
            const builtin = d === this.builtinDir, parts = builtin ? this.partsOf(m, dir, seen) : null;
            seen.add(id); out.push({ ...m, id, dir, builtin, parts, permissions: review.declared(parts ? { permissions: [...(m.permissions || []), ...parts.flatMap(x => x.permissions)] } : m) });
          } catch {}
        }
      } catch {}
    }
    return out;
  }
  // 部件（只有自带插件能分）：id 像样、文件夹在插件里面、没和别的插件重名的才算
  partsOf(m, dir, seen) {
    if (!Array.isArray(m.parts) || !m.parts.length) return null;
    const out = [];
    for (const x of m.parts) {
      const sub = x && safeId(x.id) && typeof x.dir === 'string' ? safeJoin(dir, x.dir) : null;
      if (!sub || seen.has(x.id) || x.id === m.id) { console.error('插件部件写得不对或 id 重复，跳过', dir, x && x.id); continue; }
      seen.add(x.id); out.push({ id: x.id, name: String(x.name || x.id), description: String(x.description || ''), dir: sub, main: typeof x.main === 'string' && x.main ? x.main : 'index.js', permissions: review.declared(x) });
    }
    return out;
  }
  // 审查记录只存在这台电脑上（不同步）：{ 插件id: { report, trustedHash } }
  reviews() { try { return JSON.parse(fs.readFileSync(this.reviewsFile, 'utf8')); } catch { return {}; } }
  saveReviews(all) { if (!this.reviewsFile) return; const tmp = this.reviewsFile + '.tmp'; fs.writeFileSync(tmp, JSON.stringify(all, null, 1)); fs.renameSync(tmp, this.reviewsFile); }
  // 外部插件现在的审查状态：none 没审过 / stale 审过但文件改了 / reviewed 审过等信任 / rejected 没法审 / trusted 已信任
  reviewState(p, all = this.reviews()) {
    if (p.builtin) return { state: 'builtin' };
    // 每次都重新查一遍「没法审」的情况，不只比指纹：信任之后再塞进来 node_modules、快捷方式、看不清的代码，一样不能运行
    const fp = review.fingerprint(p.dir), hash = fp.hash, rec = all[p.id], rep = rec && rec.report;
    const main = this.entry(p);
    const problems = [...fp.problems, ...(main ? [] : ['入口文件不在插件自己的文件夹里（或者是快捷方式）'])];
    if (problems.length) return { state: 'rejected', hash, report: { ...(rep || {}), hash, rejected: true, problems, risk: 'high', summary: '没法审：' + problems[0], does: [], uses: [], undeclared: [], suspicious: [], declared: p.permissions || [], staticNotes: (rep && rep.staticNotes) || [], reason: '代码看不清、带着没法审的东西，或者入口不对，不能信任。' } };
    if (!rep) return { state: 'none', hash };
    if (rep.hash !== hash) return { state: 'stale', hash, report: rep };
    if (rep.rejected) return { state: 'rejected', hash, report: rep };
    return { state: rec.trustedHash === hash ? 'trusted' : 'reviewed', hash, report: rep };
  }
  // 入口文件：必须是插件文件夹里面的普通文件（不能用 ../ 指到外面，也不能是符号链接），而且在审查读过的文件里
  entry(p) {
    const rel = typeof p.main === 'string' && p.main ? p.main : 'index.js', full = safeJoin(p.dir, rel);
    if (!full || hasLink(p.dir, full) || !/\.(c|m)?js$/i.test(full)) return null;
    try { return fs.statSync(full).isFile() ? full : null; } catch { return null; }
  }
  loadAll() {
    const { disabled = [], approved = [], allowExternal = false } = this.settings.get('plugins'), all = this.reviews();
    for (const p of this.scan()) {
      const rs = this.reviewState(p, all);
      p.review = rs;
      const trusted = p.builtin || (allowExternal && approved.includes(p.id) && rs.state === 'trusted');
      p.enabled = !disabled.includes(p.id) && trusted;
      if (!p.builtin && !trusted) p.status = !allowExternal && rs.state === 'trusted' ? OFF : STATUS[rs.state];
      else if (p.parts) this.loadParts(p, disabled);
      else if (p.enabled) {
        try {
          let api = this.makeApi(p, this);
          if (!p.builtin) api = review.restrict(api, p.permissions, p.id);
          const main = p.builtin ? path.join(p.dir, p.main || 'index.js') : this.entry(p);
          if (!main) throw new Error('入口文件不对');
          const mod = require(main); (mod.activate || mod)(api); p.status = '已加载';
        } catch (e) { p.status = '加载失败：' + e.message; console.error(e); }
      } else if (!p.status) p.status = '已停用';
      this.loaded.push(p);
    }
  }
  // 一个插件里的几个部件：各自拿自己的接口（id、文件夹是部件的），一个出错不连累别的
  loadParts(p, disabled) {
    for (const x of p.parts) {
      x.enabled = p.enabled && !disabled.includes(x.id);
      if (!x.enabled) { x.status = '已停用'; continue; }
      try {
        const api = this.makeApi({ id: x.id, name: x.name, dir: x.dir, builtin: true, group: { id: p.id, name: p.name, icon: p.icon || 'puzzle' }, menu: typeof p.menu === 'string' ? p.menu : '' }, this);
        const mod = require(path.join(x.dir, x.main)); (mod.activate || mod)(api); x.status = '已加载';
      } catch (e) { x.status = '加载失败：' + e.message; console.error(e); }
    }
    const bad = p.parts.filter(x => x.status.startsWith('加载失败'));
    p.status = !p.enabled ? '已停用' : bad.length ? bad.map(x => `${x.name}${x.status}`).join('；') : p.parts.some(x => x.enabled) ? '已加载' : '已停用';
  }
  // 让 AI 审一个外部插件，存下报告（不自动信任）
  async review(id, models, { strong = false } = {}) {
    const p = this.loaded.find(x => x.id === id);
    if (!p || p.builtin) throw new Error('只有外部插件需要审查');
    if (!models.isSet('chat')) throw new Error('要先接一个语言模型才能审查插件（设置 →「连接」和「模型」）');
    const manifest = JSON.parse(fs.readFileSync(path.join(p.dir, 'plugin.json'), 'utf8').replace(/^﻿/, ''));
    const report = await review.review({ dir: p.dir, manifest, models, strong });
    const all = this.reviews(); all[id] = { ...(all[id] || {}), report }; this.saveReviews(all);
    p.review = this.reviewState(p, all); if (!p.enabled) p.status = STATUS[p.review.state];
    return report;
  }
  // 信任：只有审过、文件没再改、不是"没法审"的才行；高风险要 confirmHigh
  trust(id, { confirmHigh = false } = {}) {
    const p = this.loaded.find(x => x.id === id);
    if (!p || p.builtin) return { ok: true };
    const all = this.reviews(), rs = this.reviewState(p, all);
    if (rs.state === 'none' || rs.state === 'stale') return { ok: false, error: '要先让 AI 审查（文件改过也要重新审）' };
    if (rs.state === 'rejected') return { ok: false, error: 'AI 没法审这个插件，不能信任' };
    if (rs.report.risk === 'high' && !confirmHigh) return { ok: false, needConfirm: true, error: '高风险插件要再确认一次' };
    all[id] = { ...all[id], trustedHash: rs.hash }; this.saveReviews(all);
    p.review = this.reviewState(p, all); if (!p.enabled) p.status = STATUS[p.review.state];
    return { ok: true };
  }
  on(ev, fn) { (this.handlers[ev] = this.handlers[ev] || []).push(fn); }
  emit(ev, data) { for (const fn of this.handlers[ev] || []) { try { fn(data); } catch (e) { console.error('插件事件出错', ev, e); } } }
}
module.exports = { Plugins };
