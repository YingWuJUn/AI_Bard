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
// 对抗检定：两边各掷一次。至少普通成功才可能赢；成功等级高的赢，等级一样技能高的赢，技能也一样骰子小的赢；两边都失败谁也没赢。
// 返回 1（a 赢）、-1（b 赢）、0（平局 / 都没成功）
function opposed(a, b) {
  const ok = x => x.level !== 'fail' && x.level !== 'fumble';
  if (!ok(a) && !ok(b)) return 0;
  if (RANK[a.level] !== RANK[b.level]) return RANK[a.level] > RANK[b.level] ? 1 : -1;
  if (a.skill !== b.skill) return a.skill > b.skill ? 1 : -1;
  if (a.value !== b.value) return a.value < b.value ? 1 : -1;
  return 0;
}
// 成长检定：掷出大于技能值（或大于 95）就加 1d10
function growth(skill) {
  const v = d(100);
  if (v > skill || v > 95) { const g = d(10); return { value: v, up: g, after: skill + g, text: `D100=${v}/${skill} 成长成功，+1d10=${g}（${skill} → ${skill + g}）` }; }
  return { value: v, up: 0, after: skill, text: `D100=${v}/${skill} 没有成长` };
}

// ---------- 技能、职业、车卡（数据在 coc7-data.js） ----------
const { SKILLS, SOCIAL, ALIAS, OCCUPATIONS, AGES, WEAPONS, BACKSTORY, wealth, pointsFormula, DEFAULT_SPEC, MODERN_ONLY, NONSTD, isModern } = require('./coc7-data');
const ATTRS = ['STR', 'CON', 'SIZ', 'DEX', 'APP', 'INT', 'POW', 'EDU'];
const ATTR_ZH = { STR: '力量', CON: '体质', SIZ: '体型', DEX: '敏捷', APP: '外貌', INT: '智力', POW: '意志', EDU: '教育', LUCK: '幸运', SAN: '理智', HP: '体力', MP: '魔法' };
const canon = name => {
  const s = String(name || '').trim().replace(/（/g, '(').replace(/）/g, ')').replace(/\s+/g, '');
  if (!s) return '';
  const low = s.toLowerCase();
  if (ALIAS[s]) return ALIAS[s];
  if (ALIAS[low]) return ALIAS[low];
  if (ATTRS.includes(s.toUpperCase()) || ['LUCK', 'SAN', 'HP', 'MP'].includes(s.toUpperCase())) return s.toUpperCase();
  // 「科学（化学）」「射击：手枪」这类写法
  const m = s.match(/^(艺术|技艺|手艺|艺术和手艺|艺术\/手艺|科学|格斗|射击|外语|语言|驾驶|操纵|生存)[(:：]?([^)]+)\)?$/);
  if (m) {
    const cat = { 技艺: '艺术', 手艺: '艺术', 艺术和手艺: '艺术', '艺术/手艺': '艺术', 语言: '外语', 操纵: '驾驶' }[m[1]] || m[1];
    const sub = ALIAS[m[2]] && /\(/.test(ALIAS[m[2]]) ? ALIAS[m[2]].replace(/^.*\(|\)$/g, '') : m[2];
    for (const k of [`${cat}(${sub})`, `${cat}(${sub}学)`, `${cat}(${sub.replace(/学$/, '')})`]) if (k in SKILLS) return k;
  }
  return s;
};
const baseOf = (skill, a) => { const v = SKILLS[skill]; return v === 'DEX/2' ? Math.floor(a.DEX / 2) : v === 'EDU' ? a.EDU : typeof v === 'number' ? v : 1; };

