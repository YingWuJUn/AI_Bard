// 爬塔插件的回归测试：接口小工具（sts2.js）+ 用假游戏（fake-sts2.js）和假模型（fake-llm.js）跑完一整局：单人她来玩、多人联机当队友、你玩她看。
// node scripts/test-spire.js
const fs = require('fs'), os = require('os'), path = require('path');
const { execFileSync } = require('child_process');
const S = require('../plugins/spire/sts2');
const fake = require('./fake-sts2');
let failed = 0; const check = (name, ok) => { console.log((ok ? '通过 ' : '失败 ') + name); if (!ok) failed++; };
const sleep = ms => new Promise(r => setTimeout(r, ms));

// ---- 小工具 ----
const menu = { state_type: 'menu', menu_screen: 'main', options: ['continue', 'singleplayer', 'quit', 'settings', { name: 'timeline', enabled: true }, { name: 'multiplayer', enabled: false }] };
check('菜单：退出 / 设置 / 时间线 / 灰掉的不让点', JSON.stringify(S.menuOptions(menu)) === '["continue","singleplayer"]');
check('菜单：点不了 quit', !!S.toRequest({ action: 'menu_select', option: 'quit' }, menu).error);
check('菜单：大小写不敏感', S.toRequest({ action: 'menu_select', option: 'SinglePlayer' }, menu).body.option === 'singleplayer');
const fight = { state_type: 'monster', battle: { turn: 'player', is_play_phase: true, enemies: [] }, player: { hand: [] } };
check('战斗里不能 choose_map_node', !!S.toRequest({ action: 'choose_map_node', index: 0 }, fight).error);
check('出牌：编号放进 card_index，带目标', JSON.stringify(S.toRequest({ action: 'play_card', index: 2, target: 'JAW_WORM_0', option: '' }, fight).body) === '{"action":"play_card","card_index":2,"target":"JAW_WORM_0"}');
check('药水：编号放进 slot', S.toRequest({ action: 'use_potion', index: 1, target: '' }, fight).body.slot === 1);
check('出牌没写编号不行', !!S.toRequest({ action: 'play_card', index: -1 }, fight).error);
check('单人局不能撤回结束回合，多人局可以', !!S.toRequest({ action: 'undo_end_turn' }, fight, false).error && !S.toRequest({ action: 'undo_end_turn' }, fight, true).error);
check('结算画面只能回主菜单', S.toRequest({ action: 'menu_select', option: 'main_menu' }, { state_type: 'game_over' }).body.option === 'main_menu' && !!S.toRequest({ action: 'menu_select', option: 'continue' }, { state_type: 'game_over' }).error);
check('水晶球格子', JSON.stringify(S.toRequest({ action: 'crystal_sphere_click_cell', option: '2,3' }, { state_type: 'crystal_sphere' }).body) === '{"action":"crystal_sphere_click_cell","x":2,"y":3}');
const H = names => names.map((n, i) => ({ index: i, id: n, name: n, is_upgraded: false }));
check('出了一张牌后按牌名找回编号', S.reindexCard(H(['Strike', 'Bash', 'Defend']), H(['Strike', 'Defend']), 2) === 1);
check('同名牌：编号还在就用原来的', S.reindexCard(H(['Strike', 'Strike', 'Defend']), H(['Strike', 'Defend']), 1) === 0);
check('牌没了返回 -1', S.reindexCard(H(['Strike', 'Bash']), H(['Strike']), 1) === -1);
check('敌人回合等着', S.waiting({ state_type: 'boss', battle: { turn: 'enemy' } }) === '敌人回合');
check('多人局自己结束回合了等队友', S.waiting({ state_type: 'monster', battle: { turn: 'player' }, players: [{ is_local: true, is_ready_to_end_turn: true }] }) === '等队友结束回合');
check('地图投过票了等队友', S.waiting({ state_type: 'map', map: { votes: [{ is_local: true, voted: true }] } }) === '等队友投票');
check('地址：补 http、只留到端口', S.normalize('127.0.0.1:15526/api') === 'http://127.0.0.1:15526');
let threw = false; try { S.normalize('file:///etc/passwd'); } catch { threw = true; } check('地址：不是 http 不行', threw);

// ---- 用假游戏 + 假模型跑一局 ----
function fakeApi(tmp, said, notes) {
  const handlers = {};
  const pet = {
    id: 'main', name: '早苗', isMain: true, alive: true, avatar: () => null,
    say: t => said.push(t), noteRoom: e => notes.push(e),
    actAs: async ({ task, content, schema }) => {
      const out = execFileSync(process.execPath, [path.join(__dirname, 'fake-llm.js')], { input: `${task}\n\n${content}\n\nJSON Schema：${JSON.stringify(schema)}` }).toString();
      return { mood: '开心', ...JSON.parse(out) };
    },
  };
  return {
    dataDir: path.join(tmp, 'data'), syncDir: n => path.join(tmp, 'mem', '_' + n), window: () => null, openWindow: () => null,
    pets: { list: () => [pet] }, on: (e, f) => { handlers[e] = f; }, log: () => {}, costOf: () => 0, quiet: () => false,
  };
}
async function runUntil(game, ok, ms = 30000) { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (ok(game.view())) return true; await sleep(100); } return false; }

