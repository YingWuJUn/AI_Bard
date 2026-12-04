// 星露谷：让桌面上的角色自己玩《星露谷物语》。
//
// 游戏里装 Stardew Agent Bridge 模组（本仓库 mods/StardewAgentBridge），它开一个本机接口：读状态、走路寻路、
// 用工具、对话、买卖、菜单。模组负责「走过去、做这件事」这种整段动作，她只管拿主意（用户 2026-12-02：「直接做到可以完全控制游戏的插件」，
// 目标是她自己玩，不是机器脚本）。
//
// 循环：每秒读一次状态（本机接口，不花钱）。她手上没有在做的动作时问一次模型，模型回一串动作，交给模组按顺序做完；
// 做完（或者被对话框、商店、剧情打断）再问。钟默认「自动停」：她在想的时候游戏时间不走，动作在做时照常走。
//
// 每天结束（睡觉 / 晕倒）她看一遍这一天做了什么，写一篇日记、改「心得」（她自己的经验，以后每次想的时候都带上），
// 再写下一件今天最感兴趣的事（用户 2026-12-03：「每天结束后写一篇日记，并确认一个感兴趣的事，去问 neon，把消息传回给她」）。
// 这个问题在后台交给「请教」的连接（默认反重力的 gemini-4-neon），回信在第二天带给她：想的时候能看到，晚上写日记时也能接着聊。
const fs = require('fs');
const path = require('path');
const { writeAtomic } = require('../../../src/core/safe');
const D = require('./sdv');

const DEFAULTS = { url: D.DEFAULT_URL, pet: 'main', model: 'chat', play: { adapter: '', model: '' }, consult: { adapter: '', model: '', effort: '' }, effort: '', perMinute: 8, delay: 600, timeMode: 'auto', mapRadius: 10, bubble: true, learn: true, indicator: true };
const LOG_MAX = 300;
const NOTES_MAX = 24;
const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
const TIER = /-(low|medium|high|xhigh)$/;

const STEP = {
  type: 'object', additionalProperties: false,
  required: ['action', 'x', 'y', 'tiles', 'area', 'location', 'item', 'npc', 'qty', 'index', 'target', 'text'],
  properties: {
    action: { type: 'string', enum: D.ACTIONS, description: '动作名' },
    x: { type: 'integer', description: '格子 x；用不上写 -1' },
    y: { type: 'integer', description: '格子 y；用不上写 -1' },
    tiles: { type: 'array', items: { type: 'array', items: { type: 'integer' } }, description: '一次对很多格做同一件事时写 [[x,y],...]（比如浇一片地）；用不上写 []' },
    area: { type: 'array', items: { type: 'integer' }, description: '一块长方形 [x0,y0,x1,y1]（water / use_tool / interact / harvest / clear 对整片地做）；用不上写 []' },
    location: { type: 'string', description: 'go_to 的地名（用状态里的英文名，比如 Town、SeedShop、Beach、Farm、FarmHouse、Mountain、Forest）；用不上写空' },
    item: { type: 'string', description: '要拿在手上 / 买 / 卖 / 送 / 吃 / 放的东西（背包里的名字，工具可以写 hoe、watering can、axe、pickaxe、scythe、rod），craft/cook 写配方名，load_save 写存档名，new_game 写名字；用不上写空' },
    npc: { type: 'string', description: 'talk / gift 的人名，animal 的动物名，attack 的怪物名（不写就打最近的）；用不上写空' },
    qty: { type: 'integer', description: '数量（买、卖、出货、做东西、fish 甩几竿、attack 打几只）；wait 写分钟数；clear / forage / pickup 写半径格数；elevator 写层数；用不上写 -1' },
    index: { type: 'integer', description: 'dialogue_answer 的选项编号、buy 的商品编号、chest_take 的格子编号、背包格子编号（select / gift / ship 等也可以用 index 当背包格子）；用不上写 -1' },
    target: { type: 'string', description: 'visit 要去的地方（calendar、help_wanted、mailbox、店主名 pierre/marnie/robin/clint/willy/gus/harvey，矿里 ladder/elevator）；clear 写 trees 表示连树一起砍；menu_click 要点的按钮（menu 按钮列表里的编号或名字）；face / swing 写方向 up/right/down/left；open_menu 写 inventory/skills/social/map/crafting/journal；new_game 写农场名；用不上写空' },
    text: { type: 'string', description: 'menu_text 要填的字；new_game 写最喜欢的东西；用不上写空' },
  },
};
// 分享：她自己觉得适合分享的事，发给 AI 大家庭里的其他桌宠（进她们的记忆）
const SHARE_DESC = '想分享给 AI 大家庭（其他桌宠）的事：你自己觉得值得让大家知道的发现、见闻、开心的瞬间或小故事（120 字内，用你自己的口吻）。会原样发给她们；不想分享就留空，大多数时候留空';
const DECIDE_SCHEMA = {
  type: 'object', additionalProperties: false, required: ['say', 'mood', 'plan', 'today', 'share', 'actions'],
  properties: {
    say: { type: 'string', description: '想对看你玩的人说的一句话（用你自己的口吻，1~40 字）；不用每次都说，没什么好说的留空' },
    mood: { type: 'string' },
    plan: { type: 'string', description: '接下来这几步的打算和理由（60 字内）' },
    today: { type: 'string', description: '今天的安排（几件事，按顺序，80 字内）；和之前一样就照抄' },
    share: { type: 'string', description: SHARE_DESC },
    actions: { type: 'array', maxItems: 8, items: STEP, description: '按顺序要做的动作，模组会一件件做完；一次写一小段（比如去哪、做什么），做完或被打断会再问你' },
  },
};
const DAY_SCHEMA = {
  type: 'object', additionalProperties: false, required: ['say', 'mood', 'journal', 'curious', 'share', 'notes', 'changes'],
  properties: {
    say: { type: 'string', description: '这一天结束时想说的话（1~50 字）' },
    mood: { type: 'string' },
    journal: { type: 'string', description: '今天的日记（用你自己的口吻写一篇，150~400 字）：做了什么、遇到了谁、有什么开心或懊恼的、明天想做什么。只写真的发生过的事。日记只有你自己写，写下就收进你的日记本，程序不会读、也不会再拿给你看；想让大家知道的事写进 share' },
    curious: { type: 'string', description: '今天最让你感兴趣、想弄明白的一件事，写成一个问题（60 字内，比如「祝尼魔到底是什么」「鳗鱼为什么只在雨夜出现」）。会替你去请教别人，明天把回信带给你' },
    share: { type: 'string', description: SHARE_DESC },
    notes: { type: 'array', maxItems: NOTES_MAX, items: { type: 'string' }, description: '更新后的完整心得（每条一句，具体可用，比如「周三皮埃尔的店不开门」「防风草 4 天熟，春天前几天种最划算」）。保留还有用的，合并重复的，删掉被证明不对的；没有新东西就照抄' },
    changes: { type: 'string', description: '心得这次改了什么（40 字内），没改写「没改」' },
  },
};

