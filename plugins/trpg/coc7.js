// 跑团插件的骰子和克苏鲁的呼唤第七版（COC7）规则。全部由程序掷骰、判定，模型只负责讲故事和扮演。
// 技能基础值对照过 CoC7-FoundryVTT 的技能表（只用了规则数据本身，没有用它的代码）。
const crypto = require('crypto');

// 掷一个 1~n 的骰子。rng 可以换成固定的（测试用）
let rng = n => crypto.randomInt(1, n + 1);
const setRng = f => { rng = f || (n => crypto.randomInt(1, n + 1)); };
const d = n => rng(n);

// ---------- 骰子表达式：2d6+3、d100、3d6*5、(2d6+6)*5、4d6kh3、1d6+db ----------
// 返回 { total, text }，text 写出每颗骰子，比如 "2d6[3,5]+3 = 11"
function roll(expr, { db = '0' } = {}) {
  const src = String(expr || 'd100').replace(/\s+/g, '').toLowerCase().replace(/db/g, `(${db})`);
  if (!src || src.length > 80 || !/^[\d+\-*/()dkhl]+$/.test(src)) throw new Error(`看不懂这个骰子：${expr}`);
  let i = 0, dice = 0;
  const parts = [];
  const peek = () => src[i];
  function num() { let s = ''; while (/\d/.test(peek() || '')) s += src[i++]; return s ? Number(s) : null; }
  function atom() {
    if (peek() === '(') { i++; const v = sum(); if (src[i++] !== ')') throw new Error('括号没配对'); return { v: v.v, t: `(${v.t})` }; }
    if (peek() === '-') { i++; const a = atom(); return { v: -a.v, t: `-${a.t}` }; }
    const n = num();
    if (peek() === 'd') {
      i++; const sides = num() ?? 100, count = n ?? 1;
      if (count < 1 || count > 100 || sides < 1 || sides > 1000) throw new Error('骰子太多或面数不对');
      dice += count; if (dice > 200) throw new Error('骰子太多了');
      let rolls = Array.from({ length: count }, () => d(sides)), kept = rolls;
      if (peek() === 'k') {
        i++; const hl = src[i++]; const k = num() ?? 1;
        if (hl !== 'h' && hl !== 'l') throw new Error('kh / kl 写错了');
        kept = [...rolls].sort((a, b) => (hl === 'h' ? b - a : a - b)).slice(0, k);
      }
      const v = kept.reduce((a, b) => a + b, 0);
      return { v, t: `${count}d${sides}[${rolls.join(',')}]` };
    }
    if (n == null) throw new Error(`看不懂这个骰子：${expr}`);
    return { v: n, t: String(n) };
  }
  function prod() {
    let a = atom();
    while (peek() === '*' || peek() === '/') { const op = src[i++], b = atom(); a = { v: op === '*' ? a.v * b.v : Math.floor(a.v / (b.v || 1)), t: `${a.t}${op}${b.t}` }; }
    return a;
  }
  function sum() {
    let a = prod();
    while (peek() === '+' || peek() === '-') { const op = src[i++], b = prod(); a = { v: op === '+' ? a.v + b.v : a.v - b.v, t: `${a.t}${op}${b.t}` }; }
    return a;
  }
  const r = sum();
  if (i !== src.length) throw new Error(`看不懂这个骰子：${expr}`);
  parts.push(r.t);
  return { total: r.v, text: /d/.test(r.t) || /[+\-*/]/.test(r.t) ? `${r.t} = ${r.v}` : String(r.v) };
}
// 一个骰子表达式最多能掷出多少（理智大失败扣最大值用）
function maxOf(expr) {
  const old = rng; rng = n => n;
  try { return roll(expr).total; } finally { rng = old; }
}

// ---------- 检定 ----------
const LEVEL = { fumble: '大失败', fail: '失败', regular: '成功', hard: '困难成功', extreme: '极难成功', critical: '大成功' };
const RANK = { fumble: 0, fail: 1, regular: 2, hard: 3, extreme: 4, critical: 5 };
const DIFF = { regular: '普通', hard: '困难', extreme: '极难' };
const normDiff = s => (/极难|extreme/i.test(s || '') ? 'extreme' : /困难|hard/i.test(s || '') ? 'hard' : 'regular');

