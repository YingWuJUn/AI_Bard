// 怪物图鉴（用户 2026-11-14："是否需要把各个敌人的数值，特性，每回合的意图写成单独的记录，在有需要的时候就调用？"）
//
// 模组每回合都给出敌人的血量、特性和这回合的意图，所以「这回合」不用存；这里存的是跨回合、跨局的：
//   出招规律（每场每回合的意图连起来）、见过的血量范围、特性说明、她自己写的打法笔记（复盘、找思路、你手动写的）。
// 程序每秒读画面时顺手记（不花钱），一场打完存一次；想的时候只把这场里出现的敌人那几条带上。
// 存在同步文件夹 _spire/bestiary.json，按敌人分条（entity_id 去掉末尾编号，比如 CORPSE_SLUG_0 → CORPSE_SLUG）。
const fs = require('fs');
const { writeAtomic } = require('../../../src/core/safe');

const MAX_FIGHTS = 6, MAX_NOTES = 6, MAX_ROUNDS = 12;
// 出招规律（自动统计）：把几场里每个回合的意图放在一起看，哪几回合每次都一样（用户 2026-11-14："跨回合的出招规律和怪物机制也记录下来"）
function autoPattern(e) {
  const fs_ = (e.fights || []).map(f => Object.fromEntries(String(f.seq).split(' → ').map(x => { const i = x.indexOf(':'); return [Number(x.slice(0, i)), x.slice(i + 1)]; })));
  if (!fs_.length) return '';
  const rounds = [...new Set(fs_.flatMap(f => Object.keys(f).map(Number)))].sort((a, b) => a - b).slice(0, 8);
  const parts = rounds.map(r => { const seen = [...new Set(fs_.map(f => f[r]).filter(Boolean))]; return seen.length === 1 ? `${r}:${seen[0]}` : `${r}:${seen.slice(0, 3).join('/')}（不固定）`; });
  return `${parts.join(' → ')}（${fs_.length} 场）`;
}
const keyOf = e => String(e.entity_id || e.name || '').replace(/_\d+$/, '').toUpperCase() || String(e.name || '?');
const intentText = e => (e.intents || []).map(i => `${i.title || i.type || ''}${i.label ? ' ' + i.label : ''}`.trim()).filter(Boolean).join('+') || '？';

