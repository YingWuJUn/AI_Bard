// 小克爬塔的「直觉」（用户 2026-11-25：「把它写成小克的「直觉」」）。
//
// AlphaDefect（https://github.com/hmty-CHEN/AlphaDefect-Public ，MIT）是《杀戮尖塔2》的强化学习网络。用户自己下载它的仓库和权重、
// 编译它的无头引擎；这里开一个 Python 旁路进程（intuition/alphadefect_bridge.py），在无头引擎里跟着真游戏走同一局（同种子、同角色、同进阶），
// 每次轮到她想的时候问网络「这一步你觉得该怎么走」，把前三个选项和概率写进她的提示里。她自己拿主意：可以不照直觉，不照的话在 plan 里说为什么。
//
// 只在 STS2-Agent 底层、她来玩（play）时有：要真游戏这局的种子（STS2-Agent 的 run_id）和每一步的内部 ID，
// 「你玩她看」时你手动点的步子插件看不到，引擎就跟不上了。
// 引擎和真游戏对不上（中途接上的局、解锁进度不同导致奖励不同、你手动点了一下……）就按真游戏的整局存档（current_run.save，进房间时写）
// 在引擎里重开，补上进房间以后做过的动作，接着给直觉（用户 2026-11-26：「以后如果直觉断了，立刻按现在的状态继续判断」）。
// 这要给 AlphaDefect 的引擎打一个小补丁（intuition/engine_patch.py）；没打补丁就和以前一样，这一局余下不给直觉。
// 每一局走过的步子（引擎里的候选编号）存在 <数据目录>/intuition/<种子>.json：桌宠重开以后照着重放，接着给直觉。
//
// 作弊模式（用户 2026-11-25：「先用种子在后台无限重开跑完全流程，再一步一步的沿着成功通关的道路前进」）：
// 开局后先在另一个无头引擎里用这局的种子反复推演（solve），找到一条通关的动作序列；然后真游戏每一步问 pick：
// 把真游戏现在能点的每个动作（candidates）翻成引擎的写法，看哪一个是路线的下一步，照着点。路线也存在 <种子>.json 里。
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { rewardAlts } = require('./sts2agent');

// 打包后的程序在 app.asar 里，外面的 Python 读不到：桥文件解包放在 app.asar.unpacked（package.json 的 asarUnpack）
const BRIDGE = path.join(__dirname, 'intuition', 'alphadefect_bridge.py').replace(/app\.asar([\\/])/, 'app.asar.unpacked$1');
// 默认权重（相对 AlphaDefect 目录；按它 README 的 gh release download 放法）。都能在游戏 v0.113.1 上用；储君（Regent）只有 v0.111.0 的网络，不给
const DEFAULT_WEIGHTS = {
  IRONCLAD: 'weights/files_v6/ironclad_ema_v24782.pt',
  NECROBINDER: 'weights/files_v6/necrobinder_raw_v25875.pt',
  FOOL: 'weights/files_v5/fool_ema_v24181.pt',
  DEFECT: 'weights/files_v1/student_e_v165018.pt',
  SILENT: 'weights/files_v4/silent_ema_v26428.pt',
};
const OBS_FORMAT = { SILENT: 23 };   // AlphaDefect README 附录 E：静默猎手的网络在 v0.113.1 上要用 obs_format 23
// engine：用 AlphaDefect 哪一版的引擎和代码。'' = 顶层（游戏 v0.113.1）；'v0.114.0' = 仓库里的 game-v0.114.0/（2026-11-25 公测版，作者说能载 v0.113 的网络）
const ENGINES = ['', 'v0.114.0'];
// 真游戏的整局存档在哪：各平台的存档目录里最近写过的 current_run.save（设置里填了 saveFile 就用它）
function saveRoots() {
  const h = os.homedir();
  return [process.env.APPDATA && path.join(process.env.APPDATA, 'SlayTheSpire2'), path.join(h, 'Library', 'Application Support', 'SlayTheSpire2'), path.join(h, '.local', 'share', 'SlayTheSpire2')].filter(Boolean);
}
function findSave(file, roots = saveRoots()) {
  if (file) return fs.existsSync(file) ? file : '';
  let best = '', bt = 0;
  const walk = (d, depth) => {
    if (depth > 6) return;
    let es; try { es = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of es) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p, depth + 1);
      else if (e.name === 'current_run.save') { try { const t = fs.statSync(p).mtimeMs; if (t > bt) { bt = t; best = p; } } catch {} }
    }
  };
  for (const r of roots) walk(r, 0);
  return best;
}

const DEFAULTS = { on: false, resync: true, saveFile: '', adDir: '', engine: '', gameDir: '', python: '', dll: '', dotnet: '', weights: {}, topK: 3, cheat: false, cheatMinutes: 20, think: true, thinkAt: ['reward', 'shop', 'elite', 'boss'], thinkShopFights: 8, thinkSecs: 60, duo: false, duoFights: 5, audit: true, line: true, trust: true, autoAt: 0.9, autoDelay: 400 };

const bare = x => String(x == null ? '' : x).replace(/^.*\./, '').toUpperCase();   // CHARACTER.IRONCLAD → IRONCLAD
const pct = p => `${Math.round(Number(p) * 100)}%`;

// 真游戏（STS2-Agent 原始状态）的简况：引擎用它核对两边是不是同一个局面
function realOf(raw) {
  if (!raw) return {};
  const run = raw.run || {}, c = raw.combat, cp = c && c.player;
  const r = { screen: String(raw.screen || '').toUpperCase(), hp: cp ? cp.current_hp : run.current_hp, max_hp: cp ? cp.max_hp : run.max_hp, gold: run.gold };
  if (c && String(raw.screen || '').toUpperCase() === 'COMBAT') {
    r.hand = (c.hand || []).map(x => bare(x.card_id));
    r.enemies = (c.enemies || []).filter(e => e.is_alive !== false).map(e => ({ id: bare(e.enemy_id), hp: e.current_hp }));
  }
  return r;
}

// 敌人下标 → { id, 同 ID 里第几只 }（按全部敌人、含死了的数，和引擎那边一样）
function nthEnemy(raw, idx) {
  const all = (raw.combat && raw.combat.enemies) || [];
  const i = all.findIndex(e => (e.index ?? -1) === idx);
  const k = i >= 0 ? i : idx;
  if (k == null || k < 0 || k >= all.length) return null;
  const id = bare(all[k].enemy_id);
  return { id, nth: all.slice(0, k).filter(e => bare(e.enemy_id) === id).length };
}
const at = (list, i) => (list || []).find(x => (x.index ?? -1) === i) || (list || [])[i];

// 发给 STS2-Agent 的一个动作 → 引擎里要找的那一步（bridge 的 match()）；不影响引擎的（开商店、菜单）返回 { k: 'noop' }
// 作弊模式记录里用的中文说明：按真游戏的候选动作和画面上的名字写（引擎的标签是英文 ID）
const ROOM = { monster: '普通怪', elite: '精英', boss: 'Boss', rest_site: '篝火', restsite: '篝火', shop: '商店', treasure: '宝箱', event: '问号', unknown: '问号', ancient: '古神' };
function candLabel(raw, body) {
  const b = body || {}, i = b.option_index, nm = x => (x && (x.name || x.title)) || '';
  const pick = (list, j) => (list || []).find(x => x && x.index === j) || (list || [])[j];
  const foe = j => nm(pick(((raw.combat || {}).enemies), j));
  switch (b.action) {
    case 'play_card': { const h = pick(((raw.combat || {}).hand), b.card_index); return `出 ${nm(h) || '一张牌'}${b.target_index != null ? ` → ${foe(b.target_index)}` : ''}`; }
    case 'end_turn': return '结束回合';
    case 'use_potion': return `喝 ${nm(pick((raw.run || {}).potions, i)) || '药水'}${b.target_index != null ? ` → ${foe(b.target_index)}` : ''}`;
    case 'discard_potion': return `扔掉 ${nm(pick((raw.run || {}).potions, i)) || '药水'}`;
    case 'select_deck_card': return `选 ${nm(pick((raw.selection || {}).cards, i))}`;
    case 'confirm_selection': case 'confirm_bundle': return '确认';
    case 'choose_map_node': { const n = pick((raw.map || {}).available_nodes, i) || {}; return `走 ${ROOM[String(n.node_type || '').toLowerCase()] || '下一格'}`; }
    case 'claim_reward': { const r = pick((raw.reward || {}).rewards, i) || {}; return `领 ${r.description || '奖励'}`; }
    case 'choose_reward_card': return `拿 ${nm(pick((raw.reward || {}).card_options, i))}`;
    case 'skip_reward_cards': { const a = i != null ? rewardAlts(raw).others.find(x => x.index === i) : null; return a ? `按「${a.label}」` : '不拿牌'; }
    case 'choose_event_option': return `选「${nm(pick((raw.event || {}).options, i)) || '这个选项'}」`;
    case 'choose_rest_option': return `篝火：${nm(pick((raw.rest || {}).options, i)) || '这个'}`;
    case 'buy_card': return `买 ${nm(pick((raw.shop || {}).cards, i))}`;
    case 'buy_relic': return `买 ${nm(pick((raw.shop || {}).relics, i))}`;
    case 'buy_potion': return `买 ${nm(pick((raw.shop || {}).potions, i))}`;
    case 'remove_card_at_shop': return '删牌';
    case 'choose_treasure_relic': return `拿 ${nm(pick((raw.chest || {}).relic_options, i))}`;
    case 'choose_bundle': return `选第 ${(i || 0) + 1} 个卡包`;
    case 'open_chest': return '开宝箱';
    case 'open_shop_inventory': return '打开货架';
    default: return '继续';
  }
}

