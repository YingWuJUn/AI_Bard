// 爬塔插件的回归测试：接口小工具（sts2.js）+ 用假游戏（fake-sts2.js）和假模型（fake-llm.js）跑完一整局：单人她来玩、多人联机当队友（「你玩她看」2026-11-25 按用户要求删了）。
// node scripts/test-spire.js
const fs = require('fs'), os = require('os'), path = require('path');
const { execFileSync } = require('child_process');
const S = require('../plugins/games/spire/sts2');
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
function fakeApi(tmp, said, notes, { judge, prompts, search } = {}) {
  const handlers = {};
  const pet = {
    models: { isSet: r => r === 'judge' && !!judge, judge: async (state, q) => { if (judge === 'broken') throw new Error('401'); judge.calls.push({ state, q }); const o = q.pick.options, best = o.find(x => !/^跳过/.test(x)) || o[0]; return { pick: Object.fromEntries(o.map(x => [x, x === best ? 0.7 : 0.3 / Math.max(1, o.length - 1)])) }; } },
    id: 'main', name: '早苗', isMain: true, alive: true, avatar: () => null,
    say: t => said.push(t), noteRoom: e => notes.push(e), activity: a => { (pet.acts = pet.acts || []).push(a); },
    actAs: async ({ task, content, schema, history }) => {
      if (prompts) prompts.push(content);
      (pet.histories = pet.histories || []).push({ n: (history || []).length, floor: (content.match(/第 \d+ 幕 · 第 (\d+) 层/) || [])[1] || '' });
      const out = execFileSync(process.execPath, [path.join(__dirname, 'fake-llm.js')], { input: `${task}\n\n${content}\n\nJSON Schema：${JSON.stringify(schema)}` }).toString();
      return { mood: '开心', ...JSON.parse(out) };
    },
  };
  if (search) Object.assign(pet.models, {
    searchConnections: () => [{ id: 'g1', name: 'Gemini', type: 'gemini-api', models: ['gemini-4-argon'] }, ...(search.claudeCode ? [{ id: 'cc', name: 'Claude Code', type: 'cli-claude', models: ['sonnet'] }] : [])],
    llm: async (role, o) => {
      search.calls.push(o);
      if (o.webSearch) {
        search.started.push(search.actions());
        await sleep(search.delay || 0);
        o.onSources([{ url: 'https://sts2.example/guide', title: 'STS2 攻略' }], 2);
        search.ended.push(search.actions());
        return { answer: '第一幕先补伤害。', tips: ['第一幕优先拿高伤害攻击牌'] };
      }
      const had = ((o.messages[0].content.match(/现在的心得：\n((?:- .+\n?)*)/) || [])[1] || '').split('\n').map(x => x.replace(/^- /, '').trim()).filter(Boolean);
      const tips = ((o.messages[0].content.match(/新查到的[^\n]*\n((?:- .+\n?)*)/) || [])[1] || '').split('\n').map(x => x.replace(/^- /, '').trim()).filter(Boolean);
      await sleep(300);
      return { lessons: [...had, ...tips], changes: '加了一条选牌的' };
    },
  });
  return {
    dataDir: path.join(tmp, 'data'), syncDir: n => path.join(tmp, 'mem', '_' + n), window: () => null, openWindow: () => null,
    pets: { list: () => [pet] }, on: (e, f) => { handlers[e] = f; }, _fire: (e, d) => handlers[e] && handlers[e](d), log: () => {}, costOf: () => 0, quiet: () => false,
  };
}
async function runUntil(game, ok, ms = 30000) { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (ok(game.view())) return true; await sleep(100); } return false; }