// 伤害加值和体格
function dbOf(strSiz) {
  if (strSiz <= 64) return ['-2', -2]; if (strSiz <= 84) return ['-1', -1]; if (strSiz <= 124) return ['0', 0];
  if (strSiz <= 164) return ['1d4', 1]; if (strSiz <= 204) return ['1d6', 2];
  const k = Math.ceil((strSiz - 204) / 80); return [`${k + 1}d6`, k + 2];
}
function movOf({ STR, DEX, SIZ }, age = 25) {
  const base = STR < SIZ && DEX < SIZ ? 7 : STR > SIZ && DEX > SIZ ? 9 : 8;
  return Math.max(1, base - ((AGES.find(x => age >= x.min && age <= x.max) || {}).mov || 0));
}

// 掷一组属性（.coc 车卡用）：力量、体质、敏捷、外貌、意志、幸运 3d6×5；体型、智力、教育 (2d6+6)×5
function rollAttrs() {
  const r3 = () => (d(6) + d(6) + d(6)) * 5, r2 = () => (d(6) + d(6) + 6) * 5;
  return { STR: r3(), CON: r3(), SIZ: r2(), DEX: r3(), APP: r3(), INT: r2(), POW: r3(), EDU: r2(), LUCK: r3() };
}
const attrSum = a => ATTRS.reduce((s, k) => s + a[k], 0);

// 年龄修正：改 attrs（就地），返回说明
function applyAge(a, age) {
  const row = AGES.find(x => age >= x.min && age <= x.max); if (!row) return [];
  const notes = [];
  if (row.young) {
    const s = Math.min(5, Math.max(0, a.STR - 5)); a.STR -= Math.ceil(s / 2); a.SIZ -= Math.floor(s / 2) + (5 - s); a.EDU = Math.max(5, a.EDU - 5);
    const l2 = (d(6) + d(6) + d(6)) * 5; if (l2 > a.LUCK) { notes.push(`幸运掷两次取高：${a.LUCK} / ${l2}`); a.LUCK = l2; } else notes.push(`幸运掷两次取高：${a.LUCK} / ${l2}`);
    notes.push('15~19 岁：力量和体型一共扣 5，教育扣 5');
  }
  for (let i = 0; i < row.edu; i++) { const v = d(100); if (v > a.EDU) { const g = d(10); a.EDU = Math.min(99, a.EDU + g); notes.push(`教育增强检定 ${v} > 原值，+${g}`); } else notes.push(`教育增强检定 ${v}，没有增长`); }
  if (row.phys) {
    // 力量、体质、敏捷平均扣，扣不动的（到 1 了）由别的补上
    let left = row.phys; const keys = ['STR', 'CON', 'DEX'];
    while (left > 0 && keys.some(k => a[k] > 1)) for (const k of keys) if (left > 0 && a[k] > 1) { a[k]--; left--; }
    notes.push(`力量 / 体质 / 敏捷一共扣 ${row.phys}`);
  }
  if (row.app) { a.APP = Math.max(1, a.APP - row.app); notes.push(`外貌扣 ${row.app}`); }
  if (row.mov) notes.push(`移动 -${row.mov}`);
  return notes;
}

// 本职技能点（按职业公式，alt 里的属性取最高）和兴趣技能点（智力×2）
function occPoints(occ, a) {
  const o = OCCUPATIONS[occ]; if (!o) return a.EDU * 4;
  return o.points.reduce((s, [k, n]) => s + a[k] * n, 0) + (o.alt ? Math.max(...o.alt.map(k => a[k])) * 2 : 0);
}

