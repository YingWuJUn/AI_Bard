// 星露谷插件（plugins/stardew）的测试：用假的模组接口（scripts/fake-stardew.js）和假的模型，不要真游戏。
// node scripts/test-stardew.js
const fs = require('fs'), os = require('os'), path = require('path');
const D = require('../plugins/stardew/sdv');
const fake = require('./fake-stardew');
let failed = 0; const check = (name, ok) => { console.log((ok ? '通过 ' : '失败 ') + name); if (!ok) failed++; };
const sleep = ms => new Promise(r => setTimeout(r, ms));

// ---- 动作清理：模型每个字段都写（用不上写 -1 / 空），这里换成模组要的参数 ----
const blank = { x: -1, y: -1, tiles: [], area: [], location: '', item: '', npc: '', qty: -1, index: -1, target: '', text: '' };
const C = o => D.clean({ ...blank, ...o });
check('清理：去掉 -1 和空字段', JSON.stringify(C({ action: 'move_to', x: 3, y: 4 })) === '{"action":"move_to","x":3,"y":4}');
check('清理：不认识的动作丢掉', C({ action: 'delete_save' }) === null);
check('清理：tiles 留下整数格子', JSON.stringify(C({ action: 'use_tool', item: 'watering can', tiles: [[1, 2], [3.2, 4], ['a', 1]] }).tiles) === '[[1,2],[3,4]]');
check('清理：swap 用 index / qty 当两格', (({ from, to }) => from === 2 && to === 14)(C({ action: 'swap', index: 2, qty: 14 })));
check('清理：wait 的分钟数', C({ action: 'wait', qty: 60 }).minutes === 60);
check('清理：出货写成 items', JSON.stringify(C({ action: 'ship', item: '防风草', qty: 5 }).items) === '[{"item":"防风草","qty":5}]');
check('清理：只写背包格子的 select', C({ action: 'select', index: 3 }).slot === 3);
check('清理：开新档的名字、农场、喜欢的东西', (o => o.name === '小克' && o.farm === '吟游' && o.favorite === '故事')(C({ action: 'new_game', item: '小克', target: '吟游', text: '故事' })));
check('清理：动物名', C({ action: 'animal', npc: '小白' }).name === '小白');
check('清理：area 写成长方形，空的去掉', JSON.stringify(C({ action: 'water', area: [60, 15, 62, 16] }).area) === '[60,15,62,16]' && C({ action: 'water' }).area === undefined);
check('清理：clear 的半径和砍树', (o => o.radius === 6 && o.trees === true && o.qty === undefined)(C({ action: 'clear', qty: 6, target: 'trees' })));
check('清理：forage / pickup 的半径', C({ action: 'pickup', qty: 8 }).radius === 8 && C({ action: 'forage', qty: 20 }).radius === 20);
check('清理：visit 的地方（target 或 npc）', C({ action: 'visit', target: 'calendar' }).spot === 'calendar' && C({ action: 'visit', npc: 'marnie' }).spot === 'marnie');
check('清理：elevator 的层数（0 是入口）', C({ action: 'elevator', qty: 5 }).level === 5 && C({ action: 'elevator', qty: 0 }).level === 0);
check('清理：attack 的怪和只数、fish 的竿数', (o => o.npc === 'Slime' && o.qty === 3)(C({ action: 'attack', npc: 'Slime', qty: 3 })) && C({ action: 'fish', x: 72, y: 30, qty: 4 }).qty === 4);
check('清理：chest_take 按名字拿', (o => o.item === '太阳鱼' && o.index === undefined)(C({ action: 'chest_take', item: '太阳鱼', index: 0 })));

