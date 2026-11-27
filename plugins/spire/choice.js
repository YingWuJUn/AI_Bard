// 选择题：选牌奖励、地图走哪条路、篝火、事件、遗物这类「几个里挑一个」的画面，整理成选项，交给判断模型（比如 Jev）打分。
// Jev 只回每个选项的概率，不写理由、也排不了出牌顺序，所以战斗、商店、战利品还是交给语言模型。
// 只有一个能选的（或者只是点过对话、离开篝火）就不问任何模型，直接做。

// 每种画面给判断模型的默认说明；打完一局她复盘时可以改写（存在心得里，见 game.js）
const S = require('./sts2');
const DEFAULT_INSTR = {
  card_reward: '《杀戮尖塔2》选牌奖励：选一张最能让现在这副牌组变强的牌。考虑角色、遗物、血量和这一幕的进度；这些牌都不合适、会让牌组变臃肿时选「跳过」。',
  map: '《杀戮尖塔2》地图：选下一步走哪个节点。血量健康、牌组够强时可以打精英拿遗物；血量低时优先篝火（RestSite）、少打精英；金币多时可以去商店（Shop）；问号（Unknown/Event）风险和收益都中等。',
  rest_site: '《杀戮尖塔2》篝火：选一个。血量低于一半左右、或者马上要打 Boss 时休息回血；血量健康时升级一张关键牌。',
  event: '《杀戮尖塔2》事件：选最划算的选项。别为了小收益丢太多血，血量低时选稳的；能白拿遗物、移除坏牌的通常值得。',
  relic_select: '《杀戮尖塔2》选遗物：选和现在的角色、牌组配合最好的遗物；都会拖后腿时选「跳过」。',
};
const TYPES = Object.keys(DEFAULT_INSTR);

const short = (s, n = 90) => { const t = String(s || '').replace(/\s+/g, ' ').trim(); return t.length > n ? t.slice(0, n) + '…' : t; };
const step = (action, index = -1) => ({ action, index, target: '', option: '' });

// → { type, options: [{ label, step }], direct: step | null }；不是选择题返回 null
function build(state) {
  const t = state && state.state_type;
  if (t === 'event') {
    const e = state.event || {};
    if (e.in_dialogue) return { type: t, options: [], direct: step('advance_dialogue') };
    const opts = (e.options || []).filter(o => !o.is_locked).map(o => ({ label: `[${o.index}] ${o.title}：${short(o.description)}${o.relic_name ? `（遗物 ${o.relic_name}：${short(o.relic_description, 60)}）` : ''}`, step: step('choose_event_option', o.index) }));
    return pack(t, opts);
  }
  if (t === 'card_reward') {
    const c = state.card_reward || {};
    const opts = (c.cards || []).map(x => ({ label: `[${x.index}] ${x.name}${x.is_upgraded ? '+' : ''}（${x.type}，${x.cost}费，${x.rarity || ''}）：${short(x.description)}`, step: step('select_card_reward', x.index) }));
    if (c.can_skip !== false) opts.push({ label: '跳过，不拿牌', step: step('skip_card_reward') });
    // 遗物多给的按钮（佩尔之翼的「献祭」、重掷）：效果写在那件遗物的说明里
    for (const a of c.alts || []) opts.push({ label: `按「${a.label}」（遗物多给的按钮，不是拿牌；效果看遗物说明）`, step: step('card_reward_alt', a.index) });
    return pack(t, opts);
  }
  if (t === 'map') {
    const opts = ((state.map || {}).next_options || []).map(n => ({ label: `[${n.index}] ${n.type}${(n.leads_to || []).length ? `，再往后是 ${n.leads_to.map(x => x.type).join(' / ')}` : ''}`, step: step('choose_map_node', n.index) }));
    return pack(t, opts);
  }
  if (t === 'rest_site') {
    const r = state.rest_site || {};
    const opts = (r.options || []).filter(o => o.is_enabled !== false).map(o => ({ label: `[${o.index}] ${o.name}：${short(o.description)}`, step: step('choose_rest_option', o.index) }));
    if (r.can_proceed || !opts.length) return { type: t, options: [], direct: step('proceed') };
    return pack(t, opts);
  }
  // 奖励领完 / 宝箱空了：直接继续；宝箱里只有一件遗物：直接拿（不要白不要）
  if (t === 'rewards') {
    const left = ((state.rewards || {}).items || []).filter(it => !S.unclaimable(state, it));
    if (!left.length) return { type: t, options: [], direct: step('proceed') };
  }
  if (t === 'treasure') {
    const rs = (state.treasure || {}).relics || [];
    if (!rs.length) return { type: t, options: [], direct: step('proceed') };
    if (rs.length === 1) return { type: t, options: [], direct: step('claim_treasure_relic', rs[0].index ?? 0) };
    return null;
  }
  if (t === 'relic_select') {
    const r = state.relic_select || {};
    const opts = (r.relics || []).map(x => ({ label: `[${x.index}] ${x.name}（${x.rarity || ''}）：${short(x.description)}`, step: step('select_relic', x.index) }));
    if (r.can_skip !== false) opts.push({ label: '跳过，不拿遗物', step: step('skip_relic_selection') });
    return pack(t, opts);
  }
  return null;
}
function pack(type, options) {
  if (!options.length) return null;
  // 选项名要唯一（判断模型按名字回概率）
  const seen = new Set();
  for (const o of options) { let l = o.label, i = 2; while (seen.has(l)) l = `${o.label} #${i++}`; o.label = l; seen.add(l); }
  return { type, options, direct: options.length === 1 ? options[0].step : null };
}

// 判断模型的回答 → 选中的选项和概率表（回答里可能只给了部分选项，或者名字有出入）
function pick(choice, answer) {
  const probs = answer && typeof answer === 'object' ? answer : {};
  let best = null, bestP = -1;
  for (const o of choice.options) {
    const p = Number(probs[o.label] ?? Object.entries(probs).find(([k]) => k.trim() === o.label.trim())?.[1] ?? NaN);
    if (Number.isFinite(p) && p > bestP) { best = o; bestP = p; }
  }
  return best ? { option: best, p: bestP, probs } : null;
}

module.exports = { DEFAULT_INSTR, TYPES, build, pick };
