// 角色包：内置包在 <程序>/characters，用户自己的包在 <用户数据>/characters。
// AI 后来生成的台词和表情存在 <用户数据>/learned/<角色id>/，不改动原包。
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');

const { safeId, safeJoin, writeAtomic } = require('./safe');

const readJSON = (p, d) => { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return d; } };
const isObj = v => !!v && typeof v === 'object' && !Array.isArray(v);
const writeJSON = (f, data) => writeAtomic(f, JSON.stringify(data, null, 2));
// 角色包是别人给的（下载、同步过来的），里面写的文件名都要当成不可信：只认包文件夹里面的文件
const strMap = o => Object.fromEntries(Object.entries(isObj(o) ? o : {}).filter(([k, v]) => typeof v === 'string' && v && k !== '__proto__'));

// 台词表：{ 分类: [字符串, ...] }，别的形状丢掉
const strLists = o => Object.fromEntries(Object.entries(isObj(o) ? o : {}).filter(([k, v]) => Array.isArray(v) && k !== '__proto__').map(([k, v]) => [k, v.filter(x => typeof x === 'string')]));

class Characters {
  constructor(builtinDir, userDir, learnedDir) { this.dirs = [userDir, builtinDir]; this.learnedRoot = learnedDir; }
  list() {
    const seen = new Map();
    for (const d of this.dirs) {
      try { for (const id of fs.readdirSync(d)) { if (!safeId(id)) continue; const j = readJSON(path.join(d, id, 'character.json')); if (isObj(j) && !seen.has(id)) seen.set(id, { id, name: j.name, dir: path.join(d, id) }); } } catch {}
    }
    return [...seen.values()];
  }
  load(id) {
    const entry = this.list().find(c => c.id === id) || this.list()[0];
    if (!entry) throw new Error('没有找到任何角色包');
    const dir = entry.dir, meta = readJSON(path.join(dir, 'character.json'));
    if (!isObj(meta)) throw new Error(`角色包 ${entry.id} 的 character.json 读不出来`);
    // id 要拼进「学会的东西」和记忆的路径：包里写的 id 不像样就用文件夹名
    meta.id = safeId(meta.id) ? meta.id : entry.id;
    const idleVariants = isObj(meta.states) && Array.isArray(meta.states.idleVariants) ? meta.states.idleVariants.filter(x => typeof x === 'string') : null;
    meta.moods = strMap(meta.moods); meta.states = strMap(meta.states);
    if (idleVariants) meta.states.idleVariants = idleVariants;   // 待机时偶尔换的几张（数组，上面那步会把它筛掉）
    const inPack = f => (typeof f === 'string' ? safeJoin(dir, f) : null);
    const read = f => { const p = inPack(f); try { return p ? fs.readFileSync(p, 'utf8') : ''; } catch { return ''; } };
    const learned = path.join(this.learnedRoot, meta.id);
    fs.mkdirSync(path.join(learned, 'sprites'), { recursive: true });
    const inLearned = f => (typeof f === 'string' ? safeJoin(learned, f) : null);
    const linesFile = inPack(meta.lines || 'lines.json');
    const lines = strLists(linesFile ? readJSON(linesFile, {}) : {});
    const learnedLines = strLists(readJSON(path.join(learned, 'lines.json'), {}));
    for (const [k, arr] of Object.entries(learnedLines)) lines[k] = [...(lines[k] || []), ...arr];
    const moods = {};
    for (const [k, f] of Object.entries(meta.moods)) { const file = inPack(f); if (file) moods[k] = { file, builtin: true, pack: true }; else delete meta.moods[k]; }
    // learned 里同名的表情盖过角色包里的（设置里「换成我的图」「重画」就是这样改的，原包不动，「恢复原图」删掉 learned 里的就回来了）
    for (const [k, f] of Object.entries(strMap(readJSON(path.join(learned, 'moods.json'), {})))) { const file = inLearned(f); if (file) moods[k] = { file, builtin: false, pack: !!meta.moods[k] }; }
    // 状态用哪张图：角色包里定的，加上设置里改过的
    const states = { ...meta.states, ...strMap(readJSON(path.join(learned, 'states.json'), {})) };
    // 参考图：角色包的参考图是某个表情的话，那个表情被换过就用换过的
    const refName = Object.keys(meta.moods).find(k => meta.moods[k] === meta.reference);
    const referencePath = refName && moods[refName] && !moods[refName].builtin ? moods[refName].file : (inPack(meta.reference) || '');
    if (meta.anim) meta.anim = isObj(meta.anim) ? { ...meta.anim, walk: (Array.isArray(meta.anim.walk) ? meta.anim.walk : []).filter(f => inPack(f)) } : null;
    this.current = {
      ...meta, dir, learnedDir: learned, lines, learnedLines, moods, states,
      // 人设（先天，不变）+ 初始性格（后天，可以被批准的补丁改变）。旧包只有 persona.md 时整份当人设。
      identityText: read(meta.identity || meta.persona || 'persona.md'),
      personalityText: meta.personality ? read(meta.personality) : '',
      memoryRulesText: read(meta.memoryRules || 'memory-rules.md'),
      referencePath,
      pending: Object.fromEntries(Object.entries(strMap(readJSON(path.join(learned, 'pending.json'), {}))).filter(([, f]) => inLearned(f))),
    };
    this.current.personaText = [this.current.identityText, this.current.personalityText].filter(Boolean).join('\n\n');
    return this.current;
  }
  // 给渲染进程用的精简版
  view() {
    const c = this.current;
    return {
      id: c.id, name: c.name, lines: c.lines, states: c.states,
      // 角色包可以带行走帧："anim": { "walk": ["sprites/walk1.png", ...], "flip": true }（往左走时默认镜像，flip: false 关掉）
      anim: c.anim ? { flip: c.anim.flip !== false, walk: (c.anim.walk || []).map(f => pathToFileURL(path.join(c.dir, f)).href) } : null,
      moods: Object.fromEntries(Object.entries(c.moods).map(([k, v]) => [k, pathToFileURL(v.file).href + '?v=' + (fs.statSync(v.file, { throwIfNoEntry: false })?.mtimeMs | 0)])),
    };
  }
  moodNames() { return Object.keys(this.current.moods); }
  addLines(category, arr) {
    const c = this.current, f = path.join(c.learnedDir, 'lines.json');
    const data = readJSON(f, {}); data[category] = [...new Set([...(data[category] || []), ...arr])];
    writeJSON(f, data);
    c.learnedLines = data; c.lines[category] = [...new Set([...(c.lines[category] || []), ...arr])];
  }
  removeLine(category, text) {
    const c = this.current, f = path.join(c.learnedDir, 'lines.json');
    const data = readJSON(f, {}); data[category] = (data[category] || []).filter(t => t !== text);
    writeJSON(f, data); this.load(c.id);
  }
  addMood(name, absFile, { pending = false } = {}) {
    const c = this.current, key = pending ? 'pending.json' : 'moods.json', f = path.join(c.learnedDir, key);
    const data = strMap(readJSON(f, {})), rel = path.relative(c.learnedDir, absFile).replace(/\\/g, '/');
    if (!safeJoin(c.learnedDir, rel)) throw new Error('图片要先放进这个角色自己的文件夹');
    const old = data[name] && data[name] !== rel ? safeJoin(c.learnedDir, data[name]) : null;
    if (old) fs.rm(old, { force: true }, () => {});   // 换掉的旧图删掉
    data[name] = rel;
    writeJSON(f, data); this.load(c.id);
  }
  approvePending(name) {
    const c = this.current, pf = path.join(c.learnedDir, 'pending.json'), p = readJSON(pf, {});
    if (typeof p[name] !== 'string') return; const file = safeJoin(c.learnedDir, p[name]); delete p[name];
    writeJSON(pf, p); if (file) this.addMood(name, file);
  }
  // 某个状态（待机、开心……）用哪张图；name 为空就恢复角色包里的设定
  setState(state, name) {
    const c = this.current, f = path.join(c.learnedDir, 'states.json'), data = readJSON(f, {});
    if (name && c.moods[name]) data[state] = name; else delete data[state];
    writeJSON(f, data); this.load(c.id);
  }
  removeMood(name, { pending = false } = {}) {
    const c = this.current, f = path.join(c.learnedDir, pending ? 'pending.json' : 'moods.json'), data = readJSON(f, {});
    if (data[name]) { const old = typeof data[name] === 'string' ? safeJoin(c.learnedDir, data[name]) : null; if (old) fs.rm(old, { force: true }, () => {}); delete data[name]; writeJSON(f, data); }
    this.load(c.id);
  }
}
module.exports = { Characters };
