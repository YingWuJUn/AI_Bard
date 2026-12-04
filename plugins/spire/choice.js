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
    const opts = (e.options || []).filter(o => !o.is_locked).map(o => ({ label: `[${o.index}] ${o.title}：${short(o.description)}${o.relic_name ? `（遗物 ${o.relic_name}：${short(o.relic_description, 60)}）` : ''}${o.will_kill_player ? '【会致死！】' : ''}`, step: step('choose_event_option', o.index) }));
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
  // 奖励领完 / 宝箱空了：直接继续；但只剩满栏药水时不直接跳过，交给她想需不需要扔一瓶换；宝箱里只有一件遗物：直接拿（不要白不要）
  if (t === 'rewards') {
    const items = (state.rewards || {}).items || [];
    const left = items.filter(it => it && it.claimable !== false && !S.unclaimable(state, it));
    const fullPot = items.some(it => it && String(it.type || '').toLowerCase() === 'potion' && S.potionsFull(state));
    if (!left.length && !fullPot) return { type: t, options: [], direct: step('proceed') };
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

function mapRouteSummary(state, raw, mp) {
  const m = raw && raw.map, opts = (state.map && state.map.next_options) || [];
  if (!m || !Array.isArray(m.nodes) || !m.nodes.length || !opts.length) return '';
  const key = (r, c) => `${r},${c}`;
  const sorted = m.nodes.slice().sort((a, b) => Number(b.row) - Number(a.row));
  const dp = new Map();
  const bossK = m.boss_node ? key(m.boss_node.row, m.boss_node.col) : '';
  const boss2K = m.second_boss_node ? key(m.second_boss_node.row, m.second_boss_node.col) : '';
  const kindOf = t => String(t || '').toLowerCase();
  for (const n of sorted) {
    const k = key(n.row, n.col);
    const ch = (n.children || []).map(c => dp.get(key(c.row, c.col))).filter(Boolean);
    const t = kindOf(n.node_type);
    const isEnd = k === bossK || k === boss2K || !ch.length;
    const base = isEnd ? { elite: 0, rest: 0, shop: 0, event: 0, toRest: -1 } : {
      elite: Math.max(...ch.map(x => x.elite)),
      rest: Math.max(...ch.map(x => x.rest)),
      shop: Math.max(...ch.map(x => x.shop)),
      event: Math.max(...ch.map(x => x.event)),
      toRest: (() => { const rs = ch.map(x => x.toRest).filter(v => v >= 0); return rs.length ? Math.min(...rs) + 1 : -1; })(),
    };
    if (!isEnd) {
      if (t === 'elite') base.elite++;
      else if (t === 'restsite' || t === 'rest_site') { base.rest++; base.toRest = 0; }
      else if (t === 'shop') base.shop++;
      else if (t === 'unknown' || t === 'event') base.event++;
    }
    dp.set(k, base);
  }
  const lines = [];
  for (const o of opts) {
    const d = dp.get(key(o.row, o.col));
    if (!d) continue;
    const nexts = (o.leads_to || []).map(x => x.type).filter(Boolean);
    lines.push(`- [${o.index}] ${o.type}：到Boss最多 精英${d.elite}/篝火${d.rest}/商店${d.shop}/事件${d.event}，${d.toRest === 0 ? '本格即篝火' : d.toRest > 0 ? `最近篝火 ${d.toRest} 步后` : '后续无篝火'}${nexts.length ? `（下跳 ${nexts.join('/')}）` : ''}`);
  }
  if (mp && Array.isArray(m.player_votes)) {
    const ps = (raw.run && raw.run.players) || [];
    const votes = [];
    for (const v of m.player_votes) {
      if (!v || v.is_local || !v.coord) continue;
      const who = (ps.find(x => x.player_id === v.player_id) || {}).character_name || '队友';
      const hit = opts.find(o => o.row === v.coord.row && o.col === v.coord.col);
      votes.push(hit ? `${who} 投了 [${hit.index}] ${hit.type}` : `${who} 投了 (${v.coord.row},${v.coord.col})`);
    }
    if (votes.length) lines.push('队友投票：' + votes.join('；'));
  }
  return lines.length ? '路线前瞻：\n' + lines.join('\n') : '';
}

function deckSummary(state, raw) {
  const deck = raw && raw.run && Array.isArray(raw.run.deck) ? raw.run.deck : Array.isArray(state && state.deck) ? state.deck : null;
  if (!deck || !deck.length) return '';
  let atk = 0, skl = 0, pwr = 0, oth = 0, upCnt = 0;
  const groups = new Map(), unup = new Map();
  const detail = ['card_reward', 'relic_select', 'rest_site'].includes(state && state.state_type);
  for (const c of deck) {
    if (!c) continue;
    const id = String(c.card_id || c.id || '').replace(/^CARD\./i, '');
    const name = c.name || id || '?';
    const up = !!(c.upgraded || c.is_upgraded);
    const ct = String(c.card_type || c.type || '').toLowerCase();
    const rar = String(c.rarity || '');
    const cost = c.costs_x ? 'X' : (c.energy_cost != null ? String(c.energy_cost) : (c.cost != null ? String(c.cost) : ''));
    const desc = c.resolved_rules_text || c.rules_text || c.description || '';
    if (ct === 'attack') atk++; else if (ct === 'skill') skl++; else if (ct === 'power') pwr++; else oth++;
    if (up) upCnt++;
    const basic = /^(STRIKE|DEFEND)_/i.test(id) || (/^(Basic|Starter)$/i.test(rar) && /^(打击|防御|Strike|Defend)$/i.test(name));
    const gk = `${name}|${up ? 1 : 0}|${basic ? 1 : 0}`;
    const prev = groups.get(gk);
    if (prev) prev.n++;
    else groups.set(gk, { name, up, basic, cost, desc, n: 1 });
    if (!up && state && state.state_type === 'rest_site') {
      const uPrev = unup.get(name);
      if (uPrev) uPrev.n++; else unup.set(name, { name, basic, cost, desc, n: 1 });
    }
  }
  const list = [...groups.values()].sort((a, b) => Number(a.basic) - Number(b.basic) || Number(b.up) - Number(a.up) || b.n - a.n);
  let shownDesc = 0;
  const parts = [];
  for (const g of list) {
    const label = `${g.name}${g.up ? '+' : ''}${g.n > 1 ? `×${g.n}` : ''}`;
    if (detail && !g.basic && g.desc && shownDesc < 14) {
      shownDesc++;
      parts.push(`${label}${g.cost ? `(${g.cost}费)` : ''}:${short(g.desc, 26)}`);
    } else parts.push(label);
  }
  let text = `牌组（共 ${deck.length} 张：攻击 ${atk} / 技能 ${skl} / 能力 ${pwr}${oth ? ` / 其他 ${oth}` : ''}，已升级 ${upCnt} 张）：${short(parts.join('、'), 700)}`;
  if (state && state.state_type === 'rest_site' && unup.size) {
    const us = [...unup.values()].sort((a, b) => Number(a.basic) - Number(b.basic) || b.n - a.n).slice(0, 12)
      .map(x => `${x.name}${x.n > 1 ? `×${x.n}` : ''}`);
    text += `\n可升级的未升级牌：${us.join('、')}`;
  }
  return text;
}

// 整理给判断模型（Jev）看的完整局面：基础简报 + Boss/距离 + 牌组 + 遗物说明 + 药水效果 + 路线/事件细节 + 直觉/经验
function buildState(state, raw, extra = {}) {
  const { mp = false, gutBlock = '', lessons = [], hint = '', toolsHint = '', researchHint = '', userNote = '' } = extra;
  const out = [];
  const brief = S.brief(state, mp);
  if (brief) out.push(brief);
  const run = (raw && raw.run) || {};
  const bossRaw = (state.map && state.map.boss && (state.map.boss.name || state.map.boss.id)) || run.boss_id || '';
  const boss = String(bossRaw).replace(/^ENCOUNTER\./i, '').trim();
  const meta = [];
  if (Number.isFinite(Number(run.max_energy)) && !(state.player && state.player.energy != null)) meta.push(`基础能量 ${run.max_energy}`);
  if (boss) meta.push(`本幕 Boss：${boss}`);
  if (state.state_type === 'map' && raw && raw.map && raw.map.boss_node && raw.map.current_node) {
    const left = Number(raw.map.boss_node.row) - Number(raw.map.current_node.row);
    if (Number.isFinite(left) && left >= 0) meta.push(`距 Boss 约 ${left} 层`);
  }
  if (meta.length) out.push(meta.join(' · '));
  const relics = (state.player && state.player.relics) || [];
  if (relics.length) {
    const rs = relics.slice(0, 24).map(r => `${r.name}${r.counter != null ? `×${r.counter}` : ''}${r.description ? `（${short(r.description, 45)}）` : ''}`);
    out.push('遗物：' + short(rs.join('；'), 800) + (relics.length > 24 ? `…等 ${relics.length} 件` : ''));
  }
  const pots = ((state.player && state.player.potions) || []).filter(p => p && p.description);
  if (pots.length) out.push('药水效果：' + pots.map(p => `[${p.slot}] ${p.name}：${short(p.description, 40)}`).join('；'));
  const dk = deckSummary(state, raw);
  if (dk) out.push(dk);
  if (state.state_type === 'event' && state.event && (state.event.event_name || state.event.body)) {
    out.push(`事件：${state.event.event_name || '未知'}${state.event.body ? `\n${short(state.event.body, 280)}` : ''}`);
  }
  if (state.state_type === 'map') {
    const rt = mapRouteSummary(state, raw, mp);
    if (rt) out.push(rt);
  }
  if (mp && Array.isArray(run.players)) {
    const mates = run.players.filter(x => x && !x.is_local).map(x => `队友 ${x.character_name || x.character_id || '?'}：HP ${x.current_hp}/${x.max_hp}，金币 ${x.gold}${Array.isArray(x.deck) ? `，牌组 ${x.deck.length} 张` : ''}${Array.isArray(x.relics) && x.relics.length ? `，遗物 ${x.relics.slice(0, 6).map(r => r.name || r.relic_id).join('、')}` : ''}`);
    if (mates.length) out.push(mates.join('\n'));
  }
  if (gutBlock) out.push(gutBlock);
  if (Array.isArray(lessons) && lessons.length) out.push('经验：\n' + lessons.map(x => '- ' + x).join('\n'));
  if (toolsHint) out.push('工具算出来的：' + short(toolsHint, 240));
  if (researchHint) out.push('参考思路：' + short(researchHint, 240));
  if (hint) out.push(hint);
  if (userNote) out.push('用户说：' + userNote);
  return out.filter(Boolean).join('\n');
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

module.exports = { DEFAULT_INSTR, TYPES, build, buildState, pick };
