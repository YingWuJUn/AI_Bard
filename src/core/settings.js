// 设置：存在用户数据目录 settings.json，不进仓库。
const fs = require('fs');
const path = require('path');
const { EventEmitter } = require('events');

const DEFAULTS = {
  scale: 1, x: null, y: null, alwaysOnTop: true,
  hourlyChime: true, sitReminder: true,
  character: 'xiaoke',
  welcomeDone: false,  // 新手向导做过（或跳过）了
  prices: {},
  showOldModels: false,  // 模型下拉里也列旧模型（默认只列各家最新的，见 core/model-catalog.js）
  // 免打扰：当前窗口全屏时自动藏起来（app/quiet.js）
  dnd: { autoFullscreen: true },
  // 全局快捷键（Electron 的写法）：hide 藏起来 / 回来（老板键），quick 快速提问。空字符串 = 不用
  hotkeys: process.platform === 'darwin' ? { hide: 'Control+Option+H', quick: 'Control+Option+K' } : { hide: 'Ctrl+Alt+H', quick: 'Ctrl+Alt+K' },
  workshop: { submitUrl: '' },  // 工坊投稿页地址（决策 #82）；空着就不显示投稿按钮  // 用户补充的模型单价：{ 模型名: [输入, 输出] }（美元/百万 token）
  models: {
    // adapter 填「连接」里添加的连接 id。默认都为空，用户自己添加连接后再选。
    // effort：努力度（思考的努力程度 low / medium / high / xhigh / max），空 = 模型自己的默认；连接不支持的努力度不会传
    idle:  { adapter: '', model: '', effort: '' },  // 待机模型：自言自语、打招呼
    chat:  { adapter: '', model: '', effort: '' },  // 语言模型：认真聊天
    judge: { adapter: '', model: '', effort: '' },  // 判断模型：要不要说话、表情对不对得上（没设时用待机模型代替）
    image: { adapter: '', model: '' },  // 绘图模型
  },
  // 自动画差分默认关、每天 5 张、先进待审核（用户 2026-11-11，0.1.5）
  autoGen: { lines: true, images: false, imagesPerDay: 5, reviewImages: true },
  defaultsRev: 0,  // 默认值调整过几次（旧用户还停在旧默认值的，升级时跟着调，见 app/migrate.js）
  moderation: { politics: false, r18: false },
  proactive: { enabled: true, minMinutes: 8, maxMinutes: 15, useModel: true },
  // 记忆：日记攒到 reviewAt token 审视自身；coreCap 现在没有代码用（审视不再写重点记忆），留着是为了旧设置文件；模糊记忆约 compressedSize；归档 archiveDays 天后删除（0 不删）
  memory: { reviewAt: 100000, autoReview: true, coreCap: 20000, compressedSize: 10000, archiveDays: 0 },
  // approved：用户确认过信任的外部插件。allowExternal：总开关，默认关。外部插件和程序本身权限一样大（能读写文件、联网、
  // 运行命令、读到环境变量里的 key），程序没有沙箱能关住它，所以要用户自己明确打开（只属于这台电脑，不同步）
  plugins: { disabled: [], approved: [], allowExternal: false },
  // 用户自己添加的连接：[{ id, type, name, options }]，默认为空
  providers: [],
};

// 会多花钱的设置，聊天里修改前要先确认
const COSTLY = ['models.chat', 'models.idle', 'models.judge', 'models.image', 'autoGen.images', 'autoGen.imagesPerDay', 'memory.reviewAt', 'memory.autoReview', 'memory.coreCap', 'memory.compressedSize'];

// 不多花钱、但改错了有后果的设置（多少天前的日记自动删、台词审核）：聊天里改也要先确认
const CONFIRM = ['memory.archiveDays', 'moderation.politics', 'moderation.r18'];

const { badKey, writeAtomic, readJSON } = require('./safe');
const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const isObj = v => !!v && typeof v === 'object' && !Array.isArray(v);
const kind = v => (v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v);

