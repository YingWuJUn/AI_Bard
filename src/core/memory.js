// 记忆：只存在本机 <用户数据>/memory/<角色id>/。五层：人设/性格（角色包）→ 重点记忆 → 压缩记忆 → 日记 → 眼前的对话。
//   state.json   重点记忆、压缩记忆、最近对话、性格补丁、修改记录、审视简报
//   diary/       还没审视过的聊天原文，按日期一天一个 .jsonl
//   archive/     审视过的日记，按日期存放，不再发给模型
const fs = require('fs');
const path = require('path');

const RECENT = 40;  // 眼前的对话：最近 40 条（20 轮）
const SECTIONS = ['关于你', '我们之间的事', '我自己的经历', '你交代的规则'];

// 粗略估算 token：中日韩文字约 1.2 个/字，其他约 4 字符 1 个
function est(text) {
  const s = String(text || ''); let cjk = 0;
  for (const ch of s) if (/[　-鿿가-힯＀-￯]/.test(ch)) cjk++;
  return Math.ceil(cjk * 1.2 + (s.length - cjk) / 4);
}
const dayOf = t => { const d = new Date(t); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
const readJSON = (p, d) => { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return d; } };
const readLines = f => { try { return fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map(l => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean); } catch { return []; } };
const jsonlIn = dir => { try { return fs.readdirSync(dir).filter(f => f.endsWith('.jsonl')).sort(); } catch { return []; } };
const EMPTY = () => ({ core: [], compressed: '', recent: [], patches: [], changes: [], reviews: [], lastReview: 0 });

class Memory {
  constructor(dir) { this.root = dir; fs.mkdirSync(dir, { recursive: true }); }

  // gen：记忆被换掉（换角色、清空、遗忘）时加一。异步任务开始时记下来，提交前对一下，不一样就作废（issue #2 #11 #12）
  load(charId) {
    this.gen = (this.gen || 0) + 1;
    this.charId = charId;
    this.dir = path.join(this.root, charId);
    this.diaryDir = path.join(this.dir, 'diary');
    this.archiveDir = path.join(this.dir, 'archive');
    for (const d of [this.diaryDir, this.archiveDir]) fs.mkdirSync(d, { recursive: true });
    this.file = path.join(this.dir, 'state.json');
    this.data = { ...EMPTY(), ...readJSON(this.file, {}) };
    this.migrateOld();
    this.recount();
    return this;
  }
  // 旧版只有 <角色id>.json：档案 → 重点记忆「关于你」，摘要 → 压缩记忆，聊天记录 → 日记
  migrateOld() {
    const old = path.join(this.root, this.charId + '.json');
    if (!fs.existsSync(old)) return;
    const o = readJSON(old, {});
    if (o.profile) this.data.core.push({ id: uid(), section: '关于你', text: o.profile, by: 'her', t: Date.now() });
    if (o.summary) this.data.compressed = [this.data.compressed, o.summary].filter(Boolean).join('\n');
    for (const m of o.history || []) this.appendDiary({ role: m.role, content: m.content, t: m.t || Date.now() });
    this.data.recent = (o.history || []).slice(-RECENT).map(({ role, content, t }) => ({ role, content, t }));
    this.save();
    fs.renameSync(old, old + '.migrated');
  }
  save() { fs.writeFileSync(this.file, JSON.stringify(this.data, null, 2)); }
  recount() { this.diaryTokens = this.diaryDays().reduce((n, d) => n + this.readDiary(d).reduce((m, x) => m + est(x.content), 0), 0); }

