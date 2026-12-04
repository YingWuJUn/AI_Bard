// 和《杀戮尖塔2》的 STS2MCP 模组说话（https://github.com/Gennadiyev/STS2MCP ，MIT）。
// 模组在游戏里开了一个本机 HTTP 接口（默认 http://127.0.0.1:15526）：GET 读画面，POST 做动作。
// 单人局用 /api/v1/singleplayer，多人联机局用 /api/v1/multiplayer（用错了回 409），这里自动切。
// 只用到读画面和做游戏里的动作；存档槽（/api/v1/profiles）的切换、删除一概不碰。

const DEFAULT_URL = 'http://127.0.0.1:15526';

// 每个画面能做的动作（来自模组文档 docs/raw-simplified.md）
const COMBAT = ['play_card', 'use_potion', 'discard_potion', 'end_turn'];
const BY_STATE = {
  menu: ['menu_select'],
  monster: COMBAT, elite: COMBAT, boss: COMBAT,
  hand_select: ['combat_select_card', 'combat_confirm_selection'],
  rewards: ['claim_reward', 'proceed', 'discard_potion'],
  card_reward: ['select_card_reward', 'skip_card_reward', 'card_reward_alt'],
  map: ['choose_map_node', 'use_potion', 'discard_potion'],
  event: ['choose_event_option', 'advance_dialogue', 'use_potion'],
  rest_site: ['choose_rest_option', 'proceed', 'use_potion'],
  shop: ['shop_purchase', 'proceed', 'discard_potion'],
  fake_merchant: ['shop_purchase', 'proceed'],
  treasure: ['claim_treasure_relic', 'proceed'],
  card_select: ['select_card', 'confirm_selection', 'cancel_selection'],
  bundle_select: ['select_bundle', 'confirm_bundle_selection', 'cancel_bundle_selection'],
  relic_select: ['select_relic', 'skip_relic_selection'],
  crystal_sphere: ['crystal_sphere_set_tool', 'crystal_sphere_click_cell', 'crystal_sphere_proceed'],
  game_over: ['menu_select'],
};
// 编号放在哪个参数里
const INDEX_PARAM = {
  play_card: 'card_index', combat_select_card: 'card_index', select_card_reward: 'card_index',
  use_potion: 'slot', discard_potion: 'slot',
  claim_reward: 'index', choose_map_node: 'index', choose_event_option: 'index', choose_rest_option: 'index', shop_purchase: 'index',
  claim_treasure_relic: 'index', select_card: 'index', select_bundle: 'index', select_relic: 'index', card_reward_alt: 'index',
};
const TARGETED = new Set(['play_card', 'use_potion']);
// 菜单里她不能点的：退出游戏、放弃存档、设置、图鉴、时间线、换存档槽
const MENU_BLOCK = /^(quit|abandon|settings|compendium|timeline|delete)$|profile/i;

const COMBAT_TYPES = new Set(['monster', 'elite', 'boss']);
const isCombat = s => !!s && COMBAT_TYPES.has(s.state_type);
const optName = o => (o && typeof o === 'object' ? o.name : o);
const optEnabled = o => !(o && typeof o === 'object' && o.enabled === false);

// 这个画面上能做的动作；多人联机时多一个「撤回结束回合」
function allowedActions(state, mp) {
  let list = BY_STATE[state && state.state_type] || [];
  // 选牌画面上「跳过」以外的按钮（佩尔之翼的献祭、重掷）：有才列出来
  if (state && state.state_type === 'card_reward' && !((state.card_reward || {}).alts || []).length) list = list.filter(a => a !== 'card_reward_alt');
  // 奖励领完了 / 宝箱拿过了：只剩「继续」（真游戏 2026-11-14：拿完牌回到奖励画面 items 是空的；宝箱拿完没有 relics 字段）
  if (state && state.state_type === 'rewards' && !((state.rewards || {}).items || []).filter(it => !unclaimable(state, it)).length) list = list.filter(a => a !== 'claim_reward');
  if (state && state.state_type === 'treasure' && !((state.treasure || {}).relics || []).length) list = list.filter(a => a !== 'claim_treasure_relic');
  return mp && isCombat(state) ? [...list, 'undo_end_turn'] : list.slice();
}
// 药水满了（真游戏 2026-11-14：药水栏满时领药水奖励，模组回 ok 但什么都没变）
const potionsFull = s => { const p = (s && s.player) || {}; return Array.isArray(p.potions) && p.max_potion_slots > 0 && p.potions.length >= p.max_potion_slots; };
// 这个奖励现在领不了（药水满了的药水）
const unclaimable = (s, it) => !!it && it.type === 'potion' && potionsFull(s);
// 菜单上能点的（去掉不让点的、灰掉的）
function menuOptions(state) {
  const blocked = new Set((state.blocked_options || []).map(b => String(optName(b) || (b && b.option) || '').toLowerCase()));
  return (state.options || []).filter(optEnabled).map(optName).filter(n => n && !MENU_BLOCK.test(n) && !blocked.has(String(n).toLowerCase()));
}