function effortUseOf(cfg, p) {
  const effort = cfg.effort;
  if (cfg.play && cfg.play.adapter) {
    let model = String(cfg.play.model || '');
    if (effort && TIER.test(model) && /^(low|medium|high|xhigh)$/.test(effort)) model = model.replace(TIER, `-${effort}`);
    return { use: { adapter: cfg.play.adapter, model, ...(effort ? { effort } : {}) } };
  }
  if (!effort || !p.models) return {};
  const role = cfg.model === 'idle' ? (p.models.isSet('idle') ? 'idle' : 'chat') : (p.models.isSet('chat') ? 'chat' : 'idle');
  if (!p.models.isSet(role)) return {};
  const c = p.models.cfg(role);
  return { use: { adapter: c.adapter, model: c.model, effort } };
}

const CONSULT_SCHEMA = {
  type: 'object', additionalProperties: false, required: ['answer'],
  properties: { answer: { type: 'string', description: '给她的回信（中文，80~300 字）' } },
};
const TASK = `你在玩电子游戏《星露谷物语》（Stardew Valley），这个存档由你自己操作，用户在旁边看你玩。
每次给你游戏现在的状态（文字版，游戏原文可能是英文或中文），你决定接下来做什么，按 JSON 回。
游戏里有一个模组替你走路和按键：你写「去哪、对哪几格做什么」，它会自己找路走过去、转向、按键，一整段做完再来问你。
坐标是格子 (x,y)，x 向右变大，y 向下变大。工具和动作键都是对「旁边那一格」用的，模组会自动走到旁边。

能用的动作（每个字段都要写，用不上的写 -1、空字符串或 []）：
- move_to x,y：在这张地图里走到某一格。go_to location[,x,y]：去别的地方（自动穿过门和出口），可以顺便走到那里某一格。
- use_tool item,tiles 或 area 或 x,y：拿着工具对这些格子用（锄地、砍树、敲石头、挖东西）。一片地写 area [x0,y0,x1,y1]。
- water [tiles 或 area]：浇水，不写格子就把这里（不在农场就回农场）没浇的作物都浇了，水壶空了自己去装。refill：去最近的水边装满水壶。
- harvest [tiles 或 area]：收熟了的作物（小麦这类自动用镰刀）、收机器里做好的东西、捡野生作物；不写格子就收这张地图上所有能收的。
- clear tiles 或 area 或 qty=半径, target=trees?：清杂草、石头、树枝、枯作物（自动换镰刀 / 斧头 / 镐子，敲完捡掉落）；target 写 trees 连树一起砍。走路被围住时模组也会自己清一条路。
- forage [qty=半径]：捡这张地图上的野生作物、贝壳。pickup [qty=半径]：捡地上掉的东西。mail：去信箱看信。
- visit target：去用某个地方（自动走过去按键）：calendar 日历、help_wanted 任务板、mailbox 信箱、店主名开商店（pierre 杂货、marnie 牧场、robin 木匠、clint 铁匠、willy 鱼店、gus 酒馆、harvey 诊所），矿里 ladder / elevator。
- interact x,y 或 tiles, item：按动作键：收菜、捡东西、开箱子 / 冰箱、进门、和柜台说话（开商店）、看信箱、播种（item 写种子，对耕过的空地）、放肥料、把东西放进机器、放置物品。
- talk npc：走过去聊天。gift npc,item：送礼（每人每周两次、每天一次）。animal npc[,item]：摸动物，或者 item 写挤奶桶 / 剪刀。
- select item：换手上的东西。eat item：吃东西回体力。equip item：戴戒指 / 穿鞋 / 戴帽子，也能把鱼饵、浮标装到鱼竿上（背包里鱼竿那格会写「装着：…」）。swap index→qty：交换背包两格（index 是第一格，qty 是第二格）。trash item,qty：扔掉。
- ship item,qty：走到出货箱把东西放进去（第二天早上按价结算）。
- craft item,qty：用背包里的材料做东西。cook item,qty：在有厨房的家里做菜。
- fish x,y[,qty]：在这片水边钓鱼，qty 是甩几竿（自己找岸边、甩竿、咬钩、钓鱼小游戏都由模组做）。背包满了钓上来的东西会留在开着的箱子里。
- 矿洞（Mine）：ladder 走到梯子下一层（没梯子就 clear 敲石头，敲开的石头会出梯子）；elevator qty=层数 坐电梯（5 的倍数，去过的才行，0 是入口）；attack [npc][,qty]：拿剑打最近的怪（或名字里带 npc 的），血太低会停下来。swing target：原地挥一下武器。
- wait qty：原地等几分钟（游戏时间）。sleep：回家上床睡觉，结束这一天并存档。
- 菜单和对话：dialogue_next（翻到下一句 / 看完信 / 确认出货单和升级）、dialogue_answer index（选对话选项）、menu_click target（点菜单按钮）、menu_text text、menu_close、
  buy item 或 index,qty（商店开着时买）、sell item,qty（卖给这家店）、chest_take item 或 index,qty、chest_put item,qty（箱子 / 冰箱 / 钓鱼宝箱开着时）、donate item[,index]（社区中心收集包或博物馆捐赠界面开着时把东西放进去）、open_menu target、skip_event（跳过剧情）。
- 标题画面：load_save item（存档名）读档；new_game item=名字 target=农场名 text=最喜欢的东西 开新档。

玩法提示：每天早上 6 点起床，凌晨 2 点前一定要上床（不然会晕倒、丢钱）。体力用光会晕倒，低了就吃东西或早点睡。
作物每天要浇水（下雨天不用），熟了收，收的东西放出货箱或卖给商店换钱，钱买种子、升级工具和房子。
皮埃尔的杂货店（SeedShop）9:00~17:00 开门、周三休息；铁匠铺（Blacksmith）升级工具、砸晶球；海边（Beach）的威利卖鱼竿；矿洞（Mine）在山上（Mountain）。
别的去处：玛妮的牧场（AnimalShop）卖动物和饲料；罗宾的木匠铺（ScienceHouse，在山上）盖建筑、卖木材；博物馆（ArchaeologyHouse）收捐文物和矿物；社区中心（CommunityCenter，镇子北边，visit bundle 去读里面的金色卷轴，每间房一个卷轴，visit 鱼缸 / 茶水间 这样直接去那间房的）；酒馆（Saloon）晚上人多。
干活途中弹出的「找到了 xxx」提示，模组会自己关掉，写在动作结果里。
和村民聊天、送他们喜欢的东西能涨好感。晚上商店关门就别跑过去了。
一次写一小段动作（通常 1~5 个），做完会再问你；对话框、商店、剧情弹出来时先处理它们。

say 是你想对用户说的话，用你自己的口吻，像朋友打游戏时随口说的那样，不用每次都说。别念屏幕上一眼就看得到的事；
有趣的事（作物熟了、村民说了什么、钓到大鱼、今天的打算）、要拿主意、遇到麻烦时才值得说。
别做删存档、退出游戏这类事。`;