const ALT_NAMES = { SACRIFICE: '献祭', REROLL: '重掷' };
function wantOf(raw, body) {
  const b = body || {}, i = b.option_index;
  switch (b.action) {
    case 'play_card': return { k: 'play', hand: b.card_index, target: b.target_index != null ? nthEnemy(raw, b.target_index) : null };
    case 'end_turn': return { k: 'end_turn' };
    case 'use_potion': case 'discard_potion': {
      const p = at((raw.run || {}).potions, i) || {};
      return { k: b.action === 'use_potion' ? 'potion' : 'discard_potion', slot: i, id: bare(p.potion_id), target: b.target_index != null ? nthEnemy(raw, b.target_index) : null };
    }
    case 'select_deck_card': {
      const cards = (raw.selection || {}).cards || [], c = at(cards, i) || {};
      const k = cards.indexOf(c);
      return { k: 'select', id: bare(c.card_id), up: !!c.upgraded, nth: cards.slice(0, Math.max(0, k)).filter(x => bare(x.card_id) === bare(c.card_id) && !!x.upgraded === !!c.upgraded).length };
    }
    case 'confirm_selection': case 'confirm_bundle': return { k: 'confirm' };
    case 'choose_map_node': { const n = at((raw.map || {}).available_nodes, i) || {}; return { k: 'map', row: n.row, col: n.col }; }
    case 'claim_reward': {
      const list = (raw.reward || {}).rewards || [], it = at(list, i) || {}, k = list.indexOf(it);
      return { k: 'reward', type: bare(it.reward_type), nth: list.slice(0, Math.max(0, k)).filter(x => bare(x.reward_type) === bare(it.reward_type)).length };
    }
    case 'choose_reward_card': { const c = at((raw.reward || {}).card_options, i) || {}; return { k: 'card_reward', id: bare(c.card_id), up: !!c.upgraded }; }
    case 'skip_reward_cards': {
      // 带 option_index：按的是选牌画面底下第几个按钮。不是「跳过」的那个（佩尔之翼的献祭、重掷）单独算一种
      const a = i != null ? rewardAlts(raw).others.find(x => x.index === i) : null;
      return a ? { k: 'card_alt', key: a.key } : { k: 'card_skip' };
    }
    case 'choose_event_option': {
      // kn：同一个 text_key 的选项里是第几个（比如「未来的药水」每瓶药水一个 POTION 选项，换哪瓶给的牌不一样）
      const opts = (raw.event || {}).options || [], o = at(opts, i) || {}, j = opts.indexOf(o);
      return { k: 'event', text_key: o.text_key || '', index: i, kn: opts.slice(0, Math.max(0, j)).filter(x => (x.text_key || '') === (o.text_key || '')).length };
    }
    case 'choose_rest_option': { const o = at((raw.rest || {}).options, i) || {}; return { k: 'rest', id: bare(o.option_id) }; }
    case 'buy_card': case 'buy_relic': case 'buy_potion': {
      const cat = b.action.slice(4), list = (raw.shop || {})[cat + 's'] || [], x = at(list, i) || {};
      return { k: 'buy', cat: cat.toUpperCase(), id: bare(x.card_id || x.relic_id || x.potion_id) };
    }
    case 'remove_card_at_shop': return { k: 'buy', cat: 'REMOVAL' };
    case 'choose_treasure_relic': { const r = at((raw.chest || {}).relic_options, i) || {}; return { k: 'relic', id: bare(r.relic_id) }; }
    case 'choose_bundle': return { k: 'bundle', index: i };
    case 'proceed': case 'collect_rewards_and_proceed': return { k: 'proceed' };
    case 'crystal_set_tool': case 'crystal_clear_cell': return { k: 'unsupported' };   // 水晶球小游戏：引擎那边对不上，这局不跟了
    default: return { k: 'noop' };
  }
}

// 真游戏（STS2-Agent 原始状态）现在能点的每一个动作（STS2-Agent 的写法）：作弊模式从里面挑路线的下一步
function candidates(raw) {
  if (!raw) return [];
  const A = raw.available_actions || [], has = a => A.includes(a), out = [];
  const idx = (x, i) => (x && x.index != null ? x.index : i);
  const c = raw.combat, foes = ((c && c.enemies) || []).filter(e => e.is_alive !== false && e.is_hittable !== false);
  if (has('play_card') && c) (c.hand || []).forEach((h, i) => {
    if (h.playable === false) return;
    const base = { action: 'play_card', card_index: idx(h, i), ...(h.combat_card_id != null ? { card_cid: h.combat_card_id } : {}) };
    if (h.requires_target) foes.forEach(e => out.push({ ...base, target_index: e.index })); else out.push(base);
  });
  if (has('end_turn')) out.push({ action: 'end_turn' });
  const pots = ((raw.run || {}).potions || []).filter(p => p && p.occupied);
  if (has('use_potion')) pots.forEach(p => {
    if (p.can_use === false) return;
    if (p.requires_target && c) foes.forEach(e => out.push({ action: 'use_potion', option_index: p.index, target_index: e.index }));
    else out.push({ action: 'use_potion', option_index: p.index });
  });
  if (has('discard_potion')) pots.forEach(p => out.push({ action: 'discard_potion', option_index: p.index }));
  const list = (a, items, ok = () => true) => { if (has(a)) (items || []).forEach((x, i) => { if (ok(x)) out.push({ action: a, option_index: idx(x, i) }); }); };
  list('select_deck_card', (raw.selection || {}).cards);
  if (has('confirm_selection')) out.push({ action: 'confirm_selection' });
  list('choose_map_node', (raw.map || {}).available_nodes);
  list('claim_reward', (raw.reward || {}).rewards, x => x.claimable !== false);
  list('choose_reward_card', (raw.reward || {}).card_options);
  if (has('skip_reward_cards')) {
    const { skip, others, indexed } = rewardAlts(raw);
    out.push({ action: 'skip_reward_cards', ...(indexed && skip && skip.index >= 1 ? { option_index: skip.index } : {}) });
    for (const a of others) out.push({ action: 'skip_reward_cards', option_index: a.index });
  }
  list('choose_event_option', (raw.event || {}).options, x => !x.is_locked);
  list('choose_rest_option', (raw.rest || {}).options, x => x.is_enabled !== false);
  const sh = raw.shop || {};
  list('buy_card', sh.cards, x => x.is_stocked !== false && x.enough_gold !== false);
  list('buy_relic', sh.relics, x => x.is_stocked !== false && x.enough_gold !== false);
  list('buy_potion', sh.potions, x => x.is_stocked !== false && x.enough_gold !== false);
  if (has('remove_card_at_shop')) out.push({ action: 'remove_card_at_shop' });
  list('choose_treasure_relic', (raw.chest || {}).relic_options);
  list('choose_bundle', raw.bundles);
  if (has('confirm_bundle')) out.push({ action: 'confirm_bundle' });
  // 引擎里没有、真游戏要先点一下的（开宝箱、打开商店货架）
  for (const a of ['open_chest', 'open_shop_inventory']) if (has(a)) out.push({ action: a });
  for (const a of ['proceed', 'collect_rewards_and_proceed']) if (has(a)) out.push({ action: a });
  return out;
}