// d100 带奖励骰 / 惩罚骰：多掷几颗十位骰，奖励取小、惩罚取大（两者先互相抵消）
function d100(bonus = 0) {
  bonus = Math.max(-2, Math.min(2, Math.round(Number(bonus) || 0)));
  const unit = d(10) - 1, tens = Array.from({ length: 1 + Math.abs(bonus) }, () => d(10) - 1);
  const vals = tens.map(t => (t === 0 && unit === 0 ? 100 : t * 10 + unit));
  const v = bonus > 0 ? Math.min(...vals) : bonus < 0 ? Math.max(...vals) : vals[0];
  return { value: v, unit, tens, bonus };
}
// 掷出的数在 skill 上算哪一级
function level(value, skill) {
  if (value === 1) return 'critical';
  if (value === 100 || (skill < 50 && value >= 96)) return 'fumble';
  if (value <= Math.floor(skill / 5)) return 'extreme';
  if (value <= Math.floor(skill / 2)) return 'hard';
  if (value <= skill) return 'regular';
  return 'fail';
}
// 一次技能检定：skill 是技能值，difficulty 普通 / 困难 / 极难，bonus 奖励骰（负数是惩罚骰）
function check(skill, { difficulty = 'regular', bonus = 0 } = {}) {
  skill = Math.max(0, Math.round(Number(skill) || 0));
  const diff = normDiff(difficulty), r = d100(bonus), lv = level(r.value, skill);
  const need = { regular: 'regular', hard: 'hard', extreme: 'extreme' }[diff];
  const success = lv !== 'fumble' && lv !== 'fail' && RANK[lv] >= RANK[need];
  const target = diff === 'extreme' ? Math.floor(skill / 5) : diff === 'hard' ? Math.floor(skill / 2) : skill;
  const dice = r.tens.length > 1 ? `（十位 ${r.tens.map(t => t * 10).join('/')}，个位 ${r.unit}${r.bonus > 0 ? '，取小' : '，取大'}）` : '';
  return { value: r.value, skill, target, difficulty: diff, bonus: r.bonus, level: lv, success, text: `D100=${r.value}/${target}${dice} ${success ? LEVEL[lv] : lv === 'fumble' ? '大失败' : '失败'}` };
}
// 理智检定："1/1d6"，成功扣前面的、失败扣后面的，大失败扣失败那一项的最大值
function sanCheck(san, loss) {
  const m = String(loss || '').replace(/\s+/g, '').match(/^([^/]+)\/([^/]+)$/);
  if (!m) throw new Error('理智检定写成「成功扣/失败扣」，比如 1/1d6');
  const c = check(san), [ok, bad] = [m[1], m[2]];
  const r = c.success ? roll(ok) : c.level === 'fumble' ? { total: maxOf(bad), text: `${bad} 取最大 = ${maxOf(bad)}` } : roll(bad);
  const lost = Math.max(0, r.total), after = Math.max(0, san - lost);
  const notes = [];
  if (lost >= 5) notes.push('一次失去 5 点或更多：要过智力检定，成功就陷入临时疯狂（KP 决定）');
  if (after <= 0) notes.push('理智归零：永久疯狂');
  return { check: c, lost, after, lossText: r.text, notes, text: `理智 ${c.text}，失去 ${r.text.includes('=') ? r.text : r.total} 点（${san} → ${after}）` };
}
// 成长检定：掷出大于技能值（或大于 95）就加 1d10
function growth(skill) {
  const v = d(100);
  if (v > skill || v > 95) { const g = d(10); return { value: v, up: g, after: skill + g, text: `D100=${v}/${skill} 成长成功，+1d10=${g}（${skill} → ${skill + g}）` }; }
  return { value: v, up: 0, after: skill, text: `D100=${v}/${skill} 没有成长` };
}

