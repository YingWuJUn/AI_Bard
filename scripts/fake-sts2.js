// 测试用的假《杀戮尖塔2》：模仿 STS2MCP 模组的本机接口（GET / POST /api/v1/singleplayer|multiplayer）。
// 一局很短：主菜单 → 单人 → 选角色 → 出发 → 地图 → 小怪战斗 → 战利品 → 选牌 → 地图 → 事件 → 倒下（结算）。
// require('./fake-sts2').start({ mp }) → { port, url, actions, state(), close() }；也可以直接 node scripts/fake-sts2.js [端口] 跑起来手动看。
const http = require('http');

function makeGame({ mp = false, overTwice = false } = {}) {   // overTwice：结算画面第一次点回主菜单只翻过结算动画（像 STS2-Agent 先要 continue），画面不变
  let g = { screen: 'main', type: 'menu', picked: null, floor: 0, hp: 80, gold: 99, round: 0, hand: [], enemy: null, rewards: [], energy: 3, deck: ['Strike', 'Strike', 'Strike', 'Defend', 'Defend'], ended: false, mateReady: false };
  const card = (name, i) => ({ index: i, id: name.toUpperCase() + '_R', name, type: name === 'Strike' ? 'Attack' : 'Skill', cost: '1', description: name === 'Strike' ? 'Deal 6 damage.' : 'Gain 5 Block.', target_type: name === 'Strike' ? 'AnyEnemy' : 'Self', can_play: g.energy >= 1, is_upgraded: false, keywords: [] });
  const reindex = () => { g.hand = g.hand.map((c, i) => card(c.name, i)); };
  const player = () => {
    const p = { character: 'The Ironclad', hp: g.hp, max_hp: 80, block: g.block || 0, gold: g.gold, status: [], relics: [{ id: 'BURNING_BLOOD', name: 'Burning Blood', description: 'At the end of combat, heal 6 HP.', counter: null, keywords: [] }], potions: [], max_potion_slots: 3 };
    if (g.type === 'monster') Object.assign(p, { energy: g.energy, max_energy: 3, hand: g.hand, draw_pile_count: 5, discard_pile_count: 0, exhaust_pile_count: 0 });
    return p;
  };
  function state() {
    if (g.type === 'menu') {
      const opts = { main: ['continue', 'singleplayer', 'multiplayer', 'compendium', 'timeline', 'settings', 'quit'], singleplayer: ['standard', 'daily', 'custom', 'back'] }[g.screen]
        || [{ name: 'IRONCLAD', enabled: true }, { name: 'SILENT', enabled: true }, { name: 'embark', enabled: !!g.picked }, { name: 'back', enabled: true }];
      return { state_type: 'menu', menu_screen: g.screen === 'chars' ? 'character_select' : g.screen, message: '', options: opts, ...(g.screen === 'chars' ? { ascension: g.asc || 0, max_ascension: 10 } : {}) };
    }
    const base = { state_type: g.type, run: { act: 1, floor: g.floor, ascension: g.asc || 0 }, player: player() };
    if (mp) Object.assign(base, { game_mode: 'multiplayer', net_type: 'SteamMultiplayer', player_count: 2, local_player_slot: 0, players: [{ character: 'The Ironclad', hp: g.hp, max_hp: 80, gold: g.gold, is_alive: true, is_local: true, is_ready_to_end_turn: g.voted || false }, { character: 'The Silent', hp: 66, max_hp: 70, gold: 80, is_alive: true, is_local: false, is_ready_to_end_turn: g.mateReady }] });
    if (g.type === 'map') base.map = { current_position: { col: 3, row: g.floor, type: 'Monster' }, next_options: g.floor === 0 ? [{ index: 0, col: 3, row: 1, type: 'Monster', leads_to: [] }] : [{ index: 0, col: 3, row: 2, type: 'Event', leads_to: [] }, { index: 1, col: 4, row: 2, type: 'Elite', leads_to: [] }], boss: { col: 3, row: 15, id: 'ENCOUNTER.VANTOM_BOSS', name: 'Vantom' } };
    if (g.type === 'monster') base.battle = { round: g.round, turn: 'player', is_play_phase: true, enemies: g.enemy ? [{ entity_id: 'JAW_WORM_0', combat_id: 1, name: 'Jaw Worm', hp: g.enemy.hp, max_hp: 20, block: 0, status: [], intents: [{ type: 'Attack', label: '5', title: 'Attack', description: 'Deals 5 damage.' }] }] : [] };
    if (g.type === 'rewards') base.rewards = { items: g.rewards.map((r, i) => ({ index: i, ...r })), can_proceed: true };
    if (g.type === 'card_reward') base.card_reward = { cards: ['Uppercut', 'Bash Plus', 'Shrug It Off'].map((n, i) => ({ index: i, id: n.toUpperCase(), name: n, type: 'Attack', cost: '2', description: '…', rarity: 'Uncommon', is_upgraded: false, keywords: [] })), can_skip: true };
    if (g.type === 'event') base.event = { event_id: 'CURSED_TOME', event_name: 'Cursed Tome', is_ancient: false, in_dialogue: false, body: 'A dusty tome whispers to you.', options: [{ index: 0, title: 'Read', description: 'Lose 99 HP.', is_locked: false }, { index: 1, title: 'Leave', description: 'Nothing happens.', is_locked: false }] };
    if (g.type === 'game_over') base.game_over = { message: 'Run ended.', options: ['main_menu'] };
    return base;
  }
  function md() {
    const s = state();
    return `# ${s.state_type}${s.menu_screen ? ' / ' + s.menu_screen : ''}\n` + (s.run ? `Act ${s.run.act} Floor ${s.run.floor}\n` : '') + (s.player ? `HP ${s.player.hp}/80 Gold ${s.player.gold}\n` : '') +
      (s.event ? `Event: ${s.event.event_name}\n${s.event.body}\n${s.event.options.map(o => `[${o.index}] ${o.title}: ${o.description}`).join('\n')}\n` : '') +
      (s.card_reward ? s.card_reward.cards.map(c => `[${c.index}] ${c.name}`).join('\n') : '');
  }
  const ok = message => ({ status: 'ok', message });
  const bad = error => ({ status: 'error', error });
  function startCombat() { g.type = 'monster'; g.floor++; g.round = 1; g.energy = 3; g.enemy = { hp: 20 }; g.hand = g.deck.map(card); }
  function act(b) {
    const a = b.action;
    if (g.type === 'menu') {
      // 小克自己编译的模组加的动作（2026-11-14）：选角色画面设进阶
      if (a === 'set_ascension' && g.screen === 'chars') { g.asc = Math.max(0, Math.min(10, Number(b.ascension) || 0)); return ok('Ascension ' + g.asc); }
      if (a !== 'menu_select') return bad('Only menu_select in menu');
      const o = String(b.option || '').toLowerCase();
      if (g.screen === 'main' && o === 'singleplayer') { g.screen = 'singleplayer'; return ok('Opened singleplayer'); }
      if (g.screen === 'singleplayer' && o === 'standard') { g.screen = 'chars'; return ok('Character select'); }
      if (g.screen === 'chars' && (o === 'ironclad' || o === 'silent')) { g.picked = o; return ok('Picked ' + o); }
      // 真游戏点「出发」后要过一会儿才离开选角色画面（2026-11-14 实测），这里也慢 1.5 秒
      if (g.screen === 'chars' && o === 'embark' && g.picked) { if (!g.embarking) { g.embarking = true; setTimeout(() => { g.embarking = false; g.type = 'map'; g.floor = 0; }, 1500); } return ok('Embarked'); }
      return bad(`Option '${b.option}' not available`);
    }
    if (g.type === 'map' && a === 'choose_map_node') {
      if (g.floor === 0) { startCombat(); return ok('Entering combat'); }
      g.floor++; g.type = b.index === 1 ? 'game_over' : 'event'; if (g.type === 'game_over') g.hp = 0; return ok('Travel');
    }
    if (g.type === 'monster') {
      if (mp && g.voted) return bad('Already voted to end turn');
      if (a === 'play_card') {
        const c = g.hand.find(x => x.index === b.card_index); if (!c) return bad('No card at index ' + b.card_index);
        if (g.energy < 1) return bad('Not enough energy');
        if (c.target_type === 'AnyEnemy' && b.target !== 'JAW_WORM_0') return bad("Card requires a target. Provide 'target' with an entity_id.");
        g.energy--; g.hand = g.hand.filter(x => x !== c); reindex();
        if (c.name === 'Strike') g.enemy.hp -= 6; else g.block = (g.block || 0) + 5;
        if (g.enemy.hp <= 0) { g.type = 'rewards'; g.block = 0; g.rewards = [{ type: 'gold', description: 'Obtain 25 gold.', gold_amount: 25 }, { type: 'card', description: 'Add a card to your deck.' }]; }
        return ok(`Playing '${c.name}'`);
      }
      if (a === 'end_turn') {
        const enemyTurn = () => { g.hp -= Math.max(0, 5 - (g.block || 0)); g.block = 0; g.round++; g.energy = 3; g.hand = g.deck.map(card); g.voted = false; g.mateReady = false; };
        if (mp) { g.voted = true; setTimeout(() => { g.mateReady = true; setTimeout(enemyTurn, 300); }, 600); return ok('Voted to end turn'); }
        enemyTurn(); return ok('Turn ended');
      }
      if (a === 'undo_end_turn') return bad('Not voted');
      return bad(`Action '${a}' not valid in combat`);
    }
    if (g.type === 'rewards') {
      if (a === 'claim_reward') { const r = g.rewards[b.index]; if (!r) return bad('No reward'); g.rewards.splice(b.index, 1); if (r.type === 'gold') { g.gold += 25; return ok('Gold'); } g.type = 'card_reward'; return ok('Card reward'); }
      if (a === 'proceed') { g.type = 'map'; return ok('Proceed'); }
    }
    if (g.type === 'card_reward' && (a === 'select_card_reward' || a === 'skip_card_reward')) { g.type = 'rewards'; return ok('Picked'); }
    if (g.type === 'event' && a === 'choose_event_option') { g.type = 'game_over'; g.hp = 0; return ok('Chosen'); }
    if (g.type === 'game_over' && a === 'menu_select' && b.option === 'main_menu' && overTwice && !g.overSeen) { g.overSeen = true; return ok('Summary shown'); }
    if (g.type === 'game_over' && a === 'menu_select' && b.option === 'main_menu') { g = { ...g, overSeen: false, type: 'menu', screen: 'main', picked: null, hp: 80, floor: 0 }; return ok('Main menu'); }
    return bad(`Action '${a}' not valid in ${g.type}`);
  }
  return { state, md, act, get raw() { return g; } };
}

