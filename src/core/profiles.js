// @ts-nocheck 类型检查还没理顺这个文件（见 tsconfig.json），理顺了去掉这一行
// AI大家族：除了主角色以外的每个桌宠是一份"档案"（profile），存在 <用户数据>/profiles.json。
// 档案自己管：用哪个角色包、各个模型（不填就跟随主角色）、大小、位置。其余设置（连接、桌面习惯等）和主角色共用。
// 记忆按档案分开：<用户数据>/memory/profiles/<档案id>/<角色id>/，所以同一个角色包也会是不同的"她"。
const path = require('path');
const { EventEmitter } = require('events');

const OWN = ['character', 'models', 'scale', 'x', 'y', 'autoGen'];  // autoGen：自动生成（画表情、攒台词）每个 AI 自己设，没设的项跟随主角色
const { getPath, setPath, patchOk, clean } = require('./settings');
const { writeAtomic, readJSON, safeId } = require('./safe');
const clone = v => (v == null ? v : JSON.parse(JSON.stringify(v)));

class Profiles {
  constructor(dir) { this.file = path.join(dir, 'profiles.json'); this.items = []; }
  // 档案 id 会拼进记忆文件夹的路径，只认安全的名字
  load() { const d = readJSON(this.file, [], { what: 'AI大家族档案' }); this.items = (Array.isArray(d) ? d : []).filter(p => p && safeId(p.id)); return this; }
  save() { try { writeAtomic(this.file, JSON.stringify(this.items, null, 2)); return true; } catch (e) { console.error('[档案] 没存上：', e.message); return false; } }
  list() { return this.items; }
  get(id) { return this.items.find(p => p.id === id); }
  add({ name, character }) {
    const p = { id: 'p' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5), name: String(name || '').trim() || '新角色', character, models: {}, scale: null, x: null, y: null, posRev: 3, created: Date.now() };   // posRev：位置是按哪一版的窗口大小记的（app/migrate.js）
    this.items.push(p); this.save(); return p;
  }
  remove(id) { this.items = this.items.filter(p => p.id !== id); this.save(); }
}

// 给某个档案用的设置：读的时候档案自己的值优先，写的时候档案的键写进档案，其余写进全局设置
class ScopedSettings extends EventEmitter {
  constructor(global, profiles, id) {
    super(); Object.assign(this, { global, profiles, id }); this.history = [];
    this.onGlobal = (_s, changes) => {
      const rel = changes.filter(c => { const top = c.path.split('.')[0]; return !OWN.includes(top) || (top === 'models' && !this.overridden(c.path.split('.')[1])) || (top === 'autoGen' && !this.ownGen(c.path.split('.')[1])); });
      if (rel.length) this.emit('change', this.get(), rel);
    };
    global.on('change', this.onGlobal);
  }
  dispose() { this.global.off('change', this.onGlobal); this.removeAllListeners(); }
  get prof() { return this.profiles.get(this.id) || {}; }
  overridden(role) { return !!(this.prof.models && this.prof.models[role]); }
  ownGen(k) { const a = this.prof.autoGen; return !k ? !!a : !!(a && Object.prototype.hasOwnProperty.call(a, k)); }
  view() {
    const g = this.global.data, p = this.prof, models = {};
    for (const [r, c] of Object.entries(g.models)) models[r] = (p.models && p.models[r]) || c;
    return { ...g, character: p.character || g.character, models, autoGen: { ...g.autoGen, ...(p.autoGen && typeof p.autoGen === 'object' ? p.autoGen : {}) }, scale: p.scale ?? g.scale, x: p.x ?? null, y: p.y ?? null };
  }
  get data() { return this.view(); }
  get(p) { const d = this.view(); return p ? getPath(d, p) : d; }
  apply(patch, { record = true } = {}) {
    const prof = this.profiles.get(this.id); if (!prof) return [];
    const own = [], glob = {};
    for (const [p, raw] of Object.entries(patch || {})) {
      const ks = p.split('.'), top = ks[0], v = clean(raw);
      if (!OWN.includes(top)) { glob[p] = v; continue; }
      // 档案自己的项也按全局设置的规矩检查（models.<角色> 可以是 null = 跟随主角色）
      if (!(top === 'models' && ks.length === 2 && v == null) && !((top === 'scale' || top === 'character') && ks.length === 1 && v == null) && !patchOk(this.global.data, p, v)) continue;
      if (top === 'models') {
        const role = ks[1]; if (!role || !(role in this.global.data.models)) continue;
        prof.models = prof.models || {};
        const old = clone(prof.models[role] || null);
        if (ks.length === 2) { if (v == null) delete prof.models[role]; else prof.models[role] = clone(v); }  // null = 跟随主角色
        else { if (!prof.models[role]) prof.models[role] = clone(this.global.data.models[role]); setPath(prof.models[role], ks.slice(2).join('.'), v); }
        const now = clone(prof.models[role] || null);
        if (JSON.stringify(old) !== JSON.stringify(now)) own.push({ path: `models.${role}`, from: old, to: now });
      } else {
        const old = getPath(prof, p); if (JSON.stringify(old) === JSON.stringify(v)) continue;
        setPath(prof, p, v); own.push({ path: p, from: old, to: v });
      }
    }
    if (own.length) this.profiles.save();
    const g = Object.keys(glob).length ? this.global.apply(glob, { record }) : [];
    if (record && (own.length || g.length)) this.history.push({ own, global: g });
    if (own.length) this.emit('change', this.get(), own);
    return [...own, ...g];
  }
  undo() {
    const last = this.history.pop(); if (!last) return [];
    const out = last.own.length ? this.apply(Object.fromEntries(last.own.map(c => [c.path, c.from])), { record: false }) : [];
    // 只撤销这个桌宠自己做的那次全局修改
    const back = last.global.length ? this.global.apply(Object.fromEntries(last.global.map(c => [c.path, c.from])), { record: false }) : [];
    return [...out, ...back];
  }
  isCostly(p) { return this.global.isCostly(p); }
}

module.exports = { Profiles, ScopedSettings, OWN };