// 模型回的一步（{ action, index, target, option }）→ 发给模组的 JSON；不合法时返回 { error }
function toRequest(step, state, mp) {
  const action = String(step && step.action || '').trim();
  if (!allowedActions(state, mp).includes(action)) return { error: `现在不能 ${action || '（空）'}` };
  const body = { action };
  const idx = Number.isInteger(step.index) ? step.index : Number.parseInt(step.index, 10);
  if (INDEX_PARAM[action]) {
    if (!(idx >= 0)) return { error: `${action} 要写编号` };
    body[INDEX_PARAM[action]] = idx;
  }
  if (action === 'claim_reward') { const it = ((state.rewards || {}).items || []).find(x => x.index === idx); if (unclaimable(state, it)) return { error: `药水栏满了，领不了 ${it.description || '药水'}（要的话先喝掉或扔掉一瓶）` }; }
  if (TARGETED.has(action) && step.target) body.target = String(step.target);
  // 要选目标的牌 / 药水没写目标、或者写了不存在的敌人：默认打第一个还活着的敌人（真游戏 2026-11-14：模型常漏写 target，模组直接报错）
  if ((action === 'play_card' || action === 'use_potion') && isCombat(state)) {
    const pl = state.player || {};
    const it = action === 'play_card' ? (pl.hand || []).find(c => c.index === idx) : (pl.potions || []).find(p => p.slot === idx);
    const enemies = ((state.battle || {}).enemies || []).filter(e => e && e.entity_id && !(e.hp <= 0));
    // 默认打血最少的那只（集中火力；真游戏里几只同名敌人时平均分伤害谁也打不死）
    if (it && /Enemy/.test(String(it.target_type || '')) && !/All/i.test(String(it.target_type)) && !enemies.some(e => e.entity_id === body.target) && enemies.length) body.target = enemies.slice().sort((a, b) => (a.hp + (a.block || 0)) - (b.hp + (b.block || 0)))[0].entity_id;
  }
  if (action === 'menu_select') {
    const want = String(step.option || '').trim();
    const opts = state.state_type === 'game_over' ? ['main_menu'] : menuOptions(state);
    const hit = opts.find(o => o.toLowerCase() === want.toLowerCase());
    if (!hit) return { error: `菜单里没有能点的「${want}」` };
    body.option = hit;
  }
  if (action === 'crystal_sphere_set_tool') body.tool = /small/i.test(step.option) ? 'small' : 'big';
  if (action === 'crystal_sphere_click_cell') {
    const m = String(step.option || '').match(/(\d+)\D+(\d+)/);
    if (!m) return { error: '水晶球要写格子，比如 "2,3"' };
    body.x = Number(m[1]); body.y = Number(m[2]);
  }
  return { body };
}

// 出一张牌后手牌编号会变：记住这张牌是什么，下次按名字在新手牌里找回编号
const cardKey = c => c ? `${c.id || c.name}|${c.is_upgraded ? 1 : 0}` : '';
function reindexCard(oldHand, newHand, idx) {
  const c = (oldHand || []).find(x => x.index === idx) || (oldHand || [])[idx];
  if (!c) return idx;
  const k = cardKey(c), hits = (newHand || []).filter(x => cardKey(x) === k);
  if (!hits.length) return -1;
  const hit = hits.find(x => x.index === idx) || hits[0];
  return Number.isInteger(hit.index) ? hit.index : newHand.indexOf(hit);
}

// 给模型看的补充：手牌编号、敌人 id、药水、菜单选项（模组的 Markdown 已经很全，这里把要填的编号写清楚）
function brief(state, mp) {
  if (!state) return '';
  const p = state.player || {}, out = [];
  if (state.run) out.push(`第 ${state.run.act} 幕 · 第 ${state.run.floor} 层${state.run.ascension ? ` · 进阶 ${state.run.ascension}` : ''}`);
  if (p.character) out.push(`${p.character} HP ${p.hp}/${p.max_hp} 金币 ${p.gold}${p.block ? ` 格挡 ${p.block}` : ''}${p.energy != null ? ` 能量 ${p.energy}/${p.max_energy}` : ''}`);
  if (isCombat(state) && Array.isArray(p.hand)) {
    out.push('手牌（编号 名字 费用）：' + p.hand.map(c => `[${c.index}] ${c.name}${c.is_upgraded ? '+' : ''} ${c.cost}费${c.can_play === false ? '（现在出不了）' : ''}${/Enemy/.test(c.target_type || '') && c.target_type !== 'AllEnemies' ? '（要选目标）' : ''}`).join('，'));
    const en = ((state.battle || {}).enemies || []).map(e => `${e.entity_id} ${e.name} HP${e.hp}/${e.max_hp}${e.block ? ` 格挡${e.block}` : ''} 意图：${(e.intents || []).map(i => `${i.type}${i.label ? ' ' + i.label : ''}`).join('、') || '？'}`);
    if (en.length) out.push('敌人（target 写 entity_id）：' + en.join('；'));
  }
  if (state.state_type === 'rewards' && state.rewards) out.push('奖励（index）：' + ((state.rewards.items || []).map(it => `[${it.index}] ${it.description || it.type}${unclaimable(state, it) ? '（药水栏满了，领不了）' : ''}`).join('，') || '领完了，proceed 继续'));
  if (Array.isArray(p.potions) && p.potions.length) out.push('药水（slot）：' + p.potions.map(x => `[${x.slot}] ${x.name}`).join('，') + (potionsFull(state) ? '（药水栏满了，新的药水领不了）' : ''));
  if (state.state_type === 'menu') out.push(`菜单（${state.menu_screen || 'main'}）能点：${menuOptions(state).join('、') || '（没有）'}`);
  if (mp && Array.isArray(state.players)) out.push('队伍：' + state.players.map(x => `${x.character}${x.is_local ? '（你）' : ''} HP${x.hp}/${x.max_hp}${x.is_alive === false ? ' 倒下了' : ''}${x.is_ready_to_end_turn ? ' 已结束回合' : ''}`).join('；'));
  return out.join('\n');
}

