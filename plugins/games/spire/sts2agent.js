// 和《杀戮尖塔2》的 STS2-Agent 模组说话（https://github.com/CharTyr/STS2-Agent ，AGPL-3.0，用户自己装；这里只走它的本机 HTTP 接口，不带它的代码）。
// 用户 2026-11-25：「爬塔的插件换成这个」→ 比较后选了 STS2-Agent 当默认底层（要游戏 v0.113.0 以上，和 AlphaDefect 直觉同一个版本），STS2MCP 留着可切回。
//
// 模组在游戏里开一个本机接口（默认 http://127.0.0.1:8080，被占用时会换端口，看游戏里 F8 面板）：
//   GET /health、GET /state（完整状态）、GET /decision-snapshot（紧凑的文字版，给模型看）、POST /action。
// 插件其余部分（game.js、choice.js、图鉴、工具）都按 STS2MCP 的画面格式写的，所以这里把 STS2-Agent 的状态
// 转成同样的格式（toState），再把插件发的动作（STS2MCP 的写法）翻成 STS2-Agent 的动作（toActions）。
// 原始状态也留着（client.raw）：直觉（intuition.js）要用里面的种子、卡牌 / 遗物 / 事件选项的内部 ID。
const S = require('./sts2');

const DEFAULT_URL = 'http://127.0.0.1:8080';

// 屏幕 → 插件的画面类型（STS2MCP 的 state_type）
const lower = x => String(x || '').toLowerCase();
const num = x => (Number.isFinite(Number(x)) ? Number(x) : null);
const has = (raw, a) => Array.isArray(raw && raw.available_actions) && raw.available_actions.includes(a);

function localPlayer(raw) {
  const ps = (raw.run && raw.run.players) || (raw.combat && raw.combat.players) || [];
  return ps.find(p => p && p.is_local) || ps[0] || null;
}

// 同一种敌人有几只：按出现顺序编号（CULTIST_0、CULTIST_1），和 STS2MCP 的 entity_id 一个样子，图鉴按去掉编号的 ID 归类
function enemyIds(list) {
  const seen = {};
  return (list || []).map(e => { const k = String(e.enemy_id || e.name || 'ENEMY'); const n = seen[k] || 0; seen[k] = n + 1; return `${k}_${n}`; });
}

function card(c, i) {
  const cost = c.costs_x ? 'X' : c.energy_cost != null ? String(c.energy_cost) : '';
  return {
    index: c.index ?? i, id: c.card_id, name: c.name, type: c.card_type || c.type || '', cost, star_cost: c.star_cost || null,
    description: c.resolved_rules_text || c.rules_text || c.description || '', rarity: c.rarity || '', is_upgraded: !!c.upgraded, keywords: [],
    ...(c.target_type != null ? { target_type: c.requires_target && !/Enemy|Ally/.test(c.target_type) ? 'AnyEnemy' : c.target_type } : {}),
    ...(c.playable != null ? { can_play: !!c.playable, unplayable_reason: c.unplayable_reason || null } : {}),
    ...(c.combat_card_id != null ? { cid: c.combat_card_id } : {}),
    ...(c.selected != null ? { selected: !!c.selected } : {}),
  };
}

