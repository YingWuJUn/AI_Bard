// 游戏联动：把爬塔、跑团发来的东西翻成直播里能用的三样
//   context  现在游戏里是什么情况（一段话，写进她每句话的提示里）
//   say      她自己在游戏里说的话（直接念，不花模型钱）
//   event    值得说一句的大事（交给导播，她用模型点评一句；有间隔、算花费上限）
// 不依赖 Electron，测试里直接用（见 scripts/test-live.js）。

const COMBAT = new Set(['monster', 'elite', 'boss']);
const names = g => (g && g.enemies ? g.enemies.map(e => e.name).filter(Boolean).join('、') : '');

// ---------- 爬塔 ----------
function spireContext(st, now = Date.now()) {
  if (!st || now - st.t > 120e3 || !st.game) return '';
  const g = st.game;
  if (!g.floor) return st.running ? '你开着《杀戮尖塔2》，现在在菜单里。' : '';
  const who = st.mode === 'advise' ? '用户在玩《杀戮尖塔2》，你在旁边看着出主意' : '你在玩《杀戮尖塔2》';
  const parts = [`${who}：${g.character || ''} 第 ${g.act || '?'} 幕第 ${g.floor} 层`, g.hp != null ? `血 ${g.hp}/${g.maxHp}` : ''];
  if (g.enemies && g.enemies.length) parts.push('正在打 ' + g.enemies.map(e => `${e.name}（${e.hp}/${e.maxHp}${e.intent ? '，意图 ' + e.intent : ''}）`).join('、'));
  else if (g.type) parts.push(`画面：${g.type}`);
  return parts.filter(Boolean).join('，') + '。观众问游戏的事就照这个说，别编没发生的。';
}

// 前后两个画面比一比，出了什么大事。memo 记这一场战斗里已经说过的（血量危险只说一次）
function spireEvents(prev, next, memo = {}) {
  const a = (prev && prev.game) || {}, b = (next && next.game) || {};
  if (!b.floor) return [];
  const out = [];
  const inA = COMBAT.has(a.type), inB = COMBAT.has(b.type);
  if (a.act && b.act && b.act > a.act) out.push(`进到第 ${b.act} 幕了`);
  if (inB && !inA) {
    memo.low = false; memo.fight = { type: b.type, names: names(b) };
    if (b.type === 'boss') out.push(`进 Boss 战了：${names(b) || 'Boss'}`);
    else if (b.type === 'elite') out.push(`碰上精英怪了：${names(b) || '精英'}`);
  }
  if (inA && !inB && b.type !== 'game_over' && b.hp > 0) {
    const f = memo.fight || { type: a.type, names: names(a) };
    if (f.type === 'boss' || f.type === 'elite') out.push(`打赢了${f.type === 'boss' ? ' Boss ' : '精英 '}${f.names}，还剩 ${b.hp}/${b.maxHp} 血`);
    memo.fight = null;
  }
  if (inB && b.maxHp && b.hp > 0 && b.hp <= b.maxHp * 0.3 && !memo.low) { memo.low = true; out.push(`血量危险：只剩 ${b.hp}/${b.maxHp}`); }
  return out;
}

// ---------- 跑团 ----------
function trpgContext(st, now = Date.now()) {
  if (!st || !st.title || st.ended || now - st.t > 30 * 60e3) return '';
  const role = st.meIs === 'kp' ? '你是守秘人（KP）' : st.meIs === 'pc' ? `你扮演调查员${st.meName ? '「' + st.meName + '」' : ''}` : '你在旁边看';
  const pcs = (st.players || []).map(p => `${p.name}${p.hp != null ? `（HP ${p.hp}/${p.hpMax}，SAN ${p.san}${p.status && p.status.length ? '，' + p.status.join('、') : ''}）` : ''}`).join('；');
  return `正在跑团（克苏鲁的呼唤）《${st.title}》，${role}，KP 是${st.kpName || '?'}，第 ${st.round || 0} 轮${st.combat ? '，在战斗中' : ''}。调查员：${pcs || '还在车卡'}。` +
    (st.recap ? `已知线索：${String(st.recap).slice(0, 200)}。` : '') + '观众问跑团的事就照这个说，别剧透你不知道的。';
}

// 一条跑团记录：她自己说的 → say；大事 → event；其他不管
function trpgLine(e, meId) {
  if (!e || !e.text || e.hidden || e.to) return null;
  const text = String(e.text);
  if ((e.kind === 'kp' || e.kind === 'pc') && meId && e.who === meId) return { say: text, mood: e.mood || '' };
  if (e.kind === 'intro') return { event: `跑团开场了：${text.split('\n')[0]}` };
  if (e.kind === 'sys' && /这局结束了/.test(text)) return { event: `跑团这局结束了：${text.replace(/^这局结束了。\s*/, '').split('\n')[0].slice(0, 120)}` };
  if (e.kind === 'roll' && (e.level === 'critical' || e.level === 'fumble')) return { event: `${e.level === 'critical' ? '大成功' : '大失败'}！${text}` };
  if (e.kind === 'roll' && /疯狂|死亡|濒死|重伤|昏迷/.test(text)) return { event: text };
  return null;
}

// 太长的台词截到一句话结束的地方（念出来别太久）
function clip(text, max = 200) {
  const t = String(text || '').replace(/\s+/g, ' ').trim();
  if (t.length <= max) return t;
  const cut = t.slice(0, max), i = Math.max(cut.lastIndexOf('。'), cut.lastIndexOf('！'), cut.lastIndexOf('？'), cut.lastIndexOf('…'));
  return i > max * 0.4 ? cut.slice(0, i + 1) : cut + '…';
}

module.exports = { spireContext, spireEvents, trpgContext, trpgLine, clip };