// ---------- 技能表 ----------
// 基础值（DEX、EDU 相关的在建卡时算）
const SKILLS = {
  会计: 5, 人类学: 1, 估价: 5, 考古学: 1, 表演: 5, 美术: 5, 摄影: 5, 伪造: 5, 魅惑: 15, 攀爬: 20, 计算机使用: 5, 信用评级: 0, 克苏鲁神话: 0,
  乔装: 5, 闪避: 'DEX/2', 汽车驾驶: 20, 电气维修: 10, 电子学: 1, 话术: 5, '格斗(斗殴)': 25, '格斗(刀剑)': 20, '射击(手枪)': 20, '射击(步霰)': 25,
  急救: 30, 历史: 5, 恐吓: 15, 跳跃: 20, 母语: 'EDU', 外语: 1, 法律: 5, 图书馆使用: 20, 聆听: 20, 锁匠: 1, 机械维修: 10, 医学: 1, 博物学: 10,
  领航: 10, 神秘学: 5, 操作重型机械: 1, 说服: 10, 驾驶: 1, 精神分析: 1, 心理学: 10, 骑术: 5, 科学: 1, 妙手: 10, 侦查: 25, 潜行: 20, 生存: 10,
  游泳: 20, 投掷: 20, 追踪: 10, 动物驯养: 5, 潜水: 1, 爆破: 1, 读唇: 1, 催眠: 1, 炮术: 1,
};
// 常见的别名、简写（骰娘常用的写法）
const ALIAS = {
  侦察: '侦查', 图书馆: '图书馆使用', 图书: '图书馆使用', 计算机: '计算机使用', 电脑: '计算机使用', 斗殴: '格斗(斗殴)', 格斗: '格斗(斗殴)', 刀剑: '格斗(刀剑)',
  手枪: '射击(手枪)', 步枪: '射击(步霰)', 霰弹枪: '射击(步霰)', 步霰: '射击(步霰)', 开车: '汽车驾驶', 驾驶汽车: '汽车驾驶', 汽车: '汽车驾驶', 信用: '信用评级', 克苏鲁: '克苏鲁神话', cm: '克苏鲁神话',
  听: '聆听', 隐匿: '潜行', 躲藏: '潜行', 魅力: '魅惑', 取悦: '魅惑', 快速交谈: '话术', 艺术: '美术', 母语: '母语', 自然学: '博物学', 精神病学: '精神分析', 机修: '机械维修', 电器维修: '电气维修',
  力量: 'STR', 体质: 'CON', 体型: 'SIZ', 敏捷: 'DEX', 外貌: 'APP', 智力: 'INT', 灵感: 'INT', 意志: 'POW', 教育: 'EDU', 知识: 'EDU', 幸运: 'LUCK', 运气: 'LUCK', 理智: 'SAN', san: 'SAN', 'san值': 'SAN',
  str: 'STR', con: 'CON', siz: 'SIZ', dex: 'DEX', app: 'APP', int: 'INT', pow: 'POW', edu: 'EDU', luck: 'LUCK', luk: 'LUCK', hp: 'HP', mp: 'MP', 体力: 'HP', 生命: 'HP', 魔法: 'MP',
};
const ATTRS = ['STR', 'CON', 'SIZ', 'DEX', 'APP', 'INT', 'POW', 'EDU'];
const ATTR_ZH = { STR: '力量', CON: '体质', SIZ: '体型', DEX: '敏捷', APP: '外貌', INT: '智力', POW: '意志', EDU: '教育', LUCK: '幸运', SAN: '理智', HP: '体力', MP: '魔法' };
const canon = name => {
  const s = String(name || '').trim().replace(/（/g, '(').replace(/）/g, ')');
  if (!s) return '';
  const low = s.toLowerCase();
  if (ALIAS[s]) return ALIAS[s];
  if (ALIAS[low]) return ALIAS[low];
  if (ATTRS.includes(s.toUpperCase()) || ['LUCK', 'SAN', 'HP', 'MP'].includes(s.toUpperCase())) return s.toUpperCase();
  return s;
};

// 常见职业：本职技能（前八个）和信用评级范围。职业点按 EDU×4 分（简化：不按各职业不同的公式）
const OCCUPATIONS = {
  私家侦探: { skills: ['侦查', '心理学', '法律', '图书馆使用', '乔装', '锁匠', '话术', '射击(手枪)'], credit: [9, 30] },
  记者: { skills: ['图书馆使用', '心理学', '话术', '历史', '摄影', '母语', '侦查', '说服'], credit: [9, 30] },
  教授: { skills: ['图书馆使用', '历史', '外语', '母语', '心理学', '考古学', '人类学', '说服'], credit: [20, 70] },
  医生: { skills: ['医学', '急救', '心理学', '科学', '外语', '说服', '侦查', '精神分析'], credit: [30, 80] },
  警探: { skills: ['侦查', '心理学', '法律', '射击(手枪)', '格斗(斗殴)', '聆听', '恐吓', '汽车驾驶'], credit: [20, 50] },
  古董商: { skills: ['估价', '历史', '图书馆使用', '外语', '话术', '侦查', '会计', '神秘学'], credit: [30, 70] },
  作家: { skills: ['母语', '图书馆使用', '历史', '心理学', '神秘学', '博物学', '外语', '侦查'], credit: [9, 30] },
  艺术家: { skills: ['美术', '心理学', '侦查', '历史', '博物学', '外语', '魅惑', '摄影'], credit: [9, 50] },
  退伍军人: { skills: ['射击(步霰)', '格斗(斗殴)', '闪避', '急救', '潜行', '生存', '攀爬', '投掷'], credit: [9, 30] },
  图书馆员: { skills: ['图书馆使用', '会计', '外语', '母语', '历史', '神秘学', '心理学', '侦查'], credit: [9, 35] },
  学生: { skills: ['图书馆使用', '母语', '外语', '科学', '历史', '聆听', '计算机使用', '说服'], credit: [5, 10] },
  神职人员: { skills: ['历史', '图书馆使用', '聆听', '外语', '心理学', '说服', '魅惑', '会计'], credit: [9, 60] },
  运动员: { skills: ['攀爬', '跳跃', '格斗(斗殴)', '游泳', '投掷', '闪避', '骑术', '魅惑'], credit: [9, 70] },
  吟游诗人: { skills: ['表演', '魅惑', '聆听', '心理学', '历史', '话术', '外语', '妙手'], credit: [9, 30] },
  黑帮: { skills: ['格斗(斗殴)', '射击(手枪)', '恐吓', '话术', '心理学', '潜行', '侦查', '汽车驾驶'], credit: [5, 30] },
};