function player(raw) {
  const run = raw.run || {}, cp = (raw.combat && raw.combat.player) || null, me = localPlayer(raw) || {};
  const pots = Array.isArray(run.potions) ? run.potions : [];
  const p = {
    character: me.character_name || me.character_id || (raw.game_over && raw.game_over.character_id) || '',
    character_id: me.character_id || (raw.game_over && raw.game_over.character_id) || '',
    hp: cp ? cp.current_hp : run.current_hp, max_hp: cp ? cp.max_hp : run.max_hp, block: cp ? cp.block || 0 : 0, gold: run.gold,
    status: ((cp && cp.powers) || []).map(x => ({ id: x.power_id, name: x.name, amount: x.amount, description: x.description || '', type: x.is_debuff ? 'Debuff' : 'Buff' })),
    relics: (run.relics || []).map(r => ({ id: r.relic_id, name: r.name, description: r.description || '', counter: r.stack ?? null, keywords: [] })),
    potions: pots.filter(x => x && x.occupied).map(x => ({ slot: x.index, id: x.potion_id, name: x.name, description: x.description || '', target_type: x.requires_target ? 'AnyEnemy' : (x.target_type || ''), can_use_in_combat: x.usage !== 'OutOfCombatOnly', can_use: x.can_use !== false, keywords: [] })),
    max_potion_slots: pots.length || undefined,
  };
  if (cp) {
    const c = raw.combat;
    Object.assign(p, {
      energy: cp.energy, max_energy: run.max_energy, stars: cp.stars || 0,
      hand: (c.hand || []).map(card),
      draw_pile_count: num(c.draw_pile_count) ?? (Array.isArray(c.draw) ? c.draw.length : null),
      discard_pile_count: num(c.discard_pile_count) ?? (Array.isArray(c.discard) ? c.discard.length : null),
      exhaust_pile_count: num(c.exhaust_pile_count) ?? (Array.isArray(c.exhaust) ? c.exhaust.length : null),
    });
    if ((cp.orbs || []).length) p.orbs = cp.orbs.map(o => ({ id: o.orb_id, name: o.name, passive: o.passive_value, evoke: o.evoke_value }));
  }
  return p;
}

function battle(raw) {
  const c = raw.combat || {}, rd = c.action_readiness || {}, all = c.enemies || [], ids = enemyIds(all);
  const ready = rd.can_use_combat_actions;
  return {
    round: raw.turn || 0,
    // 敌人回合 / 结算中：waiting() 会说「敌人回合」；动画没放完：说「等出牌阶段」
    turn: rd.player_action_phase === false ? 'enemy' : 'player',
    is_play_phase: ready == null ? true : !!ready,
    end_turn_will_kill_player: !!c.end_turn_will_kill_player,
    enemies: all.map((e, i) => ({ e, id: ids[i] })).filter(({ e }) => e.is_alive !== false).map(({ e, id }) => ({
      entity_id: id, index: e.index, name: e.name, hp: e.current_hp, max_hp: e.max_hp, block: e.block || 0, hittable: e.is_hittable !== false,
      status: (e.powers || []).map(x => ({ id: x.power_id, name: x.name, amount: x.amount, description: x.description || '', type: x.is_debuff ? 'Debuff' : 'Buff' })),
      intents: (e.intents || []).map(t => ({ type: t.intent_type || '', label: t.label || '', title: '', damage: t.damage, hits: t.hits })),
    })),
  };
}

// 插件认得的画面（STS2MCP 的样子）；mem 记着上一次走进的地图节点类型（战斗里分不出小怪 / 精英 / Boss）

// 选牌画面底下的按钮（游戏里叫 CardRewardAlternative）：平常只有「跳过」，有的遗物会多一个，比如佩尔之翼的「献祭」（这次选牌换遗物进度）、重掷类遗物的「重掷」。
// 游戏里最多两个。模组原版的 skip_reward_cards 只会按第一个能按的；本地补丁加了 option_index（按第几个）并给每个按钮带上 enabled，带了 enabled 才说明点得了别的。
// 游戏代码（v0.114.0 的 PostAlternateCardRewardAction）：跳过 = 关掉画面、奖励还留着；献祭 = 关掉画面、奖励没了；重掷 = 留在画面上换一批牌。
// （2026-11-26 赢的那一局：拿了佩尔之翼以后网络每次选牌都九成以上把握选献祭，她一次也点不了，RewardsSacrificed 到最后是 0。）
const ALT_KEYS = [['SKIP', /跳过|略过|skip/i], ['SACRIFICE', /献祭|牺牲|sacrifice/i], ['REROLL', /重掷|重投|重抽|重随|重新|刷新|reroll/i]];
const altKey = label => (ALT_KEYS.find(([, re]) => re.test(String(label || ''))) || [''])[0];
function rewardAlts(raw) {
  const al = (((raw || {}).reward || {}).alternatives || []).map((a, i) => ({ index: a.index ?? i, label: String(a.label || '').trim(), key: altKey(a.label), enabled: a.enabled !== false, indexed: a && 'enabled' in a }));
  const indexed = al.some(a => a.indexed);
  const skip = al.find(a => a.key === 'SKIP') || al.find(a => a.enabled && !a.key) || null;
  const others = indexed ? al.filter(a => a !== skip && a.enabled).map(a => ({ ...a, label: a.label || `按钮 ${a.index}` })) : [];
  return { skip, others, indexed, all: al };
}