module.exports = function makeGame(api) {
  const dir = api.syncDir('stardew');           // 心得、日记（跟着同步）
  const cfgFile = path.join(api.dataDir, 'config.json');
  for (const d of [dir, api.dataDir]) fs.mkdirSync(d, { recursive: true });
  const notesFile = path.join(dir, 'notes.json'), daysFile = path.join(dir, 'days.json'), letterFile = path.join(dir, 'letter.json');
  const readJson = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } };
  let notes = { rev: 0, lessons: [], changes: '', t: 0, ...readJson(notesFile, {}) };
  let letter = readJson(letterFile, null);   // 最近一封回信 { t, date, q, a, from, pending, error }；第二天带给她
  const sharesFile = path.join(dir, 'shares.json');
  let shares = readJson(sharesFile, []); if (!Array.isArray(shares)) shares = [];   // [{ t, from, fromId, where, text, to: [{ id, name, at }] }]
  let cfg = { ...DEFAULTS };
  try { const old = JSON.parse(fs.readFileSync(cfgFile, 'utf8')); cfg = { ...DEFAULTS, ...old, play: { ...DEFAULTS.play, ...(old.play || {}) }, consult: { ...DEFAULTS.consult, ...(old.consult || {}) } }; } catch {}
  const saveCfg = () => { try { writeAtomic(cfgFile, JSON.stringify(cfg, null, 2)); } catch (e) { api.log('设置没存上', e.message); } };
  let client = D.makeClient(cfg.url);

  let running = false, timer = null, busy = false, calling = null, cur = null, curFp = '', lastFp = '', phase = '';
  let conn = { ok: false, text: '还没连', hello: null }, status = '', lastFail = '', userNote = '', failStreak = 0, retryAt = 0, nextAskAt = 0;
  // 这一天做过的事记在本地：停下再开始、重启 app 之后，睡前的日记也能接着写（停在晚上、早上再开始时不会丢一天）
  const todayFile = path.join(api.dataDir, 'today.json');
  const savedDay = readJson(todayFile, null);
  const keepDay = !!(savedDay && Array.isArray(savedDay.log) && savedDay.log.length && Date.now() - (savedDay.t || 0) < 6 * 3600e3);
  let todayTimer = null;
  const saveToday = () => { if (!todayTimer) todayTimer = setTimeout(() => { todayTimer = null; try { writeAtomic(todayFile, JSON.stringify({ t: Date.now(), dayKey, log: dayLog })); } catch {} }, 2000); };
  let today = '', dayKey = keepDay ? savedDay.dayKey : null, dayLog = keepDay ? savedDay.log : [], seenEvent = 0, sentIds = [], pendingEvents = [], lastAskT = 0, dayTurnT = 0, waitingAct = false;
  const log = [], aiTimes = [], usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, calls: 0, cost: 0, unknown: false };
  // 请教那一路单独记：它在后台跑，可能和她自己想事情同时发生，按连接区分
  const consultUsage = { input: 0, output: 0, calls: 0, ms: 0, estimated: false };
  let consulting = null;   // { pet, provider } 正在请教时
  const win = () => api.window('stardew');
  const pets = () => api.pets.list().filter(p => p.alive);
  const pet = () => pets().find(p => p.id === cfg.pet) || pets().find(p => p.isMain) || pets()[0] || null;
  const emit = (ev, data) => { try { if (api.emit) api.emit(ev, data); } catch {} };
  const add = (kind, text, extra) => {
    log.push({ t: Date.now(), kind, text: String(text || ''), ...extra }); if (log.length > LOG_MAX) log.splice(0, log.length - LOG_MAX);
    if (kind === 'say') { const p = pet(); emit('stardew:say', { pet: p ? p.id : '', text: String(text || ''), mood: (extra && extra.mood) || '' }); }
  };

  api.on('usage', u => {
    const isConsult = !!(consulting && u.pet === consulting.pet && u.provider === consulting.provider);
    if (isConsult) { consultUsage.input += u.input || 0; consultUsage.output += u.output || 0; consultUsage.calls++; if (u.estimated) consultUsage.estimated = true; }
    if (!(isConsult || (calling && u.pet === calling))) return;
    usage.input += u.input || 0; usage.output += u.output || 0; usage.cacheRead += u.cacheRead || 0; usage.cacheWrite += u.cacheWrite || 0; usage.calls++;
    const c = api.costOf(u.model, u.input || 0, u.output || 0, undefined, { read: u.cacheRead, write: u.cacheWrite });
    if (c == null) usage.unknown = true; else usage.cost += c;
  });

  // ---- 日记：只有她自己写。这里只往她的日记本末尾追加，从不读它：不进窗口、记忆、提示词，也不跟着同步 ----
  const diaryDir = path.join(api.dataDir, 'diary');
  const diaryFile = id => path.join(diaryDir, String(id || 'main').replace(/[^\w-]/g, '_') + '.md');
  function writeDiary(id, date, text) {
    const t = String(text || '').trim(); if (!t) return false;
    try { fs.mkdirSync(diaryDir, { recursive: true }); fs.appendFileSync(diaryFile(id), `## ${date || new Date().toISOString().slice(0, 10)}\n\n${t}\n\n`, { mode: 0o600 }); return true; }
    catch (e) { api.log('日记没写上', e.message); return false; }
  }

  // ---- 记忆：心得、每天的概况和回信写进她自己的记忆（设置「角色与记忆」→「插件记忆」能看，聊天时她读得到）；日记不进 ----
  const days = () => readJson(daysFile, []).map(({ diary, journal, ...x }) => x);   // 旧版留下的日记字段一律不往外拿
  function remember(p = pet()) {
    if (!p || !api.memory) return;
    try {
      const d = days().filter(x => !x.pet || x.pet === p.name);
      if (!d.length && !notes.lessons.length) return;
      const last = d[d.length - 1];
      api.memory.note(p, {
        keywords: ['星露谷', 'Stardew', '农场', '种地'],
        brief: `《星露谷物语》玩了 ${d.length} 天${last ? `，最近一天是${last.date}，钱 ${last.money}g` : ''}；心得 ${notes.lessons.length} 条`,
        sections: [{ title: '心得', items: notes.lessons }, { title: '最近几天', items: d.slice(-15).reverse().map(x => `${x.date}：钱 ${x.money}g${x.curious ? `，好奇「${x.curious}」` : ''}`) }],
      });
    } catch (e) { api.log('插件记忆没写上', e.message); }
  }
  // 旧版把日记存在 days.json 和她的插件记忆里：原样挪进她的日记本，再从这两处删掉（只挪一次，不显示、不转述）
  const movedFile = path.join(api.dataDir, 'diary-moved.json');
  let moved = readJson(movedFile, {});
  function moveOldDays() {
    if (moved.days) return;
    try {
      const all = readJson(daysFile, []), live = api.pets.list();
      const idOf = name => { const q = live.find(x => x.name === name); return q ? q.id : 'main'; };
      let n = 0;
      for (const d of all) {
        const text = [d.diary, d.journal].filter(Boolean).join('\n\n');
        if (text && writeDiary(idOf(d.pet), d.date, text)) { n++; d.wrote = true; }
        delete d.diary; delete d.journal;
      }
      if (n) writeAtomic(daysFile, JSON.stringify(all, null, 1));
      moved = { ...moved, days: Date.now(), n }; writeAtomic(movedFile, JSON.stringify(moved));
    } catch (e) { api.log('旧日记没挪成', e.message); }
  }
  function cleanOldMemory() {
    if (moved.mem || !api.memory) return;
    const live = api.pets.list().filter(x => x.alive); if (!live.length) return;
    const all = days();
    for (const q of live) {
      // 回信不是日记：放进「请教回信」
      const qa = all.filter(x => x.answer && (!x.pet || x.pet === q.name)).slice(-30).reverse().map(x => `${x.date} 好奇「${x.curious}」，${x.from} 回信：${x.answer}`);
      try { api.memory.note(q, { sections: [{ title: '星露谷日记', items: [] }, ...(qa.length ? [{ title: '请教回信', items: qa }] : [])] }); } catch {}
    }
    moved = { ...moved, mem: Date.now() }; try { writeAtomic(movedFile, JSON.stringify(moved)); } catch {}
  }
  moveOldDays();
  setTimeout(() => { cleanOldMemory(); remember(); deliver(); }, 8000);

  // ---- 分享：她觉得适合分享的事，发给 AI 大家庭里的其他桌宠（不在桌面上的等她出来再送）----
  const saveShares = () => { try { writeAtomic(sharesFile, JSON.stringify(shares.slice(-200), null, 1)); } catch {} };
  function family(fromId) {
    const out = [], main = api.pets.get ? api.pets.get('main') : null;
    if (fromId !== 'main') out.push({ id: 'main', name: main ? main.name : '主角色' });
    const profs = api.pets.profiles ? api.pets.profiles() : api.pets.list().filter(x => !x.isMain).map(x => ({ id: x.id, name: x.name }));
    for (const x of profs) if (x.id !== fromId && x.id !== 'main') out.push({ id: x.id, name: x.name });
    return out;
  }
  function shareOut(p, text, where) {
    const t = String(text || '').trim().slice(0, 300); if (!t) return;
    const to = family(p.id).map(x => ({ ...x, at: 0 }));
    shares.push({ t: Date.now(), from: p.name, fromId: p.id, where: where || '', text: t, to });
    saveShares();
    add('share', `分享给大家：${t}`);
    try { if (api.memory) api.memory.log(p, '我分享过的', `${where ? where + '：' : ''}${t}`, { max: 30 }); } catch {}
    deliver();
  }
  function deliver() {
    let changed = false;
    for (const sh of shares) for (const r of sh.to || []) {
      if (r.at) continue;
      const q = api.pets.get ? api.pets.get(r.id) : api.pets.list().find(x => x.id === r.id);
      if (!q || !q.alive) continue;
      try {
        if (api.memory) api.memory.log(q, '家人的分享', `${sh.from}${sh.where ? `（星露谷，${sh.where}）` : ''}：${sh.text}`, { max: 40 });
        if (q.notePeer) q.notePeer({ partner: sh.from, content: `【${sh.from}在星露谷分享】${sh.text}` });
        r.at = Date.now(); changed = true;
      } catch (e) { api.log('分享没送到', r.name, e.message); }
    }
    if (changed) { saveShares(); push(); }
  }

  function friendly(e) {
    const m = String(e && (e.cause && e.cause.code || e.message) || e);
    if (/ECONNREFUSED|fetch failed/i.test(m)) return '连不上游戏：游戏开着吗？SMAPI 和 Stardew Agent Bridge 模组装好了吗？';
    if (/timeout|aborted/i.test(m)) return '游戏没回话（超时，可能在读档或者卡住了）';
    return m;
  }

  // ---- 窗口和状态牌 ----
  function summary(s) {
    if (!s) return null;
    if (!s.ready) return { title: true, saves: (s.saves || []).map(x => x.save), menu: s.menu && s.menu.type };
    const p = s.player || {}, l = s.location || {}, a = s.action || {};
    return {
      date: D.dayLine(s), money: p.money, stamina: p.stamina, maxStamina: p.maxStamina, health: p.health, maxHealth: p.maxHealth,
      location: l.display, tile: p.tile, active: p.active, menu: s.menu && s.menu.type, frozen: s.frozen, timeMode: s.timeMode,
      doing: a.busy && a.current ? a.current.desc : '', queued: (a.queued || []).length,
      inventory: (s.inventory || []).map(i => ({ slot: i.slot, name: i.name, stack: i.stack })),
      skills: p.skills,
    };
  }
  function indicator() {
    if (!running) return null;
    const recentErr = log.length && log[log.length - 1].kind === 'err' && Date.now() - log[log.length - 1].t < 8000;
    const st = phase || (recentErr ? 'error' : 'wait');
    const g = summary(cur);
    return {
      title: '星露谷', state: st, text: phase === 'think' ? '思考中' : phase === 'review' ? '写日记' : recentErr ? '刚才没做成' : status || '等着',
      place: g && g.date ? g.date : '', hp: g && g.maxStamina ? [g.stamina || 0, g.maxStamina] : null, stats: g && g.money != null ? [`💰 ${g.money}`] : [], tags: [],
      sub: g && g.date ? [g.location, g.money != null ? `💰 ${g.money}` : ''].filter(Boolean).join(' · ') : '',
    };
  }
  let shownOn = null, shownKey = '';
  function showIndicator() {
    const p = pet(), ind = cfg.indicator ? indicator() : null, key = JSON.stringify(ind) + (p ? p.id : '');
    if (key === shownKey) return;
    shownKey = key;
    emit('stardew:status', { pet: p ? p.id : '', running, ind });
    if (shownOn && (!p || shownOn.id !== p.id) && shownOn.activity) { try { shownOn.activity(null); } catch {} }
    shownOn = p;
    if (p && p.activity) { try { p.activity(ind); } catch {} }
  }
  function view() {
    const p = pet();
    return {
      cfg, running, busy, status, phase, conn: { ...conn, url: client.url }, usage, consultUsage, userNote, today, notes, letter,
      shares: shares.slice(-30).reverse(),
      calling: calling && (pets().find(x => x.id === calling) || {}).name,
      pet: p ? { id: p.id, name: p.name, avatar: p.avatar() } : null,
      pets: pets().map(x => ({ id: x.id, name: x.name, avatar: x.avatar() })),
      game: summary(cur), log: log.slice(-150), days: days().slice(-20).reverse(),
      playConns: p && p.models && p.models.chatConnections ? p.models.chatConnections() : [],
    };
  }
  const push = () => { const w = win(); if (w) w.send('stardew', view()); showIndicator(); };
  const schedule = ms => { clearTimeout(timer); timer = setTimeout(tick, ms); };
  const windowOpen = () => { const w = win(); return !!(w && w.isOpen); };

  // ---- 主循环 ----
  async function tick() {
    timer = null;
    deliver();
    if (!running && !windowOpen()) return;
    try {
      const s = await client.state(20);
      if (!conn.ok) {
        const h = await client.health().catch(() => null);
        conn = { ok: true, text: '连上了', hello: h ? { mod: h.mod, game: h.game, smapi: h.smapi } : null };
        add('sys', `连上游戏了${h ? `（星露谷 ${h.game}，模组 ${h.mod}）` : ''}`);
        if (running) client.time(cfg.timeMode).catch(() => {});
      }
      lastFp = curFp; cur = s; curFp = D.fingerprint(s);
    } catch (e) {
      const was = conn.ok; conn = { ok: false, text: friendly(e), hello: null };
      if (was) add('sys', `和游戏断开了：${conn.text}`);
      push(); return schedule(running ? 3000 : 5000);
    }
    let r; try { r = await step(); } catch (e) { add('err', e.message); api.log('星露谷出错', e.stack || e.message); }
    push(); schedule(running ? (r === 'fast' ? 300 : 800) : 2500);
  }

  async function collectEvents() {
    try {
      const ev = await client.events(seenEvent);
      seenEvent = ev.last || seenEvent;
      for (const e of ev.events || []) {
        if (e.kind === 'menu' && /DialogueBox|ShopMenu/.test(e.text)) continue;
        pendingEvents.push(e.text);
        if (['warp', 'item', 'level', 'action', 'day'].includes(e.kind)) dayLog.push(e.text);
      }
      if (pendingEvents.length > 30) pendingEvents = pendingEvents.slice(-30);
      if (dayLog.length > 200) dayLog = dayLog.slice(-200);
      saveToday();
    } catch {}
  }

  async function step() {
    const s = cur;
    if (!running) { status = conn.ok ? '' : conn.text; return; }
    if (busy) return;
    if (api.quiet && api.quiet() && !(api.quietWhy && /^(fullscreen|plugin:|standalone)/.test(String(api.quietWhy() || '')))) { status = '免打扰中，先停着'; return; }

    // 新的一天：先写昨天的日记（睡觉时 totalDays 变了）
    if (s.ready && s.time) {
      const key = s.time.totalDays;
      if (dayKey == null) { dayKey = key; saveToday(); }
      else if (key !== dayKey) { const prev = dayKey; dayKey = key; dayTurnT = Date.now(); await endOfDay(prev, s); return; }
    }

    const a = s.action || {};
    if (a.busy) { status = `在做：${a.current ? a.current.desc : '…'}${a.queued && a.queued.length ? `（后面还有 ${a.queued.length} 件）` : ''}`; return 'fast'; }
    if (waitingAct) { waitingAct = false; await collectEvents(); nextAskAt = Date.now() + 200; }
    // 刚上床：天黑、结算、存档要一会儿，等日子翻过去再问她（不然她以为没睡成，又去上床）
    const last = (a.recent || [])[a.recent ? a.recent.length - 1 : 0];
    if (last && last.action === 'sleep' && last.status === 'done' && s.time && s.time.totalDays === dayKey && lastAskT > dayTurnT && Date.now() - lastAskT < 90000) { status = '睡下了，等天亮'; return 'fast'; }
    if (curFp !== lastFp && s.menu) { status = '画面在变，等它停下'; return 'fast'; }   // 菜单刚弹出来：等它稳定一拍
    if (Date.now() < retryAt || Date.now() < nextAskAt) return;
    const now = Date.now(); while (aiTimes.length && now - aiTimes[0] > 60000) aiTimes.shift();
    if (aiTimes.length >= cfg.perMinute) { status = '想得太快了，歇一下（每分钟次数上限）'; return; }
    await decide(s);
  }

  // a "say" that is really leaked reasoning (long, mostly English notes to itself) must not be shown or fed back:
  // put into the next prompts it gets every later request refused ("reasoning_extraction") and she stops playing
  function speech(t) {
    t = String(t || '').trim();
    if (!t) return '';
    const latin = (t.match(/[A-Za-z]/g) || []).length;
    if (t.length > 160 || latin > 40 || (latin > 12 && latin > t.length * 0.4)) { add('err', '这次回答的格式乱了（像是把思路写进了要说的话里），这句没当成她说的话'); return ''; }
    return t;
  }

  async function ask(p, opts, ph = 'think') {
    busy = true; calling = p.id; phase = ph; push();
    try { const r = await p.actAs({ useChat: cfg.model !== 'idle', label: 'stardew', ...effortUseOf(cfg, p), ...opts }); aiTimes.push(Date.now()); return r; }
    catch (e) { add('err', `${p.name}：${e.message}`); aiTimes.push(Date.now()); return null; }
    finally { busy = false; calling = null; phase = ''; }
  }

  function recentText() {
    const lines = [];
    const results = ((cur && cur.action && cur.action.recent) || []).filter(r => sentIds.includes(r.id));
    if (results.length) lines.push('上一串动作的结果：\n' + results.map(r => `- ${r.desc}：${{ done: '完成', failed: '没做成', interrupted: '被打断', cancelled: '取消' }[r.status] || r.status}${r.message ? '（' + r.message + '）' : ''}`).join('\n'));
    if (pendingEvents.length) lines.push('刚才游戏里发生的：\n' + pendingEvents.slice(-12).map(t => '- ' + t).join('\n'));
    return lines.join('\n\n');
  }

  async function decide(s) {
    const p = pet(); if (!p) { status = '桌面上没有角色'; return; }
    let map = null;
    if (s.ready && !s.menu && cfg.mapRadius > 0) { try { map = await client.map(cfg.mapRadius); } catch {} }
    const mine = notes.lessons;
    const said = log.filter(e => e.kind === 'say' && e.text.length <= 160 && (e.text.match(/[A-Za-z]/g) || []).length <= 40).slice(-5).map(e => `- ${e.text}`).join('\n');
    const plans = log.filter(e => e.kind === 'plan').slice(-4).map(e => `- ${e.text}`).join('\n');
    const content = `${D.brief(s, map)}` +
      (today ? `\n\n你今天的安排：${today}` : '') +
      (plans ? `\n\n你前几步的打算：\n${plans}` : '') +
      (recentText() ? `\n\n${recentText()}` : '') +
      (lastFail ? `\n\n上一次没做成：${lastFail}（换个做法）` : '') +
      (userNote ? `\n\n用户刚对你说：${userNote}` : '') +
      letterText() +
      (mine.length ? `\n\n你以前玩出来的心得：\n${mine.map(x => '- ' + x).join('\n')}` : '') +
      (said ? `\n\n你刚说过（say 别重复这些说法）：\n${said}` : '') +
      '\n\n轮到你了。';
    status = '在想'; lastAskT = Date.now();
    const r = await ask(p, { task: TASK, content, schema: DECIDE_SCHEMA, lite: true });
    if (!running) return;
    if (!r) { failStreak++; retryAt = Date.now() + Math.min(30000, 3000 * failStreak); status = '刚才没想出来，等一下再问'; if (failStreak >= 5) { stopRun('连着 5 次没想出来，先停下了（看看模型设置）'); } return; }
    userNote = ''; pendingEvents = [];
    if (r.today && String(r.today).trim()) today = String(r.today).trim().slice(0, 200);
    if (r.plan) add('plan', r.plan);
    const t = speech(r.say);
    if (t) { add('say', t, { mood: r.mood }); if (cfg.bubble) { try { p.say(t, r.mood, 6000); } catch {} } }
    if (r.share && String(r.share).trim()) shareOut(p, r.share, D.dayLine(s));
    const actions = (Array.isArray(r.actions) ? r.actions : []).map(D.clean).filter(Boolean);
    if (!actions.length) { lastFail = '你没写动作（至少写一个，比如 wait 或 dialogue_next）'; failStreak++; retryAt = Date.now() + 1500; return; }
    try {
      const res = await client.act(actions);
      sentIds = res.ids || [];
      add('act', (res.queued || []).join(' → '));
      lastFail = ''; failStreak = 0; waitingAct = true; status = '开始做';
      dayLog.push(`打算：${r.plan || ''}`); saveToday();
    } catch (e) {
      lastFail = e.message; failStreak++;
      add('err', `动作没交出去：${e.message}`);
      retryAt = Date.now() + 1000;
      if (failStreak >= 6) stopRun('连着好几次动作都不对，先停下了');
    }
  }

  // 一天结束：写日记、改心得
  async function endOfDay(prevDay, s) {
    const p = pet(); if (!p) return;
    await collectEvents();
    const lines = dayLog.slice(-80);
    dayLog = []; today = ''; saveToday();
    if (!cfg.learn || !lines.length) return;
    status = '写日记';
    const content = `这一天（第 ${prevDay + 1} 天）你做了这些：\n${lines.map(x => '- ' + x).join('\n')}\n\n现在：${D.dayLine(s)}，钱 ${s.player ? s.player.money : '?'}g。` +
      letterText() + '\n\n' +
      `你现在的心得：\n${notes.lessons.length ? notes.lessons.map(x => '- ' + x).join('\n') : '（还没有）'}`;
    const dayTask = `${TASK}\n\n现在是一天结束的时候：回顾这一天，写一篇只给你自己的日记，更新你的心得（以后每次做决定时都会带上），写下今天最感兴趣、想弄明白的一件事；有想让 AI 大家庭知道的事就写进 share。`;
    let r = await ask(p, { task: dayTask, content, schema: DAY_SCHEMA, lite: true }, 'review');
    // the answer was not JSON (brain.actAs then hands back only say/mood): ask once more before giving up on tonight's entry
    if (r && !('journal' in r) && !Array.isArray(r.notes)) {
      add('err', '一天结束的回答没按格式写，再问一次');
      r = (await ask(p, { task: dayTask, content: content + '\n\n（上一次没按格式回答：这次只输出要求的 JSON，别写思路。）', schema: DAY_SCHEMA, lite: true }, 'review')) || r;
    }
    if (!r) return;
    // 写的是刚过完的那天（prevDay = 那天的 totalDays，从 0 数，一季 28 天、一年 112 天）；换季、换年那晚也对
    const SEASONS = ['spring', 'summer', 'fall', 'winter'];
    const date = Number.isFinite(prevDay) ? `第 ${Math.floor(prevDay / 112) + 1} 年${D.SEASON[SEASONS[Math.floor(prevDay % 112 / 28)]]}${prevDay % 28 + 1}日` : '';
    const said = speech(r.say);
    if (said) { add('say', said, { mood: r.mood }); if (cfg.bubble) { try { p.say(said, r.mood, 7000); } catch {} } }
    // 日记只交给她的日记本（只追加，不读）；窗口、记录、记忆、请教里都不放日记的内容
    const journal = String(r.journal || '').trim().slice(0, 1200), curious = String(r.curious || '').trim().slice(0, 120);
    const wrote = writeDiary(p.id, date, journal);
    add('learn', wrote ? '写好了今天的日记（只有她自己写，谁都不读）' : '今天没写日记');
    const money = s.player ? s.player.money : null;
    const entry = { t: Date.now(), pet: p.name, petId: p.id, date, money, wrote, ...(curious ? { curious } : {}) };
    const all = days(); all.push(entry);
    try { writeAtomic(daysFile, JSON.stringify(all.slice(-200), null, 1)); } catch {}
    if (letter && !letter.pending && !letter.used) { letter = { ...letter, used: true }; saveLetter(); }
    if (r.share && String(r.share).trim()) shareOut(p, r.share, date);
    if (curious) consult(p, curious, date, entry.t, `${D.dayLine(s)}，钱 ${money == null ? '?' : money}g`);
    if (Array.isArray(r.notes)) {
      notes = { rev: (notes.rev || 0) + 1, lessons: r.notes.map(x => String(x).trim()).filter(Boolean).slice(0, NOTES_MAX), changes: String(r.changes || '').slice(0, 200), t: Date.now() };
      try { writeAtomic(notesFile, JSON.stringify(notes, null, 1)); } catch {}
      if (r.changes && r.changes !== '没改') add('learn', `心得：${r.changes}`);
    }
    remember(p);
  }

  // ---- 请教：她睡前好奇的事交给另一个模型（默认反重力 gemini-4-neon），后台写回信，第二天带给她 ----
  function consultUse(p) {
    const list = p && p.models && p.models.chatConnections ? p.models.chatConnections() : [];
    const want = cfg.consult || {};
    if (want.adapter === 'off') return null;
    const c = list.find(x => x.id === want.adapter) || list.find(x => x.type === 'cli-agy');
    if (!c) return null;
    const model = want.model || (c.type === 'cli-agy' ? 'gemini-4-neon-medium' : '');
    const effort = want.adapter === c.id && EFFORTS.includes(want.effort) ? want.effort : '';
    return { conn: c, use: { adapter: c.id, model, ...(effort ? { effort } : {}) }, from: fromName(c, model) };
  }
  function fromName(c, model) {
    const m = /gemini-\d+(?:\.\d+)?-([a-z]+)/i.exec(model || '');
    return m ? m[1][0].toUpperCase() + m[1].slice(1) : (c.name || '朋友');
  }
  function saveLetter() { try { writeAtomic(letterFile, JSON.stringify(letter, null, 1)); } catch {} }
  async function consult(p, q, date, dayT, context) {
    const u = consultUse(p);
    if (!u) { add('learn', `好奇的事：${q}（没有能请教的连接：在「星露谷」设置里选一个）`); return; }
    letter = { t: Date.now(), date, q, a: '', from: u.from, pending: true };
    const t0 = Date.now(); consulting = { pet: p.id, provider: u.use.adapter };
    saveLetter(); add('learn', `好奇的事：${q}（去问 ${u.from}）`); push();
    try {
      const r = await p.models.llm('chat', {
        use: u.use, label: 'stardew-consult', schema: CONSULT_SCHEMA, maxTokens: 1200,
        system: `${p.name}在玩电子游戏《星露谷物语》（Stardew Valley）。她每天睡前会写下一件今天最感兴趣、想弄明白的事。你是她见多识广的朋友，给她写一封简短的回信。` +
          '用中文，口吻亲切自然；先直接回答，再补一两个有意思的细节或能用上的建议。和游戏有关的按 1.6 版本说，物品、人物用游戏简体中文版的名字。拿不准的就说拿不准，别编。',
        messages: [{ role: 'user', content: `她的问题：${q}${context ? `\n\n她现在的情况：${context}` : ''}` }],
      });
      letter = { ...letter, a: String((r && r.answer) || '').trim().slice(0, 800), pending: false };
      add('learn', `${u.from} 回信：${letter.a}`);
    } catch (e) {
      letter = { ...letter, pending: false, error: String(e.message || e).slice(0, 200) };
      add('err', `问 ${u.from} 没问成：${letter.error}`);
    }
    const ms = Date.now() - t0; consultUsage.ms += ms; letter.ms = ms;
    setTimeout(() => { if (consulting && consulting.provider === u.use.adapter) consulting = null; }, 2000);   // 用量事件可能晚一拍到
    saveLetter();
    try {
      const all = days(), d = all.find(x => x.t === dayT);
      if (d) { d.answer = letter.a || ''; d.from = u.from; writeAtomic(daysFile, JSON.stringify(all, null, 1)); }
    } catch {}
    try { if (letter.a && api.memory) api.memory.log(p, '请教回信', `${date} 好奇「${q}」，${u.from} 回信：${letter.a}`, { max: 30 }); } catch {}
    push();
  }
  // 回信带到她拿到它之后的那一整天，晚上写日记时也带上让她接着说；写完日记就算看过了（used），不再带
  function letterText() {
    if (!letter || letter.pending || !letter.a || letter.used) return '';
    return `\n\n你${letter.date ? `（${letter.date}）` : ''}睡前好奇的「${letter.q}」，${letter.from} 回信说：${letter.a}`;
  }

  function stopRun(why) {
    running = false; status = '';
    if (why) add('sys', why);
    client.time('run').catch(() => {});
    client.stop().catch(() => {});
    push();
  }

  return {
    view,
    open: () => { deliver(); api.openWindow({ id: 'stardew', page: 'stardew.html', title: '星露谷', width: 960, height: 740, minWidth: 560, minHeight: 480 }); setTimeout(() => { push(); if (!timer) tick(); }, 300); },
    start: () => {
      if (!pet()) return { ok: false, text: '桌面上没有角色' };
      cleanOldMemory();
      running = true; failStreak = 0; retryAt = 0; lastFail = ''; status = '开始了';
      if (!dayLog.length) dayKey = null;   // 停之前那天还没写日记：留着 dayKey，天亮后照常先写那天的日记
      client.time(cfg.timeMode).catch(() => {});
      client.events(0).then(ev => { seenEvent = ev.last || 0; }).catch(() => {});
      add('sys', `${pet().name}开始玩星露谷`);
      schedule(50); push(); return view();
    },
    stop: () => { stopRun('停下了'); return view(); },
    say: text => { const t = String(text || '').trim().slice(0, 200); if (!t) return view(); userNote = t; add('user', t); nextAskAt = 0; push(); return view(); },
    setCfg: patch => {
      const p = patch || {};
      for (const k of ['pet', 'model', 'bubble', 'learn', 'indicator']) if (k in p) cfg[k] = p[k];
      if ('url' in p && String(p.url || '').trim()) { cfg.url = String(p.url).trim(); client = D.makeClient(cfg.url); conn = { ok: false, text: '还没连', hello: null }; }
      if ('effort' in p) cfg.effort = EFFORTS.includes(p.effort) ? p.effort : '';
      if ('perMinute' in p) cfg.perMinute = Math.max(1, Math.min(30, Number(p.perMinute) || DEFAULTS.perMinute));
      if ('mapRadius' in p) cfg.mapRadius = Math.max(0, Math.min(20, Number(p.mapRadius) || 0));
      if ('timeMode' in p && ['run', 'freeze', 'auto'].includes(p.timeMode)) { cfg.timeMode = p.timeMode; if (running) client.time(cfg.timeMode).catch(() => {}); }
      if ('play' in p) cfg.play = { adapter: String((p.play || {}).adapter || ''), model: String((p.play || {}).model || '') };
      if ('consult' in p) cfg.consult = { adapter: String((p.consult || {}).adapter || '').slice(0, 80), model: String((p.consult || {}).model || '').trim().slice(0, 80), effort: EFFORTS.includes((p.consult || {}).effort) ? p.consult.effort : '' };
      saveCfg(); push(); return view();
    },
    test: async () => { try { const h = await client.health(); conn = { ok: true, text: '连上了', hello: { mod: h.mod, game: h.game, smapi: h.smapi } }; push(); return { ok: true, text: `连上了：星露谷 ${h.game}，SMAPI ${h.smapi}，模组 ${h.mod}${h.ready ? '，在游戏里' : '，在标题画面'}` }; } catch (e) { return { ok: false, text: friendly(e) }; } },
    editNotes: list => { notes = { rev: (notes.rev || 0) + 1, lessons: (Array.isArray(list) ? list : []).map(x => String(x).trim()).filter(Boolean).slice(0, NOTES_MAX), changes: '你改的', t: Date.now() }; try { writeAtomic(notesFile, JSON.stringify(notes, null, 1)); } catch {} remember(); push(); return view(); },
    get active() { return running; },
    // 测试用
    _decide: () => decide(cur), _tick: tick,
  };
};
module.exports.TASK = TASK;
module.exports.DECIDE_SCHEMA = DECIDE_SCHEMA;