// 伤害加值和体格
function dbOf(strSiz) {
  if (strSiz <= 64) return ['-2', -2]; if (strSiz <= 84) return ['-1', -1]; if (strSiz <= 124) return ['0', 0];
  if (strSiz <= 164) return ['1d4', 1]; if (strSiz <= 204) return ['1d6', 2];
  const k = Math.ceil((strSiz - 204) / 80); return [`${k + 1}d6`, k + 2];
}
function movOf({ STR, DEX, SIZ }) { return STR < SIZ && DEX < SIZ ? 7 : STR > SIZ && DEX > SIZ ? 9 : 8; }

// 掷一组属性（.coc 车卡用）
function rollAttrs() {
  const r3 = () => (d(6) + d(6) + d(6)) * 5, r2 = () => (d(6) + d(6) + 6) * 5;
  return { STR: r3(), CON: r3(), SIZ: r2(), DEX: r3(), APP: r3(), INT: r2(), POW: r3(), EDU: r2(), LUCK: r3() };
}
const attrSum = a => ATTRS.reduce((s, k) => s + a[k], 0);

// 车卡：掷属性（或用给的），按职业的八个本职技能 + 四个兴趣技能分点。
// 点数直接按顺序给目标值（简化，免得模型或用户在开团前算半天）；之后可以用 .st 改
const OCC_TARGETS = [70, 60, 60, 50, 50, 50, 40, 40], INT_TARGETS = [50, 40, 35, 30];
function makeSheet({ name, occupation, age, background, skills = [], interests = [], attrs } = {}) {
  const a = { ...(attrs || rollAttrs()) };
  for (const k of [...ATTRS, 'LUCK']) a[k] = Math.max(1, Math.min(99, Math.round(Number(a[k]) || 50)));
  const occ = OCCUPATIONS[occupation] || null;
  const occSkills = [...new Set([...(skills || []).map(canon), ...(occ ? occ.skills : [])].filter(s => s in SKILLS))].slice(0, 8);
  const intSkills = [...new Set((interests || []).map(canon).filter(s => s in SKILLS && !occSkills.includes(s)))].slice(0, 4);
  const sk = {};
  for (const [k, v] of Object.entries(SKILLS)) sk[k] = v === 'DEX/2' ? Math.floor(a.DEX / 2) : v === 'EDU' ? a.EDU : v;
  occSkills.forEach((s, i) => { sk[s] = Math.max(sk[s], OCC_TARGETS[i]); });
  intSkills.forEach((s, i) => { sk[s] = Math.max(sk[s], INT_TARGETS[i]); });
  const cr = occ ? occ.credit : [9, 40]; sk.信用评级 = Math.round((cr[0] + cr[1]) / 2);
  const hp = Math.floor((a.CON + a.SIZ) / 10), mp = Math.floor(a.POW / 5), [db, build] = dbOf(a.STR + a.SIZ);
  return {
    name: String(name || '无名调查员').slice(0, 20), occupation: String(occupation || '自由职业').slice(0, 20), age: Math.max(15, Math.min(89, Math.round(Number(age) || 25))),
    background: String(background || '').slice(0, 200), attrs: a,
    hp, hpMax: hp, mp, mpMax: mp, san: a.POW, sanMax: 99, luck: a.LUCK, mov: movOf(a), db, build,
    skills: sk, picked: [...occSkills, ...intSkills], status: [],
  };
}