function toState(raw, mem = {}) {
  if (!raw || typeof raw !== 'object') return { state_type: 'unknown' };
  const scr = String(raw.screen || 'UNKNOWN').toUpperCase();
  const run = raw.run || null;
  const base = run ? { run: { act: num(run.act_id) || num(run.act) || mem.act || 1, floor: run.floor, ascension: run.ascension || 0 }, player: player(raw) } : {};
  if (base.run) mem.act = base.run.act;
  if (raw.session && raw.session.mode === 'multiplayer') {
    const ps = (raw.combat && raw.combat.players) || (run && run.players) || [];
    base.players = ps.map(x => ({ character: x.character_name || x.character_id || '', hp: x.current_hp, max_hp: x.max_hp, gold: x.gold, is_local: !!x.is_local, is_alive: x.is_alive !== false, is_ready_to_end_turn: !!(raw.combat && raw.combat.action_readiness && x.is_local && raw.combat.action_readiness.local_ready_to_end_turn) }));
  }
  const sel = raw.selection;
  if (scr === 'COMBAT' || (scr === 'CARD_SELECTION' && sel && /^combat_/.test(sel.kind || ''))) {
    if (sel && /^combat_/.test(sel.kind || '')) return { state_type: 'hand_select', ...base, battle: raw.combat ? battle(raw) : undefined, hand_select: selection(raw) };
    const room = ['elite', 'boss'].includes(mem.room) ? mem.room : 'monster';
    return { state_type: room, ...base, ...(raw.combat ? { battle: battle(raw) } : {}) };
  }
  if (scr === 'MAP') {
    const m = raw.map || {}, nodes = m.nodes || [];
    const at = (r, c) => nodes.find(n => n.row === r && n.col === c);
    const cur = m.current_node ? at(m.current_node.row, m.current_node.col) : null;
    return { state_type: 'map', ...base, map: {
      current_position: m.current_node ? { col: m.current_node.col, row: m.current_node.row, type: cur ? cur.node_type : '' } : null,
      visited: nodes.filter(n => n.visited).map(n => ({ col: n.col, row: n.row, type: n.node_type })),
      next_options: (m.available_nodes || []).map((n, i) => { const full = at(n.row, n.col) || {}; return { index: n.index ?? i, col: n.col, row: n.row, type: n.node_type, leads_to: (full.children || []).map(c => { const k = at(c.row, c.col); return { col: c.col, row: c.row, type: k ? k.node_type : '' }; }) }; }),
      boss: m.boss_node ? { col: m.boss_node.col, row: m.boss_node.row, id: run && run.boss_id } : null,
      ...(m.local_vote !== undefined && raw.session && raw.session.mode === 'multiplayer' ? { votes: [{ is_local: true, voted: !!m.local_vote }] } : {}),
    } };
  }
  if (scr === 'REWARD') {
    const r = raw.reward || {};
    if (r.pending_card_choice) {
      const { skip, others, indexed } = rewardAlts(raw);
      return { state_type: 'card_reward', ...base, card_reward: { cards: (r.card_options || []).map(card), can_skip: (r.alternatives || []).length > 0 || has(raw, 'skip_reward_cards'),
        ...(indexed && skip && skip.index >= 1 ? { skip_index: skip.index } : {}), alts: others.map(a => ({ index: a.index, label: a.label, key: a.key })) } };
    }
    return { state_type: 'rewards', ...base, rewards: { items: (r.rewards || []).map((x, i) => ({ index: x.index ?? i, type: lower(x.reward_type), description: x.description || x.reward_type, claimable: x.claimable !== false })), can_proceed: r.can_proceed !== false } };
  }
  if (scr === 'CARD_SELECTION') return { state_type: 'card_select', ...base, card_select: selection(raw) };
  if (scr === 'EVENT') {
    const e = raw.event || {};
    let options = (e.options || []).map((o, i) => ({ index: o.index ?? i, title: o.title || '', description: o.description || '', is_locked: !!o.is_locked, is_proceed: !!o.is_proceed, text_key: o.text_key || '', will_kill_player: !!o.will_kill_player }));
    if (!options.length && (e.is_finished || has(raw, 'proceed'))) options = [{ index: 0, title: '继续', description: '', is_locked: false, is_proceed: true, text_key: '' }];
    return { state_type: 'event', ...base, event: { event_id: e.event_id || '', event_name: e.title || '', is_ancient: /NEOW|ANCIENT/i.test(e.event_id || ''), in_dialogue: false, body: e.description || '', options } };
  }
  if (scr === 'REST') {
    const options = ((raw.rest || {}).options || []).map((o, i) => ({ index: o.index ?? i, id: o.option_id || '', name: o.title || o.option_id || '', description: o.description || '', is_enabled: o.is_enabled !== false }));
    return { state_type: 'rest_site', ...base, rest_site: { options, can_proceed: has(raw, 'proceed') && !options.some(o => o.is_enabled) } };
  }
  if (scr === 'SHOP' || scr === 'FAKE_MERCHANT') return { state_type: scr === 'SHOP' ? 'shop' : 'fake_merchant', ...base, shop: shopItems(raw.shop || {}) };
  if (scr === 'CHEST') {
    const c = raw.chest || {};
    return { state_type: 'treasure', ...base, treasure: { opened: !!c.is_opened, relics: c.is_opened && !c.has_relic_been_claimed ? (c.relic_options || []).map((x, i) => ({ index: x.index ?? i, id: x.relic_id, name: x.name, rarity: x.rarity || '' })) : [] } };
  }
  if (scr === 'CRYSTAL_SPHERE') {
    const c = raw.crystal_sphere || {};
    return { state_type: 'crystal_sphere', ...base, crystal_sphere: { tool: c.tool, divinations_left: c.divinations_left, finished: !!c.is_finished, width: c.grid_width, height: c.grid_height, hidden_cells: c.hidden_cells || [], items: (c.items || []).map(i => ({ kind: i.kind, good: i.is_good, x: i.x, y: i.y, width: i.width, height: i.height, revealed: i.revealed })) } };
  }
  if (scr === 'BUNDLE_SELECTION') return { state_type: 'bundle_select', ...base, bundle_select: { bundles: (raw.bundles || []).map((b, i) => ({ index: b.index ?? i, cards: (b.cards || []).map(card) })), can_confirm: has(raw, 'confirm_bundle') } };
  if (scr === 'GAME_OVER') {
    const g = raw.game_over || {};
    const s = { state_type: 'game_over', ...base, game_over: { victory: !!g.is_victory, floor: g.floor, character_id: g.character_id, options: ['main_menu'] } };
    // 插件按「血量 ≤ 0」判断是不是倒下了：模组直接告诉我们赢没赢
    s.player = { ...(s.player || {}), hp: g.is_victory ? ((s.player || {}).hp || 1) : 0 };
    return s;
  }
  // 局外：主菜单、选角色、弹窗、解锁
  const menu = menuOf(raw, scr);
  if (menu) return { state_type: 'menu', ...menu };
  return { state_type: 'unknown', ...base, screen: scr };
}

