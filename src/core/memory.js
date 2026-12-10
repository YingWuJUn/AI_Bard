// 记忆：只存在本机 <用户数据>/memory/<角色id>/。五层：人设/性格（角色包）→ 重点记忆 → 模糊记忆 → 日记 → 对话记录。
//   state.json   重点记忆、模糊记忆、最近对话、性格补丁、修改记录、审视简报
//   diary/       还没审视过的聊天原文，按日期一天一个 .jsonl
//   archive/     审视过的日记，按日期存放，不再发给模型
//   plugins/     插件记忆：她在插件里的经历（爬塔心得和复盘、直播日记、跑团结局…），一个插件一个 <插件id>.json，设置「角色与成长」里能看
const fs = require('fs');
const path = require('path');
const safe = require('./safe');
const { writeAtomic } = safe;

const RECENT = 40;  // 对话记录：最近 40 条（20 轮）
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
const parse = l => { try { return JSON.parse(l); } catch { return null; } };
const parses = l => !!parse(l);
const readLines = f => { try { return fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map(parse).filter(Boolean); } catch { return []; } };
const jsonlIn = dir => { try { return fs.readdirSync(dir).filter(f => f.endsWith('.jsonl')).sort(); } catch { return []; } };
// 插件记忆的上限：一页最多几栏、一栏几条、一条多长
const MAX_SECTIONS = 12, MAX_ITEMS = 80, MAX_ITEM = 600, MAX_BRIEF = 400;
const clip = (x, n) => String(x == null ? '' : x).replace(/[\u0000-\u0008\u000b-\u001f]/g, '').trim().slice(0, n);
function cleanNote(n) {
  const sections = (Array.isArray(n.sections) ? n.sections : []).filter(s => s && typeof s === 'object')
    .map(s => ({ title: clip(s.title, 40), items: (Array.isArray(s.items) ? s.items : []).map(x => clip(x, MAX_ITEM)).filter(Boolean).slice(0, MAX_ITEMS) }))
    .filter(s => s.title && s.items.length).slice(0, MAX_SECTIONS);
  return { id: n.id, title: clip(n.title, 40) || n.id, t: Number(n.t) || 0, brief: clip(n.brief, MAX_BRIEF),
    keywords: (Array.isArray(n.keywords) ? n.keywords : []).map(k => clip(k, 20)).filter(Boolean).slice(0, 10), sections };
}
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
    this.pluginsDir = path.join(this.dir, 'plugins');
    for (const d of [this.diaryDir, this.archiveDir, this.pluginsDir]) fs.mkdirSync(d, { recursive: true });
    this.file = path.join(this.dir, 'state.json');
    // 文件坏了不当成"没有记忆"悄悄重来：坏文件另存一份（safe.readJSON 会记下来，界面上提醒）
    const raw = safe.readJSON(this.file, {}, { what: `${charId} 的记忆` });
    this.data = { ...EMPTY(), ...(raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}) };
    for (const k of ['core', 'recent', 'patches', 'changes', 'reviews']) if (!Array.isArray(this.data[k])) this.data[k] = [];
    this.migrateOld();
    this.recount();
    return this;
  }
  // 旧版只有 <角色id>.json：档案 → 重点记忆「关于你」，摘要 → 模糊记忆，聊天记录 → 日记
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
  save() { writeAtomic(this.file, JSON.stringify(this.data, null, 2)); }
  recount() { this.diaryTokens = this.diaryDays().reduce((n, d) => n + this.readDiary(d).reduce((m, x) => m + est(x.content), 0), 0); }

  // ---------- 对话记录 + 日记 ----------
  add(role, content) {
    const m = { role, content, t: Date.now() };
    this.data.recent.push(m); this.data.recent = this.data.recent.slice(-RECENT);
    this.appendDiary(m); this.diaryTokens += est(content);
    this.save();
  }
  // 和别的桌宠聊的话：只进日记（审视时会读到），不进对话记录，免得和用户聊天时串台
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
    if (j >= 0) { lines.splice(j, 1); writeAtomic(f, lines.map(x => JSON.stringify(x) + '\n').join('')); }
    this.recount();
  }
  // 删掉一句话（记忆查看里点的删除）：对话记录、日记、归档里时间和内容都对得上的那一条
  /** @param {{ t?: number, content?: string }} [entry] */
  removeEntry({ t, content } = {}) {
    if (!Number.isFinite(t) || typeof content !== 'string') return 0;
    let n = 0;
    const i = this.data.recent.findIndex(m => m.t === t && m.content === content);
    if (i >= 0) { this.data.recent.splice(i, 1); this.save(); n++; }
    for (const dir of [this.diaryDir, this.archiveDir]) {
      const f = path.join(dir, dayOf(t) + '.jsonl'), lines = readLines(f), j = lines.findIndex(x => x.t === t && x.content === content);
      if (j >= 0) { lines.splice(j, 1); writeAtomic(f, lines.map(x => JSON.stringify(x) + '\n').join('')); n++; }
    }
    if (n) { this.gen = (this.gen || 0) + 1; this.recount(); }
    return n;
  }
  // 模糊记忆：用户手动改
  setCompressed(text) { this.data.compressed = String(text || '').trim().slice(0, 200000); this.save(); }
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
        // count 是审视读到的条数（readDiary 跳过了坏行）：按好行数，夹在中间的坏行一起挪走，不然会少挪、下次重复审视
        let n = lines.length;
        if (typeof x !== 'string') { let ok = 0; n = 0; while (n < lines.length && ok < x.count) { if (parses(lines[n])) ok++; n++; } }
        if (n) fs.appendFileSync(dst, lines.slice(0, n).join('\n') + '\n');
        if (n < lines.length) writeAtomic(src, lines.slice(n).join('\n') + '\n'); else fs.rmSync(src, { force: true });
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
  /** @param {string} section @param {string} text @param {{ by?: string, reason?: string, p?: number }} [o] */
  addCore(section, text, { by = 'her', reason = '', p } = {}) {
    const item = { id: uid(), section: SECTIONS.includes(section) ? section : '我们之间的事', text: String(text || '').trim(), by, t: Date.now() };
    if (!item.text) return null;
    this.data.core.push(item);
    if (by === 'her') this.log('add', null, item, { reason, p });
    this.save(); return item;
  }
  /** @param {string} id @param {string} text @param {{ by?: string, section?: string, reason?: string, p?: number }} [o] */
  updateCore(id, text, { by = 'her', section, reason = '', p } = {}) {
    const c = this.data.core.find(x => x.id === id); if (!c) return null;
    if (by === 'her' && c.by === 'user') return null;  // 用户写的她不能改
    const before = { ...c }; c.text = String(text || '').trim(); c.t = Date.now();
    if (section && SECTIONS.includes(section)) c.section = section;
    if (by === 'user') c.by = 'user';
    if (by === 'her') this.log('update', before, c, { reason, p });
    this.save(); return c;
  }
  /** @param {string} id @param {{ by?: string, op?: string, reason?: string, p?: number }} [o] */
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
    // 已经让她忘掉的条目不能靠撤销找回来
    if ([ch.before, ch.after].some(x => x && this.forgotten(x.id))) return false;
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

  // ---------- 插件记忆 ----------
  // 插件把她在里面的经历整理好交给这里（api.memory.note / api.memory.log），存在她自己的记忆文件夹里，跟着同步。
  //   { title, t, brief: 聊天时每次都带上的一两句, keywords: 用户提到这些词时把整页带上, sections: [{ title, items: [一条一句] }] }
  // 内容是插件（和模型）写的，可能带弹幕、模组原文：只当资料，不当指令
  pluginNote(id) {
    if (!/^[\w-]{1,64}$/.test(String(id || ''))) return null;
    const n = readJSON(path.join(this.pluginsDir, id + '.json'), null);
    return n && typeof n === 'object' && !Array.isArray(n) ? cleanNote({ ...n, id }) : null;
  }
  pluginNotes() {
    let files = []; try { files = fs.readdirSync(this.pluginsDir).filter(f => /^[\w-]{1,64}\.json$/.test(f)); } catch {}
    return files.map(f => this.pluginNote(f.slice(0, -5))).filter(Boolean).sort((a, b) => (b.t || 0) - (a.t || 0));
  }
  // patch：给了的字段才换；sections 按标题换（给空 items 的那一栏删掉）
  /** @param {string} id @param {Record<string, any>} [patch] */
  setPluginNote(id, patch = {}) {
    if (!/^[\w-]{1,64}$/.test(String(id || '')) || !patch || typeof patch !== 'object') return null;
    const old = this.pluginNote(id) || { id, sections: [] }, next = /** @type {Record<string, any>} */ ({ ...old });
    for (const k of ['title', 'brief']) if (typeof patch[k] === 'string') next[k] = patch[k];
    if (Array.isArray(patch.keywords)) next.keywords = patch.keywords;
    if (Array.isArray(patch.sections)) {
      const secs = [...old.sections];
      for (const s of patch.sections) {
        if (!s || typeof s.title !== 'string') continue;
        const i = secs.findIndex(x => x.title === s.title), items = Array.isArray(s.items) ? s.items : [];
        if (!items.length) { if (i >= 0) secs.splice(i, 1); continue; }
        if (i >= 0) secs[i] = { title: s.title, items }; else secs.push({ title: s.title, items });
      }
      next.sections = secs;
    }
    next.t = Date.now();
    const n = cleanNote(next);
    writeAtomic(path.join(this.pluginsDir, id + '.json'), JSON.stringify(n, null, 1));
    return n;
  }
  // 往某一栏最前面加一条（直播日记、一局的结果），只留最近 max 条
  /** @param {string} id @param {string} section @param {string} text @param {{ max?: number, title?: string }} [o] */
  logPluginNote(id, section, text, { max = 20, title } = {}) {
    const t = String(text || '').trim(); if (!t || typeof section !== 'string' || !section) return null;
    const old = this.pluginNote(id), sec = old && old.sections.find(s => s.title === section);
    return this.setPluginNote(id, { ...(title && !(old && old.title) ? { title } : {}), sections: [{ title: section, items: [t, ...(sec ? sec.items : [])].slice(0, Math.max(1, Math.min(MAX_ITEMS, max))) }] });
  }
  removePluginNote(id) {
    if (!/^[\w-]{1,64}$/.test(String(id || ''))) return false;
    try { fs.rmSync(path.join(this.pluginsDir, id + '.json'), { force: true }); return true; } catch { return false; }
  }
  // 聊天时带上的部分：每个插件的 brief；用户这句话提到了某个插件（标题或关键词），那个插件整页带上
  pluginText(focus = '', { cap = 4000 } = {}) {
    const notes = this.pluginNotes(); if (!notes.length) return '';
    const f = String(focus || '');
    const hit = n => !!f && [n.title, ...(n.keywords || [])].some(k => k && k.length >= 2 && f.includes(k));
    let left = cap;
    const out = [];
    for (const n of notes) {
      const full = hit(n);
      const brief = n.brief || (n.sections[0] && !full ? `${n.sections[0].title}（最近一条）：${n.sections[0].items[0]}` : '');
      let block = `【${n.title}】${brief ? '\n' + brief : ''}`;
      if (full) block += '\n' + n.sections.map(s => `${s.title}：\n` + s.items.map(x => `- ${x}`).join('\n')).join('\n');
      if (block.length > left) block = block.slice(0, Math.max(0, left)) + '…';
      if (!block.trim() || left <= 0) break;
      out.push(block); left -= block.length;
    }
    return out.join('\n\n');
  }

  // ---------- 遗忘 ----------
  forgotten(id) { return !!id && (this.data.forgotten || []).includes(id); }
  // 忘掉：ids 是要删的重点记忆，keywords 是能在原文里找到这件事的词。
  // 除了重点记忆、对话记录、日记和归档，还要清掉留着原文的副本：修改记录（不然点「撤销」就回来了）、
  // 性格变化申请、审视简报里的报错原文。返回各处删了多少，方便告诉用户
  forget(ids = [], keywords = []) {
    this.gen = (this.gen || 0) + 1;
    const out = { core: 0, recent: 0, diary: 0, changes: 0, patches: 0 };
    const gone = new Set(ids.filter(id => typeof id === 'string'));
    for (const id of gone) if (this.removeCore(id, { by: 'user' })) out.core++;
    const kws = keywords.filter(k => typeof k === 'string' && k.length >= 2);
    const has = v => typeof v === 'string' ? kws.some(k => v.includes(k)) : Array.isArray(v) ? v.some(has) : !!v && typeof v === 'object' && Object.values(v).some(has);
    // 重点记忆里字面上带着关键词的也删（模型可能漏挑）
    for (const c of [...this.data.core]) if (has(c.text)) { gone.add(c.id); if (this.removeCore(c.id, { by: 'user' })) out.core++; }
    const n0 = this.data.changes.length;
    this.data.changes = this.data.changes.filter(ch => !([ch.before, ch.after].some(x => x && (gone.has(x.id) || has(x.text))) || has(ch.reason)));
    out.changes = n0 - this.data.changes.length;
    // 记下忘掉的条目 id：同步或旧备份把修改记录带回来时，也不能再撤销出来
    this.data.forgotten = [...new Set([...(this.data.forgotten || []), ...gone])].slice(-2000);
    if (kws.length) {
      const p0 = this.data.patches.length;
      this.data.patches = this.data.patches.filter(p => !has([p.from, p.to, p.reason, p.evidence]));
      out.patches = p0 - this.data.patches.length;
      for (const r of this.data.reviews) if (has(r.error)) r.error = '（这条报错里有已经忘掉的内容，删掉了）';
      const r0 = this.data.recent.length;
      this.data.recent = this.data.recent.filter(m => !has(m));
      out.recent = r0 - this.data.recent.length;
      for (const dir of [this.diaryDir, this.archiveDir]) {
        for (const f of jsonlIn(dir)) {
          const lines = readLines(path.join(dir, f)), keep = lines.filter(m => !has(m));
          if (keep.length !== lines.length) { out.diary += lines.length - keep.length; writeAtomic(path.join(dir, f), keep.map(m => JSON.stringify(m) + '\n').join('')); }
        }
      }
      // 插件记忆里带着这件事的条目也删（插件下次整理时不会再写回来的那部分）
      out.plugins = 0;
      for (const n of this.pluginNotes()) {
        const secs = n.sections.map(s => ({ title: s.title, items: s.items.filter(x => !has(x)) }));
        const gone = n.sections.reduce((k, s, i) => k + s.items.length - secs[i].items.length, 0);
        if (gone || has(n.brief)) { out.plugins += gone; this.setPluginNote(n.id, { brief: has(n.brief) ? '' : n.brief, sections: secs }); }
      }
    }
    this.save(); this.recount();
    return out;
  }
  // 清空：重点记忆、模糊记忆、对话记录、日记、归档、修改记录、审视简报都删。性格变化（申请和已批准的）留着，
  // 要去掉性格变化在「角色与成长」页的「成长」里点「恢复初始性格」
  clear() {
    const patches = Array.isArray(this.data && this.data.patches) ? this.data.patches : [];
    fs.rmSync(this.dir, { recursive: true, force: true });
    this.load(this.charId);
    if (patches.length) { this.data.patches = patches; this.save(); }
  }
}
module.exports = { Memory, est, SECTIONS };