// 在卡上找一个技能 / 属性的值。找不到返回 null
function valueOf(sheet, name) {
  const k = canon(name); if (!k || !sheet) return null;
  if (k === 'SAN') return { key: 'SAN', label: '理智', value: sheet.san };
  if (k === 'LUCK') return { key: 'LUCK', label: '幸运', value: sheet.luck };
  if (k === 'HP') return { key: 'HP', label: '体力', value: sheet.hp };
  if (k === 'MP') return { key: 'MP', label: '魔法', value: sheet.mp };
  if (ATTRS.includes(k)) return { key: k, label: ATTR_ZH[k], value: sheet.attrs[k] };
  if (k in sheet.skills) return { key: k, label: k, value: sheet.skills[k] };
  // 「射击」「格斗」这类只写了大类：找卡上同类里最高的
  const fam = Object.keys(sheet.skills).filter(s => s.startsWith(k + '('));
  if (fam.length) { const best = fam.sort((x, y) => sheet.skills[y] - sheet.skills[x])[0]; return { key: best, label: best, value: sheet.skills[best] }; }
  return null;
}
// 改卡：.st 侦查70 hp-2 san+1
function setValue(sheet, name, op, num) {
  const k = canon(name), cur = valueOf(sheet, k);
  const base = cur ? cur.value : 0, v = Math.max(0, Math.round(op === '+' ? base + num : op === '-' ? base - num : num));
  if (k === 'SAN') sheet.san = Math.min(sheet.sanMax, v);
  else if (k === 'LUCK') sheet.luck = Math.min(99, v);
  else if (k === 'HP') sheet.hp = Math.min(sheet.hpMax, v);
  else if (k === 'MP') sheet.mp = Math.min(sheet.mpMax, v);
  else if (ATTRS.includes(k)) sheet.attrs[k] = Math.min(99, v);
  else { if (!cur && !(k in SKILLS) && !/^\S{1,12}$/.test(k)) throw new Error(`技能名不对：${name}`); sheet.skills[cur ? cur.key : k] = Math.min(99, v); }
  return { key: k, before: base, after: valueOf(sheet, k).value };
}
// 受伤 / 治疗：amount 正数是伤害。一次伤害 ≥ 最大体力的一半是重伤；体力到 0 昏迷（重伤时濒死）
function damage(sheet, amount) {
  const before = sheet.hp, n = Math.round(Number(amount) || 0);
  sheet.hp = Math.max(0, Math.min(sheet.hpMax, sheet.hp - n));
  const notes = [];
  if (n > 0 && n >= Math.ceil(sheet.hpMax / 2) && n <= sheet.hpMax) { if (!sheet.status.includes('重伤')) sheet.status.push('重伤'); notes.push('重伤：要过体质检定，不过就昏迷'); }
  if (n > sheet.hpMax) { sheet.hp = 0; if (!sheet.status.includes('死亡')) sheet.status.push('死亡'); notes.push('一次伤害超过最大体力：当场死亡'); }
  else if (sheet.hp === 0 && n > 0) { const s = sheet.status.includes('重伤') ? '濒死' : '昏迷'; if (!sheet.status.includes(s)) sheet.status.push(s); notes.push(s === '濒死' ? '濒死：每轮要过体质检定，急救才能稳住' : '体力归零：昏迷'); }
  if (n < 0 && sheet.hp > 0) sheet.status = sheet.status.filter(s => s !== '昏迷' && s !== '濒死');
  return { before, after: sheet.hp, notes };
}

// 疯狂发作（即时症状），KP 可以参考
const BOUTS = [
  '失忆：只记得自己是谁，不记得刚才发生的事，持续 1d10 轮',
  '假性残疾：心因性的失明、失聪或肢体失灵，持续 1d10 轮',
  '暴力倾向：对身边的人或物发泄，持续 1d10 轮',
  '偏执：觉得所有人都在骗自己、想害自己，持续 1d10 轮',
  '人际依赖：把在场的某个人当成最亲近的人，言听计从，持续 1d10 轮',
  '昏厥：当场晕倒，1d10 轮后醒来',
  '逃避：不顾一切地逃离，持续 1d10 轮',
  '歇斯底里：大哭、大笑或尖叫，持续 1d10 轮',
  '恐惧症：获得一种新的恐惧症，恐惧源不在场也会以为在，持续 1d10 轮',
  '躁狂症：获得一种新的躁狂症，持续 1d10 轮',
];
const bout = () => BOUTS[d(10) - 1];