function selection(raw) {
  const s = raw.selection || {};
  return { kind: s.kind || '', prompt: s.prompt || '', cards: (s.cards || []).map(card), min_select: s.min_select, max_select: s.max_select, selected_count: s.selected_count, can_confirm: has(raw, 'confirm_selection'), can_cancel: false };
}

// 商店：卡牌、遗物、药水、删牌摊平成一个列表（STS2MCP 的样子），编号是摊平后的
function shopItems(sh) {
  const items = [];
  const push = (list, category, idKey, action) => (list || []).forEach(x => items.push({
    index: items.length, category, name: x.name, cost: x.price, price: x.price, is_stocked: x.is_stocked !== false, can_afford: !!x.enough_gold, on_sale: !!x.on_sale,
    ...(idKey ? { [idKey]: x[idKey.replace('item_', '')] } : {}), ...(x.card_id ? { card_id: x.card_id, description: x.resolved_rules_text || x.rules_text || '' } : {}),
    ...(x.relic_id ? { relic_id: x.relic_id } : {}), ...(x.potion_id ? { potion_id: x.potion_id } : {}), ...(x.description ? { description: x.description } : {}),
    _do: { action, option_index: x.index },
  }));
  push(sh.cards, 'card', null, 'buy_card'); push(sh.relics, 'relic', null, 'buy_relic'); push(sh.potions, 'potion', null, 'buy_potion');
  if (sh.card_removal) { const r = sh.card_removal; items.push({ index: items.length, category: 'card_removal', name: '删一张牌', cost: r.price, price: r.price, is_stocked: !!r.available && !r.used, can_afford: !!r.enough_gold, _do: { action: 'remove_card_at_shop' } }); }
  (sh.blitz_entries || []).forEach(x => items.push({ index: items.length, category: 'blitz', name: x.name, description: x.description || '', cost: 0, is_stocked: x.status === 'available', can_afford: x.status === 'available', _do: { action: 'buy_blitz_entry', option_index: x.index } }));
  return { items, is_open: !!sh.is_open, can_open: sh.can_open !== false };
}