  // ---------- 眼前的对话 + 日记 ----------
  add(role, content) {
    const m = { role, content, t: Date.now() };
    this.data.recent.push(m); this.data.recent = this.data.recent.slice(-RECENT);
    this.appendDiary(m); this.diaryTokens += est(content);
    this.save();
  }
  // 和别的桌宠聊的话：只进日记（审视时会读到），不进眼前的对话，免得和用户聊天时串台
  addPeer({ partner, content, mine }) {
    const m = mine ? { role: 'assistant', to: partner, content, t: Date.now() } : { role: 'peer', name: partner, content, t: Date.now() };
    this.appendDiary(m); this.diaryTokens += est(content);
  }
  // 聊天室里的一句（自己说的 mine，别人说的带名字；用户说的 name 为 null）
  addRoom({ topic, name, content, mine, summary }) {
    const m = mine ? { role: 'assistant', room: topic, content, t: Date.now() }
      : summary ? { role: 'room', room: topic, summary: true, content, t: Date.now() }
      : name ? { role: 'peer', room: topic, name, content, t: Date.now() } : { role: 'user', room: topic, content, t: Date.now() };
    this.appendDiary(m); this.diaryTokens += est(content);
  }
  // 看了一眼用户屏幕上的应用：只记她看到了什么（一句话），不存截图
  // 窗口标题可能带聊天对象、文件名等隐私，不落盘
  addObserve({ app, content }) {
    const m = { role: 'observe', app, content, t: Date.now() };
    this.appendDiary(m); this.diaryTokens += est(content);
  }
  // 撤回最后一条对话（"忘掉 xx"这句话本身不该留下）
  dropLast(role) {
    const i = this.data.recent.map(m => m.role).lastIndexOf(role); if (i < 0) return;
    const [m] = this.data.recent.splice(i, 1); this.save();
    const f = path.join(this.diaryDir, dayOf(m.t) + '.jsonl'), lines = readLines(f);
    const j = lines.map(x => x.t === m.t && x.content === m.content).lastIndexOf(true);
    if (j >= 0) { lines.splice(j, 1); fs.writeFileSync(f, lines.map(x => JSON.stringify(x) + '\n').join('')); }
    this.recount();
  }
  appendDiary(m) { fs.appendFileSync(path.join(this.diaryDir, dayOf(m.t) + '.jsonl'), JSON.stringify(m) + '\n'); }
  recent(n = RECENT) { return this.data.recent.slice(-n).map(({ role, content }) => ({ role, content })); }
  diaryDays() { return jsonlIn(this.diaryDir).map(f => f.slice(0, -6)); }
  readDiary(day) { return readLines(path.join(this.diaryDir, day + '.jsonl')); }

  // 审视完：日记移进归档
  // days：日期，或 { day, count }（只归档前 count 行；审视期间新写的行留在日记里）
  archiveDiary(days) {
    for (const x of days) {
      const d = typeof x === 'string' ? x : x.day;
      const src = path.join(this.diaryDir, d + '.jsonl'), dst = path.join(this.archiveDir, d + '.jsonl');
      try {
        const lines = fs.readFileSync(src, 'utf8').split('\n').filter(Boolean);
        const n = typeof x === 'string' ? lines.length : Math.min(x.count, lines.length);
        if (n) fs.appendFileSync(dst, lines.slice(0, n).join('\n') + '\n');
        if (n < lines.length) fs.writeFileSync(src, lines.slice(n).join('\n') + '\n'); else fs.rmSync(src, { force: true });
      } catch {}
    }
    this.recount();
  }
  archiveDays() { return jsonlIn(this.archiveDir).map(f => f.slice(0, -6)).reverse(); }
  readArchive(day) { return readLines(path.join(this.archiveDir, day + '.jsonl')); }
  searchArchive(q, limit = 100) {
    const out = []; if (!q) return out;
    for (const dir of [this.diaryDir, this.archiveDir]) {
      for (const f of jsonlIn(dir).reverse()) {
        for (const m of readLines(path.join(dir, f))) if (String(m.content).includes(q)) { out.push({ day: f.slice(0, -6), ...m }); if (out.length >= limit) return out; }
      }
    }
    return out;
  }
  // 自动删除 N 天前的归档（0 = 不删）
  purgeArchive(days) {
    if (!days) return 0;
    const cut = dayOf(Date.now() - days * 86400e3); let n = 0;
    for (const d of this.archiveDays()) if (d < cut) { fs.rmSync(path.join(this.archiveDir, d + '.jsonl'), { force: true }); n++; }
    return n;
  }

