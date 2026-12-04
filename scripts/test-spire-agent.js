// 爬塔：STS2-Agent 底层（plugins/games/spire/sts2agent.js）和 AlphaDefect 直觉（plugins/games/spire/intuition.js、intuition/alphadefect_bridge.py）的测试。
// 不要真游戏、不要 AlphaDefect：用一个假的 STS2-Agent 接口和一个假的直觉进程。
// node scripts/test-spire-agent.js
const fs = require('fs'), os = require('os'), path = require('path'), http = require('http');
const { spawn, execFileSync } = require('child_process');
const A = require('../plugins/games/spire/sts2agent');
const S = require('../plugins/games/spire/sts2');
const makeIntuition = require('../plugins/games/spire/intuition');
const C = require('../plugins/games/spire/choice');
let failed = 0; const check = (name, ok) => { console.log((ok ? '通过 ' : '失败 ') + name); if (!ok) failed++; };
const sleep = ms => new Promise(r => setTimeout(r, ms));

// ---- 几个 STS2-Agent 的画面（照 docs/api.md 的字段）----
const run = { character_id: 'CHARACTER.IRONCLAD', floor: 3, act_id: 1, ascension: 10, current_hp: 70, max_hp: 80, gold: 99, max_energy: 3,
  players: [{ character_id: 'CHARACTER.IRONCLAD', character_name: 'Ironclad', is_local: true, current_hp: 70, max_hp: 80 }],
  potions: [{ index: 0, occupied: true, potion_id: 'POTION.FIRE_POTION', name: 'Fire Potion', requires_target: true }, { index: 1, occupied: false }],
  relics: [{ relic_id: 'RELIC.BURNING_BLOOD', name: 'Burning Blood' }] };
const combat = { run_id: 'SEED123', screen: 'COMBAT', turn: 2, session: { mode: 'singleplayer' }, run,
  available_actions: ['play_card', 'end_turn', 'use_potion'],
  combat: { player: { current_hp: 70, max_hp: 80, block: 0, energy: 3 }, action_readiness: { can_use_combat_actions: true, player_action_phase: true },
    hand: [{ index: 0, card_id: 'CARD.STRIKE_IRONCLAD', name: 'Strike', energy_cost: 1, playable: true, requires_target: true, target_type: 'AnyEnemy', combat_card_id: 11 },
      { index: 1, card_id: 'CARD.DEFEND_IRONCLAD', name: 'Defend', energy_cost: 1, playable: true, combat_card_id: 12 }],
    enemies: [{ index: 0, enemy_id: 'MONSTER.LOUSE', name: 'Louse', current_hp: 0, max_hp: 10, is_alive: false },
      { index: 1, enemy_id: 'MONSTER.LOUSE', name: 'Louse', current_hp: 8, max_hp: 10, is_alive: true, intents: [{ intent_type: 'Attack', damage: 6, hits: 1 }] },
      { index: 2, enemy_id: 'MONSTER.CULTIST', name: 'Cultist', current_hp: 48, max_hp: 48, is_alive: true }] } };
const map = { run_id: 'SEED123', screen: 'MAP', run, available_actions: ['choose_map_node'],
  map: { current_node: { row: 2, col: 3 }, nodes: [{ row: 2, col: 3, node_type: 'Monster', visited: true, children: [{ row: 3, col: 2 }, { row: 3, col: 4 }] }, { row: 3, col: 2, node_type: 'Elite' }, { row: 3, col: 4, node_type: 'RestSite' }],
    available_nodes: [{ index: 0, row: 3, col: 2, node_type: 'Elite' }, { index: 1, row: 3, col: 4, node_type: 'RestSite' }] } };
const reward = { run_id: 'SEED123', screen: 'REWARD', run, available_actions: ['claim_reward', 'proceed'],
  reward: { rewards: [{ index: 0, reward_type: 'Gold', description: '25 Gold' }, { index: 1, reward_type: 'Potion', description: 'Potion', claimable: false }, { index: 2, reward_type: 'Card', description: 'Add a card' }] } };
const cardReward = { ...reward, available_actions: ['choose_reward_card', 'skip_reward_cards'], reward: { pending_card_choice: true, card_options: [{ index: 0, card_id: 'CARD.BASH', name: 'Bash', upgraded: true }, { index: 1, card_id: 'CARD.ANGER', name: 'Anger' }] } };
const shop = { run_id: 'SEED123', screen: 'SHOP', run, available_actions: ['open_shop_inventory', 'proceed'],
  shop: { is_open: false, cards: [{ index: 0, card_id: 'CARD.ANGER', name: 'Anger', price: 50, enough_gold: true, is_stocked: true }], relics: [{ index: 0, relic_id: 'RELIC.VAJRA', name: 'Vajra', price: 150, enough_gold: false, is_stocked: true }], potions: [], card_removal: { price: 75, available: true, used: false, enough_gold: true } } };
const event = { run_id: 'SEED123', screen: 'EVENT', run: { ...run, floor: 1 }, available_actions: ['choose_event_option'], event: { event_id: 'EVENT.NEOW', title: 'Neow', options: [{ index: 0, title: 'A', text_key: 'NEOW.pages.INITIAL.options.A' }, { index: 1, title: 'B', text_key: 'NEOW.pages.INITIAL.options.B' }] } };
const rest = { run_id: 'SEED123', screen: 'REST', run, available_actions: ['choose_rest_option'], rest: { options: [{ index: 0, option_id: 'HEAL', title: 'Rest' }, { index: 1, option_id: 'SMITH', title: 'Smith' }] } };
const charSel = { screen: 'CHARACTER_SELECT', available_actions: ['select_character', 'embark', 'increase_ascension'], character_select: { ascension: 3, max_ascension: 10, can_embark: true, characters: [{ index: 0, character_id: 'CHARACTER.IRONCLAD' }, { index: 1, character_id: 'CHARACTER.SILENT', is_locked: true }] } };
const over = { screen: 'GAME_OVER', run, available_actions: ['return_to_main_menu'], game_over: { is_victory: false, floor: 9, character_id: 'CHARACTER.IRONCLAD' } };

// ---- 画面转换 ----
const mem = { room: 'elite' };
const st = A.toState(combat, mem);
check('战斗：进的是精英房就是 elite', st.state_type === 'elite');
check('战斗：死了的敌人不列出来，编号照全部敌人数（LOUSE_1）', st.battle.enemies.length === 2 && st.battle.enemies[0].entity_id === 'MONSTER.LOUSE_1' && st.battle.enemies[0].index === 1);
check('战斗：手牌、能量、血量、药水', st.player.hand.length === 2 && st.player.hand[0].cid === 11 && st.player.energy === 3 && st.player.hp === 70 && st.player.potions.length === 1 && st.player.potions[0].slot === 0);
check('战斗：插件的出牌顺序判断照常用（不是敌人回合）', !S.waiting(st));
check('战斗：敌人回合', S.waiting(A.toState({ ...combat, combat: { ...combat.combat, action_readiness: { player_action_phase: false } } })) === '敌人回合');
check('地图：下一步的选项和后面通到哪', (() => { const m = A.toState(map).map; return m.next_options.length === 2 && m.next_options[0].type === 'Elite' && m.current_position.row === 2 && m.visited.length === 1; })());
check('奖励：领不了的药水标出来', A.toState(reward).rewards.items[1].claimable === false);
check('选牌奖励：变成 card_reward', A.toState(cardReward).state_type === 'card_reward' && A.toState(cardReward).card_reward.cards[0].is_upgraded === true);
check('商店：卡牌、遗物、删牌摊平，编号连着', (() => { const s = A.toState(shop).shop; return s.items.length === 3 && s.items[2].category === 'card_removal' && s.items[1].can_afford === false; })());
check('事件：选项带 text_key', A.toState(event).event.options[1].text_key === 'NEOW.pages.INITIAL.options.B');
check('篝火', A.toState(rest).rest_site.options[1].id === 'SMITH');
check('选角色：锁着的不给选，带进阶', (() => { const s = A.toState(charSel); return s.state_type === 'menu' && s.menu_screen === 'character_select' && s.options.map(o => o.name).join() === 'IRONCLAD,embark' && s.ascension === 3; })());
check('结算：输了血量记 0（插件按这个判断倒下）', A.toState(over).player.hp === 0 && A.toState(over).state_type === 'game_over');
check('选择题（choice.js）能照常整理地图', (C.build(A.toState(map)) || {}).type === 'map');