// 局外画面：主菜单、选角色、弹窗、解锁。选项名照 STS2MCP 的写法（menu_select 的 option）
function menuOf(raw, scr) {
  const opts = [];
  const add = (name, ok = true) => { if (ok) opts.push({ name, enabled: true }); };
  if (scr === 'MAIN_MENU') {
    add('continue', has(raw, 'continue_run')); add('singleplayer', has(raw, 'open_character_select'));
    return { menu_screen: 'main_menu', options: opts };
  }
  if (scr === 'CHARACTER_SELECT') {
    const cs = raw.character_select || {};
    for (const c of cs.characters || []) if (!c.is_locked && !c.is_random && c.character_id) add(String(c.character_id).replace(/^CHARACTER\./, ''));
    add('embark', !!cs.can_embark || has(raw, 'embark')); add('back', has(raw, 'close_main_menu_submenu'));
    return { menu_screen: 'character_select', options: opts, ascension: num(cs.ascension), max_ascension: num(cs.max_ascension), selected: cs.selected_character_id || '' };
  }
  if (scr === 'MODAL') { const m = raw.modal || {}; add('confirm', !!m.can_confirm); add('dismiss', !!m.can_dismiss); return { menu_screen: 'modal', options: opts, message: m.confirm_label || m.type_name || '' }; }
  if (scr === 'UNLOCK') { add('confirm', has(raw, 'confirm_unlock')); return { menu_screen: 'unlock', options: opts, message: ((raw.unlock || {}).items || []).join('、') }; }
  if (scr === 'PATCH_NOTES' || scr === 'CARDS_VIEW' || scr === 'CARD_PILE' || scr === 'CARD_INSPECT' || scr === 'RELIC_INSPECT') { add('back', has(raw, 'close_main_menu_submenu') || has(raw, 'close_cards_view')); return { menu_screen: lower(scr), options: opts }; }
  return null;
}