// 双人局单人实时直觉快照（STS2-Agent 原始状态 → Sts2Headless LiveSnap）
function liveSnap(raw, { room = 'monster', piles = null } = {}) {
  if (!raw || !raw.run) return null;
  const scr = String(raw.screen || '').toUpperCase();
  const r = raw.run, rw = raw.reward || {}, cp = (raw.combat && raw.combat.player) || null;
  const me = ((r.players || []).find(p => p && p.is_local)) || (r.players || [])[0] || {};
  const character = bare(me.character_id || r.character_id);
  const deck = (r.deck || []).map(c => ({ id: bare(c.card_id), up: c.upgraded ? 1 : 0 }));
  const relics = (r.relics || []).map(x => ({ id: bare(x.relic_id), stack: x.stack ?? null, melted: !!x.is_melted }));
  const pots = Array.isArray(r.potions) ? r.potions : [];
  const potions = pots.filter(x => x && x.occupied).map(x => ({ slot: Number(x.index ?? 0), id: bare(x.potion_id) }));
  const base = {
    screen: scr === 'REWARD' && rw.pending_card_choice ? 'CARD_REWARD' : scr,
    room: String(room || 'monster').toLowerCase(),
    character,
    ascension: Number(r.ascension) || 0,
    act: Number(r.act_id ?? r.act) || 0,
    floor: Number(r.floor) || 0,
    hp: Number(cp ? cp.current_hp : r.current_hp) || 1,
    max_hp: Number(cp ? cp.max_hp : r.max_hp) || 80,
    gold: Number(r.gold) || 0,
    max_energy: Number(r.max_energy) || 3,
    removals_used: Number(r.card_shop_removals_used) || 0,
    boss_id: r.boss_id || null,
    max_potion_slots: pots.length || 3,
    deck, relics, potions,
  };
  if (raw.map && Array.isArray(raw.map.nodes) && raw.map.nodes.length) {
    base.map = {
      rows: Number(raw.map.rows) || 0,
      cols: Number(raw.map.cols) || 0,
      current_node: raw.map.current_node ? { row: raw.map.current_node.row, col: raw.map.current_node.col } : null,
      boss_node: raw.map.boss_node ? { row: raw.map.boss_node.row, col: raw.map.boss_node.col } : null,
      second_boss_node: raw.map.second_boss_node ? { row: raw.map.second_boss_node.row, col: raw.map.second_boss_node.col } : null,
      nodes: raw.map.nodes.map(n => ({
        row: n.row, col: n.col, node_type: n.node_type || 'Monster', visited: !!n.visited,
        is_start: !!n.is_start, is_boss: !!n.is_boss, is_second_boss: !!n.is_second_boss,
        children: (n.children || []).map(c => ({ row: c.row, col: c.col })),
      })),
      available_nodes: (raw.map.available_nodes || []).map(n => ({ row: n.row, col: n.col })),
    };
  }
  if (scr === 'COMBAT' && raw.combat && cp) {
    const c = raw.combat, rd = c.action_readiness || {};
    if (rd.player_action_phase === false || rd.can_use_combat_actions === false) return null;
    if (raw.selection && /^combat_/.test(raw.selection.kind || '')) return null;
    base.combat = {
      turn: Number(raw.turn) || 1,
      block: Number(cp.block) || 0,
      energy: Number(cp.energy) || 0,
      stars: Number(cp.stars) || 0,
      orb_capacity: Number(cp.orb_capacity) || 0,
      orbs: (cp.orbs || []).map(o => bare(o.orb_id)),
      powers: (cp.powers || []).map(p => ({ id: bare(p.power_id), amount: Number(p.amount) || 0 })),
      pets: (cp.pets || []).map(pt => ({ id: bare(pt.pet_id), hp: pt.current_hp, max_hp: pt.max_hp, block: pt.block || 0, powers: (pt.powers || []).map(p => ({ id: bare(p.power_id), amount: Number(p.amount) || 0 })) })),
      pet_missing: !!cp.pet_missing,
      hand: (c.hand || []).map(h => ({ id: bare(h.card_id), up: h.upgraded ? 1 : 0, cost: h.energy_cost, costs_x: !!h.costs_x, star_cost: h.star_cost, playable: h.playable !== false })),
      ...(piles ? { draw: piles.draw || [], discard: piles.discard || [], exhaust: piles.exhaust || [] } : {}),
      enemies: (c.enemies || []).map(e => ({ id: bare(e.enemy_id), hp: e.current_hp, max_hp: e.max_hp, block: e.block || 0, alive: e.is_alive !== false, hittable: e.is_hittable !== false, move_id: e.move_id || null, powers: (e.powers || []).map(p => ({ id: bare(p.power_id), amount: Number(p.amount) || 0 })) })),
    };
    return base;
  }
  if (scr === 'REWARD' && rw.pending_card_choice) {
    base.card_options = (rw.card_options || []).map(c => ({ id: bare(c.card_id), up: c.upgraded ? 1 : 0 }));
    const { skip, others } = rewardAlts(raw);
    base.card_alts = [...(skip || !(rw.alternatives || []).length ? ['SKIP'] : []), ...others.map(a => a.key || a.label)];
    return base;
  }
  if (scr === 'MAP') return base.map && base.map.available_nodes.length ? base : null;
  if (scr === 'SHOP' || scr === 'FAKE_MERCHANT') {
    const sh = raw.shop || {};
    if (sh.is_open === false) return null;
    base.shop = {
      cards: (sh.cards || []).map(x => ({ id: bare(x.card_id), up: x.upgraded ? 1 : 0, price: Number(x.price) || 0, stocked: x.is_stocked !== false, afford: !!x.enough_gold })),
      relics: (sh.relics || []).map(x => ({ id: bare(x.relic_id), price: Number(x.price) || 0, stocked: x.is_stocked !== false, afford: !!x.enough_gold })),
      potions: (sh.potions || []).map(x => ({ id: bare(x.potion_id), price: Number(x.price) || 0, stocked: x.is_stocked !== false, afford: !!x.enough_gold })),
      removal: sh.card_removal ? { price: Number(sh.card_removal.price) || 75, available: !!sh.card_removal.available, used: !!sh.card_removal.used, afford: !!sh.card_removal.enough_gold } : null,
    };
    return base;
  }
  if (scr === 'REST') {
    const opts = ((raw.rest || {}).options || []).filter(o => o.is_enabled !== false);
    if (!opts.length) return null;
    base.rest_options = opts.map(o => bare(o.option_id));
    return base;
  }
  if (scr === 'CARD_SELECTION' && raw.selection && !/^combat_/.test(raw.selection.kind || '')) {
    const sel = raw.selection;
    base.selection = {
      kind: sel.kind || '', min: Number(sel.min_select) || 0, max: Number(sel.max_select) || 1,
      can_confirm: Array.isArray(raw.available_actions) && raw.available_actions.includes('confirm_selection'),
      cancelable: false,
      cards: (sel.cards || []).map(c => ({ id: bare(c.card_id), up: c.upgraded ? 1 : 0 })),
    };
    return base.selection.cards.length ? base : null;
  }
  if (scr === 'CHEST' && raw.chest && raw.chest.is_opened && !raw.chest.has_relic_been_claimed) {
    base.relic_options = ((raw.chest.relic_options) || []).map(r => bare(r.relic_id));
    return base.relic_options.length ? base : null;
  }
  return null;
}

// 双人局的推演（用户 2026-11-25：「尝试用直觉制作一个用于双人模式的推演」）：引擎只能开单人局、你的步子插件看不到，
// 所以不跟整局；在选牌、商店这类画面，拿她自己现在的牌组在引擎里单人试打本幕的精英和 Boss，比较每个选项的胜率和掉血（没有队友帮忙，只当相对参考）
function duoOptions(raw) {
  const scr = String((raw && raw.screen) || '').toUpperCase(), r = raw.reward || {}, sh = raw.shop || {};
  const card = (x, i, how) => ({ label: `${how}${x.name || bare(x.card_id)}${x.upgraded ? '+' : ''}`, add: [{ id: bare(x.card_id), up: x.upgraded ? 1 : 0 }] });
  if (scr === 'REWARD' && r.pending_card_choice) return [{ label: '跳过' }, ...(r.card_options || []).map((x, i) => card(x, i, '拿 '))];
  if (scr === 'SHOP' || scr === 'FAKE_MERCHANT') {
    const ok = x => x && x.is_stocked !== false && x.enough_gold !== false;
    const cards = (sh.cards || []).filter(ok).map((x, i) => ({ ...card(x, i, '买 '), label: `买 ${x.name || bare(x.card_id)}（${x.price} 金）` }));
    const relics = (sh.relics || []).filter(ok).map(x => ({ label: `买 ${x.name || bare(x.relic_id)}（${x.price} 金）`, relics_add: [bare(x.relic_id)] }));
    const opts = [...cards, ...relics].slice(0, 6);
    return opts.length ? [{ label: '不买' }, ...opts] : [];
  }
  return [];
}