function deepMerge(base, over) {
  if (Array.isArray(base) || typeof base !== 'object' || base === null) return over === undefined ? base : over;
  const out = { ...base };
  for (const k of Object.keys(isObj(over) ? over : {})) { if (badKey(k)) continue; out[k] = own(base, k) ? deepMerge(base[k], over[k]) : over[k]; }
  return out;
}
// 只沿着对象自己的键往下走：路径里有 __proto__ 这类键、或者中途不是普通对象，一律当不存在
function getPath(obj, p) { return p.split('.').reduce((o, k) => (o == null || badKey(k) || (typeof o === 'object' && !own(o, k)) ? undefined : o[k]), obj); }
function setPath(obj, p, v) {
  const ks = p.split('.'); let o = obj;
  for (const k of ks.slice(0, -1)) { if (!own(o, k) || !isObj(o[k])) o[k] = {}; o = o[k]; }
  o[ks.at(-1)] = v;
}
function delPath(obj, p) { const ks = p.split('.'); if (ks.length < 2) return; const o = getPath(obj, ks.slice(0, -1).join('.')); if (isObj(o) && own(o, ks.at(-1))) delete o[ks.at(-1)]; }
// 去掉值里面藏着的 __proto__ 之类的键（JSON 里可以带这种键）
function clean(v) {
  if (Array.isArray(v)) return v.map(clean);
  if (!isObj(v)) return v;
  const out = {}; for (const k of Object.keys(v)) if (!badKey(k)) out[k] = clean(v[k]);
  return out;
}
// 值的形状要和默认设置对得上：开关是布尔、数字是有限的数、对象还是对象。默认值里没有的更深的键（比如某个模型的单价）只要求是普通数据
function shapeOk(def, v) {
  if (def === undefined) return v === null || ['boolean', 'number', 'string', 'array', 'object'].includes(kind(v));
  if (def === null) return v === null || (typeof v === 'number' && Number.isFinite(v));   // x、y：没放过位置时是 null
  if (kind(def) !== kind(v)) return false;
  if (typeof v === 'number') return Number.isFinite(v);
  if (isObj(def)) return Object.keys(def).every(k => !own(v, k) || shapeOk(def[k], v[k]));
  return true;
}
const providerOk = p => isObj(p) && typeof p.id === 'string' && !!p.id && typeof p.type === 'string' && (p.name == null || typeof p.name === 'string') && (p.options == null || isObj(p.options));
// 一项设置能不能写：顶层必须是认识的设置项，路径上不能有危险的键，不能把值写到数组或字符串"里面"，形状要对
function patchOk(data, p, v) {
  if (typeof p !== 'string' || !p) return false;
  const ks = p.split('.');
  if (ks.some(k => !k || badKey(k)) || !own(DEFAULTS, ks[0])) return false;
  let o = data, d = DEFAULTS;
  for (const k of ks.slice(0, -1)) {
    d = isObj(d) && own(d, k) ? d[k] : undefined;
    if (own(o, k) && o[k] != null) { if (!isObj(o[k])) return false; o = o[k]; } else o = {};
  }
  d = isObj(d) && own(d, ks.at(-1)) ? d[ks.at(-1)] : undefined;
  if (p === 'providers') return Array.isArray(v) && v.every(providerOk);
  if (ks[0] === 'models' && ks.length === 2) return isObj(v) && typeof v.adapter === 'string' && typeof (v.model ?? '') === 'string';
  if (ks[0] === 'models' && ks.length === 1) return isObj(v) && Object.values(v).every(m => isObj(m) && typeof m.adapter === 'string' && typeof (m.model ?? '') === 'string');
  return shapeOk(d, v);
}

