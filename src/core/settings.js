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
  workshop: { submitUrl: '' },  // 工坊投稿页地址（决策 #82）；空着就不显示投稿按钮  // 用户补充的模型单价：{ 模型名: [输入, 输出] }（美元/百万 token）
  models: {
    // adapter 填「连接」里添加的连接 id。默认都为空，用户自己添加连接后再选。
    idle:  { adapter: '', model: '' },  // 待机模型：自言自语、打招呼
    chat:  { adapter: '', model: '' },  // 语言模型：认真聊天
    judge: { adapter: '', model: '' },  // 判断模型：要不要说话、表情对不对得上（没设时用语言模型代替）
    image: { adapter: '', model: '' },  // 绘图模型
  },
  autoGen: { lines: true, images: true, imagesPerDay: 5, reviewImages: false },
  moderation: { politics: false, r18: false },
  proactive: { enabled: true, minMinutes: 8, maxMinutes: 15, useModel: true },
  // 记忆：日记攒到 reviewAt token 审视自身；重点记忆上限 coreCap；压缩记忆约 compressedSize；归档 archiveDays 天后删除（0 不删）
  memory: { reviewAt: 100000, autoReview: true, coreCap: 20000, compressedSize: 10000, archiveDays: 0 },
  plugins: { disabled: [], approved: [] },  // approved：用户确认过信任的外部插件
  // 用户自己添加的连接：[{ id, type, name, options }]，默认为空
  providers: [],
};

// 会多花钱的设置，聊天里修改前要先确认
const COSTLY = ['models.chat', 'models.idle', 'models.judge', 'models.image', 'autoGen.images', 'autoGen.imagesPerDay', 'memory.reviewAt', 'memory.autoReview', 'memory.coreCap', 'memory.compressedSize'];

function deepMerge(base, over) {
  if (Array.isArray(base) || typeof base !== 'object' || base === null) return over === undefined ? base : over;
  const out = { ...base };
  for (const k of Object.keys(over || {})) out[k] = (k in base) ? deepMerge(base[k], over[k]) : over[k];
  return out;
}
function getPath(obj, p) { return p.split('.').reduce((o, k) => (o == null ? undefined : o[k]), obj); }
function setPath(obj, p, v) { const ks = p.split('.'); let o = obj; ks.slice(0, -1).forEach(k => { o[k] = o[k] || {}; o = o[k]; }); o[ks.at(-1)] = v; }

class Settings extends EventEmitter {
  constructor(dir) { super(); this.file = path.join(dir, 'settings.json'); this.data = deepMerge(DEFAULTS, {}); this.history = []; }
  load() {
    try { const raw = JSON.parse(fs.readFileSync(this.file, 'utf8')); delete raw.adapterOptions; this.data = deepMerge(DEFAULTS, raw); } catch {}
    return this;
  }
  save() { try { fs.writeFileSync(this.file, JSON.stringify(this.data, null, 2)); } catch (e) { console.error(e); } }
  get(p) { return p ? getPath(this.data, p) : this.data; }
  // patch: { 'models.chat.model': 'xxx', ... }，返回变更列表，可撤销
  apply(patch, { record = true } = {}) {
    const changes = [];
    for (const [p, v] of Object.entries(patch)) {
      if (!(p.split('.')[0] in DEFAULTS)) continue; // 未知设置项忽略
      const old = getPath(this.data, p);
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
}

// 检查聊天里模型想改的设置：类型不对、范围不对、连接不存在的项丢掉，返回 { patch, rejected }
const CHAT_FORBIDDEN = ['providers', 'plugins', 'x', 'y'];
function validate(patch, providers = []) {
  const out = {}, rejected = [];
  const isConn = id => id === '' || providers.some(p => p.id === id);
  for (const [p, raw] of Object.entries(patch)) {
    const ks = p.split('.'), def = getPath(DEFAULTS, p);
    let v = raw, ok = false;
    if (CHAT_FORBIDDEN.includes(ks[0]) || def === undefined) ok = false;
    else if (ks[0] === 'models' && ks.length === 2) ok = v && typeof v === 'object' && typeof v.adapter === 'string' && typeof (v.model ?? '') === 'string' && isConn(v.adapter) && (v = { adapter: v.adapter, model: v.model || '' });
    else if (ks[0] === 'models' && ks[2] === 'adapter') ok = typeof v === 'string' && isConn(v);
    else if (typeof def === 'boolean') { if (v === 'true' || v === 'false') v = v === 'true'; ok = typeof v === 'boolean'; }
    else if (typeof def === 'number') { v = Number(v); ok = Number.isFinite(v) && v >= 0; if (ok && p === 'scale') v = Math.min(2, Math.max(0.5, v)); }
    else if (typeof def === 'string') ok = typeof v === 'string' && v.length < 200;
    if (ok) out[p] = v; else rejected.push(p);
  }
  return { patch: out, rejected };
}

module.exports = { Settings, DEFAULTS, validate };