function duoText(res, fights, solo = false) {
  const rows = (res || []).map(r => ({ ...r, rate: r.fights ? r.wins / r.fights : 0, avg: r.fights ? r.hp_lost / r.fights : 0 }))
    .sort((a, b) => b.rate - a.rate || a.avg - b.avg);
  const lines = rows.map(r => `- ${r.label}：赢 ${r.wins}/${r.fights}，平均净掉 ${Math.round(r.avg)} 血`);
  return solo
    ? `想一想（拿你现在的牌组，在引擎里试打本幕的精英和 Boss 各最多 ${fights} 场；抽牌和怪的随机都是新的，不是这局的种子，网络替你出牌，只看选项之间谁好）：\n${lines.join('\n')}`
    : `推演（拿你自己现在的牌组，在引擎里单人试打本幕精英和 Boss 各 ${fights} 场，网络替你出牌；没有队友帮忙，只看选项之间谁好）：\n${lines.join('\n')}`;
}

// 战前推演：进精英、Boss 那一场时，拿她现在的牌组和血量单人试打这一场，带药水和不带药水各打几场，
// 告诉她危险程度和药水该不该交（双人局有队友分担，单人结果偏保守）
function fightOptions(potions) {
  return potions && potions.length ? [{ label: '用药水' }, { label: '不用药水', potions: [] }] : [{ label: '这场' }];
}
function fightEncounters(raw, room) {
  const run = (raw && raw.run) || {}, ids = [...new Set((((raw && raw.combat) || {}).enemies || []).map(e => bare(e && e.enemy_id)).filter(Boolean))];
  if (room === 'boss') return [run.boss_id ? `ENCOUNTER.${bare(run.boss_id)}` : '', ...ids.map(x => `ENCOUNTER.${x}_BOSS`), 'boss'].filter((x, i, a) => x && a.indexOf(x) === i);
  return [...ids.map(x => `ENCOUNTER.${x}_ELITE`), ...ids.map(x => `ENCOUNTER.${x}`), 'elite'].filter((x, i, a) => a.indexOf(x) === i);
}
function fightText(res, fights, room, hp, exact, solo = false) {
  const rows = (res || []).map(r => ({ ...r, rate: r.fights ? r.wins / r.fights : 0, avg: r.fights ? Math.max(0, r.hp_lost / r.fights) : 0 }));
  if (!rows.length || !rows[0].fights) return '';
  const a = rows[0], b = rows[1];
  const danger = a.rate < 0.5 ? '很危险' : (a.rate < 0.8 || a.avg > (hp || 0) * 0.5) ? '有点危险' : '比较稳';
  const line = r => `${r.label}：赢 ${r.wins}/${r.fights}，平均掉 ${Math.round(r.avg)} 血`;
  let pot = '';
  if (b && b.fights) pot = (b.rate >= a.rate && b.avg <= a.avg + 5) ? (solo ? '不用药水也差不多，药水可以留着' : '不用药水也差不多，药水可以留着（队友吃紧时再给）') : (solo ? '用药水明显更好，这场该喝' : '用药水明显更好，这场该喝（或交给更需要的队友）');
  const what = room === 'boss' ? 'Boss' : '精英';
  return `${solo ? '想一想' : '战前推演'}（拿你现在的牌组和 ${hp} 血，在引擎里试打这场${what}${exact ? '' : '（没对上具体是哪一场，用的是本幕同类的怪）'}，每种最多打 ${fights} 场，网络替你出牌${solo ? '；随机是新的，不是这局的种子' : '；有队友分担时会轻松些'}）：\n- ${[a, b].filter(Boolean).map(line).join('\n- ')}\n- 危险程度：${danger}${pot ? `\n- 药水：${pot}` : ''}`;
}

const THINK_FIGHTS = 8;
// 想一想在哪些地方开（用户 2026-11-26「只在商店和 Boss 处启用」）：选牌 reward、商店 shop、精英 elite、Boss boss
const THINK_AT = ['reward', 'shop', 'elite', 'boss'];
const isShop = raw => ['SHOP', 'FAKE_MERCHANT'].includes(String((raw && raw.screen) || '').toUpperCase());
function thinkHere(c, stateType, raw) {
  const at = Array.isArray((c || {}).thinkAt) ? c.thinkAt : THINK_AT;
  if (stateType === 'elite' || stateType === 'boss') return at.includes(stateType);
  if (['monster', 'hand_select'].includes(stateType)) return false;
  return at.includes(isShop(raw) ? 'shop' : 'reward');
}   // 想一想每个选项每种怪最多打几场（5 场太少，几个选项常常打平）；时间到了就停
const thinkSecs = c => Math.max(15, Math.min(300, Number(c.thinkSecs) || 60));

// 直觉这一回合的打法里的一步（桥的 line 里的一项）→ 用画面上的名字写：出哪张（带这回合开始时的手牌编号，她照这个编号出）、打谁（同名敌人有几只时带 entity_id）
function lineLabel(raw, e) {
  const c = (raw && raw.combat) || {}, canon = Array.isArray(e.canon) ? e.canon : [];
  const all = c.enemies || [], alive = all.filter(x => x.is_alive !== false);
  const foe = t => {
    if (!t) return '';
    const same = all.filter(x => bare(x.enemy_id) === bare(t.id)), x = same[t.nth || 0];
    if (!x) return '';
    return ` → ${x.name || bare(x.enemy_id)}${alive.filter(y => (y.name || '') === (x.name || '')).length > 1 ? `（${x.enemy_id}_${t.nth || 0}）` : ''}`;
  };
  if (canon[0] === 'end_turn') return '结束回合';
  if (canon[0] === 'play' && e.hand != null) {
    const h = at(c.hand, e.hand);
    if (h && h.name) return `出 ${h.name}（手牌 ${h.index != null ? h.index : e.hand}）${foe(e.target)}`;
  }
  if (canon[0] === 'potion') {
    const pots = ((raw && raw.run) || {}).potions || [], p = pots.find(x => x && x.occupied !== false && (x.index === canon[1] || bare(x.potion_id) === bare(canon[1])));
    if (p && p.name) return `喝 ${p.name}${foe(e.target)}`;
  }
  return e.label || (canon.length ? JSON.stringify(canon) : '?');
}

// 写进她提示里的一段。line：直觉这一回合一步步会怎么打（战斗里才有）；没有就只列这一步的前几个选项
const LINE_MORE = { draw: '再往后要抽牌，抽到什么到时候再看', select: '接下来要选牌，到时候再看', long: '后面还有，出完这些再看' };
function hintText(top, line, more, skip) {
  const item = t => `${t.label || (t.canon ? JSON.stringify(t.canon) : '?')}（${pct(t.p)}）`;
  // 选牌：「不拿」排不进前几个也单独写出来，每次都要拿它一起比
  if (skip && top && top.length && !line) return `${top.map((t, i) => `${i + 1}. ${item(t)}`).join('\n')}${top.some(t => t.skip) ? '' : `\n不拿牌（跳过）：${pct(skip.p)}`}`;
  if (line && line.length) {
    const rest = (top || []).slice(1).filter(t => Number(t.p) >= 0.05);
    return `这一回合它会这样打（括号里是它对每一步的把握）：\n${line.map((t, i) => `${i + 1}. ${item(t)}`).join('\n')}` +
      (LINE_MORE[more] ? `\n（${LINE_MORE[more]}）` : '') + (rest.length ? `\n第一步它还考虑过：${rest.map(item).join('；')}` : '');
  }
  if (!top || !top.length) return '';
  return top.map((t, i) => `${i + 1}. ${item(t)}`).join('\n');
}