class Settings extends EventEmitter {
  constructor(dir) { super(); this.file = path.join(dir, 'settings.json'); this.data = deepMerge(DEFAULTS, {}); this.history = []; }
  load() {
    const raw = readJSON(this.file, null, { what: '设置' });
    if (isObj(raw)) {
      delete raw.adapterOptions;
      // 存下来的值形状不对的（手改坏了、旧版留下的）用默认值，别让后面读设置的地方出错
      for (const k of Object.keys(raw)) if (!own(DEFAULTS, k) || badKey(k) || !patchOk(this.data, k, raw[k])) delete raw[k];
      this.data = deepMerge(DEFAULTS, clean(raw));
    }
    return this;
  }
  save() { try { writeAtomic(this.file, JSON.stringify(this.data, null, 2)); } catch (e) { console.error('[设置] 没存上：', e.message); this.emit('save-failed', e); } }
  get(p) { return p ? getPath(this.data, p) : this.data; }
  // patch: { 'models.chat.model': 'xxx', ... }，返回变更列表，可撤销。不认识的项、形状不对的值直接忽略
  apply(patch, { record = true } = {}) {
    const changes = [];
    for (const [p, raw] of Object.entries(isObj(patch) ? patch : {})) {
      const v = clean(raw), old = getPath(this.data, p);
      // undefined = 这一项原来没有（撤销新加的项时会这样）：删掉它
      if (v === undefined) { if (old === undefined || !patchOk(this.data, p, null) && !patchOk(this.data, p, old)) continue; delPath(this.data, p); changes.push({ path: p, from: old, to: undefined }); continue; }
      if (!patchOk(this.data, p, v)) continue;
      if (JSON.stringify(old) === JSON.stringify(v)) continue;
      setPath(this.data, p, v); changes.push({ path: p, from: old, to: v });
    }
    if (changes.length) { if (record) this.history.push(changes); this.save(); this.emit('change', this.data, changes); }
    return changes;
  }
  undo() {
    const last = this.history.pop(); if (!last) return [];
    const patch = Object.fromEntries(last.map(c => [c.path, c.from]));
    return this.apply(patch, { record: false });
  }
  isCostly(p) { return COSTLY.some(c => p === c || p.startsWith(c + '.')); }
  needsConfirm(p) { return CONFIRM.some(c => p === c || p.startsWith(c + '.')); }
}

// 检查聊天里模型想改的设置：类型不对、范围不对、连接不存在的项丢掉，返回 { patch, rejected }
// 聊天里只能改这几组（就是提示词「设置」一节里列出来的那些）。别的设置——工坊投稿地址、快捷键、换角色、插件、连接——
// 只能在设置窗口里改：模型可能是被文件、网页里的话带着来改的，白名单以外的一律不收
const CHAT_ALLOWED = ['models', 'scale', 'alwaysOnTop', 'hourlyChime', 'sitReminder', 'autoGen', 'moderation', 'proactive', 'memory'];
const CHAT_FORBIDDEN = ['providers', 'plugins', 'x', 'y'];
function validate(patch, providers = []) {
  const out = {}, rejected = [];
  const isConn = id => id === '' || providers.some(p => p.id === id);
  for (const [p, raw] of Object.entries(patch)) {
    const ks = p.split('.'), def = getPath(DEFAULTS, p);
    let v = raw, ok = false;
    if (!CHAT_ALLOWED.includes(ks[0]) || CHAT_FORBIDDEN.includes(ks[0]) || ks.some(badKey) || def === undefined) ok = false;
    else if (ks[0] === 'models' && ks.length === 2) ok = v && typeof v === 'object' && typeof v.adapter === 'string' && typeof (v.model ?? '') === 'string' && isConn(v.adapter) && (v = { adapter: v.adapter, model: v.model || '' });
    else if (ks[0] === 'models' && ks[2] === 'adapter') ok = typeof v === 'string' && isConn(v);
    else if (typeof def === 'boolean') { if (v === 'true' || v === 'false') v = v === 'true'; ok = typeof v === 'boolean'; }
    else if (typeof def === 'number') { v = Number(v); ok = Number.isFinite(v) && v >= 0; if (ok && p === 'scale') v = Math.min(2, Math.max(0.5, v)); }
    else if (typeof def === 'string') ok = typeof v === 'string' && v.length < 200;
    if (ok) out[p] = v; else rejected.push(p);
  }
  return { patch: out, rejected };
}

module.exports = { Settings, DEFAULTS, validate, patchOk, getPath, setPath, clean };