// 把职业的 8 个本职技能落实成具体技能：固定的照抄，「a|b」「社交」「任意」从 wanted 里按顺序挑合适的
function resolveOccSkills(occ, wanted = []) {
  const o = OCCUPATIONS[occ]; const want = [...new Set((wanted || []).map(canon).filter(k => k in SKILLS && k !== '信用评级' && k !== '克苏鲁神话'))];
  if (!o) return want.slice(0, 8);
  const out = [];
  const take = pred => { const i = want.findIndex(k => pred(k) && !out.includes(k)); if (i < 0) return null; return want.splice(i, 1)[0]; };
  for (const slot of o.skills) {
    if (slot === '社交') { out.push(take(k => SOCIAL.includes(k)) || SOCIAL.find(k => !out.includes(k))); continue; }
    if (slot === '任意') { out.push(null); continue; }
    // 'a|b'、'格斗(*)'（格斗的任一专攻）
    const opts = slot.split('|'), fits = k => opts.some(o => o === k || (o.endsWith('(*)') && k.startsWith(o.slice(0, -3) + '(')));
    const fallback = opts.flatMap(o => (o.endsWith('(*)') ? [DEFAULT_SPEC[o.slice(0, -3)], ...Object.keys(SKILLS).filter(k => k.startsWith(o.slice(0, -3) + '('))] : [o])).find(k => k && !out.includes(k));
    out.push(take(fits) || fallback || opts[0]);
  }
  // 「任意」最后填：用 wanted 里剩下的，没有就挑侦查、聆听这类常用的
  const common = ['侦查', '聆听', '图书馆使用', '心理学', '闪避', '急救', '潜行', '说服'];
  for (let i = 0; i < out.length; i++) if (!out[i]) out[i] = take(k => !out.includes(k)) || common.find(k => !out.includes(k));
  return out;
}

// 按权重分点：每个技能最多加到 cap，分不完的往后挪。返回 { 技能: 加的点 }
function spread(points, skills, base, { cap = 80, weights } = {}) {
  const alloc = Object.fromEntries(skills.map(k => [k, 0])); let left = points;
  const w = weights || skills.map((_, i) => Math.max(0.6, 1.6 - i * 0.12));
  for (let round = 0; round < 5 && left > 0; round++) {
    const room = skills.map(k => Math.max(0, cap - base[k] - alloc[k]));
    const tw = skills.reduce((s, k, i) => s + (room[i] > 0 ? w[i] : 0), 0); if (!tw) break;
    let used = 0;
    skills.forEach((k, i) => { if (!room[i]) return; const add = Math.min(room[i], Math.floor(left * w[i] / tw)); alloc[k] += add; used += add; });
    if (!used) { const i = room.findIndex(r => r > 0); alloc[skills[i]] += 1; used = 1; }
    left -= used;
  }
  return alloc;
}