(async () => {
  {
    // 开局设进阶（新编译的模组加了 set_ascension）
    const srv = await fake.start();
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'spire-')), game = require('../plugins/games/spire/game')(fakeApi(tmp, [], []));
    game.setCfg({ backend: 'sts2mcp', url: srv.url, delay: 0, perMinute: 60, ascension: 7 }); game.start();
    const ok = await runUntil(game, v => v.game && v.game.ascension === 7, 15000);
    game.stop();
    check('开局设进阶：在选角色画面设成 7，开出来的局是进阶 7', ok && srv.actions.filter(a => a.action === 'set_ascension').length === 1 && game.view().log.some(e => /进阶设成 7/.test(e.text)) || (console.log(srv.actions.slice(0, 8)), false));
    check('进阶：不填就不改', game.setCfg({ ascension: '' }).cfg.ascension === '' && game.setCfg({ ascension: '25' }).cfg.ascension === 20);
    srv.close();
  }
  {
    // 全屏玩游戏时自动进的免打扰不挡她爬塔，你自己按的免打扰才挡
    const srv = await fake.start();
    for (const why of ['fullscreen', 'manual']) {
      const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'spire-')), fa = fakeApi(tmp, [], []);
      let shown = 0; fa.quiet = () => true; fa.quietWhy = () => why; Object.assign(fa.pets.list()[0], { visible: false, show: () => { shown++; } });
      const game = require('../plugins/games/spire/game')(fa);
      game.setCfg({ backend: 'sts2mcp', url: srv.url, delay: 0, perMinute: 60 }); game.start();
      const moved = await runUntil(game, v => v.log.some(e => e.kind === 'act'), 4000);
      game.stop();
      if (why === 'fullscreen') check('全屏自动免打扰：照样爬塔，还把她叫出来站在游戏上面', moved && shown > 0);
      else check('你按的免打扰：停着不动', !moved);
    }
    srv.close();
  }
  {
    // 直播时她还有话没说完也照常出手，不等（用户 2026-11-27）
    const srv = await fake.start();
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'spire-')), fa = fakeApi(tmp, [], []);
    const game = require('../plugins/games/spire/game')(fa);
    fa._fire('live:backlog', { n: 2, pet: 'main' });
    game.setCfg({ backend: 'sts2mcp', url: srv.url, delay: 0, perMinute: 60 }); game.start();
    const ok = await runUntil(game, v => v.log.some(e => e.kind === 'act'), 12000);
    check('直播时还有话没说完也照常出手', ok || (console.log(game.view().status, game.view().log.slice(-5).map(e => e.kind + ':' + e.text)), false));
    game.stop(); srv.close();
  }
  {
    const srv = await fake.start();
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'spire-')), said = [], notes = [], prompts = [];
    const game = require('../plugins/games/spire/game')(fakeApi(tmp, said, notes, { prompts }));
    game.setCfg({ backend: 'sts2mcp', url: srv.url, delay: 0, perMinute: 60 });
    const t = await game.test();
    check('测试连接：说清楚连上了、在哪个画面', t.ok && /单人/.test(t.text) && /menu/.test(t.text));
    game.start();
    const ok = await runUntil(game, v => v.history.length === 1 && !v.running);
    const v = game.view(), acts = srv.actions.map(a => a.action + (a.option ? ':' + a.option : '') + (a.card_index != null ? ':' + a.card_index : ''));
    check('她来玩：从主菜单开局一直打到结算，然后停下', ok || (console.log(acts, v.log.map(e => e.text)), false));
    check('开局：单人 → 标准 → 选铁甲 → 出发', acts.slice(0, 4).join() === 'menu_select:singleplayer,menu_select:standard,menu_select:IRONCLAD,menu_select:embark');
    check('点了出发、游戏还没切画面时不照着旧画面再选一次角色', acts[4] && !acts[4].startsWith('menu_select') || (console.log(acts.slice(0, 8)), false));
    check('出牌：一回合三张都出了，编号按出完后的手牌重新找', acts.slice(5, 9).join() === 'play_card:0,play_card:1,play_card:0,end_turn' || (console.log(acts), false));
    check('打 Strike 带了目标', srv.actions.filter(a => a.action === 'play_card').every(a => a.target === 'JAW_WORM_0' || a.card_index != null));
    check('打赢了领奖励、拿牌、继续走', ['claim_reward', 'select_card_reward', 'proceed', 'choose_event_option'].every(x => acts.some(a => a.startsWith(x))));
    check('奖励领完了直接继续，不再对着空画面领', !v.log.some(e => e.kind === 'err' && /No reward/.test(e.text)) && acts.includes('proceed'));
    // 用户 2026-11-26：捡金币不用思考；选牌先点开再想；选牌时一定要考虑不拿
    check('奖励画面不问模型：金币直接领、选牌奖励直接点开', acts.filter(a => a === 'claim_reward').length >= 2 && !prompts.some(c => /游戏画面：\n# rewards/.test(c)) || (console.log(prompts.filter(c => /# rewards/.test(c)).map(c => c.slice(0, 200))), false));
    check('选牌画面才想，提示里提醒「不拿」是正式选项', prompts.some(c => /游戏画面：\n# card_reward/.test(c) && /「不拿牌（跳过）」是正式的选项/.test(c)));
    check('结算后回主菜单', acts.at(-1) === 'menu_select:main_menu');
    check('她说的话冒了气泡、结局记进日记', said.includes('看我的！') && notes.length === 1 && /倒下了/.test(notes[0].content));
    check('往期存在同步文件夹', JSON.parse(fs.readFileSync(path.join(tmp, 'mem', '_spire', 'history.json'), 'utf8'))[0].character === 'The Ironclad');
    check('不碰存档槽接口', !srv.actions.some(a => /profile/i.test(JSON.stringify(a))));
    srv.close();
  }
  {
    // 模型出错一次（2026-11-27 真局：反重力报了一次错，她在同一个画面干等了 24 分钟）：过 10 秒在同一个画面再问
    const srv = await fake.start();
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'spire-')), fa = fakeApi(tmp, [], []), pet = fa.pets.list()[0], real = pet.actAs;
    let calls = 0, sawWait = false; pet.actAs = async o => { if (++calls === 1) throw new Error('failed to start conversation'); return real(o); };
    const game = require('../plugins/games/spire/game')(fa);
    game.setCfg({ backend: 'sts2mcp', url: srv.url, delay: 0, perMinute: 60 }); game.start();
    const ok = await runUntil(game, v => { if (/秒后再问一次/.test(v.status || '')) sawWait = true; return v.history.length === 1 && !v.running; }, 60000);
    game.stop();
    check('模型出错一次：等一下在同一个画面再问，接着打完这局', ok && calls > 1 && sawWait || (console.log({ ok, calls, sawWait, status: game.view().status }), false));
    srv.close();
  }
  {
    // 连着打：结算画面点一次回主菜单没走（STS2-Agent 先要翻过结算动画，画面指纹不变），不交给模型，自己再点，接着开下一局
    const srv = await fake.start({ overTwice: true });
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'spire-')), prompts = [], game = require('../plugins/games/spire/game')(fakeApi(tmp, [], [], { prompts }));
    game.setCfg({ backend: 'sts2mcp', url: srv.url, delay: 0, perMinute: 60, keepGoing: true }); game.start();
    const ok = await runUntil(game, v => v.history.length >= 2, 120000);
    game.stop();
    const mains = srv.actions.filter(a => a.action === 'menu_select' && a.option === 'main_menu').length;
    check('连着打：结算画面回主菜单自己点到成，不问模型，接着开下一局', ok && mains >= 2 && !prompts.some(c => /游戏画面：\n# game_over/.test(c)) || (console.log({ ok, mains, n: game.view().history.length }), false));
    srv.close();
  }
  {
    const srv = await fake.start({ mp: true });
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'spire-')), said = [], notes = [], prompts = [];
    const game = require('../plugins/games/spire/game')(fakeApi(tmp, said, notes, { prompts }));
    game.setCfg({ backend: 'sts2mcp', url: srv.url, delay: 0, perMinute: 60 });
    game.start();
    const ok = await runUntil(game, v => v.history.length === 1 && !v.running);
    const ends = srv.actions.filter(a => a.action === 'end_turn').length, rounds = srv.game.raw.round;
    check('双排：进联机局后自动换到多人接口、打完一局', ok && game.view().history[0].mp === true);
    check('双排：结束回合是投票，等队友时不重复投', ends >= 1 && !srv.actions.some((a, i) => a.action === 'end_turn' && srv.actions[i + 1] && srv.actions[i + 1].action === 'end_turn') || (console.log(srv.actions.map(a => a.action)), false));
    check('双排：奖励画面不问模型（金币直接领、选牌直接点开）', !prompts.some(c => /游戏画面：\n# rewards/.test(c)));
    check('双排：日记写的是和用户双排', /双排/.test(notes[0] && notes[0].content) && rounds >= 1);
    srv.close();
  }
  {
    // 选择题交给判断模型 + 打完复盘改心得、调说明
    const srv = await fake.start();
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'spire-')), said = [], notes = [], judge = { calls: [] }, prompts = [];
    const fa = fakeApi(tmp, said, notes, { judge, prompts }), game = require('../plugins/games/spire/game')(fa);
    game.setCfg({ backend: 'sts2mcp', url: srv.url, delay: 0, perMinute: 60, jev: true, learn: true });
    game.start();
    let ok = await runUntil(game, v => v.history.length === 1 && !v.running);
    const v = game.view(), types = judge.calls.map(c => c.q.pick.instructions.slice(0, 12));
    check('判断模型：地图、选牌、事件都交给它', ok && judge.calls.length >= 3 && v.log.filter(e => e.kind === 'jev').length === judge.calls.length || (console.log(judge.calls.length, v.log.map(e => e.kind + ' ' + e.text)), false));
    check('判断模型的选项带编号和说明，选牌有「跳过」', judge.calls.some(c => c.q.pick.options.some(o => /^\[0\] Uppercut/.test(o)) && c.q.pick.options.includes('跳过，不拿牌')));
    check('判断模型收到更多情报：遗物说明、Boss、事件正文', judge.calls.some(c => /At the end of combat, heal 6 HP/.test(c.state) && /本幕 Boss：Vantom/.test(c.state)) && judge.calls.some(c => /事件：Cursed Tome/.test(c.state) && /A dusty tome whispers to you/.test(c.state)));
    check('判断模型选了就照做（选牌拿了第一张）', srv.actions.some(a => a.action === 'select_card_reward' && a.card_index === 0));
    check('记录里写着判断模型的概率', v.log.some(e => e.kind === 'jev' && /70%/.test(e.text)));
    check('复盘：心得第 1 版，加了一条', v.notes.rev === 1 && v.notes.lessons.length === 1 && /血量不到一半/.test(v.notes.lessons[0]));
    check('复盘：调了选牌的说明，没改的保持默认', /易伤/.test(v.notes.jev.card_reward) && !v.notes.jev.map && v.log.some(e => e.kind === 'learn'));
    check('心得存在同步文件夹', JSON.parse(fs.readFileSync(path.join(tmp, 'mem', '_spire', 'notes.json'), 'utf8')).rev === 1);
    // 第二局：心得和新说明都用上
    judge.calls.length = 0; prompts.length = 0;
    game.start();
    ok = await runUntil(game, x => x.history.length === 2 && !x.running);
    check('第二局：判断模型用的是改过的选牌说明', ok && judge.calls.some(c => /易伤/.test(c.q.pick.instructions)));
    check('第二局：判断模型按类看心得（路线的心得：地图、事件看得到，选牌看不到）', judge.calls.filter(c => /血量不到一半/.test(c.state)).length > 0 && judge.calls.every(c => /血量不到一半/.test(c.state) === !/^\[0\] Uppercut/.test(c.q.pick.options[0] || '')) || (console.log(judge.calls.map(c => [c.q.pick.options[0], /血量不到一半/.test(c.state)])), false));
    check('第二局：语言模型按画面带心得（战斗里不带路线的心得）', prompts.filter(c => /手牌/.test(c)).every(c => !/血量不到一半/.test(c)));
    {
      const L = require('../plugins/games/spire/lessons');
      const ls = ['构筑：前期多拿攻击牌', '战斗：先打会叠力量的', '路线：血少别走精英', '【战斗】：药水留给 Boss', '多看看画面'];
      check('心得分类：按画面挑（战斗 / 地图 / 选牌 / 篝火）', L.pick(ls, L.catsFor({ state_type: 'monster', battle: {} })).join('|') === '战斗：先打会叠力量的|【战斗】：药水留给 Boss|多看看画面' &&
        L.pick(ls, L.catsFor({ state_type: 'map' })).length === 2 && L.pick(ls, L.catsFor({ state_type: 'card_reward' }))[0] === '构筑：前期多拿攻击牌' && L.pick(ls, L.catsFor({ state_type: 'rest_site' })).length === 3);
      check('心得分类：统一写法、数量', L.norm(' 【战斗】：药水留给 Boss ') === '战斗：药水留给 Boss' && L.norm('路线:多走篝火') === '路线：多走篝火' && L.norm('通用：别急') === '别急' && JSON.stringify(L.count(ls)) === '{"构筑":1,"战斗":2,"路线":1,"通用":1}');
      const many = [...Array(25)].map((_, i) => `构筑：第${i}条`).concat([...Array(16)].map((_, i) => `战斗：第${i}条`));
      const capped = L.cap(many);
      check('心得上限按类算：构筑留前 20 条，战斗 16 条一条不丢', capped.length === 36 && capped.filter(x => x.startsWith('构筑')).length === 20 && capped[19] === '构筑：第19条' && capped.filter(x => x.startsWith('战斗')).length === 16);
    }
    const best = JSON.parse(fs.readFileSync(path.join(tmp, 'mem', '_spire', 'bestiary.json'), 'utf8'));
    check('怪物图鉴：记下 Jaw Worm 每回合的意图和血量', best.JAW_WORM && best.JAW_WORM.seen >= 2 && /1:Attack 5/.test(best.JAW_WORM.fights[0].seq) && best.JAW_WORM.hp[1] === 20 || (console.log(JSON.stringify(best)), false));
    check('怪物图鉴：复盘补了打法笔记和出招规律', best.JAW_WORM.notes.some(n => /先出防御/.test(n)) && best.JAW_WORM.pattern === '每回合都攻击 5');
    check('怪物图鉴：自动统计跨回合的出招（几场都一样的回合）', /^1:Attack 5 → 2:Attack 5.*（\d 场）$/.test(game.view().bestiary[0].auto) || (console.log(game.view().bestiary[0].auto), false));
    check('怪物图鉴：第二局打 Jaw Worm 时带给她', prompts.some(c => /怪物图鉴/.test(c) && /Jaw Worm（见过/.test(c) && /先出防御/.test(c) && /出招统计/.test(c)));
    check('怪物图鉴：不是战斗时不带', prompts.filter(c => /现在能做的动作/.test(c) && /怪物图鉴/.test(c)).every(c => /手牌/.test(c)) && prompts.some(c => /现在能做的动作/.test(c) && !/手牌/.test(c) && !/怪物图鉴/.test(c)));
    check('怪物图鉴：窗口里看得到、能改笔记', game.view().bestiary[0].key === 'JAW_WORM' && game.enemyNotes({ key: 'JAW_WORM', notes: ['手动写的'] }).bestiary[0].notes[0] === '手动写的');
    const tl = game.view().tools;
    check('她写的工具：好的收下并自动启用，坏的（用 require）不收', tl.length === 1 && tl[0].name === '画面计数' && tl[0].status === 'on' && v.log.some(e => e.kind === 'err' && /坏工具.*require/.test(e.text)) || (console.log(tl, v.log.filter(e => /工具/.test(e.text))), false));
    check('她写的工具：第二局每次画面变了在后台跑，结果放进她想的提示里', /这局看过 \d+ 个画面/.test(tl[0].last) && tl[0].runs > 3 && prompts.some(c => /你的工具算出来的：\n- 画面计数：这局看过 \d+ 个画面/.test(c)));
    check('她写的工具：窗口里能停用', game.toolStatus({ name: '画面计数', status: 'off' }).tools[0].status === 'off');
    const shown = fa.pets.list()[0].acts || [];
    check('状态牌：在她身上挂过思考中、出手中、等画面、复盘中，带层数和血量', shown.some(a => a && a.state === 'think' && a.text === '思考中') && shown.some(a => a && a.state === 'act' && a.text === '出手中') && shown.some(a => a && a.state === 'wait') && shown.some(a => a && a.state === 'review' && a.text === '复盘中') && shown.some(a => a && /第 1 幕/.test(a.place) && Array.isArray(a.hp) && a.hp[1] > 0) && shown.every(a => !a || !a.lights) || (console.log(shown.slice(0, 5)), false));
    {
      const hs = fa.pets.list()[0].histories || [], same = hs.filter((h, i) => i && h.floor && h.floor === hs[i - 1].floor), fresh = hs.filter((h, i) => i && h.floor && hs[i - 1].floor && h.floor !== hs[i - 1].floor);
      check('同一层接着一段对话，新一局重开', same.some(h => h.n >= 2) && fresh.every(h => h.n === 0) && hs.filter(h => h.floor && h.n === 0).length >= 2 || (console.log(hs), false));
    }
    check('状态牌：停下后收起来', shown[shown.length - 1] === null);
    check('第二局复盘：旧心得保留，第 2 版', game.view().notes.rev === 2 && game.view().notes.lessons.length >= 1);
    // 手动改、退回、清空
    let n = game.editNotes({ lessons: ['手动加的'], jev: { map: '多走篝火' } });
    check('手动改心得', n.notes.lessons[0] === '手动加的' && n.notes.jev.map === '多走篝火' && /易伤/.test(n.notes.jev.card_reward));
    n = game.undoNotes();
    check('退回上一版', n.notes.rev === 2 && n.notes.lessons[0] !== '手动加的');
    n = game.resetNotes();
    check('清空：说明恢复默认', n.notes.lessons.length === 0 && !Object.keys(n.notes.jev).length);
    srv.close();
  }
  {
    // 判断模型坏了：改用语言模型，不卡住
    const srv = await fake.start();
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'spire-'));
    const game = require('../plugins/games/spire/game')(fakeApi(tmp, [], [], { judge: 'broken' }));
    game.setCfg({ backend: 'sts2mcp', url: srv.url, delay: 0, perMinute: 60, jev: true, learn: false });
    game.start();
    const ok = await runUntil(game, v => v.history.length === 1 && !v.running);
    check('判断模型出错时改用语言模型，照样打完', ok && game.view().log.some(e => e.kind === 'err' && /判断模型：401/.test(e.text)));
    check('不复盘时心得不动', game.view().notes.rev === 0);
    srv.close();
  }
  {
    // 找思路：她拿不准时在后台用 Gemini 查，查到的在后台合并进心得，不挡她玩
    const srv = await fake.start();
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'spire-')), search = { calls: [], started: [], ended: [], delay: 1500, actions: () => srv.actions.length };
    const game = require('../plugins/games/spire/game')(fakeApi(tmp, [], [], { search }));
    game.setCfg({ backend: 'sts2mcp', url: srv.url, delay: 0, perMinute: 60, learn: true });
    check('找思路：默认用 Gemini 连接', game.view().research.conn && game.view().research.conn.id === 'g1');
    game.start();
    let ok = await runUntil(game, v => v.history.length === 1 && !v.running && !v.research.running && !v.research.queue.length, 40000);
    await sleep(800);
    const v = game.view(), web = search.calls.filter(c => c.webSearch);
    check('找思路：选牌时她拿不准，在后台联网查（用 Gemini 连接）', ok && web.some(c => /选牌该优先/.test(c.messages[0].content) && c.use.adapter === 'g1') || (console.log(search.calls.length, v.log.map(e => e.kind + ' ' + e.text)), false));
    check('找思路：输了之后也去查怎么改进', web.some(c => /倒下了/.test(c.messages[0].content)));
    check('找思路：查的时候她照样在玩（不挡游戏）', search.ended[0] > search.started[0] || (console.log(search.started, search.ended), false));
    check('找思路：记录里有查到的和来源', v.log.some(e => e.kind === 'learn' && /查到了/.test(e.text) && e.sources && e.sources[0].title === 'STS2 攻略'));
    check('找思路：合并进心得，和复盘的心得都在', v.notes.lessons.includes('第一幕优先拿高伤害攻击牌') && v.notes.lessons.some(x => /血量不到一半/.test(x)) || (console.log(v.notes), false));
    check('找思路：合并在后台（不联网）、记一版', search.calls.some(c => !c.webSearch && /合并/.test(c.system)) && v.notes.rev >= 2 && /查攻略/.test(fs.readFileSync(path.join(tmp, 'mem', '_spire', 'notes.json'), 'utf8')) || /查攻略/.test(JSON.stringify(JSON.parse(fs.readFileSync(path.join(tmp, 'mem', '_spire', 'notes-history.json'), 'utf8')))));
    check('找思路：每局最多查 3 次', web.length <= 3);
    // 手动点「找思路」
    const n0 = web.length;
    const r = game.research('静默猎手怎么组毒流');
    check('手动找思路：去查了', r && r.research && (r.research.running === '静默猎手怎么组毒流' || r.research.queue.includes('静默猎手怎么组毒流')));
    await runUntil(game, x => (x.research.recent[0] || {}).q === '静默猎手怎么组毒流', 10000);
    check('手动找思路：查完了，下次想的时候带上', search.calls.filter(c => c.webSearch).length === n0 + 1 && game.view().research.recent[0].q === '静默猎手怎么组毒流');
    game.setCfg({ search: { adapter: 'off', model: '' } });
    check('找思路设成「不用」：不查', game.research('随便查查').ok === false);
    srv.close();
  }
  {
    // 没有能联网的连接：她想查也不会报错卡住
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'spire-'));
    const game = require('../plugins/games/spire/game')(fakeApi(tmp, [], []));
    check('没有能联网的连接：点找思路说清楚', /Claude Code/.test(game.research('怎么打').text || '') && !game.view().research.conn);
    const g2 = require('../plugins/games/spire/game')(fakeApi(fs.mkdtempSync(path.join(os.tmpdir(), 'spire-')), [], [], { search: { calls: [], started: [], ended: [], claudeCode: true, actions: () => 0 } }));
    check('同时有 Claude Code 和 Gemini：默认用 Claude Code', g2.view().research.conn.id === 'cc');
  }
  {
    // 适配器：Claude API 联网搜索（中途 pause_turn 接着做、只取搜索之后的 JSON、来源取引用的）；Gemini 搜索接地的来源
    const realFetch = global.fetch, bodies = [];
    let n = 0;
    global.fetch = async (url, o) => {
      bodies.push({ url, body: JSON.parse(o.body) });
      const j = /anthropic|claude/.test(url) || url.includes('/v1/messages')
        ? (n++ === 0 ? { stop_reason: 'pause_turn', usage: { input_tokens: 10, output_tokens: 5, server_tool_use: { web_search_requests: 1 } }, content: [{ type: 'text', text: '我先搜一下' }, { type: 'server_tool_use', id: 's1', name: 'web_search', input: { query: 'sts2' } }, { type: 'web_search_tool_result', tool_use_id: 's1', content: [{ type: 'web_search_result', url: 'https://a.example/1', title: 'A' }] }] }
          : { stop_reason: 'end_turn', usage: { input_tokens: 20, output_tokens: 8, server_tool_use: { web_search_requests: 1 } }, content: [{ type: 'web_search_tool_result', tool_use_id: 's2', content: [{ type: 'web_search_result', url: 'https://b.example/2', title: 'B' }] }, { type: 'text', text: '{"answer":"好",', citations: [{ type: 'web_search_result_location', url: 'https://b.example/2', title: 'B 攻略' }] }, { type: 'text', text: '"tips":[]}' }] })
        : { candidates: [{ content: { parts: [{ text: '{"answer":"g","tips":[]}' }] }, groundingMetadata: { webSearchQueries: ['q1'], groundingChunks: [{ web: { uri: 'https://g.example', title: 'g.example' } }] } }], usageMetadata: { promptTokenCount: 3, candidatesTokenCount: 2 } };
      return new Response(JSON.stringify(j), { status: 200, headers: { 'content-type': 'application/json' } });
    };
    try {
      process.env.FAKE_KEY_SPIRE = 'k';
      const claude = require('../src/core/adapters/claude-api'), gem = require('../src/core/adapters/gemini-api');
      let src = null, used = null;
      const t = await claude.chat({ system: 's', messages: [{ role: 'user', content: 'q' }], schema: { type: 'object' }, model: 'claude-sonnet-5-5', options: { apiKeyEnv: 'FAKE_KEY_SPIRE', keyScope: 'env', baseUrl: 'https://api.anthropic.com' }, webSearch: { maxUses: 3 }, onSources: (s, k) => { src = { s, k }; }, onUsage: u => { used = u; } });
      check('Claude 联网：带 web_search 工具（新模型用 20260209 版）', bodies[0].body.tools[0].type === 'web_search_20260209' && bodies[0].body.tools[0].max_uses === 3);
      check('Claude 联网：pause_turn 时把已说的带回去接着做', bodies.length === 2 && bodies[1].body.messages.at(-1).role === 'assistant' && bodies[1].body.messages.at(-1).content.length === 3);
      check('Claude 联网：只取最后一次搜索之后的文字', JSON.parse(t).answer === '好' || (console.log(t), false));
      check('Claude 联网：来源用引用的、搜索次数和用量加起来', src && src.s[0].title === 'B 攻略' && src.k === 2 && used.input === 30 && used.output === 13);
      bodies.length = 0;
      const g = await gem.chat({ system: 's', messages: [{ role: 'user', content: 'q' }], schema: { type: 'object' }, model: 'gemini-4-argon', options: { apiKeyEnv: 'FAKE_KEY_SPIRE', keyScope: 'env' }, webSearch: { maxUses: 3 }, onSources: (s, k) => { src = { s, k }; } });
      check('Gemini 联网：带 google_search、不开 JSON 模式', bodies[0].body.tools[0].google_search && !(bodies[0].body.generationConfig || {}).responseMimeType);
      check('Gemini 联网：来源从搜索接地里拿', JSON.parse(g).answer === 'g' && src.s[0].url === 'https://g.example' && src.k === 1);
      bodies.length = 0;
      await gem.chat({ system: 's', messages: [{ role: 'user', content: 'q' }], schema: { type: 'object' }, options: { apiKeyEnv: 'FAKE_KEY_SPIRE', keyScope: 'env' } });
      check('Gemini 不联网时照旧（JSON 模式、没有工具）', !bodies[0].body.tools && bodies[0].body.generationConfig.responseMimeType === 'application/json');
    } finally { global.fetch = realFetch; }
  }
  {
    // Claude Code 连接联网：只放行 WebSearch、WebFetch，来源从它回的 JSON 里拿
    const cli = require('../src/core/adapters/command').find(a => a.id === 'cli-claude');
    const fakeCli = path.join(os.tmpdir(), 'fake-claude-cli.js');
    fs.writeFileSync(fakeCli, `console.log(JSON.stringify({ answer: 'ok', tips: [], argv: process.argv.slice(2).filter(a => a.length < 60), sources: [{ title: 'Wiki', url: 'https://w.example' }, { title: 'bad', url: 'file:///x' }] }))`);
    let src = null;
    const out = JSON.parse(await cli.chat({ system: 's', messages: [{ role: 'user', content: 'q' }], schema: { type: 'object' }, model: 'sonnet', options: { command: process.execPath, args: `"${fakeCli}" {prompt}` }, webSearch: { maxUses: 3 }, onSources: s => { src = s; } }));
    check('Claude Code 联网：加 --allowedTools WebSearch,WebFetch', cli.webSearch === true && out.argv.join(' ').includes('--allowedTools WebSearch,WebFetch'));
    check('Claude Code 联网：来源从回答里拿，只要 http 的', src && src.length === 1 && src[0].title === 'Wiki');
    const plain = JSON.parse(await cli.chat({ system: 's', messages: [{ role: 'user', content: 'q' }], options: { command: process.execPath, args: `"${fakeCli}" {prompt}` } }));
    check('Claude Code 不联网时不放行任何工具', !plain.argv.includes('--allowedTools'));
    // 精简模式（用户 2026-11-14：一步 32K，大多是 Claude Code 自己的系统提示、工具和 MCP）
    const pa = plain.argv, ti = pa.indexOf('--tools');
    check('Claude Code 精简：用我们的系统提示、不加载工具和 MCP', pa[pa.indexOf('--system-prompt') + 1] === 's' && ti > 0 && pa[ti + 1] === '' && pa.includes('--strict-mcp-config') && !pa.some(x => /^s\n/.test(x)));
    check('Claude Code 精简：联网时只加载 WebSearch、WebFetch', out.argv[out.argv.indexOf('--tools') + 1] === 'WebSearch,WebFetch');
    const old = JSON.parse(await cli.chat({ system: 's', messages: [{ role: 'user', content: 'q' }], options: { command: process.execPath, args: `"${fakeCli}" --system-prompt x {prompt}` } }));
    check('Claude Code 精简：参数里自己写了 --system-prompt 就不再加', old.argv.filter(x => x === '--system-prompt').length === 1 && !old.argv.includes('--strict-mcp-config'));
  }
  {
    // 真游戏读到的画面（2026-11-14 Mac 实测）
    const R = require('./fixtures/sts2-real-2026-11-14.json'), C = require('../plugins/games/spire/choice');
    check('真画面：选角色能点 IRONCLAD 和 embark', S.menuOptions(R.character_select).includes('IRONCLAD') && S.toRequest({ action: 'menu_select', option: 'embark' }, R.character_select).body);
    check('真画面：开局读到 unknown 时等着', !!S.waiting(R.unknown));
    check('真画面：选牌奖励三张加跳过，中文名带上', C.build(R.card_reward).options.length === 4 && /剑柄打击/.test(C.build(R.card_reward).options[0].label));
    check('真画面：涅奥只有「继续」时直接点', C.build(R.event).direct && C.build(R.event).direct.action === 'choose_event_option');
    check('真画面：地图三条路，带后面的节点', C.build(R.map).options.length === 3 && /Unknown/.test(C.build(R.map).options[1].label));
    check('真画面：领药水奖励', S.toRequest({ action: 'claim_reward', index: 0 }, R.rewards).body.index === 0);
    check('真画面：简报里有药水 slot', /力量药水/.test(S.brief(R.card_reward, false)));
    check('真画面：战斗过渡画面（没有 battle）等着', !!S.waiting(R.monster_transition) && !S.waiting(R.monster));
    check('真画面：出打击没写目标，默认打第一个敌人', S.toRequest({ action: 'play_card', index: 0, target: '' }, R.monster).body.target === 'CORPSE_SLUG_0');
    check('真画面：目标写错了也改成活着的敌人，写对的不动', S.toRequest({ action: 'play_card', index: 0, target: 'JAW_WORM_0' }, R.monster).body.target === 'CORPSE_SLUG_0' && S.toRequest({ action: 'play_card', index: 0, target: 'CORPSE_SLUG_1' }, R.monster).body.target === 'CORPSE_SLUG_1');
    {
      const B = require('../plugins/games/spire/bestiary')(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'best-')), 'b.json'));
      const m = R.monster, r2 = JSON.parse(JSON.stringify(m)); r2.battle.round = 2; r2.battle.enemies[0].intents = [{ type: 'Attack', title: '攻势', label: '3×2' }];
      B.observe(m, true); B.observe(m, true); B.observe(r2, true); B.observe(R.monster_transition, true); B.observe(R.rewards, false);
      const e = B.list()[0];
      check('图鉴（真画面）：两只同名敌人按 A/B 分开记，过渡画面不算结束', e.key === 'CORPSE_SLUG' && /1:A:策略，B:攻势 3×2 → 2:A:攻势 3×2/.test(e.fights[0].seq) || (console.log(JSON.stringify(B.list())), false));
      check('图鉴（真画面）：机制记下来、想的时候带上', B.learn('噬尸蛞蝓', { mechanic: '死了一只，另一只加 4 力量' }) && /机制：死了一只/.test(B.hint(m)));
      check('图鉴（真画面）：血量范围、按名字加笔记', e.hp[0] === 27 && e.hp[1] === 29 && B.addNote('噬尸蛞蝓', '两只一起压血') && /两只一起压血/.test(B.hint(m)));
    }
    check('真画面：奖励领完了只能继续', C.build({ state_type: 'rewards', rewards: { items: [], can_proceed: true } }).direct.action === 'proceed' && !S.allowedActions({ state_type: 'rewards', rewards: { items: [] } }).includes('claim_reward'));
    check('真画面：宝箱拿过了只能继续，只有一件就直接拿', C.build({ state_type: 'treasure', treasure: { can_proceed: true } }).direct.action === 'proceed' && C.build({ state_type: 'treasure', treasure: { relics: [{ index: 0, name: '招架盾' }], can_proceed: false } }).direct.action === 'claim_treasure_relic');
    {
      const full = { state_type: 'rewards', rewards: { items: [{ index: 0, type: 'potion', description: '预知之滴' }, { index: 1, type: 'card', description: '将一张牌添加到你的牌组。' }], can_proceed: true }, player: { potions: [{ slot: 0, name: '再生药水' }, { slot: 1, name: '虚弱药水' }], max_potion_slots: 2 } };
      check('真画面：药水栏满了，不领药水（说清楚），还能领牌', !!S.toRequest({ action: 'claim_reward', index: 0 }, full).error && S.toRequest({ action: 'claim_reward', index: 1 }, full).body && /药水栏满了/.test(S.brief(full, false)));
      const onlyPotion = { ...full, rewards: { items: [full.rewards.items[0]], can_proceed: true } };
      check('真画面：只剩满栏药水：不直接跳过（留给她决定要不要换药水）', C.build(onlyPotion) === null);
    }
    check('真画面：防御不加目标', !S.toRequest({ action: 'play_card', index: 4, target: '' }, R.monster).body.target);
  }
  // 只有一个能选的不问模型
  const C = require('../plugins/games/spire/choice');
  check('事件对话中：直接点过，不问模型', C.build({ state_type: 'event', event: { in_dialogue: true } }).direct.action === 'advance_dialogue');
  check('篝火用过了：直接离开', C.build({ state_type: 'rest_site', rest_site: { options: [], can_proceed: true } }).direct.action === 'proceed');
  check('地图只有一条路：直接走', C.build({ state_type: 'map', map: { next_options: [{ index: 0, type: 'Boss' }] } }).direct.index === 0);
  check('锁住的事件选项不给选', C.build({ state_type: 'event', event: { options: [{ index: 0, title: 'A', is_locked: true }, { index: 1, title: 'B' }, { index: 2, title: 'C' }] } }).options.length === 2);
  {
    const G = require('../plugins/games/spire/ledger').makeLedger();
    const at = (t, f, hp, extra) => ({ state_type: t, run: { act: 1, floor: f }, player: { hp, max_hp: 80 }, ...(extra || {}) });
    G.onState(at('map', 1, 80)); G.onState(at('monster', 2, 80, { battle: { enemies: [{ name: '小史莱姆' }] } })); G.onState(at('monster', 2, 61, { battle: { enemies: [{ name: '小史莱姆' }] } }));
    G.onState(at('card_reward', 2, 61), { run: { deck: [{ name: '打击' }, { name: '打击' }, { name: '痛击', upgraded: true }] } });
    G.pick(at('card_reward', 2, 61), '拿 旋风斩', 'take WHIRLWIND 40%'); G.pick(at('monster', 2, 61), '出 打击', 'x'); G.pick(at('event', 3, 61), '继续往前', '');
    G.onState(at('elite', 3, 61, { battle: { enemies: [{ name: '大颚虫' }] } })); G.onState(at('rewards', 3, 30));
    const t = G.summary();
    check('账本：每层血量、掉血最多、局外选择带直觉、牌组', /1-2 小怪（小史莱姆）：80 → 61\/80（-19）/.test(t) && /掉血最多的几层：1-3 精英 -31，1-2 小怪 -19/.test(t) && /拿 旋风斩【直觉：take WHIRLWIND 40%】/.test(t) && !/出 打击/.test(t) && !/继续往前/.test(t) && /打击×2、痛击\+/.test(t) || (console.log(t), false));
    G.onState(at('map', 1, 80));
    check('账本：层数倒回去算新的一局', G.floors.length === 1 && !G.picks.length);
  }
  check('判断模型的回答对不上选项：返回空', C.pick({ options: [{ label: 'x' }] }, { y: 1 }) === null);
  console.log(failed ? `\n${failed} 项失败` : '\n全部通过');
  process.exit(failed ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