// 插件发的一步（STS2MCP 的写法）→ 要发给 STS2-Agent 的一串动作（多数是一个；商店没开时先开、设进阶要连点几下）
// 返回 { list: [body…] } 或 { error }
function toActions(body, raw, st, mem = {}) {
  const b = body || {}, a = b.action;
  const one = x => ({ list: [x] });
  const enemyIndex = target => {
    if (target == null || target === '') return undefined;
    const e = ((st.battle || {}).enemies || []).find(x => x.entity_id === String(target));
    return e ? e.index : Number.isInteger(Number(target)) ? Number(target) : undefined;
  };
  const opt = (name, extra) => ({ action: name, option_index: b.index ?? b.card_index ?? b.slot, ...extra });
  switch (a) {
    case 'play_card': {
      const c = ((st.player || {}).hand || []).find(x => x.index === b.card_index);
      const t = enemyIndex(b.target);
      return one({ action: 'play_card', card_index: b.card_index, ...(t != null ? { target_index: t } : {}), ...(c && c.cid != null ? { card_cid: c.cid } : {}) });
    }
    case 'end_turn': return one({ action: 'end_turn' });
    case 'use_potion': { const t = enemyIndex(b.target); return one({ action: 'use_potion', option_index: b.slot, ...(t != null ? { target_index: t } : {}) }); }
    case 'discard_potion': return one({ action: 'discard_potion', option_index: b.slot });
    case 'combat_select_card': case 'select_card': return one({ action: 'select_deck_card', option_index: b.card_index ?? b.index });
    case 'combat_confirm_selection': case 'confirm_selection': return one({ action: 'confirm_selection' });
    case 'cancel_selection': return { error: '这个选牌界面不能取消' };
    case 'choose_map_node': {
      const n = ((st.map || {}).next_options || []).find(x => x.index === b.index);
      if (n) mem.room = lower(n.type);
      return one(opt('choose_map_node'));
    }
    case 'claim_reward': {
      const it = ((st.rewards || {}).items || []).find(x => x.index === b.index);
      if (it && it.claimable === false) return { error: `${it.description || '这个奖励'}现在领不了（药水栏满了的话先喝掉或扔掉一瓶）` };
      return one(opt('claim_reward'));
    }
    case 'select_card_reward': return one(opt('choose_reward_card'));
    case 'skip_card_reward': { const k = (st.card_reward || {}).skip_index; return one({ action: 'skip_reward_cards', ...(k >= 1 ? { option_index: k } : {}) }); }
    case 'card_reward_alt': {
      const a = ((st.card_reward || {}).alts || []).find(x => x.index === b.index);
      if (!a) return { error: '这个选牌画面上没有这个按钮（只能拿牌或者跳过）' };
      return one({ action: 'skip_reward_cards', option_index: a.index });
    }
    case 'choose_event_option': {
      const o = ((st.event || {}).options || []).find(x => x.index === b.index);
      if (o && o.is_proceed && !((raw.event || {}).options || []).length) return one({ action: 'proceed' });
      return one(opt('choose_event_option'));
    }
    case 'advance_dialogue': return one({ action: 'proceed' });
    case 'choose_rest_option': return one(opt('choose_rest_option'));
    case 'shop_purchase': {
      const it = ((st.shop || {}).items || []).find(x => x.index === b.index);
      if (!it) return { error: `商店里没有 #${b.index}` };
      if (!it.is_stocked) return { error: `${it.name} 已经卖完了` };
      if (!it.can_afford) return { error: `${it.name} 买不起（${it.cost} 金币）` };
      const list = [];
      if (!(st.shop || {}).is_open && has(raw, 'open_shop_inventory')) list.push({ action: 'open_shop_inventory' });
      list.push({ ...it._do });
      return { list };
    }
    case 'claim_treasure_relic': return one(opt('choose_treasure_relic'));
    case 'select_bundle': return one(opt('choose_bundle'));
    case 'confirm_bundle_selection': return one({ action: 'confirm_bundle' });
    case 'crystal_sphere_set_tool': return one({ action: 'crystal_set_tool', tool: b.tool });
    case 'crystal_sphere_click_cell': return one({ action: 'crystal_clear_cell', x: b.x, y: b.y });
    case 'crystal_sphere_proceed': return one({ action: 'proceed' });
    case 'proceed': {
      const t = st.state_type;
      if (t === 'treasure' && !(st.treasure || {}).opened && has(raw, 'open_chest')) return one({ action: 'open_chest' });
      if (t === 'rewards' && !has(raw, 'proceed') && has(raw, 'collect_rewards_and_proceed')) return one({ action: 'collect_rewards_and_proceed' });
      if ((t === 'shop' || t === 'fake_merchant') && (st.shop || {}).is_open && has(raw, 'close_shop_inventory')) return { list: [{ action: 'close_shop_inventory' }, { action: 'proceed' }] };
      return one({ action: 'proceed' });
    }
    case 'menu_select': return menuAction(b.option, raw, st);
    case 'set_ascension': {
      const want = Number(b.ascension), now = Number(st.ascension);
      if (!Number.isFinite(want) || !Number.isFinite(now)) return { error: '读不到现在的进阶' };
      const n = Math.min(25, Math.abs(want - now));
      return { list: Array.from({ length: n }, () => ({ action: want > now ? 'increase_ascension' : 'decrease_ascension' })) };
    }
    case 'undo_end_turn': return { error: 'STS2-Agent 模组不支持撤回结束回合' };
    default: return { error: `STS2-Agent 模组不认识动作 ${a}` };
  }
}