// ---- 动作转换 ----
const act = (b, raw, m = {}) => A.toActions(b, raw, A.toState(raw, m), m);
check('出牌：带目标在全部敌人里的下标和卡牌 cid', JSON.stringify(act({ action: 'play_card', card_index: 0, target: 'MONSTER.CULTIST_0' }, combat).list) === '[{"action":"play_card","card_index":0,"target_index":2,"card_cid":11}]');
check('药水：slot → option_index，带目标', JSON.stringify(act({ action: 'use_potion', slot: 0, target: 'MONSTER.LOUSE_1' }, combat).list) === '[{"action":"use_potion","option_index":0,"target_index":1}]');
const m2 = {};
check('走地图：记下进的是什么房间', act({ action: 'choose_map_node', index: 0 }, map, m2).list[0].option_index === 0 && m2.room === 'elite');
check('领不了的奖励直接说为什么', !!act({ action: 'claim_reward', index: 1 }, reward).error);
// 选牌画面上遗物多给的按钮（佩尔之翼的「献祭」）：2026-11-26 赢的那一局，网络每次都要献祭，模组只会按第一个按钮（跳过），她一次也点不了
{
  const alt = (list, extra = {}) => ({ ...cardReward, reward: { ...cardReward.reward, alternatives: list }, ...extra });
  const old = alt([{ index: 0, label: '跳过' }, { index: 1, label: '献祭' }]);                                     // 原版模组：按钮不带 enabled
  const neu = alt([{ index: 0, label: '跳过', enabled: true }, { index: 1, label: '献祭', enabled: true }]);       // 打了本地补丁的模组
  check('选牌的别的按钮：原版模组点不了，不列出来', A.toState(old).card_reward.alts.length === 0 && !S.allowedActions(A.toState(old)).includes('card_reward_alt') && !!act({ action: 'card_reward_alt', index: 1 }, old).error);
  const sn = A.toState(neu);
  check('选牌的别的按钮：补丁模组列出「献祭」', sn.card_reward.alts.length === 1 && sn.card_reward.alts[0].label === '献祭' && sn.card_reward.alts[0].key === 'SACRIFICE' && S.allowedActions(sn).includes('card_reward_alt'));
  check('选牌的别的按钮：按第几个发给模组，跳过照旧', JSON.stringify(act({ action: 'card_reward_alt', index: 1 }, neu).list) === '[{"action":"skip_reward_cards","option_index":1}]' && JSON.stringify(act({ action: 'skip_card_reward' }, neu).list) === '[{"action":"skip_reward_cards"}]');
  const flip = alt([{ index: 0, label: '献祭', enabled: true }, { index: 1, label: '跳过', enabled: true }]);
  check('选牌的别的按钮：跳过不在第一个时带上编号', JSON.stringify(act({ action: 'skip_card_reward' }, flip).list) === '[{"action":"skip_reward_cards","option_index":1}]' && JSON.stringify(act({ action: 'card_reward_alt', index: 0 }, flip).list) === '[{"action":"skip_reward_cards","option_index":0}]');
  check('选牌的别的按钮：按不了的（灰的）不列', A.toState(alt([{ index: 0, label: '跳过', enabled: true }, { index: 1, label: '重掷', enabled: false }])).card_reward.alts.length === 0);
  const ch = C.build(sn);
  check('选牌的别的按钮：选择题里多一项', ch.options.length === 4 && ch.options[3].step.action === 'card_reward_alt' && ch.options[3].step.index === 1 && /献祭/.test(ch.options[3].label));
  const I = require('../plugins/games/spire/intuition');
  check('选牌的别的按钮：直觉那边是另一种走法，跳过还是跳过', JSON.stringify(I.wantOf(neu, { action: 'skip_reward_cards', option_index: 1 })) === '{"k":"card_alt","key":"SACRIFICE"}' && I.wantOf(neu, { action: 'skip_reward_cards' }).k === 'card_skip' && I.wantOf(old, { action: 'skip_reward_cards', option_index: 1 }).k === 'card_skip');
  const cs = I.candidates(neu).filter(b => b.action === 'skip_reward_cards');
  check('选牌的别的按钮：候选里有跳过和献祭，名字用画面上的', cs.length === 2 && cs[0].option_index === undefined && cs[1].option_index === 1 && I.candLabel(neu, cs[1]) === '按「献祭」' && I.candLabel(neu, cs[0]) === '不拿牌' && I.candidates(old).filter(b => b.action === 'skip_reward_cards').length === 1);
}
check('商店没开：先开再买', JSON.stringify(act({ action: 'shop_purchase', index: 0 }, shop).list) === '[{"action":"open_shop_inventory"},{"action":"buy_card","option_index":0}]');
check('商店：买不起的不买', !!act({ action: 'shop_purchase', index: 1 }, shop).error);
check('设进阶：连点几下', act({ action: 'set_ascension', ascension: 5 }, charSel).list.length === 2 && act({ action: 'set_ascension', ascension: 5 }, charSel).list[0].action === 'increase_ascension');
check('选角色', JSON.stringify(act({ action: 'menu_select', option: 'ironclad' }, charSel).list) === '[{"action":"select_character","option_index":0}]');
check('结算：回主菜单', act({ action: 'menu_select', option: 'main_menu' }, over).list[0].action === 'return_to_main_menu');
check('撤回结束回合：说不支持', !!act({ action: 'undo_end_turn' }, combat).error);

// ---- 直觉：真游戏动作 → 引擎里要找的那一步 ----
const W = makeIntuition.wantOf;
check('直觉：出牌的目标记成（ID, 第几只，含死了的）', JSON.stringify(W(combat, { action: 'play_card', card_index: 0, target_index: 1 })) === '{"k":"play","hand":0,"target":{"id":"LOUSE","nth":1}}');
check('直觉：地图记行列', JSON.stringify(W(map, { action: 'choose_map_node', option_index: 1 })) === '{"k":"map","row":3,"col":4}');
check('直觉：奖励记类型和同类里第几个', JSON.stringify(W(reward, { action: 'claim_reward', option_index: 2 })) === '{"k":"reward","type":"CARD","nth":0}');
check('直觉：选牌奖励记卡牌 ID 和升级', JSON.stringify(W(cardReward, { action: 'choose_reward_card', option_index: 0 })) === '{"k":"card_reward","id":"BASH","up":true}');
check('直觉：事件记 text_key', W(event, { action: 'choose_event_option', option_index: 1 }).text_key === 'NEOW.pages.INITIAL.options.B');
check('直觉：篝火、商店、删牌', W(rest, { action: 'choose_rest_option', option_index: 1 }).id === 'SMITH' && W(shop, { action: 'buy_relic', option_index: 0 }).id === 'VAJRA' && W(shop, { action: 'remove_card_at_shop' }).cat === 'REMOVAL');
check('直觉：开商店这类不影响引擎', W(shop, { action: 'open_shop_inventory' }).k === 'noop');
check('直觉：战斗简况只算活着的敌人，ID 去掉前缀', JSON.stringify(makeIntuition.realOf(combat).enemies) === '[{"id":"LOUSE","hp":8},{"id":"CULTIST","hp":48}]' && makeIntuition.realOf(combat).hand.join() === 'STRIKE_IRONCLAD,DEFEND_IRONCLAD');