// 复盘对照（用户 2026-11-26：「我的目标还是提升小克自己的胜率，而不是用机器代劳了」）：一局打完，桥在另一个引擎里照她走过的步子重放，
// 每个要选的地方对照网络的看法。这里把结果写成给她复盘看的一段：哪类画面分歧多、几种常见的分歧、代价最大的几步当时是什么局面。
// 只在一局结束以后做，不影响出手；估的损失是网络自己的看法，给她当证据，改不改心得她自己定。
const AUDIT_GROUPS = { combat_monster: '普通战斗', combat_elite: '精英战', combat_boss: 'Boss 战', card_reward: '选牌', card_select: '升级 / 删牌等选牌', map: '路线', shop: '商店', rest_site: '篝火', event: '事件', treasure: '宝箱' };
const ROOMS = { Monster: '普通怪', Elite: '精英', Boss: 'Boss' };
function intentText(list) {
  return (Array.isArray(list) ? list : []).map(x => { const [type, dmg, hits] = Array.isArray(x) ? x : [x]; return Number(dmg) > 0 ? `打 ${dmg}${Number(hits) > 1 ? '×' + hits : ''}` : String(type || ''); }).filter(Boolean).join('、');
}
function auditText(r) {
  if (!r || !r.decisions) return '';
  const n = x => Number(x) || 0, loss = x => (Math.round(n(x) * 10) / 10).toFixed(1);
  const out = [`这局你和直觉的对照（打完以后照你走过的步子重放算的${n(r.from_floor) > 1 ? `，只有第 ${r.from_floor} 层以后的` : ''}）。直觉是一个自己打这个难度能赢六七成的网络；「丢」是它对整局的估值差（开局大约 4，通关 9，越高越可能通关），是它的看法，当证据看，不是标准答案。`];
  out.push(`要选的地方一共 ${r.decisions} 个，你和直觉一样的 ${r.agree} 个（${pct(r.agree / r.decisions)}）。直觉有七成以上把握的 ${n(r.sure)} 个里你照做了 ${n(r.sure_agree)} 个，其中 ${n(r.overruled)} 次你选的是它认为不到一成的走法。不一样的这些步，按它的估值累计丢了约 ${loss(r.loss)}。`);
  const by = Object.entries(r.by || {}).filter(([, b]) => b && b.n).sort((a, b) => n(b[1].loss) - n(a[1].loss));
  if (by.length) out.push('分类（按丢得多少排）：\n' + by.map(([k, b]) => `- ${AUDIT_GROUPS[k] || k}：${b.n} 个里一样 ${b.agree} 个（${pct(b.agree / b.n)}），${n(b.loss) >= 0.05 ? `丢 ${loss(b.loss)}` : '没丢什么'}`).join('\n'));
  const h = r.habits || {}, hb = [];
  if (n(h.elite_wanted)) hb.push(`直觉首选走精英 ${h.elite_wanted} 次，你走了 ${n(h.elite_taken)} 次`);
  if (n(h.kept_playing)) hb.push(`直觉要结束回合、你还在出牌 ${h.kept_playing} 次`);
  if (n(h.ended_early)) hb.push(`直觉还要出牌、你结束了回合 ${h.ended_early} 次`);
  if (n(h.took_not_skip)) hb.push(`直觉要跳过、你拿了牌 ${h.took_not_skip} 次`);
  if (n(h.skipped_not_take)) hb.push(`直觉要拿牌、你跳过了 ${h.skipped_not_take} 次`);
  if (hb.length) out.push('常见的分歧：' + hb.join('；') + '。');
  const worst = Array.isArray(r.worst) ? r.worst : [];
  if (worst.length) out.push('代价最大的几步：\n' + worst.map((w, i) => {
    const where = `第 ${n(w.act) + 1} 幕第 ${w.floor} 层${w.room ? ` ${ROOMS[w.room] || w.room}` : ''}${w.enc ? `（${w.enc}）` : ''}`;
    const me = [`HP ${w.hp}/${w.max_hp}`, w.energy != null ? `能量 ${w.energy}` : '', w.block ? `格挡 ${w.block}` : '', Array.isArray(w.hand) && w.hand.length ? `手牌 ${w.hand.join('、')}` : ''].filter(Boolean).join('，');
    const foes = (Array.isArray(w.enemies) ? w.enemies : []).map(e => `${e.id} ${e.hp} 血${e.block ? `+${e.block} 挡` : ''}${intentText(e.intents) ? `（${intentText(e.intents)}）` : ''}`).join('，');
    return `${i + 1}. ${where}，${me}${foes ? `；敌人 ${foes}` : ''}。你：${w.her}（直觉给 ${pct(w.p_her)}）；直觉：${w.top}（${pct(w.p_top)}）；丢 ${loss(w.loss)}`;
  }).join('\n'));
  if (r.loss_upto != null) out.push(`（重放太久，第 ${r.loss_upto} 层以后只对照了选得一不一样，没估丢多少。）`);
  return out.join('\n');
}