function menuAction(option, raw, st) {
  const o = String(option || '');
  const one = x => ({ list: [x] });
  if (st.state_type === 'game_over') return one({ action: has(raw, 'return_to_main_menu') ? 'return_to_main_menu' : 'continue_game_over' });
  if (o === 'continue') return one({ action: 'continue_run' });
  if (o === 'singleplayer' || o === 'standard') return one({ action: 'open_character_select' });
  if (o === 'embark') return one({ action: 'embark' });
  if (o === 'back') return one({ action: has(raw, 'close_cards_view') ? 'close_cards_view' : 'close_main_menu_submenu' });
  if (o === 'confirm') return one({ action: st.menu_screen === 'unlock' ? 'confirm_unlock' : 'confirm_modal' });
  if (o === 'dismiss') return one({ action: 'dismiss_modal' });
  const c = ((raw.character_select || {}).characters || []).find(x => String(x.character_id || '').replace(/^CHARACTER\./, '').toLowerCase() === o.toLowerCase());
  if (c) return one({ action: 'select_character', option_index: c.index });
  return { error: `菜单里没有「${o}」` };
}

// 给模型看的文字版：模组的紧凑状态（decision-snapshot）已经很全；拿不到就用插件自己的简版
// 战斗里的动作：画面本来就一直在变，不能拿「变没变」判断做没做成
const COMBAT_ACTS = new Set(['play_card', 'end_turn', 'use_potion', 'discard_potion']);
// 非战斗画面的指纹：画面、层数、血、金币、事件 / 奖励 / 选牌的选项
function fpOf(raw) {
  if (!raw) return '';
  const r = raw.run || {}, ev = raw.event || {}, rw = raw.reward || {}, sel = raw.selection || {};
  return JSON.stringify([raw.screen, r.floor, r.current_hp, r.gold, (ev.options || []).map(o => o.text_key || o.title), ev.description,
    (rw.rewards || []).length, (rw.card_options || []).length, (sel.cards || []).length, raw.available_actions]);
}