function start({ mp = false, overTwice = false, port = 0 } = {}) {
  const game = makeGame({ mp, overTwice });
  const actions = [];
  const srv = http.createServer((q, res) => {
    const send = (code, obj, type = 'application/json') => { res.writeHead(code, { 'content-type': type + '; charset=utf-8' }); res.end(typeof obj === 'string' ? obj : JSON.stringify(obj)); };
    const u = new URL(q.url, 'http://x');
    if (u.pathname === '/') return send(200, { message: 'Hello from STS2 MCP v0.3.4 (fake)', status: 'ok' });
    const m = u.pathname.match(/^\/api\/v1\/(singleplayer|multiplayer)$/);
    if (!m) return send(404, { error: 'Not found' });
    const inRun = game.raw.type !== 'menu';
    if (inRun && (m[1] === 'multiplayer') !== mp) return send(409, { error: mp ? 'Multiplayer run is active. Use /api/v1/multiplayer instead.' : 'Not in a multiplayer run. Use /api/v1/singleplayer instead.' });
    if (!inRun && m[1] === 'multiplayer') return send(409, { error: 'Not in a multiplayer run. Use /api/v1/singleplayer instead.' });
    if (q.method === 'GET') return u.searchParams.get('format') === 'markdown' ? send(200, game.md(), 'text/markdown') : send(200, game.state());
    let body = ''; q.on('data', d => (body += d)); q.on('end', () => {
      let b = {}; try { b = JSON.parse(body); } catch { return send(400, { status: 'error', error: 'Bad JSON' }); }
      actions.push(b);
      const r = game.act(b); send(r.status === 'ok' ? 200 : 400, r);
    });
  });
  return new Promise(r => srv.listen(port, '127.0.0.1', () => r({ port: srv.address().port, url: `http://127.0.0.1:${srv.address().port}`, actions, game, close: () => srv.close() })));
}

module.exports = { start, makeGame };
if (require.main === module) start({ port: Number(process.argv[2]) || 15526, mp: process.argv.includes('--mp') }).then(s => console.log('假游戏在', s.url));