  // ---------- 重点记忆 ----------
  coreTokens() { return this.data.core.reduce((n, c) => n + est(c.text), 0); }
  coreText() {
    const secs = [...SECTIONS, ...new Set(this.data.core.map(c => c.section).filter(s => !SECTIONS.includes(s)))];
    return secs.map(s => { const items = this.data.core.filter(c => c.section === s); return items.length ? `【${s}】\n` + items.map(c => `- ${c.text}`).join('\n') : ''; }).filter(Boolean).join('\n') || '（还没有）';
  }
  // 记一条她做的修改，方便撤销
  log(op, before, after, extra = {}) {
    this.data.changes.unshift({ id: uid(), t: Date.now(), op, before: before ? { ...before } : null, after: after ? { ...after } : null, ...extra });
    this.data.changes = this.data.changes.slice(0, 500);
  }
  addCore(section, text, { by = 'her', reason = '', p } = {}) {
    const item = { id: uid(), section: SECTIONS.includes(section) ? section : '我们之间的事', text: String(text || '').trim(), by, t: Date.now() };
    if (!item.text) return null;
    this.data.core.push(item);
    if (by === 'her') this.log('add', null, item, { reason, p });
    this.save(); return item;
  }
  updateCore(id, text, { by = 'her', section, reason = '', p } = {}) {
    const c = this.data.core.find(x => x.id === id); if (!c) return null;
    if (by === 'her' && c.by === 'user') return null;  // 用户写的她不能改
    const before = { ...c }; c.text = String(text || '').trim(); c.t = Date.now();
    if (section && SECTIONS.includes(section)) c.section = section;
    if (by === 'user') c.by = 'user';
    if (by === 'her') this.log('update', before, c, { reason, p });
    this.save(); return c;
  }
  removeCore(id, { by = 'her', op = 'remove', reason = '', p } = {}) {
    const i = this.data.core.findIndex(x => x.id === id); if (i < 0) return null;
    const c = this.data.core[i];
    if (by === 'her' && c.by === 'user') return null;
    this.data.core.splice(i, 1);
    if (by === 'her') this.log(op, c, null, { reason, p });
    this.save(); return c;
  }
  undoChange(changeId) {
    const ch = this.data.changes.find(x => x.id === changeId); if (!ch || ch.undone) return false;
    if (ch.op === 'add') this.data.core = this.data.core.filter(c => c.id !== ch.after.id);
    else if (ch.op === 'update') { const c = this.data.core.find(x => x.id === ch.before.id); if (c) Object.assign(c, { text: ch.before.text, section: ch.before.section }); else this.data.core.push({ ...ch.before }); }
    else if (!this.data.core.some(c => c.id === ch.before.id)) this.data.core.push({ ...ch.before });  // remove / demote
    ch.undone = Date.now(); this.save(); return true;
  }

  // ---------- 性格补丁（申请 → 用户批准） ----------
  approvedPatches() { return this.data.patches.filter(p => p.status === 'approved'); }
  pendingPatches() { return this.data.patches.filter(p => p.status === 'pending'); }
  addRequest(r) { const p = { id: uid(), t: Date.now(), status: 'pending', ...r }; this.data.patches.unshift(p); this.save(); return p; }
  decide(id, status, to) {
    const p = this.data.patches.find(x => x.id === id); if (!p) return null;
    if (to) p.to = String(to).trim();
    p.status = status; p.decidedAt = Date.now(); this.save(); return p;
  }
  restoreOriginal() { for (const p of this.data.patches) if (p.status === 'approved') { p.status = 'reverted'; p.decidedAt = Date.now(); } this.save(); }

  // ---------- 遗忘 ----------
  forget(ids = [], keywords = []) {
    this.gen = (this.gen || 0) + 1;
    for (const id of ids) this.removeCore(id, { by: 'user' });
    const kws = keywords.filter(k => k && k.length >= 2);
    if (kws.length) {
      const hit = m => kws.some(k => String(m.content).includes(k));
      this.data.recent = this.data.recent.filter(m => !hit(m));
      for (const dir of [this.diaryDir, this.archiveDir]) {
        for (const f of jsonlIn(dir)) {
          const lines = readLines(path.join(dir, f)), keep = lines.filter(m => !hit(m));
          if (keep.length !== lines.length) fs.writeFileSync(path.join(dir, f), keep.map(m => JSON.stringify(m) + '\n').join(''));
        }
      }
    }
    this.save(); this.recount();
  }
  clear() { fs.rmSync(this.dir, { recursive: true, force: true }); this.load(this.charId); }
}
module.exports = { Memory, est, SECTIONS };