// ---------- 骰娘指令（.r .ra .rc .sc .st .en .coc .help），和 QQ 骰娘的写法尽量一样 ----------
// 返回 { cmd, ... }；不是指令返回 null。@名字 指定对谁（KP 让某个调查员掷）
function parse(text) {
  let s = String(text || '').trim();
  if (!/^[.。．]/.test(s)) return null;
  s = s.slice(1).trim();
  let target = null;
  const at = s.match(/\s*[@＠](\S+)\s*$/); if (at) { target = at[1]; s = s.slice(0, at.index).trim(); }
  let m;
  if ((m = s.match(/^(?:ra|rc)\s*([bp])?\s*(\d)?\s*(.*)$/i)) && /^(ra|rc)/i.test(s)) {
    let rest = m[3].trim(), bonus = m[1] ? (m[1].toLowerCase() === 'b' ? 1 : -1) * Number(m[2] || 1) : 0;
    let difficulty = 'regular';
    const dm = rest.match(/^(困难|极难|hard|extreme)\s*/i); if (dm) { difficulty = normDiff(dm[1]); rest = rest.slice(dm[0].length); }
    const vm = rest.match(/^(.*?)\s*[:：=]?\s*(\d{1,3})$/);
    const skill = (vm ? vm[1] : rest).trim(), value = vm ? Number(vm[2]) : null;
    return { cmd: 'check', skill: skill || null, value, difficulty, bonus, target };
  }
  if ((m = s.match(/^sc\s*(\S+\/\S+)\s*(\d{1,3})?$/i))) return { cmd: 'san', loss: m[1], value: m[2] ? Number(m[2]) : null, target };
  if ((m = s.match(/^st\s*(.+)$/i))) {
    const ops = [], re = /([^\d\s+\-=:：]+)\s*[:：=]?\s*([+-]?)\s*(\d*d\d+(?:[+-]\d+)?|\d{1,3})/gi; let x;
    while ((x = re.exec(m[1]))) ops.push({ name: x[1], op: x[2] || '=', amount: x[3] });
    if (!ops.length) throw new Error('.st 后面写「技能 数值」，比如 .st 侦查70 hp-2');
    return { cmd: 'set', ops, target };
  }
  if ((m = s.match(/^en\s*(\S+?)\s*(\d{1,3})?$/i))) return { cmd: 'growth', skill: m[1], value: m[2] ? Number(m[2]) : null, target };
  if ((m = s.match(/^coc\s*(\d)?$/i))) return { cmd: 'coc', n: Math.min(5, Math.max(1, Number(m[1] || 1))) };
  if ((m = s.match(/^ti$/i))) return { cmd: 'ti' };
  if (/^(help|帮助)$/i.test(s)) return { cmd: 'help' };
  if ((m = s.match(/^r(h)?\s*(.*)$/i))) {
    const rest = m[2].trim(); const em = rest.match(/^([\dd+\-*/()kh]+(?:db)?)(?:\s+(.*))?$/i);
    if (em && /\d|d/i.test(em[1])) return { cmd: 'roll', expr: em[1], reason: (em[2] || '').trim(), hidden: !!m[1], target };
    return { cmd: 'roll', expr: 'd100', reason: rest, hidden: !!m[1], target };
  }
  return { cmd: 'unknown', text: s };
}
const HELP = [
  '.r 2d6+3 理由　掷骰（不写就是 1d100）',
  '.ra 侦查　技能检定（也可以写 .ra 侦查60、.ra 困难侦查）',
  '.rab 侦查 / .rap 侦查　带一个奖励骰 / 惩罚骰（.rab2 两个）',
  '.sc 1/1d6　理智检定',
  '.st 侦查70 hp-2 san-3　改卡',
  '.en 侦查　成长检定',
  '.coc 3　掷三组属性看看',
  '.ti　疯狂发作症状',
  '你当 KP 时，在指令后面加 @名字 让那个调查员掷，比如 .ra 聆听 @小克',
].join('\n');

module.exports = { normDiff, roll, maxOf, d100, level, check, sanCheck, growth, makeSheet, valueOf, setValue, damage, rollAttrs, attrSum, parse, canon, bout, setRng, SKILLS, OCCUPATIONS, ATTRS, ATTR_ZH, LEVEL, DIFF, HELP };