module.exports = function makeBestiary(file) {
  let db = {}; try { db = JSON.parse(fs.readFileSync(file, 'utf8')) || {}; } catch {}
  let fight = null;   // 这场战斗：{ floor, act, rounds: { key: { round: intent } }, names, last }
  const save = () => { try { writeAtomic(file, JSON.stringify(db, null, 1)); } catch {} };
  const entry = (key, name) => (db[key] = db[key] || { name, seen: 0, hp: [0, 0], statuses: {}, fights: [], notes: [], pattern: '', mechanics: [], t: 0 });

  // 每次读到画面都调一下；战斗结束（画面不再是战斗）时把这场记下来
  function observe(s, inCombat) {
    const b = s && s.battle;
    if (inCombat && b && Array.isArray(b.enemies)) {
      const run = s.run || {};
      if (!fight || fight.floor !== run.floor || fight.act !== run.act) { commit(); fight = { floor: run.floor, act: run.act, rounds: {}, names: {}, maxHp: {}, minHp: {} }; }
      const r = b.round || 0;
      for (const e of b.enemies) {
        if (!e || e.hp <= 0) continue;
        const k = keyOf(e); fight.names[k] = e.name || k;
        fight.maxHp[k] = Math.max(fight.maxHp[k] || 0, e.max_hp || 0);
        if (e.max_hp) fight.minHp[k] = Math.min(fight.minHp[k] || Infinity, e.max_hp);
        const rr = fight.rounds[k] = fight.rounds[k] || {};
        // 同一种敌人有几只时，按编号区分写在一起（A / B）
        const tag = (b.enemies.filter(x => keyOf(x) === k).length > 1) ? `${String.fromCharCode(65 + (Number((String(e.entity_id || '').match(/_(\d+)$/) || [])[1]) || 0))}:` : '';
        // 每回合每只只留一条（真游戏 2026-11-14：敌人回合时意图会换成下回合的，同一回合读到两遍）：只在玩家回合记，后读到的覆盖前面的
        if (!b.turn || b.turn === 'player') (rr[r] = rr[r] || {})[tag] = intentText(e);
        const en = entry(k, e.name || k);
        // 只记敌人自带的特性（不是我们打上去的负面效果），而且只在第一次见到时记（层数会变）
        for (const st of e.status || []) if (st && st.id && st.type !== 'Debuff' && !en.statuses[st.id]) en.statuses[st.id] = { name: st.name || st.id, description: String(st.description || '').slice(0, 160) };
      }
      return;
    }
    if (fight && s && !['unknown', 'game_over'].includes(s.state_type) && !(inCombat && !b)) commit();   // 结算画面留给 gameOver 记结果
  }
  function commit(outcome) {
    if (!fight) return;
    const f = fight; fight = null;
    let changed = false;
    for (const [k, rounds] of Object.entries(f.rounds)) {
      const en = entry(k, f.names[k]);
      const one = v => (typeof v === 'string' ? v : Object.keys(v).sort().map(t => t + v[t]).join('，'));
      const seq = Object.keys(rounds).map(Number).sort((a, b) => a - b).slice(0, MAX_ROUNDS).map(r => `${r}:${one(rounds[r])}`).join(' → ');
      if (!seq) continue;
      en.name = f.names[k] || en.name; en.seen++; en.t = Date.now();
      const hp = f.maxHp[k] || 0, lo = Number.isFinite(f.minHp[k]) ? f.minHp[k] : hp;
      if (hp) en.hp = [en.hp[0] ? Math.min(en.hp[0], lo) : lo, Math.max(en.hp[1] || 0, hp)];
      en.fights = [...(en.fights || []).filter(x => x.seq !== seq), { act: f.act, floor: f.floor, seq, ...(outcome ? { outcome } : {}) }].slice(-MAX_FIGHTS);
      changed = true;
    }
    if (changed) save();
  }
  // 想的时候带上：这场战斗里出现的敌人（或者 keys 指定的）
  function hint(s, keys) {
    const ks = keys || [...new Set((((s || {}).battle || {}).enemies || []).map(keyOf))];
    return ks.filter(k => db[k]).slice(0, 4).map(k => {
      const e = db[k];
      const sts = Object.values(e.statuses || {}).slice(0, 4).map(x => `${x.name}（${x.description}）`).join('；');
      return `- ${e.name}（见过 ${e.seen} 次${e.hp[1] ? `，血量 ${e.hp[0] === e.hp[1] ? e.hp[0] : e.hp[0] + '~' + e.hp[1]}` : ''}）` +
        (sts ? `\n  特性：${sts}` : '') +
        ((e.fights || []).length ? `\n  出招统计：${autoPattern(e)}` : '') +
        (e.pattern ? `\n  你总结的出招规律：${e.pattern}` : '') +
        ((e.mechanics || []).length ? `\n  机制：${e.mechanics.join('；')}` : '') +
        ((e.notes || []).length ? `\n  打法笔记：${e.notes.join('；')}` : '');
    }).join('\n').slice(0, 2400);
  }
  // 名字或 key 找敌人（复盘、找思路写笔记用）
  const find = name => { const n = String(name || '').trim().toLowerCase(); if (!n) return null; return Object.keys(db).find(k => k.toLowerCase() === n || String(db[k].name).toLowerCase() === n) || Object.keys(db).find(k => n.includes(String(db[k].name).toLowerCase())) || null; };
  function addNote(name, note) {
    const k = find(name); const t = String(note || '').trim().slice(0, 120); if (!k || !t) return false;
    const e = db[k]; e.notes = [...(e.notes || []).filter(x => x !== t), t].slice(-MAX_NOTES); e.t = Date.now(); save(); return true;
  }
  // 复盘时她总结的：出招规律（一句话，覆盖旧的）、机制（追加，最多 6 条）
  function learn(name, { pattern, mechanic, note } = {}) {
    const k = find(name); if (!k) return false;
    const e = db[k]; let ch = false;
    const p = String(pattern || '').trim().slice(0, 160); if (p && p !== e.pattern) { e.pattern = p; ch = true; }
    const m = String(mechanic || '').trim().slice(0, 120); if (m && !(e.mechanics || []).includes(m)) { e.mechanics = [...(e.mechanics || []), m].slice(-MAX_NOTES); ch = true; }
    const n = String(note || '').trim().slice(0, 120); if (n && !(e.notes || []).includes(n)) { e.notes = [...(e.notes || []), n].slice(-MAX_NOTES); ch = true; }
    if (ch) { e.t = Date.now(); save(); }
    return ch;
  }
  return {
    observe, commit, hint, find, addNote, learn, autoPattern,
    // 这次战斗里出现过的敌人（复盘时给她看图鉴用）
    recentKeys: () => Object.keys(db).sort((a, b) => (db[b].t || 0) - (db[a].t || 0)).slice(0, 8),
    list: () => Object.entries(db).sort((a, b) => (b[1].t || 0) - (a[1].t || 0)).map(([key, e]) => ({ key, ...e, auto: autoPattern(e) })),
    // 窗口里手动改：notes / mechanics 一行一条，pattern 一句
    setNotes: (key, notes, extra = {}) => {
      if (!db[key]) return false; const clean = a => (a || []).map(x => String(x).trim().slice(0, 120)).filter(Boolean).slice(0, MAX_NOTES);
      db[key].notes = clean(notes); if (Array.isArray(extra.mechanics)) db[key].mechanics = clean(extra.mechanics); if (typeof extra.pattern === 'string') db[key].pattern = extra.pattern.trim().slice(0, 160);
      save(); return true;
    },
    remove: key => { if (!db[key]) return false; delete db[key]; save(); return true; },
    names: () => Object.values(db).map(e => e.name),
  };
};