function makeClient(base = DEFAULT_URL, { timeout = 8000 } = {}) {
  let url = S.normalize(base || DEFAULT_URL);
  const mem = {};
  let raw = null, st = null;
  async function req(method, p, body) {
    const r = await fetch(url + p, { method, headers: body ? { 'content-type': 'application/json' } : undefined, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(timeout) });
    const text = await r.text();
    let json = null; try { json = JSON.parse(text); } catch {}
    return { status: r.status, json, text };
  }
  const errText = r => (r.json && r.json.error && (r.json.error.message || r.json.error.code)) || `HTTP ${r.status}`;
  async function readRaw() {
    const r = await req('GET', '/state');
    if (r.status !== 200 || !r.json || r.json.ok === false) throw new Error(errText(r));
    raw = r.json.data || r.json; st = toState(raw, mem); return st;
  }
  let lastPiles = null;
  function parsePiles(view) {
    const c = view && view.combat;
    if (!c) return null;
    const expand = list => {
      const out = [];
      for (const it of list || []) {
        const id = (it && Array.isArray(it.card_ids) && it.card_ids[0]) || '';
        if (!id) continue;
        const head = String(it.line || '').split(/[：:\[]/)[0].trim();
        const m = head.match(/\*(\d+)$/);
        const n = m ? Math.max(1, Number(m[1])) : 1;
        const up = /\+$/.test(head.replace(/\*\d+$/, '')) ? 1 : 0;
        for (let i = 0; i < n; i++) out.push({ id, up });
      }
      return out;
    };
    return { draw: expand(c.draw), discard: expand(c.discard), exhaust: expand(c.exhaust) };
  }
  const client = {
    backend: 'sts2agent',
    onAct: null,   // 每个动作做成以后调 onAct(做之前的原始状态, 发出去的动作)：直觉（intuition.js）在引擎里跟着走同一步
    get url() { return url; }, set url(v) { url = S.normalize(v || DEFAULT_URL); },
    get mp() { return !!(raw && raw.session && raw.session.mode === 'multiplayer'); },
    get raw() { return raw; },
    async hello() {
      const r = await req('GET', '/health');
      if (r.status !== 200) throw new Error(errText(r));
      const d = (r.json && r.json.data) || {};
      return `STS2-Agent${d.mod_version ? ' ' + d.mod_version : d.version ? ' ' + d.version : ''}${d.game_version ? `（游戏 ${d.game_version}）` : ''}`;
    },
    async state({ markdown = false } = {}) {
      if (!markdown) return readRaw();
      const r = await req('GET', '/decision-snapshot').catch(() => null);
      const view = r && r.status === 200 && r.json && r.json.ok !== false ? ((r.json.data || {}).state || r.json.data) : null;
      if (view) { lastPiles = parsePiles(view) || lastPiles; return JSON.stringify(view); }
      const s = await readRaw(); return S.brief(s, false);
    },
    async piles() {
      const r = await req('GET', '/decision-snapshot').catch(() => null);
      const view = r && r.status === 200 && r.json && r.json.ok !== false ? ((r.json.data || {}).state || r.json.data) : null;
      if (view) lastPiles = parsePiles(view) || lastPiles;
      return lastPiles;
    },
    async act(body) {
      if (!raw || !st) await readRaw();
      const t = toActions(body, raw, st, mem);
      if (t.error) return { ok: false, text: t.error };
      return send(t.list);
    },
    // 直接发 STS2-Agent 的动作（作弊模式照路线点的就是这种写法）
    async actRaw(x) {
      if (!raw || !st) await readRaw();
      if (x && x.action === 'choose_map_node') { const n = ((raw.map || {}).available_nodes || []).find(k => k.index === x.option_index); if (n) mem.room = lower(n.node_type); }
      return send([x]);
    },
  };
  async function send(list) {
      if (!list.length) return { ok: true, text: '不用动' };
      let last = 'ok';
      for (const x of list) {
        const before = raw;
        let r = null;
        for (let i = 0; i < 4; i++) {   // 上一个动作还没做完（action_in_flight）：等一下再试，最多 4 次
          r = await req('POST', '/action', x);
          if (!(r.status === 409 && r.json && r.json.error && r.json.error.code === 'action_in_flight')) break;
          await new Promise(res => setTimeout(res, 400));
        }
        const d = (r.json && r.json.data) || {};
        if (r.status !== 200 || (r.json && r.json.ok === false) || d.status === 'failed') {
          // 模组说没做成，游戏其实已经换了画面（2026-11-26 第 7 局 TINKER_TIME：两次选事件选项都回报失败，游戏照样翻页，直觉没跟上）：
          // 不是战斗里的动作，就重读一下状态，画面变了就当做成了，让直觉照样跟这一步
          const fail = { ok: false, text: errText(r) === `HTTP 200` ? (d.message || '没做成') : errText(r) };
          if (COMBAT_ACTS.has(x.action) || !before) return fail;
          // 画面换得慢（篝火休息有动画，2026-11-26 第 10 局：休息回报失败、重读时还没换，直觉就没跟上）：隔一会儿多看几次
          let now = null;
          for (let k = 0; k < 5; k++) {
            await new Promise(res => setTimeout(res, k ? 700 : 300));
            now = await readRaw().then(() => raw).catch(() => null);
            if (now && fpOf(now) !== fpOf(before)) break;
          }
          if (!now || fpOf(now) === fpOf(before)) return fail;
          if (client.onAct) { try { client.onAct(before, x); } catch {} }
          last = '做了（模组回报失败，但画面已经变了）';
          continue;
        }
        if (d.state) { raw = d.state; st = toState(raw, mem); }
        if (client.onAct) { try { client.onAct(before, x); } catch {} }
        last = d.message || 'ok';
      }
      return { ok: true, text: last };
  }
  return client;
}

module.exports = { DEFAULT_URL, makeClient, toState, toActions, enemyIds, rewardAlts, altKey };