(async () => {
  {
    const srv = await fake.start();
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'spire-')), said = [], notes = [];
    const game = require('../plugins/spire/game')(fakeApi(tmp, said, notes));
    game.setCfg({ url: srv.url, delay: 0, perMinute: 60 });
    const t = await game.test();
    check('测试连接：说清楚连上了、在哪个画面', t.ok && /单人/.test(t.text) && /menu/.test(t.text));
    game.start();
    const ok = await runUntil(game, v => v.history.length === 1 && !v.running);
    const v = game.view(), acts = srv.actions.map(a => a.action + (a.option ? ':' + a.option : '') + (a.card_index != null ? ':' + a.card_index : ''));
    check('她来玩：从主菜单开局一直打到结算，然后停下', ok || (console.log(acts, v.log.map(e => e.text)), false));
    check('开局：单人 → 标准 → 选铁甲 → 出发', acts.slice(0, 4).join() === 'menu_select:singleplayer,menu_select:standard,menu_select:IRONCLAD,menu_select:embark');
    check('出牌：一回合三张都出了，编号按出完后的手牌重新找', acts.slice(5, 9).join() === 'play_card:0,play_card:1,play_card:0,end_turn' || (console.log(acts), false));
    check('打 Strike 带了目标', srv.actions.filter(a => a.action === 'play_card').every(a => a.target === 'JAW_WORM_0' || a.card_index != null));
    check('打赢了领奖励、拿牌、继续走', ['claim_reward', 'select_card_reward', 'proceed', 'choose_event_option'].every(x => acts.some(a => a.startsWith(x))));
    check('没做成的（没有奖励可领）换个做法再试', v.log.some(e => e.kind === 'err') && acts.includes('proceed'));
    check('结算后回主菜单', acts.at(-1) === 'menu_select:main_menu');
    check('她说的话冒了气泡、结局记进日记', said.includes('看我的！') && notes.length === 1 && /倒下了/.test(notes[0].content));
    check('往期存在同步文件夹', JSON.parse(fs.readFileSync(path.join(tmp, 'mem', '_spire', 'history.json'), 'utf8'))[0].character === 'The Ironclad');
    check('不碰存档槽接口', !srv.actions.some(a => /profile/i.test(JSON.stringify(a))));
    srv.close();
  }
  {
    const srv = await fake.start({ mp: true });
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'spire-')), said = [], notes = [];
    const game = require('../plugins/spire/game')(fakeApi(tmp, said, notes));
    game.setCfg({ url: srv.url, delay: 0, perMinute: 60 });
    game.start();
    const ok = await runUntil(game, v => v.history.length === 1 && !v.running);
    const ends = srv.actions.filter(a => a.action === 'end_turn').length, rounds = srv.game.raw.round;
    check('双排：进联机局后自动换到多人接口、打完一局', ok && game.view().history[0].mp === true);
    check('双排：结束回合是投票，等队友时不重复投', ends >= 1 && !srv.actions.some((a, i) => a.action === 'end_turn' && srv.actions[i + 1] && srv.actions[i + 1].action === 'end_turn') || (console.log(srv.actions.map(a => a.action)), false));
    check('双排：日记写的是和用户双排', /双排/.test(notes[0] && notes[0].content) && rounds >= 1);
    srv.close();
  }
  {
    const srv = await fake.start();
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'spire-')), said = [], notes = [];
    const game = require('../plugins/spire/game')(fakeApi(tmp, said, notes));
    game.setCfg({ url: srv.url, delay: 0, perMinute: 60, mode: 'advise' });
    // 用户自己点到第一场战斗前
    for (const b of [{ action: 'menu_select', option: 'singleplayer' }, { action: 'menu_select', option: 'standard' }, { action: 'menu_select', option: 'SILENT' }, { action: 'menu_select', option: 'embark' }]) srv.game.act(b);
    game.start();
    const ok = await runUntil(game, v => !!v.proposal, 15000);
    check('你玩她看：到地图这种关键时候出主意', ok && game.view().proposal.actions[0].action === 'choose_map_node');
    check('你玩她看：她自己不动手', srv.actions.length === 0);
    const r = await game.follow();
    check('点「照做」才替你走', r && r.ok !== false && srv.actions.length === 1 && srv.game.raw.type === 'monster');
    await sleep(1500);
    check('普通战斗不主动打扰（关键时候才说）', !game.view().proposal);
    const a = await game.askNow();
    check('点「问她」随时出主意（出牌顺序）', a && a.proposal && a.proposal.actions.some(x => x.action === 'play_card') && srv.actions.length === 1);
    srv.game.act({ action: 'end_turn' });
    const f = await game.follow();
    check('画面变了，过时的主意不照做', f && f.ok === false && /过时/.test(f.text));
    game.stop(); srv.close();
  }
  console.log(failed ? `\n${failed} 项失败` : '\n全部通过');
  process.exit(failed ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