// ---- Python 那边：match() 认得引擎的候选 ----
function py() { for (const p of ['python3', 'python']) { try { execFileSync(p, ['--version'], { stdio: 'ignore' }); return p; } catch {} } return null; }
const PY = py();
if (PY) {
  const code = `
import sys, json
sys.dont_write_bytecode = True
sys.path.insert(0, ${JSON.stringify(path.join(__dirname, '..', 'plugins', 'games', 'spire', 'intuition'))})
from alphadefect_bridge import match, _audit_summary
st = {"in_combat": True, "enemies": [{"id": "LOUSE", "alive": False}, {"id": "LOUSE", "alive": True}, {"id": "CULTIST", "alive": True}]}
ch = [["play", 0, 1], ["play", 0, 2], ["play", 1, None], ["end_turn"], ["potion", "FIRE_POTION", 2]]
out = [
  match({"k": "play", "hand": 0, "target": {"id": "MONSTER.CULTIST", "nth": 0}}, ch, st),
  match({"k": "play", "hand": 1, "target": None}, ch, st),
  match({"k": "end_turn"}, ch, st),
  match({"k": "potion", "slot": 0, "id": "FIRE_POTION", "target": {"id": "CULTIST", "nth": 0}}, ch, st),
  match({"k": "map", "row": 3, "col": 4}, [["map", 3, 2], ["map", 3, 4]], {}),
  match({"k": "reward", "type": "CARD", "nth": 0}, [["reward", "GOLD", 25], ["reward", "CARD", None], ["leave"]], {}),
  match({"k": "card_reward", "id": "BASH", "up": True}, [["card_reward", "ANGER", 0], ["card_reward", "CARD.BASH", 1], ["card_alt", "skip"]], {}),
  match({"k": "card_skip"}, [["card_reward", "ANGER", 0], ["card_alt", "skip"]], {}),
  match({"k": "buy", "cat": "RELIC", "id": "VAJRA"}, [["buy", "CARD", "ANGER", 50], ["buy", "RELIC", "VAJRA", 150], ["leave"]], {}),
  match({"k": "proceed"}, [["buy", "CARD", "ANGER", 50], ["leave"]], {}),
  match({"k": "event", "text_key": "B", "index": 1}, [["event", "A"], ["event", "B"]], {}),
  match({"k": "play", "hand": 5, "target": None}, ch, st),
]
R = lambda kind, her, top, p_her, p_top, loss=None, room="": {"kind": kind, "her": her, "top": top, "p_her": p_her, "p_top": p_top, "agree": her == top, "room": room, **({"loss": loss} if loss is not None else {})}
out.append(_audit_summary([
  R("COMBAT", "出 A", "出 A", 0.9, 0.9, room="Monster"),
  R("COMBAT", "出 A", "结束回合", 0.05, 0.8, 0.5, room="Elite"),
  R("COMBAT", "结束回合", "出 B", 0.3, 0.6, 0.05, room="Boss"),
  R("MAP", "→ (2,6) Unknown", "→ (3,6) Elite", 0.0, 1.0, 0.3),
  R("MAP", "→ (3,7) Elite", "→ (3,7) Elite", 0.7, 0.7),
  R("CARD_REWARD", "拿 X", "Skip", 0.01, 0.99, 0.2),
  R("REWARDS", "领 金币", "领 卡牌奖励", 0.2, 0.8, 0.0),
], 2))
out.append([match(w, [["card_reward", "ANGER", 0], ["card_alt", "ALT:SKIP"], ["card_alt", "ALT:SACRIFICE"]], {}) for w in ({"k": "card_skip"}, {"k": "card_alt", "key": "SACRIFICE"}, {"k": "card_alt", "key": ""}, {"k": "card_alt", "key": "REROLL"})] + [match({"k": "card_alt", "key": "SACRIFICE"}, [["card_alt", "ALT:SKIP"]], {})])
from alphadefect_bridge import Bridge
b = Bridge.__new__(Bridge); b.card_skips = 1; b.reopened = False; b._kind = lambda: "REWARDS"
ro = [b._reopen({"k": "reward", "type": "CARD", "nth": 0}), b._reopen({"k": "card_skip"}), b._reopen({"k": "card_skip"}), b._reopen({"k": "reward", "type": "CARD", "nth": 1}), b._reopen({"k": "reward", "type": "GOLD", "nth": 0})]
b.card_skips = 0; ro.append(b._reopen({"k": "reward", "type": "CARD", "nth": 0}))
b.card_skips = 1; b._reopen({"k": "reward", "type": "CARD", "nth": 0}); b._kind = lambda: "MAP"; ro.append(b._reopen({"k": "card_skip"}))
out.append(ro)
print(json.dumps(out))`;
  const out = JSON.parse(execFileSync(PY, ['-c', code], { encoding: 'utf8' }).trim());
  check('Python match()：出牌带目标（按含死了的敌人数）', out[0] === 1);
  check('Python match()：不要目标的牌、结束回合、药水', out[1] === 2 && out[2] === 3 && out[3] === 4);
  check('Python match()：地图、奖励、选牌（ID 前缀不一样也认）、不拿牌', out[4] === 1 && out[5] === 1 && out[6] === 1 && out[7] === 1);
  check('Python match()：商店、离开、事件', out[8] === 1 && out[9] === 1 && out[10] === 1);
  check('Python match()：找不到返回 None', out[11] === null);
  check('Python match()：选牌底下的按钮，跳过和献祭分得开，没有的返回 None', JSON.stringify(out[13]) === '[1,2,2,null,null]');
  check('Python 桥：跳过的选牌又点开、再跳过，这两步不用跟；别的照常', JSON.stringify(out[14]) === '[true,true,false,false,false,false,false]');
  const au = out[12];
  check('Python 复盘对照：领奖励的先后不算，一致和很有把握的各数对', au.decisions === 6 && au.agree === 2 && au.sure === 5 && au.sure_agree === 2 && au.overruled === 3 && au.loss === 1.05);
  check('Python 复盘对照：战斗分普通 / 精英 / Boss', au.by.combat_monster.n === 1 && au.by.combat_elite.loss === 0.5 && au.by.combat_boss.n === 1 && au.by.map.n === 2 && au.by.card_reward.n === 1 && !au.by.rewards);
  check('Python 复盘对照：常见的分歧（精英、收手、跳过）', au.habits.elite_wanted === 2 && au.habits.elite_taken === 1 && au.habits.kept_playing === 1 && au.habits.ended_early === 1 && au.habits.took_not_skip === 1 && au.habits.skipped_not_take === 0);
  check('Python 复盘对照：代价最大的排前面，太小的不列', au.worst.length === 2 && au.worst[0].loss === 0.5 && au.worst[1].loss === 0.3);
} else console.log('（没有 Python，跳过 match() 的测试）');