(async () => {
  // ---- 给模型看的文字 ----
  const srv = await fake.start();
  const client = D.makeClient(srv.url);
  const s = await client.state();
  const b = D.brief(s, await client.map(10));
  check('局面：日期、天气、位置、钱', /第 1 年 春 1 日 周一 6:00，晴/.test(b) && /农场（Farm）\(64,15\)/.test(b) && /钱 500g/.test(b));
  check('局面：要浇水的格子列出坐标', /防风草 3 株；能收 1：62,15；要浇水 2：60,15 61,15/.test(b));
  check('局面：背包带格子编号和水壶水量', /\[2\] 水壶（水 40\/40）/.test(b) && /\[3\] 防风草种子（×15，种子）/.test(b));
  check('局面：出口和地图', /出口：BusStop\(80,15\)、FarmHouse\(64,14\)/.test(b) && /地图（54,5 到 74,25/.test(b));
  check('局面：能 visit 的地方、地上掉的东西、信', /能 visit 的地方：mailbox（信箱）\(68,16\)/.test(b) && /地上掉的东西（pickup 去捡）：木头×2\(70,21\)/.test(b) && /信箱里有 1 封信/.test(b));
  const mine = D.brief({ ...s, location: { ...s.location, name: 'UndergroundMine5', display: '矿井', mine: { level: 5, lowestReached: 5, monsters: 2, stonesLeft: 30, mustKillAll: false }, npcs: [{ name: 'Green Slime', display: '绿史莱姆', monster: true, x: 10, y: 12, hp: 24, maxHp: 24 }] } });
  check('局面：矿井层数和怪物', /矿井第 5 层（最深到过 5 层），怪 2 只，石头还剩 30/.test(mine) && /怪物（attack 去打）：绿史莱姆\(10,12，血 24\/24\)/.test(mine));
  const cal = D.menuText({ type: 'Billboard', board: 'calendar', today: 5, days: [{ day: 13, events: ['蛋节'] }, { day: 24, events: ['花舞节'] }] });
  const board = D.menuText({ type: 'Billboard', board: 'help_wanted', quest: { title: '找东西', text: '给威利一条鳀鱼', accepted: false } });
  const lift = D.menuText({ type: 'MineElevatorMenu', levels: ['0', '5', '10'] });
  check('局面：日历、任务板、电梯', /13 日 蛋节；24 日 花舞节/.test(cal) && /找东西——给威利一条鳀鱼（menu_click acceptQuestButton 接任务）/.test(board) && /电梯能去：0、5、10 层/.test(lift));
  const menu = D.menuText({ type: 'DialogueBox', speaker: '皮埃尔', text: '要买点什么？', responses: [{ index: 0, text: '买东西' }, { index: 1, text: '离开' }] });
  check('局面：对话框带说话的人和选项编号', /皮埃尔：要买点什么？/.test(menu) && /\[0\] 买东西  \[1\] 离开/.test(menu));
  const shop = D.menuText({ type: 'ShopMenu', money: 500, stock: [{ index: 0, name: '防风草种子', price: 20 }, { index: 1, name: '花椰菜种子', price: 80, stock: 5 }], sellable: [{ slot: 4, name: '防风草', stack: 3, price: 35 }] });
  check('局面：商店的货和能卖的', /\[0\] 防风草种子 20g；\[1\] 花椰菜种子 80g（剩 5）/.test(shop) && /\[背包4\] 防风草×3 每个35g/.test(shop));
  check('指纹：时间变了不算画面变了', D.fingerprint({ ...s, time: { ...s.time, time: 700 } }) === D.fingerprint(s));
  srv.close();

  // ---- 用假游戏 + 假模型玩一天 ----
  {
    const srv2 = await fake.start();
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'stardew-'));
    const prompts = [], said = [], asked = [];
    let n = 0;
    const pet = {
      id: 'main', name: '小克', isMain: true, alive: true, avatar: () => null, say: t => said.push(t), activity: () => {},
      models: {
        isSet: () => true, cfg: () => ({ adapter: 'x', model: 'm' }),
        chatConnections: () => [{ id: 'cc1', name: 'Claude Code', type: 'cli-claude', models: [] }, { id: 'agy1', name: '反重力', type: 'cli-agy', models: [] }],
        llm: async (role, o) => { asked.push(o); await sleep(50); return { answer: '祝尼魔是住在社区中心的森林小精灵，完成收集包它们会帮你修好镇子。' }; },
      },
      actAs: async ({ content, schema }) => {
        prompts.push(content);
        if (schema.required.includes('diary')) return { say: '今天浇完水了，明天收防风草！', mood: '开心', diary: '第一天：浇了两格防风草，收了一株。', journal: '第一天。早上浇了两格防风草，中午收了一株，晚上早早睡了。', curious: '祝尼魔到底是什么？', notes: ['防风草浇完水第二天就熟'], changes: '加了一条' };
        n++;
        if (n === 1) return { say: '先把地浇了～', mood: '开心', plan: '浇水再收菜', today: '浇水、收菜、睡觉', actions: [{ ...blank, action: 'use_tool', item: '水壶', tiles: [[60, 15], [61, 15]] }, { ...blank, action: 'interact', x: 62, y: 15 }, { ...blank, action: 'dance' }] };
        if (n === 2) return { say: '', mood: '普通', plan: '乱写一个', today: '浇水、收菜、睡觉', actions: [] };
        if (n === 3) return { say: '', mood: '普通', plan: '睡觉', today: '浇水、收菜、睡觉', actions: [{ ...blank, action: 'sleep' }] };
        return { say: '', mood: '普通', plan: '等一下', today: '新的一天', actions: [{ ...blank, action: 'wait', qty: 30 }] };
      },
    };
    const api = {
      dataDir: path.join(tmp, 'data'), syncDir: x => path.join(tmp, 'mem', '_' + x), window: () => null, openWindow: () => null,
      pets: { list: () => [pet] }, on: () => {}, log: () => {}, costOf: () => 0, quiet: () => false,
      memory: { note: () => {}, log: (p, sec, line) => { (api.mem = api.mem || []).push(line); } },
    };
    const game = require('../plugins/stardew/game')(api);
    game.setCfg({ url: srv2.url, perMinute: 60 });
    game.start();
    const t0 = Date.now();
    while (Date.now() - t0 < 20000 && !prompts.some(x => /Neon 回信说/.test(x))) await sleep(100);
    game.stop();
    await sleep(200);
    const acts = srv2.world.acts;
    check('开始玩：钟设成「她想的时候停」', (srv2.world.modes || [])[0] === 'auto' && prompts.length > 0);
    check('第一步：浇水的格子原样交给模组，乱写的动作丢掉', acts[0] && acts[0].action === 'use_tool' && JSON.stringify(acts[0].tiles) === '[[60,15],[61,15]]' && acts[1].action === 'interact' && !acts.some(a => a.action === 'dance'));
    check('做完再问：下一次带上一串动作的结果和发生的事', prompts[1] && /上一串动作的结果：/.test(prompts[1]) && /use_tool 2 格：完成/.test(prompts[1]) && /得到 防风草×1/.test(prompts[1]));
    check('没写动作：告诉她再写一次', prompts[2] && /你没写动作/.test(prompts[2]));
    check('今天的安排带着', prompts[1] && /你今天的安排：浇水、收菜、睡觉/.test(prompts[1]));
    check('睡觉以后写一篇日记、改心得', api.mem && /早上浇了两格防风草，中午收了一株/.test(api.mem[0]) && game.view().notes.lessons[0] === '防风草浇完水第二天就熟' && game.view().days.length === 1 && game.view().days[0].journal.includes('早早睡了'));
    check('好奇的事：默认去问反重力的 gemini-4-neon', asked.length === 1 && asked[0].use.adapter === 'agy1' && asked[0].use.model === 'gemini-4-neon-medium' && /祝尼魔到底是什么/.test(asked[0].messages[0].content));
    check('回信记进日记和她的记忆', (d => d.curious === '祝尼魔到底是什么？' && d.from === 'Neon' && /森林小精灵/.test(d.answer))(game.view().days[0]) && api.mem.some(x => /Neon 回信：祝尼魔/.test(x)));
    check('第二天想的时候带着回信', prompts.some(x => /睡前好奇的「祝尼魔到底是什么？」，Neon 回信说：祝尼魔是住在社区中心/.test(x)));
    check('她说的话冒气泡', said.includes('先把地浇了～'));
    check('停下：模组钟恢复照常走', srv2.world.timeMode === 'run');
    srv2.close();
  }

  // ---- 标题画面：告诉她有哪些存档 ----
  {
    const srv3 = await fake.start({ title: true });
    const st = await D.makeClient(srv3.url).state();
    check('标题画面：列出存档', /现在在标题画面。存档：Xiaoke_123456/.test(D.brief(st)));
    srv3.close();
  }

  console.log(failed ? `${failed} 项失败` : '全部通过');
  process.exit(failed ? 1 : 0);
})();