module.exports = function makeIntuition({ cfg, dataDir, log = () => {}, spawnImpl = spawn }) {
  const dir = path.join(dataDir, 'intuition');
  const conf = () => ({ ...DEFAULTS, ...(cfg() || {}) });
  let proc = null, buf = '', seq = 0, pending = new Map(), chain = Promise.resolve();
  let run = { seed: '', off: '', ready: null, tape: [] };   // ready：start 的 Promise；route：作弊模式推演出来的通关路线
  let last = null;      // 上一次的直觉 { fp, top, text }
  let room = { mtime: 0, wants: [] };   // 真游戏上一次写存档以后做过的动作（跟丢了按存档重开时补上）
  let status = '没开';

  const tapeFile = seed => path.join(dir, `${String(seed).replace(/[^\w-]/g, '_')}.json`);
  const readTape = seed => { try { const j = JSON.parse(fs.readFileSync(tapeFile(seed), 'utf8')); return Array.isArray(j.tape) ? j.tape.map(Number) : null; } catch { return null; } };
  const readRoute = seed => { try { const j = JSON.parse(fs.readFileSync(tapeFile(seed), 'utf8')); return Array.isArray(j.route) ? j.route.map(Number) : null; } catch { return null; } };
  // 按存档接上以后（fromSave）的步子是从存档算的，不能拿来从开局重放
  const saveTape = () => { if (!run.seed || run.fromSave) return; try { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(tapeFile(run.seed), JSON.stringify({ seed: run.seed, character: run.character, ascension: run.ascension, tape: run.tape, ...(run.route ? { route: run.route } : {}), t: Date.now() })); } catch {} };

  function pythonOf(c) {
    if (c.python) return c.python;
    const venv = c.adDir && path.join(c.adDir, '.venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
    if (venv && fs.existsSync(venv)) return venv;
    return process.platform === 'win32' ? 'python' : 'python3';
  }

  function ensure() {
    if (proc) return proc;
    const c = conf();
    const code = c.engine && ENGINES.includes(c.engine) ? path.join(c.adDir, `game-${c.engine}`) : c.adDir;   // 网络权重还在仓库顶层的 weights/
    const args = ['-u', BRIDGE, '--ad', code, '--game', c.gameDir];
    if (c.dll) args.push('--dll', c.dll);
    if (c.dotnet) args.push('--dotnet', c.dotnet);
    const p = spawnImpl(pythonOf(c), args, { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    proc = p; buf = '';
    p.stdout.setEncoding('utf8');
    p.stdout.on('data', d => {
      buf += d; let k;
      while ((k = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, k).trim(); buf = buf.slice(k + 1);
        if (!line) continue;
        let j; try { j = JSON.parse(line); } catch { continue; }
        const w = pending.get(j.id);
        if (w && j.progress) { try { if (w.onProgress) w.onProgress(j.progress); } catch {} continue; }
        if (w) { pending.delete(j.id); clearTimeout(w.timer); w.resolve(j); }
      }
    });
    let errTail = '';
    if (p.stderr) { p.stderr.setEncoding('utf8'); p.stderr.on('data', d => { errTail = (errTail + d).slice(-2000); }); }
    const dead = why => {
      if (proc !== p) return; proc = null;
      for (const w of pending.values()) { clearTimeout(w.timer); w.resolve({ ok: false, error: why }); }
      pending.clear();
      if (run.seed && !run.off) run.off = why;
    };
    p.on('error', e => dead(`直觉进程开不起来：${e.message}（Python 路径对吗？）`));
    p.on('exit', code => dead(`直觉进程退出了（${code}）${errTail ? '：' + errTail.trim().split('\n').slice(-1)[0] : ''}`));
    return p;
  }

  // 一问一答：按顺序排队（引擎是一步一步走的）
  function req(op, body = {}, timeout = 30000, onProgress = null) {
    const r = chain.then(() => new Promise(resolve => {
      let p; try { p = ensure(); } catch (e) { return resolve({ ok: false, error: e.message }); }
      const id = ++seq;
      const timer = setTimeout(() => { pending.delete(id); resolve({ ok: false, error: `直觉没回话（${op} 超时）` }); }, timeout);
      pending.set(id, { resolve, timer, onProgress });
      try { p.stdin.write(JSON.stringify({ id, op, ...body }) + '\n'); } catch (e) { pending.delete(id); clearTimeout(timer); resolve({ ok: false, error: e.message }); }
    }));
    chain = r.catch(() => {});
    return r;
  }

  // lost：引擎跟丢了（不是没网络、多人局这种），可以按存档接上
  // 跟丢、接上都记进 intuition/lost.jsonl，一局打完统一查原因（用户 2026-11-26：「记录下直觉跟丢的原因，一局结束后统一修复」）
  function note(kind, extra) {
    try { fs.mkdirSync(dir, { recursive: true }); fs.appendFileSync(path.join(dir, 'lost.jsonl'), JSON.stringify({ t: Date.now(), kind, seed: run.seed, steps: run.tape.length, fromSave: !!run.fromSave, ...extra }) + '\n'); } catch {}
  }
  // 每一步真游戏做了什么、引擎走了哪个、走完引擎是什么样（查跟丢用；一局一个文件，超过 2MB 不再写）
  function trace(x) {
    if (!run.seed) return;
    try { const f = path.join(dir, `trace-${String(run.seed).replace(/[^\w-]/g, '_')}.jsonl`); if (fs.existsSync(f) && fs.statSync(f).size > 2e6) return; fs.appendFileSync(f, JSON.stringify({ t: Date.now(), ...x }) + '\n'); } catch {}
  }
  function stopRun(why, lost = false, ctx) {
    if (run.seed && !run.off) {
      run.off = why; run.lost = lost && conf().resync !== false;
      log(run.lost ? `直觉跟丢了：${why}，等按游戏存档接上` : `这局没有直觉了：${why}`);
      if (lost) note('lost', { why, ...(ctx || {}) });
    }
    status = why;
  }

  const saveMtime = () => { try { return run.savePath ? fs.statSync(run.savePath).mtimeMs : 0; } catch { return 0; } };
  function noteWant(want) {
    if (!run.seed) return;
    if (!run.savePath) run.savePath = findSave(conf().saveFile);
    const m = saveMtime();
    if (m !== room.mtime) room = { mtime: m, wants: [] };
    if (want && want.k !== 'noop') room.wants.push(want);
  }

  // 跟丢了：读真游戏现在的整局存档，在引擎里按它重开，补上存档以后做过的动作。同一个存档只试一次：
  // 补不上的那一步换了多少后续动作也还是补不上，每次重试又要等十几秒、卡住她那一步（2026-11-27 真局：16 层断了以后每做一步试一次，卡了 4 分钟）
  let resyncing = null;
  function tryResync(raw) {
    if (resyncing) return resyncing;
    resyncing = (async () => {
      if (!run.lost || !run.ready || !(await run.ready)) return false;
      if (!run.savePath) run.savePath = findSave(conf().saveFile);
      const m = saveMtime(); if (!m) return false;
      if (run.resyncAfter && m <= run.resyncAfter) return false;   // 小游戏那个房间还没打完：存档还是进小游戏以前的，照它重开也对不上
      const wants = room.mtime === m ? room.wants : [];
      const key = String(m);
      if (run.resyncTried === key) return false;
      run.resyncTried = key;
      let save; try { save = fs.readFileSync(run.savePath, 'utf8'); } catch { return false; }
      if (!save.includes(run.seed)) return false;   // 不是这一局的存档（还没写新的）
      const seed = run.seed;
      const r = await req('resync', { save, wants, real: realOf(raw) }, 120000);
      if (run.seed !== seed) return false;
      if (!r.ok) { note('resync-fail', { error: r.error || r.off || '', replayed: wants.length }); status = `跟丢了，等下一个存档再接（${r.error || r.off || ''}）`; if (r.error && /补丁/.test(r.error)) { run.lost = false; log(`这局没有直觉了：${r.error}`); } return false; }
      run.off = ''; run.lost = false; run.fromSave = true; run.tape = []; run.route = null; last = null; run.resyncAfter = 0;
      if (run.cheat && run.cheat.state !== 'off') run.cheat = { ...run.cheat, state: 'off', why: '按存档接上以后没法从开局推演' };
      status = '跟丢后按存档接上了'; note('resync', { floor: r.floor, replayed: wants.length });
      log(`直觉按游戏存档接上了（第 ${r.floor} 层）`);
      return true;
    })().finally(() => { resyncing = null; });
    return resyncing;
  }

  // 每次读到画面都调一下：看是不是新的一局，是就在引擎里开同一局
  function sync(raw, { canStartFresh = false } = {}) {
    const c = conf();
    if (!c.on) { status = '没开'; return; }
    if (!raw || !raw.run) return;
    const seed = String(raw.run_id || raw.run.seed || '');
    if (!seed || seed === run.seed) return;
    const me = ((raw.run.players || []).find(p => p && p.is_local)) || (raw.run.players || [])[0] || {};
    const character = bare(me.character_id || raw.run.character_id), ascension = Number(raw.run.ascension) || 0;
    run = { seed, character, ascension, off: '', ready: null, tape: [], route: null, cheat: { state: 'idle' } };
    last = null; room = { mtime: 0, wants: [] };
    if (raw.session && raw.session.mode === 'multiplayer') return stopRun('多人联机局没有直觉（网络只学过单人）');
    const w = (c.weights || {})[character] || DEFAULT_WEIGHTS[character];
    if (!w) return stopRun(`${character || '这个角色'}还没有能用的网络`);
    const weights = path.isAbsolute(w) ? w : path.join(c.adDir || '', w);
    if (!fs.existsSync(weights)) return stopRun(`找不到 ${character} 的网络权重（${weights}）`);
    const tape = readTape(seed), route = readRoute(seed);
    const fresh = canStartFresh || (Number(raw.run.floor) <= 1 && String(raw.screen || '').toUpperCase() === 'EVENT');
    const midway = !tape && !fresh;   // 中途接上的局（没记下这局前面的步子）：先开局，再按存档接上
    if (midway && c.resync === false) return stopRun('中途接上的局（没记下这局前面的步子），这局没有直觉');
    status = tape ? `重放这局前面的 ${tape.length} 步…` : '在引擎里开同一局…';
    const obs = (c.obsFormat || {})[character] || OBS_FORMAT[character];
    run.ready = req('start', { character, ascension, seed, weights, replay: tape || [], ...(route ? { route } : {}), ...(obs ? { obs_format: obs } : {}) }, 180000).then(r => {
      if (run.seed !== seed) return false;
      if (!r.ok) { stopRun(r.error || r.off || '引擎没开起来'); return false; }
      run.tape = tape || []; status = '跟着这局';
      if (midway) { stopRun('中途接上的局', true); return true; }
      if (route) { run.route = route; run.cheat = { state: 'found', tries: 0 }; }
      saveTape(); return true;
    });
  }

  // 现在这一步的直觉（前 K 个）；没有就返回 null
  // lineBelow：最看好的一步把握到了这个数就不推整回合（插件会直接照做，用不着）
  async function advise(raw, fp, { lineBelow = 0 } = {}) {
    if (!conf().on || !run.ready) return null;
    if (run.off && !(run.lost && await tryResync(raw))) return null;
    if (last && last.fp === fp) return last;
    if (!(await run.ready) || run.off) return null;
    // 带上真游戏现在能点的每个动作：桥告诉我们直觉的每个选项是其中哪一个，写给她看时用画面上的名字（引擎的标签是内部英文 ID，她对不上号）
    const cands = candidates(raw), inFight = String(raw.screen || '').toUpperCase() === 'COMBAT' && !!raw.combat;
    const r = await req('advise', { real: realOf(raw), k: conf().topK || 3, cands: cands.map(b => wantOf(raw, b)), line: inFight && conf().line !== false, ...(lineBelow > 0 ? { line_below: lineBelow } : {}) }, 30000);
    if (!r.ok) { if (r.off || r.error) stopRun(r.off || r.error, !!r.off, { at: 'advise', real: realOf(raw) }); return null; }
    if (!r.top || !r.top.length) return null;
    // body：这个选项在真游戏里要发的动作（直觉很有把握、插件直接照做时用）
    const top = r.top.map(t => (t.cand != null && cands[t.cand] ? { ...t, label: candLabel(raw, cands[t.cand]) || t.label, body: cands[t.cand], ...(wantOf(raw, cands[t.cand]).k === 'card_skip' ? { skip: true } : {}) }
      // 选牌画面上遗物多给的按钮（献祭、重掷），现在的模组点不了：说清楚，免得她照着一个按不到的选项想
      : Array.isArray(t.canon) && t.canon[0] === 'card_alt' && !/skip/i.test(String(t.canon[1])) ? { ...t, label: `${ALT_NAMES[String(t.canon[1]).split(':').pop().toUpperCase()] || t.label}（遗物多给的按钮，现在的模组点不了，别选它）`, blocked: true } : t));
    const line = Array.isArray(r.line) && r.line.length ? r.line.map(e => ({ ...e, label: lineLabel(raw, e) })) : null;
    const skip = r.skip && typeof r.skip.p === 'number' ? r.skip : null;
    last = { fp, top, line, skip, more: r.line_more || '', text: hintText(top, line, r.line_more, skip), value: r.value };
    return last;
  }

  // 插件每发给游戏一个动作（成功了）就调一下：引擎里走同一步
  function observe(rawBefore, body) {
    if (!conf().on || !run.ready || !rawBefore) return;
    const want = wantOf(rawBefore, body);
    noteWant(want);
    if (run.off || want.k === 'noop') { trace({ want, body, skipped: run.off ? 'off' : 'noop' }); return; }
    // 水晶球小游戏引擎跟不了，但打完以后可以按存档接上：记下现在的存档时间，等游戏写了新存档再接
    // （2026-11-26 赢的那一局：第 31 层进了水晶球，以前这里不算「跟丢」，之后 165 步都没有直觉）
    if (want.k === 'unsupported') { if (!run.off) run.resyncAfter = saveMtime(); return stopRun('水晶球小游戏引擎跟不上', true, { at: 'minigame' }); }
    const real = realOf(rawBefore), seed = run.seed;
    last = null;
    run.ready.then(ok => ok && run.seed === seed && !run.off && req('step', { want, real }).then(r => {
      if (run.seed !== seed) return;
      if (!r.ok) return stopRun(r.off || r.error || '引擎没跟上', !!r.off, { at: 'step', want, real, engine: r.engine });
      if (Array.isArray(r.tape)) { run.tape = r.tape.map(Number); saveTape(); }
      trace({ want, body, idx: r.index, real: { screen: real.screen, hp: real.hp, enemies: real.enemies }, engine: r.engine });
    }));
  }

  // 作弊模式：在后台推演这局，找一条通关路线（onDone({ win, tries, secs, floor, act })）
  function solve(onDone = () => {}) {
    if (!conf().on || !run.ready || run.off || (run.cheat || {}).state !== 'idle') return false;
    const seed = run.seed, minutes = Math.max(1, Math.min(240, Number(conf().cheatMinutes) || 20));
    const resolve = (run.cheat || {}).resolve || 0;
    run.cheat = { state: 'solving', tries: 0, floor: 0, act: 0, secs: 0, resolve };
    status = '作弊：推演中';
    run.ready.then(ok => {
      if (!ok || run.seed !== seed) return { ok: false, error: '引擎没开起来' };
      return req('solve', { budget: minutes * 60 }, (minutes * 60 + 300) * 1000, pr => { if (run.seed === seed) Object.assign(run.cheat, pr); });
    }).then(r => {
      if (run.seed !== seed) return;
      if (r.ok && r.win && Array.isArray(r.tape)) {
        run.route = r.tape.map(Number); run.cheat = { state: 'found', tries: r.tries, secs: r.secs, floor: r.floor, act: r.act, resolve }; status = '作弊：照通关路线走'; saveTape();
      } else run.cheat = { state: 'failed', resolve, tries: r.tries || 0, secs: r.secs || 0, floor: r.floor || 0, act: r.act || 0, why: r.error || r.off || '' };
      try { onDone({ win: run.cheat.state === 'found', ...run.cheat }); } catch {}
    });
    return true;
  }

  // 作弊模式：照通关路线，真游戏这一步该点什么。返回 { body（STS2-Agent 的动作）, label }；路线断了返回 { off }
  async function pick(raw) {
    if (!run.route || run.off || (run.cheat || {}).state !== 'found') return null;
    if (!(await run.ready)) return null;
    const cands = candidates(raw);
    if (!cands.length) return null;
    const r = await req('pick', { cands: cands.map(b => wantOf(raw, b)), real: realOf(raw), route: run.route }, 20000);
    if (!r.ok) {
      // 用户 2026-11-26：路线断了就从当前位置重新推演。先走一步两边都有的（引擎跟得上），再回到「还没推演」让游戏那边重新开推
      const why = r.off || r.error || '';
      if (Number.isInteger(r.detour) && cands[r.detour] && (run.cheat.resolve || 0) < 8) {
        run.route = null; run.cheat = { state: 'idle', resolve: (run.cheat.resolve || 0) + 1, why };
        const label = candLabel(raw, cands[r.detour]);
        log(`作弊路线断了，先走「${label}」，再从这里重新推演`);
        return { body: cands[r.detour], label, detour: '真游戏和推演对不上' };
      }
      run.cheat = { ...run.cheat, state: 'off', why }; log(`作弊模式停了：${why}，这局余下她自己打`); return { off: why };
    }
    return { body: cands[r.pick], label: candLabel(raw, cands[r.pick]) };
  }

  // 双人局推演：这个画面值得推演就试打一轮，结果按画面缓存；不值得或没开返回 null
  const duoCache = new Map();
  // solo：单人局的「想一想」，限时 thinkSecs 秒
  async function duo(raw, fp, onProgress, { solo = false } = {}) {
    const c = conf();
    if (!c.on || !raw || !raw.run) return null;
    if (duoCache.has(fp)) return duoCache.get(fp);
    const options = duoOptions(raw);
    if (options.length < 2) return null;
    const run = raw.run, me = ((run.players || []).find(p => p && p.is_local)) || {};
    const character = bare(me.character_id || run.character_id);
    const w = (c.weights || {})[character] || DEFAULT_WEIGHTS[character];
    if (!w) return null;
    const weights = path.isAbsolute(w) ? w : path.join(c.adDir || '', w);
    // 商店里选项多，每个选项少打几场（用户 2026-11-26「商店里想的回合数砍半」）
    const fights = solo ? (isShop(raw) ? Math.max(1, Math.min(20, Number(c.thinkShopFights) || THINK_FIGHTS)) : THINK_FIGHTS) : Math.max(1, Math.min(20, Number(c.duoFights) || 5));
    const obs = (c.obsFormat || {})[character] || OBS_FORMAT[character];
    const body = {
      character, weights, ascension: Number(run.ascension) || 0, act: Number(run.act_id ?? run.act) || 0, hp: run.current_hp, max_hp: run.max_hp,
      deck: (run.deck || []).map(x => ({ id: bare(x.card_id), up: x.upgraded ? 1 : 0 })),
      relics: (run.relics || []).map(x => bare(x.relic_id)), potions: (run.potions || []).filter(p => p && p.occupied).map(p => bare(p.potion_id)),
      options, n: fights, budget: solo ? thinkSecs(c) : 150, ...(obs ? { obs_format: obs } : {}),
    };
    const boss = run.boss_id ? `ENCOUNTER.${bare(run.boss_id)}` : 'boss';
    let r = await req('trial', { ...body, encounters: ['elite', boss] }, 240000, onProgress);
    if (!r.ok && boss !== 'boss') r = await req('trial', { ...body, encounters: ['elite', 'boss'] }, 240000, onProgress);
    if (!r.ok) { log(`推演没做成：${r.error || r.off || ''}`); duoCache.set(fp, null); return null; }
    const out = { text: duoText(r.results, fights, solo), results: r.results, secs: r.secs, duo: true, solo };
    duoCache.set(fp, out);
    if (duoCache.size > 50) duoCache.delete(duoCache.keys().next().value);
    return out;
  }

  // 战前推演：一场精英/Boss 只做一次（按层缓存），结果每回合都放进提示
  const fightCache = new Map();
  async function duoFight(raw, room, onProgress, { solo = false } = {}) {
    const c = conf();
    if (!c.on || !raw || !raw.run || !raw.combat || !['elite', 'boss'].includes(room)) return null;
    const run = raw.run, key = `${run.seed || ''}:${run.act_id ?? run.act}:${run.floor}:${room}`;
    if (fightCache.has(key)) return fightCache.get(key);
    const p = (async () => {
      const me = ((run.players || []).find(x => x && x.is_local)) || {};
      const character = bare(me.character_id || run.character_id);
      const w = (c.weights || {})[character] || DEFAULT_WEIGHTS[character];
      if (!w) return null;
      const fights = solo ? THINK_FIGHTS : Math.max(1, Math.min(20, Number(c.duoFights) || 5));
      const obs = (c.obsFormat || {})[character] || OBS_FORMAT[character];
      const potions = (run.potions || []).filter(x => x && x.occupied).map(x => bare(x.potion_id));
      const body = {
        character, weights: path.isAbsolute(w) ? w : path.join(c.adDir || '', w), ascension: Number(run.ascension) || 0, act: Number(run.act_id ?? run.act) || 0,
        hp: run.current_hp, max_hp: run.max_hp, deck: (run.deck || []).map(x => ({ id: bare(x.card_id), up: x.upgraded ? 1 : 0 })),
        relics: (run.relics || []).map(x => bare(x.relic_id)), potions, options: fightOptions(potions), n: fights, budget: solo ? Math.max(20, Math.round(thinkSecs(c) * 0.75)) : 90, ...(obs ? { obs_format: obs } : {}),
      };
      const encs = fightEncounters(raw, room);
      for (const [i, enc] of encs.entries()) {
        const r = await req('trial', { ...body, encounters: [enc] }, 150000, onProgress);
        if (!r.ok) continue;
        const text = fightText(r.results, fights, room, run.current_hp, i < encs.length - 1, solo);
        return text ? { text, results: r.results, secs: r.secs, duo: true, solo, fight: true, encounter: enc } : null;
      }
      log('战前推演没做成：引擎里对不上这场的怪');
      return null;
    })();
    fightCache.set(key, p);
    if (fightCache.size > 20) fightCache.delete(fightCache.keys().next().value);
    return p;
  }

  // 联机单人直觉：把真游戏实时状态直接塞给单人网络打分，支持战斗、选牌、地图、商店、篝火、删升选牌、宝箱
  const liveCache = new Map();
  let liveUnsupported = false, liveActive = false;
  async function adviseLive(raw, fp, { room = 'monster', piles = null } = {}) {
    const c = conf();
    if (!c.on || liveUnsupported || !raw || !raw.run) return null;
    if (liveCache.has(fp)) return liveCache.get(fp);
    const snap = liveSnap(raw, { room, piles });
    if (!snap) return null;
    const w = (c.weights || {})[snap.character] || DEFAULT_WEIGHTS[snap.character];
    if (!w) { status = `${snap.character || '这个角色'}还没有能用的网络`; return null; }
    const weights = path.isAbsolute(w) ? w : path.join(c.adDir || '', w);
    const obs = (c.obsFormat || {})[snap.character] || OBS_FORMAT[snap.character];
    const cands = candidates(raw);
    const r = await req('live_advise', { weights, ...(obs ? { obs_format: obs } : {}), snap, k: c.topK || 3, cands: cands.map(b => wantOf(raw, b)), line: snap.screen === 'COMBAT' && c.line !== false }, 30000);
    if (!r.ok) {
      if (r.error && /未知操作 live/.test(r.error)) liveUnsupported = true;
      else log(`联机单人直觉没算出来：${r.error || r.off || ''}`);
      return null;
    }
    if (!r.top || !r.top.length) { liveCache.set(fp, null); return null; }
    const top = r.top.map(t => (t.cand != null && cands[t.cand] ? { ...t, label: candLabel(raw, cands[t.cand]) || t.label, body: cands[t.cand], ...(wantOf(raw, cands[t.cand]).k === 'card_skip' ? { skip: true } : {}) }
      : Array.isArray(t.canon) && t.canon[0] === 'card_alt' && !/skip/i.test(String(t.canon[1])) ? { ...t, label: `${ALT_NAMES[String(t.canon[1]).split(':').pop().toUpperCase()] || t.label}（遗物多给的按钮，现在的模组点不了，别选它）`, blocked: true } : t));
    const line = Array.isArray(r.line) && r.line.length ? r.line.map(e => ({ ...e, label: lineLabel(raw, e) })) : null;
    const skip = r.skip && typeof r.skip.p === 'number' ? r.skip : null;
    const out = { top, line, skip, more: r.line_more || '', text: hintText(top, line, r.line_more, skip), value: r.value, mpLive: true };
    liveActive = true; status = '联机单人直觉参考中';
    liveCache.set(fp, out);
    if (liveCache.size > 30) liveCache.delete(liveCache.keys().next().value);
    return out;
  }

  // 复盘对照：一局打完调一下。桥照这局镜像里记下的步子重放（跟丢后按存档接上的局只有接上以后那一段），结果存一份在 intuition/audit-<种子>.json。
  // 返回 { ...摘要, text }；没镜像、没步子、桥出错都返回 null（复盘照常进行，只是没有这一段）
  async function audit(onProgress) {
    const c = conf();
    if (!c.on || c.audit === false || !run.seed || !run.ready) return null;
    if (!(await run.ready)) return null;
    const seed = run.seed;
    const r = await req('audit', { top: Math.max(3, Math.min(12, Number(c.auditTop) || 8)) }, 600000, onProgress);
    if (!r.ok || !r.decisions) { if (r.error) log(`复盘对照没做成：${r.error}`); return null; }
    const { id, ok, ...res } = r;
    try { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, `audit-${String(seed).replace(/[^\w-]/g, '_')}.json`), JSON.stringify({ seed, character: run.character, ascension: run.ascension, t: Date.now(), ...res })); } catch {}
    return { ...res, text: auditText(res) };
  }

  async function hello() {
    const c = conf();
    if (!c.adDir) return { ok: false, text: '还没填 AlphaDefect 目录' };
    const r = await req('hello', {}, 60000);
    if (!r.ok) return { ok: false, text: r.error || (r.problems || []).join('；') || '没准备好' };
    return { ok: true, text: `准备好了（Python ${r.python}${r.engine_game_version ? `，引擎对应游戏 ${r.engine_game_version}` : ''}${r.resync ? '，跟丢了能按存档接上' : '，引擎没打存档补丁：跟丢了这局就停'}）` };
  }

  function close() { const p = proc; if (!p) return; try { p.stdin.write(JSON.stringify({ id: ++seq, op: 'close' }) + '\n'); } catch {} setTimeout(() => { try { p.kill(); } catch {} }, 3000); proc = null; }

  return {
    sync, advise, adviseLive, observe, hello, close, solve, pick, duo, duoFight, audit,
    cheat: () => ({ ...(run.cheat || { state: 'idle' }), ready: !!run.ready && !run.off, steps: run.tape.length, route: run.route ? run.route.length : 0 }),
    reset: () => { close(); run = { seed: '', off: '', ready: null, tape: [] }; last = null; liveCache.clear(); liveUnsupported = false; liveActive = false; status = conf().on ? '等新的一局' : '没开'; },
    view: () => ({ on: !!conf().on, status: !conf().on ? '没开' : run.off ? (run.lost ? `跟丢了，等存档接上：${run.off}` : `这局没有：${run.off}`) : (!run.seed && !liveActive) ? '等开局' : status, seed: run.seed, steps: run.tape.length, cheat: run.cheat || null }),
  };
};
module.exports.wantOf = wantOf;
module.exports.candidates = candidates;
module.exports.duoOptions = duoOptions;
module.exports.duoText = duoText;
module.exports.candLabel = candLabel;
module.exports.fightText = fightText;
module.exports.fightEncounters = fightEncounters;
module.exports.fightOptions = fightOptions;
module.exports.realOf = realOf;
module.exports.liveSnap = liveSnap;
module.exports.findSave = findSave;
module.exports.hintText = hintText;
module.exports.auditText = auditText;
module.exports.lineLabel = lineLabel;
module.exports.DEFAULT_WEIGHTS = DEFAULT_WEIGHTS;
module.exports.DEFAULTS = DEFAULTS;
module.exports.ENGINES = ENGINES;
module.exports.THINK_AT = THINK_AT;
module.exports.thinkHere = thinkHere;