(async () => {
  // ---- 假 STS2-Agent 接口：动作做到一半（409 action_in_flight）要重试，做完调 onAct ----
  let state = { ...map }, posts = [], busyOnce = true;
  const srv = http.createServer((q, r) => {
    let body = ''; q.on('data', d => { body += d; }); q.on('end', () => {
      const send = (code, j) => { r.writeHead(code, { 'content-type': 'application/json' }); r.end(JSON.stringify(j)); };
      if (q.url === '/health') return send(200, { ok: true, data: { mod_version: '0.9.0', game_version: 'v0.113.1' } });
      if (q.url === '/state') return send(200, { ok: true, data: state });
      if (q.url === '/decision-snapshot') return send(200, { ok: true, data: { state: { screen: state.screen, note: 'compact' } } });
      if (q.url === '/action') {
        const b = JSON.parse(body); posts.push(b);
        if (busyOnce) { busyOnce = false; return send(409, { ok: false, error: { code: 'action_in_flight', message: 'busy' } }); }
        if (b.action === 'choose_map_node') { state = { ...combat }; return send(200, { ok: true, data: { status: 'completed', message: 'moved', state } }); }
        return send(200, { ok: false, error: { code: 'invalid_action', message: '现在不能这么做' } });
      }
      send(404, { ok: false, error: { code: 'not_found', message: 'no' } });
    });
  });
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  const c = A.makeClient(`http://127.0.0.1:${srv.address().port}`);
  const seen = [];
  c.onAct = (before, body) => seen.push([before.screen, body.action]);
  check('假接口：hello 说清楚模组和游戏版本', /STS2-Agent 0\.9\.0（游戏 v0\.113\.1）/.test(await c.hello()));
  check('假接口：读画面', (await c.state()).state_type === 'map');
  check('假接口：给模型看的是紧凑版', JSON.parse(await c.state({ markdown: true })).note === 'compact');
  const res = await c.act({ action: 'choose_map_node', index: 0 });
  check('假接口：409 等一下再试，做成了', res.ok && posts.length === 2);
  check('假接口：做成以后调 onAct（带做之前的画面）', JSON.stringify(seen) === '[["MAP","choose_map_node"]]');
  check('假接口：动作回来的新画面直接用上，进的是精英房', c.raw.screen === 'COMBAT' && (await c.state()).state_type === 'elite');
  const bad = await c.act({ action: 'end_turn' });
  check('假接口：做不成说清楚为什么', !bad.ok && bad.text === '现在不能这么做' && seen.length === 1);
  srv.close();

  // ---- 直觉进程：用一个假的（node 写的，照桥的协议回话）----
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'spire-gut-'));
  const adDir = path.join(tmp, 'ad'); fs.mkdirSync(path.join(adDir, 'weights', 'files_v6'), { recursive: true });
  fs.writeFileSync(path.join(adDir, 'weights', 'files_v6', 'ironclad_ema_v24782.pt'), 'x');
  const fakeBridge = path.join(tmp, 'fake-bridge.js');
  fs.writeFileSync(fakeBridge, `
const rl = require('readline').createInterface({ input: process.stdin });
let tape = [];
rl.on('line', l => {
  const q = JSON.parse(l); let r;
  if (q.op === 'start') { tape = q.replay || []; r = { ok: true, steps: tape.length, got: q }; require('fs').writeFileSync(process.env.GUT_LOG, JSON.stringify(q)); }
  else if (q.op === 'advise' && q.k === 4) { require('fs').writeFileSync(process.env.GUT_LOG + '.advise', JSON.stringify(q)); r = { ok: true, top: [{ index: 1, p: 0.82, label: '出 STRIKE_IRONCLAD → CULTIST', cand: q.cands.findIndex(w => w.k === 'play' && w.hand === 0 && w.target.id === 'CULTIST') }, { index: 3, p: 0.1, label: '结束回合', cand: q.cands.findIndex(w => w.k === 'end_turn') }, { index: 2, p: 0.03, label: '出 DEFEND_IRONCLAD' }],
    ...(q.line ? { line: [{ p: 0.82, label: '出 STRIKE_IRONCLAD → CULTIST', canon: ['play', 0, 2], hand: 0, target: { id: 'CULTIST', nth: 0 } }, { p: 0.64, label: '出 DEFEND_IRONCLAD', canon: ['play', 0, null], hand: 1 }, { p: 0.91, label: '结束回合', canon: ['end_turn'] }], line_more: 'draw' } : {}) }; }
  else if (q.op === 'advise') r = q.real.screen === 'MAP' ? { ok: false, off: '画面不一样' } : { ok: true, top: [{ index: 0, p: 0.62, label: 'Play Strike → Cultist' }, { index: 3, p: 0.2, label: 'End turn' }] };
  else if (q.op === 'step') { tape.push(tape.length); r = { ok: true, index: 0, tape }; }
  else if (q.op === 'resync') { require('fs').writeFileSync(process.env.GUT_LOG + '.resync', JSON.stringify(q)); r = q.save.includes('SEED123') ? { ok: true, floor: 7, steps: q.wants.length } : { ok: false, off: '对不上' }; }
  else if (q.op === 'hello') r = { ok: true, python: 'fake', engine_game_version: 'v0.113.1' };
  else if (q.op === 'audit') { process.stdout.write(JSON.stringify({ id: q.id, progress: { done: 1, of: 2, floor: 3, secs: 1 } }) + '\\n'); r = tape.length ? JSON.parse(process.env.GUT_AUDIT) : { ok: false, error: '这局没有记下步子' }; }
  else if (q.op === 'live_advise') {
    require('fs').writeFileSync(process.env.GUT_LOG + '.live', JSON.stringify(q));
    if (process.env.GUT_NO_LIVE === '1') r = { ok: false, error: '未知操作 live' };
    else if (q.snap.screen === 'COMBAT') r = { ok: true, kind: 'COMBAT', top: [{ index: 1, p: 0.78, label: '出 STRIKE_IRONCLAD → CULTIST', cand: q.cands.findIndex(w => w.k === 'play' && w.hand === 0 && w.target && w.target.id === 'CULTIST') }, { index: 2, p: 0.22, label: '结束回合', cand: q.cands.findIndex(w => w.k === 'end_turn') }], line: [{ p: 0.78, label: '出 STRIKE_IRONCLAD → CULTIST', canon: ['play', 0, 2], hand: 0, target: { id: 'CULTIST', nth: 0 } }, { p: 0.88, label: '结束回合', canon: ['end_turn'] }], line_more: '' };
    else r = { ok: true, kind: q.snap.screen, top: [{ index: 0, p: 0.65, label: 'option0', cand: 0 }], ...(q.snap.screen === 'CARD_REWARD' ? { skip: { p: 0.12 } } : {}) };
  }
  else r = { ok: true };
  process.stdout.write(JSON.stringify({ id: q.id, ...r }) + '\\n');
  if (q.op === 'close') process.exit(0);
});`);
  const logs = [], gutLog = path.join(tmp, 'start.json');
  const saveFile = path.join(tmp, 'current_run.save');
  const cfg = { on: true, adDir, gameDir: tmp, topK: 3, saveFile };
  // 复盘对照：桥回的摘要（和 alphadefect_bridge.py 的 audit 一个样子）
  const auditRes = { ok: true, decisions: 40, agree: 24, sure: 20, sure_agree: 14, overruled: 5, loss: 3.26, steps: 55, from_floor: 1, secs: 12,
    by: { combat_elite: { n: 10, agree: 4, sure: 5, sure_agree: 2, loss: 2.1 }, map: { n: 5, agree: 3, sure: 3, sure_agree: 2, loss: 0.9 }, combat_monster: { n: 25, agree: 17, sure: 12, sure_agree: 10, loss: 0.26 } },
    habits: { elite_wanted: 3, elite_taken: 1, kept_playing: 4, ended_early: 0, took_not_skip: 2, skipped_not_take: 0 },
    worst: [{ step: 30, kind: 'COMBAT', act: 0, floor: 7, hp: 31, max_hp: 80, room: 'Elite', enc: 'BYGONE_EFFIGY_ELITE', her: '出 STRIKE_IRONCLAD → BYGONE_EFFIGY', p_her: 0.04, top: '出 DEFEND_IRONCLAD', p_top: 0.83, agree: false, loss: 0.82, energy: 2, block: 0, hand: ['STRIKE_IRONCLAD', 'DEFEND_IRONCLAD+'], enemies: [{ id: 'BYGONE_EFFIGY', hp: 60, block: 5, intents: [['Attack', 12, 2]] }] },
      { step: 12, kind: 'MAP', act: 0, floor: 5, hp: 57, max_hp: 80, room: '', enc: '', her: '→ (2,6) Unknown', p_her: 0, top: '→ (3,6) Elite', p_top: 1, agree: false, loss: 0.34 }] };
  const spawnImpl = (cmd, args, o) => spawn(process.execPath, [fakeBridge], { ...o, env: { ...process.env, GUT_LOG: gutLog, GUT_AUDIT: JSON.stringify(auditRes) } });
  const gut = makeIntuition({ cfg: () => cfg, dataDir: tmp, log: t => logs.push(t), spawnImpl });
  check('直觉：检查准备好了没', (await gut.hello()).ok);
  // 中途接上的局：不给
  gut.sync({ ...combat, run_id: 'MIDRUN' });
  check('直觉：中途接上的局（没记下前面的步子），没有存档时先不给', (await gut.advise(combat, 'fp0')) === null && /中途/.test(gut.view().status));
  // 新的一局（涅奥事件，第 1 层）
  gut.sync(event);
  const g = await gut.advise(combat, 'fp1');
  check('直觉：开同一局（种子、角色、进阶、权重）', (() => { const q = JSON.parse(fs.readFileSync(gutLog, 'utf8')); return q.seed === 'SEED123' && q.character === 'IRONCLAD' && q.ascension === 10 && /ironclad_ema_v24782\.pt$/.test(q.weights); })());
  check('直觉：给前几个选项和概率', g && /1\. Play Strike → Cultist（62%）\n2\. End turn（20%）/.test(g.text));
  check('直觉：同一个画面不重复问', (await gut.advise(combat, 'fp1')) === g);
  gut.observe(combat, { action: 'play_card', card_index: 0, target_index: 2 });
  gut.observe(combat, { action: 'open_shop_inventory' });
  await sleep(300);
  const tape = JSON.parse(fs.readFileSync(path.join(tmp, 'intuition', 'SEED123.json'), 'utf8'));
  check('直觉：走过的步子存下来（开商店这类不算）', tape.tape.length === 1 && tape.character === 'IRONCLAD');
  // 默认信直觉（用户 2026-11-26）：战斗里给这一回合的整套打法，用画面上的名字写（引擎的标签是内部英文 ID）
  {
    const g4 = makeIntuition({ cfg: () => ({ ...cfg, topK: 4 }), dataDir: tmp, spawnImpl });
    g4.sync(event);
    const a = await g4.advise(combat, 'fpL');
    const q = JSON.parse(fs.readFileSync(gutLog + '.advise', 'utf8'));
    check('整回合直觉：把真游戏能点的动作带给桥，战斗里要整回合的打法', q.line === true && q.cands.some(w => w.k === 'end_turn') && q.cands.filter(w => w.k === 'play').length === 3);
    check('整回合直觉：一步步写出来，用画面上的名字和手牌编号', a && /这一回合它会这样打/.test(a.text) && /1\. 出 Strike（手牌 0） → Cultist（82%）\n2\. 出 Defend（手牌 1）（64%）\n3\. 结束回合（91%）/.test(a.text));
    check('整回合直觉：要抽牌就说到这儿为止；第一步的其他选项只列有点分量的', /再往后要抽牌/.test(a.text) && /第一步它还考虑过：结束回合（10%）$/.test(a.text));
    check('整回合直觉：这一步的选项也换成画面上的名字', a.top[0].label === '出 Strike → Cultist' && a.line.length === 3 && a.more === 'draw');
    check('直接照做：最看好的选项带着真游戏里要发的动作', a.top[0].body && a.top[0].body.action === 'play_card' && a.top[0].body.card_index === 0 && a.top[0].body.target_index === 2);
    const sure = await g4.advise(combat, 'fpSure', { lineBelow: 0.8 });
    check('直接照做：把握够了就不让桥推整回合', JSON.parse(fs.readFileSync(gutLog + '.advise', 'utf8')).line_below === 0.8 && sure.top[0].body.action === 'play_card');
    const a2 = await makeIntuition.hintText([{ label: 'A', p: 0.5 }, { label: 'B', p: 0.3 }]);
    check('整回合直觉：没有整回合打法（不在战斗里）照旧列前几个', a2 === '1. A（50%）\n2. B（30%）');
    const two = { combat: { hand: [{ index: 0, name: 'Strike' }], enemies: [{ index: 0, enemy_id: 'MONSTER.LOUSE', name: 'Louse', is_alive: true }, { index: 1, enemy_id: 'MONSTER.LOUSE', name: 'Louse', is_alive: true }] } };
    check('整回合直觉：同名敌人有几只时带上 entity_id', makeIntuition.lineLabel(two, { canon: ['play', 0, 1], hand: 0, target: { id: 'LOUSE', nth: 1 } }) === '出 Strike（手牌 0） → Louse（MONSTER.LOUSE_1）');
    check('整回合直觉：对不上名字就用引擎的标签', makeIntuition.lineLabel(two, { canon: ['play', 3, null], hand: null, label: '出 X' }) === '出 X');
    const noLine = makeIntuition({ cfg: () => ({ ...cfg, topK: 4, line: false }), dataDir: tmp, spawnImpl });
    noLine.sync(event);
    check('整回合直觉：设置里关了就只给这一步', (t => t && !/这一回合/.test(t.text) && /^1\. 出 Strike → Cultist（82%）/.test(t.text))(await noLine.advise(combat, 'fpM')));
    g4.close(); noLine.close();
  }
  // 不用想的步子（用户 2026-11-26）：金币、有空位时的药水直接领，选牌奖励先点开，遗物留给她想
  {
    const Q = require('../plugins/games/spire/quick');
    const rs = (items, player = {}) => ({ state_type: 'rewards', player: { potions: [{}], max_potion_slots: 3, relics: [{ name: '金刚杵', description: '每场战斗开始时获得 1 点力量。' }], ...player }, rewards: { items } });
    const all = [{ index: 0, type: 'gold', description: '25 金币' }, { index: 1, type: 'potion', description: '药水' }, { index: 2, type: 'relic', description: '遗物 A' }, { index: 3, type: 'card', description: '选牌' }];
    check('不用想：先领金币', Q.reward(rs(all)).why === 'gold' && Q.reward(rs(all)).step.index === 0);
    check('不用想：身上有拿不了金币的遗物，金币让她自己想', Q.reward(rs(all, { relics: [{ description: '你无法再获得金币。' }] })) === null && Q.reward(rs(all, { relics: [{ description: 'You can no longer gain Gold.' }] })) === null);
    check('不用想：药水栏有空位就领药水', Q.reward(rs(all.slice(1))).why === 'potion');
    check('不用想：药水栏满了不领，和遗物一起让她想（要不要扔一瓶换）', (r => r && r.think === 'potion(满):药水|relic:遗物 A')(Q.reward(rs(all.slice(1), { potions: [{}, {}, {}] }))));
    check('不用想：不知道药水栏几格就不替她领', (r => r && r.think)(Q.reward(rs(all.slice(1), { max_potion_slots: undefined }))));
    check('不用想：遗物想过一次还没拿，接着点开选牌', (r => r && r.why === 'card' && r.step.index === 3)(Q.reward(rs(all.slice(2)), { asked: 'relic:遗物 A' })));
    check('不用想：只剩选牌奖励就点开', Q.reward(rs(all.slice(3))).why === 'card');
    const two = [{ index: 0, type: 'card' }, { index: 1, type: 'card' }];
    check('不用想：跳过的选牌奖励还留在前面，点开下一个；都看过了就往前走', Q.reward(rs(two), { skips: 1 }).step.index === 1 && Q.reward(rs(two), { skips: 2 }).step.action === 'proceed');
    const m1 = {}; Q.reward(rs(two), m1); m1.alt = true;
    const m2b = {}; Q.reward(rs(two), m2b); m2b.alt = true;
    check('不用想：献祭以后那份选牌没了，接着点开剩下的；要是还在就当跳过', Q.reward(rs(two.slice(1)), m1).step.index === 1 && !m1.alt && !m1.skips && Q.reward(rs(two), m2b).step.index === 1 && m2b.skips === 1);
    check('不用想：想过不要的遗物不再问，往前走', Q.reward(rs(all.slice(2, 3)), { asked: 'relic:遗物 A' }).step.action === 'proceed');
    const firePot = { index: 0, type: 'potion', description: '火焰药水', claimable: false };
    const cardItem = { index: 1, type: 'card', description: '选牌' };
    check('不用想：STS2-Agent 满栏药水+选牌，先不思考直接点开选牌', (r => r && r.why === 'card' && r.step.index === 1)(Q.reward(rs([firePot, cardItem], { potions: [{}, {}, {}] }))));
    check('不用想：选牌看完了只剩 STS2-Agent 满栏药水，让她想要不要扔一瓶换；想过不再问直接继续', (r1 => r1 && r1.think === 'potion(满):火焰药水')(Q.reward(rs([firePot], { potions: [{}, {}, {}] }))) && Q.reward(rs([firePot], { potions: [{}, {}, {}] }), { asked: 'potion(满):火焰药水' }).step.action === 'proceed');
    const potRelic = [firePot, { index: 1, type: 'relic', description: '遗物 A' }];
    check('不用想：满栏药水+遗物都想过没动就继续；拿完遗物后还会单独再问一次满栏药水', Q.reward(rs(potRelic, { potions: [{}, {}, {}] }), { asked: 'potion(满):火焰药水|relic:遗物 A' }).step.action === 'proceed' && (r => r && r.think === 'potion(满):火焰药水')(Q.reward(rs([firePot], { potions: [{}, {}, {}] }), { asked: 'potion(满):火焰药水|relic:遗物 A' })));
    const fight = { state_type: 'monster' };
    check('不用想：战斗里只剩结束回合（没牌可出、没药可喝）就直接结束', Q.onlyEndTurn(fight, { available_actions: ['end_turn', 'discard_potion'] }) && !Q.onlyEndTurn(fight, { available_actions: ['end_turn', 'play_card'] }) && !Q.onlyEndTurn(fight, { available_actions: ['end_turn', 'use_potion'] }) && !Q.onlyEndTurn({ state_type: 'hand_select' }, { available_actions: ['end_turn'] }) && !Q.onlyEndTurn(fight, null));
    const mk = { skips: 0 }, k0 = Q.doneKey(rs(two), 'fpR', mk); mk.skips++;
    check('不用想：跳过选牌回来的奖励画面（画面一样）算新的一步；别的画面照画面算', k0 !== Q.doneKey(rs(two), 'fpR', mk) && Q.doneKey(fight, 'fpF', mk) === 'fpF' && Q.doneKey(rs(two), 'fpR', null) === 'fpR');
    check('不用想：领不了的、别的画面不管', Q.reward(rs([{ index: 0, type: 'gold', claimable: false }])) === null && Q.reward({ state_type: 'map' }) === null);
  }
  // 爬塔单独用一个连接和模型（用户 2026-11-27：换成反重力的 gemini neon），名字里的努力度按爬塔的努力度换
  {
    const E = require('../plugins/games/spire/game').effortUseOf;
    const { ModelHub } = require('../src/core/models');
    const st = { providers: [{ id: 'agy', name: '反重力', type: 'cli-agy', options: {} }, { id: 'claude', name: 'Claude', type: 'claude-api', options: {} }], models: { chat: { adapter: 'claude', model: 'opus' }, idle: { adapter: '', model: '' } } };
    const pm = { models: new ModelHub({ get: k => st[k] }, tmp) };
    const own = { play: { adapter: 'agy', model: 'gemini-4-neon-medium' }, effort: '', effortMonster: 'low' };
    check('爬塔单独的模型：选了就用它，努力度换进名字里（小怪战低档）', JSON.stringify(E(own, pm, 'elite')) === '{"use":{"adapter":"agy","model":"gemini-4-neon-medium"}}' && E(own, pm, 'monster').use.model === 'gemini-4-neon-low');
    check('爬塔单独的模型：没选就照旧用她的模型', JSON.stringify(E({ play: { adapter: '' }, effort: '' }, pm, 'elite')) === '{}' && JSON.stringify(E({ effort: 'high' }, pm, 'elite')) === '{"use":{"adapter":"claude","model":"opus","effort":"high"}}');
  }
  // 选牌：「不拿」的把握单独写出来；直觉的选项带着真游戏里要发的动作（九成以上把握时直接照做用）
  {
    const t = makeIntuition.hintText([{ label: '拿 A', p: 0.6 }, { label: '拿 B', p: 0.3 }], null, '', { p: 0.08 });
    check('选牌直觉：不拿排不进前几个也写出来', t === '1. 拿 A（60%）\n2. 拿 B（30%）\n不拿牌（跳过）：8%');
    check('选牌直觉：不拿已经在前几个里就不重复', makeIntuition.hintText([{ label: '不拿牌', p: 0.9, skip: true }, { label: '拿 B', p: 0.1 }], null, '', { p: 0.9 }) === '1. 不拿牌（90%）\n2. 拿 B（10%）');
  }
  // 复盘对照：一局打完照走过的步子重放，写成给她复盘看的一段，存一份
  {
    const seenPr = [];
    const au = await gut.audit(pr => seenPr.push(pr));
    check('复盘对照：桥的摘要拿回来，进度也传到', au && au.decisions === 40 && au.overruled === 5 && seenPr.length === 1 && seenPr[0].floor === 3);
    check('复盘对照：说清一致多少、很有把握却反着选几次', /一共 40 个，你和直觉一样的 24 个（60%）/.test(au.text) && /七成以上把握的 20 个里你照做了 14 个，其中 5 次/.test(au.text) && /累计丢了约 3\.3/.test(au.text));
    check('复盘对照：分类按丢得多少排，名字是中文', (t => t.indexOf('精英战') > 0 && t.indexOf('精英战') < t.indexOf('路线') && t.indexOf('路线') < t.indexOf('普通战斗'))(au.text));
    check('复盘对照：常见的分歧只写有的', /直觉首选走精英 3 次，你走了 1 次/.test(au.text) && /你还在出牌 4 次/.test(au.text) && /你拿了牌 2 次/.test(au.text) && !/你结束了回合/.test(au.text) && !/你跳过了/.test(au.text));
    check('复盘对照：代价最大的几步带当时的局面', /1\. 第 1 幕第 7 层 精英（BYGONE_EFFIGY_ELITE），HP 31\/80，能量 2，手牌 STRIKE_IRONCLAD、DEFEND_IRONCLAD\+；敌人 BYGONE_EFFIGY 60 血\+5 挡（打 12×2）。你：出 STRIKE_IRONCLAD → BYGONE_EFFIGY（直觉给 4%）；直觉：出 DEFEND_IRONCLAD（83%）；丢 0\.8/.test(au.text) && /2\. 第 1 幕第 5 层，HP 57\/80。你：→ \(2,6\) Unknown/.test(au.text));
    const saved = JSON.parse(fs.readFileSync(path.join(tmp, 'intuition', 'audit-SEED123.json'), 'utf8'));
    check('复盘对照：结果存一份（种子、角色、进阶）', saved.seed === 'SEED123' && saved.character === 'IRONCLAD' && saved.ascension === 10 && saved.worst.length === 2 && !('id' in saved));
    check('复盘对照：没东西可对照就是空', makeIntuition.auditText(null) === '' && makeIntuition.auditText({ decisions: 0 }) === '');
    check('复盘对照：中途接上的局说明只有后半段；超时说明没估到哪', /只有第 12 层以后的/.test(makeIntuition.auditText({ ...auditRes, from_floor: 12 })) && /第 30 层以后只对照了/.test(makeIntuition.auditText({ ...auditRes, loss_upto: 30 })));
    const off = makeIntuition({ cfg: () => ({ ...cfg, audit: false }), dataDir: tmp, spawnImpl });
    off.sync(event); await off.advise(combat, 'fpX');
    check('复盘对照：设置里关了就不做', (await off.audit()) === null);
    off.close();
  }
  // 桌宠重开：照着存下的步子重放
  const gut2 = makeIntuition({ cfg: () => cfg, dataDir: tmp, log: t => logs.push(t), spawnImpl });
  gut2.sync({ ...combat });
  await gut2.advise(combat, 'fpA');
  check('直觉：重开以后照存下的步子重放', JSON.parse(fs.readFileSync(gutLog, 'utf8')).replay.length === 1);
  // 引擎说对不上：这局余下不给
  check('直觉：对不上以后（还没有存档）先不给', (await gut2.advise(map, 'fpB')) === null && (await gut2.advise(combat, 'fpC')) === null && logs.some(t => /画面不一样/.test(t)) && /跟丢了/.test(gut2.view().status));
  // 用户 2026-11-26：直觉断了立刻按现在的状态接着判断：读游戏存档在引擎里重开，补上存档以后做过的动作
  fs.writeFileSync(saveFile, '{"seed":"SEED123"}');
  gut2.observe(combat, { action: 'play_card', card_index: 0, target_index: 2 });
  const back = await gut2.advise(combat, 'fpD');
  const rq = JSON.parse(fs.readFileSync(gutLog + '.resync', 'utf8'));
  check('直觉：跟丢以后按存档接上，接着给', back && /Play Strike/.test(back.text) && rq.wants.length === 1 && rq.wants[0].k === 'play' && /存档接上/.test(gut2.view().status));
  const tapeBefore = fs.readFileSync(path.join(tmp, 'intuition', 'SEED123.json'), 'utf8');
  gut2.observe(combat, { action: 'end_turn' }); await sleep(300);
  check('直觉：按存档接上以后不拿新步子覆盖开局重放的记录', fs.readFileSync(path.join(tmp, 'intuition', 'SEED123.json'), 'utf8') === tapeBefore);
  // 水晶球小游戏：引擎跟不了，但打完（游戏写了新存档）以后要按存档接上（2026-11-26 赢的那一局：进了水晶球以后 165 步没有直觉）
  try { fs.unlinkSync(gutLog + '.resync'); } catch {}
  gut2.observe(event, { action: 'crystal_clear_cell', x: 3, y: 3 });
  gut2.observe(event, { action: 'crystal_clear_cell', x: 2, y: 3 });
  check('直觉：水晶球里先不给，存档没更新也不去接', (await gut2.advise(combat, 'fpE')) === null && !fs.existsSync(gutLog + '.resync') && /等存档接上/.test(gut2.view().status));
  const later = new Date(Date.now() + 60000); fs.utimesSync(saveFile, later, later);
  const back2 = await gut2.advise(combat, 'fpF');
  check('直觉：水晶球打完、有了新存档就接上', back2 && /Play Strike/.test(back2.text) && fs.existsSync(gutLog + '.resync') && JSON.parse(fs.readFileSync(gutLog + '.resync', 'utf8')).wants.length === 0);
  // 没有网络的角色
  gut.sync({ ...event, run_id: 'REGENT1', run: { ...event.run, players: [{ character_id: 'CHARACTER.REGENT', is_local: true }] } });
  check('直觉：没有网络的角色说一声', /REGENT/.test(gut.view().status));
  // 游戏 v0.114.0：用仓库里 game-v0.114.0/ 的代码和引擎，权重还在顶层
  let seenArgs = null;
  const gut3 = makeIntuition({ cfg: () => ({ ...cfg, engine: 'v0.114.0' }), dataDir: tmp, spawnImpl: (cmd, args, o) => { seenArgs = args; return spawnImpl(cmd, args, o); } });
  await gut3.hello();
  check('直觉：v0.114.0 用 game-v0.114.0 的代码', seenArgs && seenArgs[seenArgs.indexOf('--ad') + 1] === path.join(adDir, 'game-v0.114.0'));
  // 作弊模式：真游戏能点的动作都列出来，翻成引擎写法后能对上
  const cands = makeIntuition.candidates;
  const cc = cands(combat), cm = cands(map), cr = cands(reward), ce = cands(event), cs = cands(shop);
  check('作弊：战斗里列出出牌、结束回合', cc.some(b => b.action === 'play_card') && cc.some(b => b.action === 'end_turn'));
  check('作弊：要目标的牌每个敌人一个', cc.filter(b => b.action === 'play_card' && b.target_index != null).every(b => (combat.combat.enemies || []).some(e => e.index === b.target_index)));
  check('作弊：地图、奖励、事件各自列出', cm.length === (map.map.available_nodes || []).length && cr.some(b => b.action === 'claim_reward') && cr.some(b => b.action === 'proceed') && ce.length === 2);
  check('作弊：商店没开时先列「打开货架」', cs.some(b => b.action === 'open_shop_inventory') && makeIntuition.wantOf(shop, { action: 'open_shop_inventory' }).k === 'noop');
  // 双人推演：选牌、商店画面才推演，选项里有「跳过 / 不买」
  const dOpt = makeIntuition.duoOptions;
  check('双人推演：选牌画面列出跳过和每张牌', dOpt(cardReward).length === 3 && dOpt(cardReward)[0].label === '跳过' && dOpt(cardReward)[1].add[0].id === 'BASH' && dOpt(cardReward)[1].add[0].up === 1);
  check('双人推演：商店只列买得起的', dOpt(shop).length === 2 && dOpt(shop)[1].add[0].id === 'ANGER');
  check('双人推演：地图画面不推演', dOpt(map).length === 0);
  check('双人推演：结果按胜率排', /^- 拿 B/m.test(makeIntuition.duoText([{ label: '拿 A', fights: 4, wins: 1, hp_lost: 9 }, { label: '拿 B', fights: 4, wins: 3, hp_lost: 9 }], 2).split('\n')[1]));
  const cl = makeIntuition.candLabel;
  check('作弊记录用中文：事件选项写标题', cl({ event: { options: [{ index: 0, title: '离开', text_key: 'X.LEAVE' }] } }, { action: 'choose_event_option', option_index: 0 }) === '选「离开」');
  check('作弊记录用中文：出牌带目标', cl({ combat: { hand: [{ index: 0, name: '痛击' }], enemies: [{ index: 0, name: '大颚虫' }] } }, { action: 'play_card', card_index: 0, target_index: 0 }) === '出 痛击 → 大颚虫');
  check('作弊记录用中文：地图', cl({ map: { available_nodes: [{ index: 0, node_type: 'Elite' }] } }, { action: 'choose_map_node', option_index: 0 }) === '走 精英');
  const fT = makeIntuition.fightText, fE = makeIntuition.fightEncounters;
  check('战前推演：精英先猜具体那场再退回本幕精英池', JSON.stringify(fE({ run: {}, combat: { enemies: [{ enemy_id: 'MONSTER.FOO' }, { enemy_id: 'FOO' }] } }, 'elite')) === JSON.stringify(['ENCOUNTER.FOO_ELITE', 'ENCOUNTER.FOO', 'elite']));
  check('战前推演：Boss 用 boss_id', fE({ run: { boss_id: 'ENCOUNTER.SOUL_FYSH_BOSS' }, combat: { enemies: [] } }, 'boss')[0] === 'ENCOUNTER.SOUL_FYSH_BOSS');
  check('战前推演：有药水才比带不带', makeIntuition.fightOptions(['FIRE_POTION']).length === 2 && makeIntuition.fightOptions([]).length === 1);
  const ft = fT([{ label: '用药水', fights: 5, wins: 5, hp_lost: 50 }, { label: '不用药水', fights: 5, wins: 2, hp_lost: 200 }], 5, 'elite', 60, true);
  check('战前推演：输多了说该喝药', /该喝/.test(ft) && /危险程度：比较稳/.test(ft));
  check('想一想（单人）：说明随机是新的、不提队友', (t => /^想一想/.test(t) && /不是这局的种子/.test(t) && !/队友/.test(t))(makeIntuition.duoText([{ label: '拿 A', fights: 4, wins: 1, hp_lost: 9 }], 2, true)) && (t => /^想一想/.test(t) && !/队友/.test(t))(fT([{ label: '用药水', fights: 4, wins: 4, hp_lost: 10 }, { label: '不用药水', fights: 4, wins: 1, hp_lost: 90 }], 4, 'elite', 60, true, true)));
  check('想一想：默认开、限时 60 秒', makeIntuition.DEFAULTS.think === true && makeIntuition.DEFAULTS.thinkSecs === 60);
  {
    const T = makeIntuition.thinkHere, shop = { screen: 'SHOP' }, rew = { screen: 'REWARD' };
    check('想一想在哪：默认四处都想', T({}, 'boss', {}) && T({}, 'elite', {}) && T({}, 'shop', shop) && T({}, 'card_reward', rew) && !T({}, 'monster', {}));
    const c = { thinkAt: ['shop', 'boss'] };
    check('想一想在哪：只勾商店和 Boss', T(c, 'boss', {}) && T(c, 'shop', shop) && !T(c, 'elite', {}) && !T(c, 'card_reward', rew));
  }
  check('战前推演：赢得少算很危险', /很危险/.test(fT([{ label: '这场', fights: 4, wins: 1, hp_lost: 100 }], 4, 'boss', 50, false)));
  // Jev 扩展情报：C.buildState 带入牌组、遗物说明、药水效果、Boss 距离、多步路线前瞻、队友投票/血量、致死标记
  {
    const rawRich = {
      ...map,
      run: {
        ...map.run,
        max_energy: 3, boss_id: 'ENCOUNTER.HEXAGHOST_BOSS',
        deck: [
          { card_id: 'STRIKE_IRONCLAD', name: '打击', card_type: 'Attack', energy_cost: 1, rarity: 'Basic', upgraded: false },
          { card_id: 'STRIKE_IRONCLAD', name: '打击', card_type: 'Attack', energy_cost: 1, rarity: 'Basic', upgraded: false },
          { card_id: 'BASH', name: '痛击', card_type: 'Attack', energy_cost: 2, rarity: 'Starter', upgraded: false, resolved_rules_text: '造成 8 点伤害，施加 2 层易伤。' },
          { card_id: 'INFLAME', name: '燃烧', card_type: 'Power', energy_cost: 1, rarity: 'Uncommon', upgraded: true, resolved_rules_text: '获得 3 点力量。' },
        ],
        relics: [{ relic_id: 'BURNING_BLOOD', name: '燃烧之血', description: '战斗结束时回复 6 点生命。', stack: 2 }],
        potions: [{ index: 0, occupied: true, potion_id: 'FIRE_POTION', name: '火焰药水', description: '造成 20 点伤害。' }],
        players: [
          { player_id: 'p1', is_local: true, character_name: '铁甲战士', current_hp: 65, max_hp: 80, gold: 120 },
          { player_id: 'p2', is_local: false, character_name: '静默猎手', current_hp: 48, max_hp: 70, gold: 90, deck: [{}, {}, {}], relics: [{ name: '蛇之戒指' }] },
        ],
      },
      map: {
        ...map.map,
        rows: 15, boss_node: { row: 15, col: 3 },
        nodes: [
          { row: 2, col: 3, node_type: 'Monster', visited: true, children: [{ row: 3, col: 2 }, { row: 3, col: 4 }] },
          { row: 3, col: 2, node_type: 'Elite', visited: false, children: [{ row: 4, col: 2 }] },
          { row: 3, col: 4, node_type: 'RestSite', visited: false, children: [{ row: 4, col: 2 }] },
          { row: 4, col: 2, node_type: 'Shop', visited: false, children: [{ row: 15, col: 3 }] },
          { row: 15, col: 3, node_type: 'Boss', visited: false, is_boss: true, children: [] },
        ],
        player_votes: [{ player_id: 'p2', is_local: false, coord: { row: 3, col: 2 } }],
      },
    };
    const stMap = C.buildState(A.toState(rawRich), rawRich, { mp: true });
    check('Jev 情报：牌组、遗物说明、药水、Boss与距离、多步路线前瞻、队友投票与状态', /本幕 Boss：HEXAGHOST_BOSS/.test(stMap) && /距 Boss 约 13 层/.test(stMap) && /燃烧之血×2（战斗结束时回复 6 点生命。）/.test(stMap) && /火焰药水：造成 20 点伤害/.test(stMap) && /牌组（共 4 张：攻击 3 \/ 技能 0 \/ 能力 1，已升级 1 张）/.test(stMap) && /路线前瞻：/.test(stMap) && /静默猎手 投了 \[0\] Elite/.test(stMap) && /队友 静默猎手：HP 48\/70/.test(stMap) || (console.log(stMap), false));
    const stRest = C.buildState(A.toState(rest), rawRich, {});
    check('Jev 情报：篝火列出可升级的未升级牌', /可升级的未升级牌：.*痛击/.test(stRest) && !/可升级的未升级牌：[^\n]*燃烧/.test(stRest));
    const killEv = C.build(A.toState({ ...event, event: { ...event.event, options: [{ index: 0, title: '献祭', description: '丢 99 血', will_kill_player: true }, { index: 1, title: '离开', description: '走人' }] } }));
    check('Jev 情报：事件致死选项标出【会致死！】', /【会致死！】/.test(killEv.options[0].label) && !/【会致死！】/.test(killEv.options[1].label));
  }
  // 联机单人直觉快照与 adviseLive
  {
    const ls = makeIntuition.liveSnap;
    const combatSnap = ls({ ...combat, run: { ...combat.run, boss_id: 'ENCOUNTER.SLIME_BOSS_BOSS', max_energy: 3, relics: [{ relic_id: 'BURNING_BLOOD' }], deck: [{ card_id: 'STRIKE_IRONCLAD' }] } }, { room: 'elite', piles: { draw: [{ id: 'CARD.BASH', up: 0 }], discard: [], exhaust: [] } });
    const waitSnap = ls({ ...combat, combat: { ...combat.combat, action_readiness: { can_use_combat_actions: false } } });
    const cardSnap = ls(cardReward), mapSnap = ls(map), shopSnap = ls({ ...shop, shop: { ...shop.shop, is_open: true } }), restSnap = ls(rest), evSnap = ls(event);
    const selSnap = ls({ screen: 'CARD_SELECTION', available_actions: ['select_deck_card', 'confirm_selection'], run: combat.run, selection: { kind: 'upgrade_card', min_select: 1, max_select: 1, cards: [{ card_id: 'BASH', upgraded: false }] } });
    const chestSnap = ls({ screen: 'CHEST', run: combat.run, chest: { is_opened: true, has_relic_been_claimed: false, relic_options: [{ relic_id: 'VAJRA' }] } });
    check('联机直觉快照：覆盖战斗/选牌/地图/商店/篝火/删升/宝箱，敌人回合和事件跳过', combatSnap && combatSnap.combat.draw.length === 1 && combatSnap.room === 'elite' && waitSnap === null && cardSnap.card_options.length === 2 && mapSnap.map.available_nodes.length === 2 && shopSnap.shop.cards.length === 1 && restSnap.rest_options.length === 2 && selSnap.selection.kind === 'upgrade_card' && chestSnap.relic_options[0] === 'VAJRA' && evSnap === null);
    const gl = makeIntuition({ cfg: () => ({ ...cfg, topK: 3 }), dataDir: tmp, spawnImpl });
    const lRes = await gl.adviseLive(combat, 'mpFp1', { room: 'monster' });
    const lSame = await gl.adviseLive(combat, 'mpFp1', { room: 'monster' });
    check('联机直觉：战斗拿整回合与名字映射、同画面缓存命中', lRes && lRes.mpLive === true && lSame === lRes && /这一回合它会这样打/.test(lRes.text) && lRes.top[0].label === '出 Strike → Cultist' && /联机单人直觉/.test(gl.view().status || ''));
    const cRes = await gl.adviseLive(cardReward, 'mpFpCard');
    check('联机直觉：选牌带跳过概率', cRes && /不拿牌（跳过）：12%/.test(cRes.text));
    const gNoLive = makeIntuition({ cfg: () => cfg, dataDir: tmp, spawnImpl: (cmd, args, o) => spawn(process.execPath, [fakeBridge], { ...o, env: { ...process.env, GUT_LOG: gutLog, GUT_NO_LIVE: '1' } }) });
    check('联机直觉：旧引擎不支持 op live 时安静回退 null', (await gNoLive.adviseLive(combat, 'mpFp2')) === null && (await gNoLive.adviseLive(combat, 'mpFp3')) === null);
    gl.close(); gNoLive.close();
  }
  gut.close(); gut2.close(); gut3.close();
  fs.rmSync(tmp, { recursive: true, force: true });

  console.log(failed ? `\n${failed} 项失败` : '\n全部通过');
  process.exit(failed ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
