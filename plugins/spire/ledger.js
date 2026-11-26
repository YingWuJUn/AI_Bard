// 这局账本：复盘用的整局记录，让她从自己打过的局里学
//
// 以前复盘只看得到最后 30 条记录，看不到整局。账本按层记：进这层和离开时的血量、房间类型、遇到的敌人，
// 再记每个局外的选择（拿牌、跳过、篝火、商店、事件、走哪条路），当时直觉的第一选择也记下，
// 最后带上死的时候的牌组。复盘时 summary() 写成一段字给她看。
const COMBAT = new Set(['monster', 'elite', 'boss']);
const ROOM = { monster: '小怪', elite: '精英', boss: 'Boss', event: '问号', shop: '商店', fake_merchant: '商店', rest_site: '篝火', treasure: '宝箱' };

function makeLedger() {
  let floors = [], picks = [], deck = [], cur = null;

  function reset() { floors = []; picks = []; deck = []; cur = null; }

  // 每个画面调一次：s 是插件的状态（toState 之后的），raw 是游戏接口的原始状态（拿牌组）
  function onState(s, raw) {
    if (!s || !s.run || !s.player || s.state_type === 'menu') return;
    const f = s.run.floor, hp = Number(s.player.hp), max = Number(s.player.max_hp);
    if (!Number.isFinite(hp)) return;
    if (cur && (s.run.act < cur.act || (s.run.act === cur.act && f < cur.floor))) reset();   // 新开了一局（上一局没走到结算）
    if (!cur || cur.floor !== f || cur.act !== s.run.act) {
      cur = { act: s.run.act, floor: f, hpIn: hp, hp, max, room: '', foes: [] };
      floors.push(cur);
      if (floors.length > 80) floors.shift();
    }
    cur.hp = hp; cur.max = max;
    const t = s.state_type;
    if (COMBAT.has(t)) { if (!COMBAT.has(cur.room) || t === 'boss' || (t === 'elite' && cur.room === 'monster')) cur.room = t; }
    else if (ROOM[t] && !cur.room) cur.room = t;
    for (const e of ((s.battle || {}).enemies || [])) { const n = e.name || e.id; if (n && !cur.foes.includes(n) && cur.foes.length < 6) cur.foes.push(n); }
    const d = raw && raw.run && raw.run.deck;
    if (Array.isArray(d) && d.length) deck = d.map(c => (c.name || c.card_id || '?') + (c.upgraded ? '+' : ''));
  }

  // 局外做了一个选择：what 是写成人话的动作，gut 是当时直觉的第一选择（没有就空）
  function pick(s, what, gut) {
    if (!s || !s.run || COMBAT.has(s.state_type) || s.state_type === 'hand_select') return;
    if (/^(继续往前|接着听对话|点「)/.test(what)) return;
    picks.push({ act: s.run.act, floor: s.run.floor, hp: s.player ? `${s.player.hp}/${s.player.max_hp}` : '', what, gut: gut || '' });
    if (picks.length > 150) picks.shift();
  }

  function summary() {
    if (!floors.length) return '';
    const lines = [];
    const loss = x => x.hpIn - x.hp;
    lines.push('每层（进 → 出 血量）：');
    for (const x of floors) {
      const d = loss(x);
      lines.push(`- ${x.act}-${x.floor} ${ROOM[x.room] || '?'}${x.foes.length ? '（' + x.foes.join('、') + '）' : ''}：${x.hpIn} → ${x.hp}/${x.max}${d > 0 ? `（-${d}）` : d < 0 ? `（+${-d}）` : ''}`);
    }
    const worst = floors.filter(x => loss(x) > 0).sort((a, b) => loss(b) - loss(a)).slice(0, 5);
    if (worst.length) lines.push('', `掉血最多的几层：${worst.map(x => `${x.act}-${x.floor} ${ROOM[x.room] || '?'} -${loss(x)}`).join('，')}`);
    const byRoom = {};
    for (const x of floors) if (COMBAT.has(x.room)) { const k = ROOM[x.room], b = byRoom[k] || (byRoom[k] = { n: 0, lost: 0 }); b.n++; b.lost += Math.max(0, loss(x)); }
    const rs = Object.entries(byRoom).map(([k, b]) => `${k} ${b.n} 场共掉 ${b.lost}（平均 ${Math.round(b.lost / b.n)}）`);
    if (rs.length) lines.push(`战斗掉血：${rs.join('；')}`);
    if (picks.length) {
      lines.push('', '局外的选择（【直觉】是直觉当时的第一选择，引擎里的写法，可能是英文 ID）：');
      for (const p of picks) lines.push(`- ${p.act}-${p.floor} HP ${p.hp}：${p.what}${p.gut ? `【直觉：${p.gut}】` : ''}`);
    }
    if (deck.length) lines.push('', `最后的牌组（${deck.length} 张）：${count(deck)}`);
    return lines.join('\n');
  }

  return { reset, onState, pick, summary, get floors() { return floors; }, get picks() { return picks; } };
}

function count(list) {
  const m = new Map(); for (const x of list) m.set(x, (m.get(x) || 0) + 1);
  return [...m].map(([k, n]) => n > 1 ? `${k}×${n}` : k).join('、');
}

module.exports = { makeLedger };