// 车卡。mode：'standard' 按规则书分职业点和兴趣点（默认）；'quick' 是快速开始规则（本职 70/60/60/50/50/50/40/40，信用评级 40，四个兴趣各 +20）
const QUICK_OCC = [70, 60, 60, 50, 50, 50, 40, 40];
// 快速开始的属性：80、70、60、60、50、50、50、40，先给职业技能点公式里用到的属性（乘数大的先），幸运照常 3d6×5
const QUICK_ATTRS = [80, 70, 60, 60, 50, 50, 50, 40];
function quickAttrs(occ) {
  const o = OCCUPATIONS[occ] || OCCUPATIONS.私家侦探;
  const keys = [...new Set([...[...o.points].sort((x, y) => y[1] - x[1]).map(([k]) => k), ...(o.alt || []), 'DEX', 'INT', 'CON', 'POW', 'APP', 'SIZ', 'STR', 'EDU'])];
  const a = Object.fromEntries(keys.map((k, i) => [k, QUICK_ATTRS[i]]));
  a.LUCK = (d(6) + d(6) + d(6)) * 5;
  return a;
}
function makeSheet({ name, occupation, age, gender, residence, birthplace, background, skills = [], interests = [], attrs, weapons, backstory, mode = 'standard', era, player } = {}) {
  const a = { ...(attrs || (mode === 'quick' ? quickAttrs(occupation) : rollAttrs())) };
  for (const k of [...ATTRS, 'LUCK']) a[k] = Math.max(1, Math.min(99, Math.round(Number(a[k]) || 50)));
  age = Math.max(15, Math.min(89, Math.round(Number(age) || 25)));
  const ageNotes = attrs && attrs.aged ? [] : applyAge(a, age);
  const occ = OCCUPATIONS[occupation] ? occupation : '私家侦探';
  const occSkills = resolveOccSkills(occ, skills);
  const intSkills = [...new Set((interests || []).map(canon).filter(k => k in SKILLS && !occSkills.includes(k) && k !== '克苏鲁神话' && k !== '信用评级'))].slice(0, 6);
  const base = Object.fromEntries(Object.keys(SKILLS).map(k => [k, baseOf(k, a)]));
  const o = OCCUPATIONS[occ];
  const sheet = {
    name: String(name || '无名调查员').slice(0, 20), player: String(player || '').slice(0, 20), occupation: occ, age, gender: String(gender || '').slice(0, 10),
    residence: String(residence || '').slice(0, 30), birthplace: String(birthplace || '').slice(0, 30), era: String(era || '').slice(0, 20),
    background: String(background || '').slice(0, 300), attrs: { ...a }, ageNotes, mode,
    occSkills, intSkills, picked: [...occSkills, ...intSkills],
    points: { occ: mode === 'quick' ? 0 : occPoints(occ, a), int: mode === 'quick' ? 0 : a.INT * 2, formula: pointsFormula(o) },
    alloc: { occ: {}, int: {} }, skills: {}, status: [],
    weapons: [...new Set(['徒手', ...((weapons || []).filter(w => w in WEAPONS))])].slice(0, 4),
    backstory: Object.fromEntries(Object.keys(BACKSTORY).map(k => [k, String((backstory || {})[k] || '').slice(0, 200)])),
  };
  if (mode === 'quick') {
    occSkills.forEach((k, i) => { sheet.alloc.occ[k] = Math.max(0, QUICK_OCC[i] - base[k]); });
    sheet.alloc.occ.信用评级 = Math.max(o.cr[0], Math.min(o.cr[1], 40));
    intSkills.slice(0, 4).forEach(k => { sheet.alloc.int[k] = 20; });
  } else {
    // 先把信用评级分到职业范围的三分之一处，剩下的按顺序分给本职技能
    const cr = Math.min(sheet.points.occ, Math.round(o.cr[0] + (o.cr[1] - o.cr[0]) / 3));
    sheet.alloc.occ = { 信用评级: cr, ...spread(sheet.points.occ - cr, occSkills, base) };
    sheet.alloc.int = spread(sheet.points.int, intSkills.length ? intSkills : occSkills, Object.fromEntries(Object.keys(base).map(k => [k, base[k] + (sheet.alloc.occ[k] || 0)])), { cap: 75 });
  }
  recalc(sheet);
  const hp = Math.floor((a.CON + a.SIZ) / 10), mp = Math.floor(a.POW / 5);
  Object.assign(sheet, { hp, hpMax: hp, mp, mpMax: mp, san: a.POW, sanStart: a.POW, sanMax: 99 - sheet.skills.克苏鲁神话, luck: a.LUCK });
  return sheet;
}
// 按属性、分点重算技能值、派生值（改了分点或属性后调用；不动当前的 HP / SAN / 幸运）
function recalc(s) {
  const a = s.attrs;
  const modern = isModern(s.era);
  for (const k of Object.keys(SKILLS)) if (modern || !MODERN_ONLY.includes(k) || s.alloc.occ[k] || s.alloc.int[k]) s.skills[k] = Math.min(99, baseOf(k, a) + (s.alloc.occ[k] || 0) + (s.alloc.int[k] || 0) + ((s.growth || {})[k] || 0));
  for (const [k, v] of Object.entries(s.extra || {})) s.skills[k] = v;   // .st 直接改过的
  const [db, build] = dbOf(a.STR + a.SIZ); s.db = db; s.build = build; s.mov = movOf(a, s.age);
  s.points.occLeft = s.points.occ - Object.values(s.alloc.occ).reduce((x, y) => x + y, 0);
  s.points.intLeft = s.points.int - Object.values(s.alloc.int).reduce((x, y) => x + y, 0);
  const cr = s.skills.信用评级; s.wealth = wealth(cr, s.era);
  s.hpMax = Math.floor((a.CON + a.SIZ) / 10); s.mpMax = Math.floor(a.POW / 5); s.sanMax = 99 - (s.skills.克苏鲁神话 || 0);
  return s;
}
// 调查员页上改分点：occ / int 是 { 技能: 点数 }。不能超过总点数，技能最多 99，信用评级要在职业范围里（规则书：信用评级用本职点）
function setAlloc(s, { occ, int } = {}) {
  const clean = o => Object.fromEntries(Object.entries(o || {}).map(([k, v]) => [canon(k), Math.max(0, Math.round(Number(v) || 0))]).filter(([k, v]) => (k in SKILLS) && v > 0));
  const no = occ ? clean(occ) : s.alloc.occ, ni = int ? clean(int) : s.alloc.int;
  const sum = o => Object.values(o).reduce((x, y) => x + y, 0);
  if (sum(no) > s.points.occ) throw new Error(`本职技能点超了：用了 ${sum(no)}，一共 ${s.points.occ}`);
  if (sum(ni) > s.points.int) throw new Error(`兴趣技能点超了：用了 ${sum(ni)}，一共 ${s.points.int}`);
  for (const k of Object.keys(no)) if (k !== '信用评级' && !s.occSkills.includes(k)) throw new Error(`「${k}」不是本职技能，要用兴趣点`);
  if (ni.克苏鲁神话 || no.克苏鲁神话) throw new Error('克苏鲁神话不能用技能点加');
  const o = OCCUPATIONS[s.occupation]; const cr = no.信用评级 || 0;
  if (o && (cr < o.cr[0] || cr > o.cr[1])) throw new Error(`${s.occupation}的信用评级要在 ${o.cr[0]}~${o.cr[1]} 之间`);
  const a = s.attrs;
  for (const k of new Set([...Object.keys(no), ...Object.keys(ni)])) if (baseOf(k, a) + (no[k] || 0) + (ni[k] || 0) > 99) throw new Error(`「${k}」超过 99 了`);
  s.alloc = { occ: no, int: ni }; return recalc(s);
}
// 武器伤害：extreme 为 true 时（极难成功）穿刺武器打出最大伤害再加一次，别的武器打出最大伤害
function weaponDamage(s, name, { extreme = false } = {}) {
  const w = WEAPONS[name]; if (!w) throw new Error(`没有这件武器：${name}`);
  // 半个伤害加值：掷出伤害加值再除以 2（规则书：投掷武器加一半的伤害加值）
  const expr = w.damage.split('/')[0].replace('半db', '(db)/2').replace(/\+燃烧$/, '');
  if (!extreme) { const r = roll(expr, { db: s.db }); return { total: Math.max(0, r.total), text: `${name} ${r.text}` }; }
  const max = maxOf(expr.replace(/db/g, `(${s.db})`));
  if (w.imp) { const r = roll(expr.replace(/[+-]?\(db\)\/2|[+-]?db/g, ''), {}); return { total: max + r.total, text: `${name} 极难成功贯穿：最大 ${max} + ${r.text}` }; }
  return { total: max, text: `${name} 极难成功：最大伤害 ${max}` };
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
  else if (ATTRS.includes(k)) { sheet.attrs[k] = Math.max(1, Math.min(99, v)); if (sheet.alloc) { recalc(sheet); sheet.hp = Math.min(sheet.hp, sheet.hpMax); sheet.mp = Math.min(sheet.mp, sheet.mpMax); } }
  else {
    if (!cur && !(k in SKILLS) && !/^\S{1,12}$/.test(k)) throw new Error(`技能名不对：${name}`);
    const key = cur ? cur.key : k; sheet.extra = { ...(sheet.extra || {}), [key]: Math.min(99, v) }; sheet.skills[key] = Math.min(99, v);
    if (key === '信用评级') sheet.wealth = wealth(sheet.skills[key], sheet.era);
    if (key === '克苏鲁神话') { sheet.sanMax = 99 - sheet.skills[key]; sheet.san = Math.min(sheet.san, sheet.sanMax); }
  }
  return { key: k, before: base, after: valueOf(sheet, k).value };
}
// 受伤 / 治疗：amount 正数是伤害。一次伤害 ≥ 最大体力的一半是重伤；体力到 0 昏迷（重伤时濒死）
function damage(sheet, amount) {
  const before = sheet.hp, n = Math.round(Number(amount) || 0);
  sheet.hp = Math.max(0, Math.min(sheet.hpMax, sheet.hp - n));
  const notes = [];
  if (n > 0 && n >= Math.ceil(sheet.hpMax / 2) && n <= sheet.hpMax) {
    if (!sheet.status.includes('重伤')) sheet.status.push('重伤');
    // 重伤当场过体质检定，没过就昏迷
    if (sheet.hp > 0) { const c = check(sheet.attrs.CON); notes.push(`重伤：体质 ${c.text}${c.success ? '，撑住了' : '，昏了过去'}`); if (!c.success && !sheet.status.includes('昏迷')) sheet.status.push('昏迷'); }
    else notes.push('重伤');
  }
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
  let m0;
  // KP 用的：.w @名字 悄悄话、.show 图名、.combat on|off、.day
  if ((m0 = s.match(/^w\s*[@＠](\S+)\s+([\s\S]+)$/i))) return { cmd: 'whisper', target: m0[1], text: m0[2].trim() };
  if ((m0 = s.match(/^show\s+(.+)$/i))) return { cmd: 'show', file: m0[1].trim() };
  if ((m0 = s.match(/^(?:combat|战斗)\s*(on|off|开|关|开始|结束)?$/i))) return { cmd: 'combat', on: !/off|关|结束/i.test(m0[1] || 'on') };
  if (/^(day|新的一天|过夜)$/i.test(s)) return { cmd: 'day' };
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
  if ((m = s.match(/^en\s*(\S+?)?\s*(\d{1,3})?$/i))) return { cmd: 'growth', skill: m[1] || null, value: m[2] ? Number(m[2]) : null, target };
  if (/^(push|孤注一掷|孤注)$/i.test(s)) return { cmd: 'push', target };
  if (/^(luck|幸运|花幸运)$/i.test(s)) return { cmd: 'luck', target };
  if ((m = s.match(/^(?:dmg|伤害)\s*(.*?)\s*(极难|贯穿)?$/i))) return { cmd: 'dmg', weapon: m[1].trim() || null, extreme: !!m[2], target };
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
  '.en 侦查　成长检定（.en 不写技能：这局成功过的技能都检定一次）',
  '.push　孤注一掷：重掷刚才失败的检定（失败后果更严重）',
  '.luck　花幸运：把刚才失败的检定补成成功（差几点花几点）',
  '.dmg .38 左轮　掷武器伤害（后面加「极难」按极难成功算）',
  '.rh 1d100　暗骰',
  '.coc 3　掷三组属性看看',
  '.ti　疯狂发作症状',
  '你当 KP 时，在指令后面加 @名字 让那个调查员掷，比如 .ra 聆听 @小克',
  '你当 KP 时还能用：.w @名字 悄悄话　.show 图名（给大家看资料图）　.combat on / off（战斗轮按敏捷行动）　.day（过了一天：每日理智重算、自然恢复 1 点体力）',
  '// 开头、双括号（（ ））或「场外：」开头的话是场外：问 KP 规则、问刚才发生了什么，不占你的行动',
].join('\n');

module.exports = { opposed, quickAttrs, MODERN_ONLY, NONSTD, isModern, normDiff, roll, maxOf, d100, level, check, sanCheck, growth, makeSheet, recalc, setAlloc, applyAge, occPoints, resolveOccSkills, weaponDamage, valueOf, setValue, damage, rollAttrs, attrSum, parse, canon, bout, setRng, SKILLS, SOCIAL, OCCUPATIONS, AGES, WEAPONS, BACKSTORY, wealth, pointsFormula, ATTRS, ATTR_ZH, LEVEL, DIFF, HELP };