// 等别人的时候不用问模型：敌人回合、多人局里自己已经结束回合 / 投过票
function waiting(state) {
  if (!state) return '没连上';
  if (state.state_type === 'unknown') return '画面认不出来，等一下';
  if (state.state_type === 'overlay') return '有个弹窗要你手动点掉';
  if (isCombat(state)) {
    // 战斗刚开始 / 刚结束时模组会给一个没有 battle 的过渡画面（"Combat ended. Waiting for rewards..."）
    if (!state.battle) return '战斗画面还没准备好';
    const b = state.battle || {};
    if (b.turn && b.turn !== 'player') return '敌人回合';
    if (b.is_play_phase === false) return '等出牌阶段';
    const me = (state.players || []).find(x => x.is_local);
    if (me && me.is_ready_to_end_turn) return '等队友结束回合';
  }
  const votes = (state.map && state.map.votes) || (state.event && state.event.votes) || (state.treasure && state.treasure.bids);
  const mine = Array.isArray(votes) && votes.find(v => v.is_local);
  if (mine && mine.voted) return '等队友投票';
  return '';
}

// 画面的「指纹」：一样就说明没变化，不用再问
const fingerprint = s => { try { return JSON.stringify(s); } catch { return String(Math.random()); } };

function makeClient(base = DEFAULT_URL, { timeout = 8000 } = {}) {
  let url = normalize(base);
  let mp = null;   // null：还不知道；true / false：上次用的是哪个
  async function req(method, path, body) {
    const r = await fetch(url + path, { method, headers: body ? { 'content-type': 'application/json' } : undefined, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(timeout) });
    const text = await r.text();
    let json = null; try { json = JSON.parse(text); } catch {}
    return { status: r.status, json, text };
  }
  const ep = m => (m ? '/api/v1/multiplayer' : '/api/v1/singleplayer');
  return {
    get url() { return url; }, set url(v) { url = normalize(v); mp = null; },
    get mp() { return !!mp; },
    async hello() { const r = await req('GET', '/'); if (r.status !== 200) throw new Error(`HTTP ${r.status}`); return (r.json && r.json.message) || r.text.slice(0, 80); },
    // 读画面：JSON（程序用）+ Markdown（给模型看）
    async state({ markdown = false } = {}) {
      for (const m of mp == null ? [false, true] : [mp, !mp]) {
        const r = await req('GET', ep(m) + (markdown ? '?format=markdown' : ''));
        if (r.status === 409) continue;
        if (r.status !== 200) throw new Error((r.json && r.json.error) || `HTTP ${r.status}`);
        mp = m;
        return markdown ? r.text : r.json;
      }
      throw new Error('单人、多人接口都说不对（游戏在切换中？）');
    },
    async act(body) {
      let r = await req('POST', ep(mp), body);
      if (r.status === 409) { mp = !mp; r = await req('POST', ep(mp), body); }
      const j = r.json || {};
      if (r.status !== 200 || j.status === 'error') return { ok: false, text: j.error || j.message || `HTTP ${r.status}` };
      return { ok: true, text: j.message || 'ok' };
    },
  };
}
function normalize(u) {
  let s = String(u || '').trim() || DEFAULT_URL;
  if (/^[a-z][\w+.-]*:\/\//i.test(s) && !/^https?:\/\//i.test(s)) throw new Error('只支持 http 地址');
  if (!/^https?:\/\//i.test(s)) s = 'http://' + s;
  const x = new URL(s);
  if (!/^https?:$/.test(x.protocol)) throw new Error('只支持 http 地址');
  return x.origin;
}

module.exports = { potionsFull, unclaimable, DEFAULT_URL, BY_STATE, INDEX_PARAM, allowedActions, menuOptions, toRequest, reindexCard, brief, waiting, fingerprint, isCombat, makeClient, normalize };
