// 爬塔：让桌面上的角色玩《杀戮尖塔2》，或者看你玩、给你出主意。
//
// 两种玩法：
//   她来玩（play）：她操作连着的那个游戏。单人局就是她自己爬；多人联机局里她是你的队友（她要有自己的游戏客户端）。
//   你玩她看（advise）：她只读画面，到关键的时候说两句、出主意；你点「照做」程序才替你操作，不点就当没听见。
//
// 每秒读一次画面（本机接口，不花钱）。只有画面变了、轮到自己、没在等队友时才问模型；
// 战斗里一次让她把这回合要出的牌按顺序写好，程序一张张出（出完一张手牌编号会变，按牌名找回来），画面变了就停下重新问。
//
// 判断模型（用户 2026-11-14："我希望能调用 Jev 模型，然后让 AI 自己来添加记忆并调试 Jev 模型"）：
//   打开「选择题交给判断模型」后，选牌、地图、篝火、事件、遗物这几种画面整理成选项交给判断模型（Jev）打分，挑最高的（choice.js）。
//   打完一局她复盘：看这局的结果和判断模型每次怎么选的，改写「心得」（她自己的经验，以后每次想的时候都带上）
//   和每种画面给判断模型的说明（等于在调 Jev）。每改一次存一版，窗口里能看、能改、能退回上一版。
//
// 找思路（research.js）：她拿不准时、输了之后、或者你点「找思路」，在后台让 Gemini（能联网搜索的连接）查攻略，
//   查到的在后台合并进心得。不占「她在想」，不挡出牌。
//
// 她自己写的工具（tools.js）：复盘时她可以写 / 改小段 JavaScript，每次画面变了在隔离环境里跑，结果放进她下次想的提示里。
//   用户 2026-11-14 选了自动启用（cfg.toolApproval = 'auto'），窗口里能看代码、停用、删除。
// 怪物图鉴（bestiary.js）：程序记下每个敌人每回合的意图、血量、特性，按敌人分条；打这个敌人时才带给她，复盘和找思路会补打法笔记。
const fs = require('fs');
const path = require('path');
const { writeAtomic } = require('../../../src/core/safe');
const S = require('./sts2');
const A = require('./sts2agent');
const makeIntuition = require('./intuition');
const C = require('./choice');
const Q = require('./quick');
const makeResearch = require('./research');
const makeBestiary = require('./bestiary');
const makeTools = require('./tools');
const L = require('./lessons');
const { makeLedger } = require('./ledger');

// 底层模组（用户 2026-11-25 选的）：默认 STS2-Agent（游戏 v0.113 以上，能接 AlphaDefect 直觉），STS2MCP 留着可切回。两个各记各的地址
const BACKENDS = { sts2agent: { name: 'STS2-Agent', url: A.DEFAULT_URL, make: u => A.makeClient(u) }, sts2mcp: { name: 'STS2MCP', url: S.DEFAULT_URL, make: u => S.makeClient(u) } };
const DEFAULTS = { backend: 'sts2agent', urls: { sts2agent: A.DEFAULT_URL, sts2mcp: S.DEFAULT_URL }, intuition: { ...makeIntuition.DEFAULTS }, url: A.DEFAULT_URL, pet: 'main', mode: 'play', advise: 'key', model: 'chat', effort: '', effortMonster: '', perMinute: 8, delay: 1200, bubble: true, keepGoing: false, character: '', jev: false, learn: true, search: { adapter: '', model: '' }, play: { adapter: '', model: '' }, searchAuto: true, searchPerRun: 3, tools: true, toolApproval: 'auto', indicator: true, ascension: '' };

// 爬塔单独的努力度（用户 2026-11-26「只想爬塔用中档」）：同一个连接和模型，只换努力度；不设就跟「模型」页一样
// 普通小怪战可以再单设一档（用户 2026-11-26「普通小怪战改用低档」），精英、Boss 和其他画面还用上面那档
const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
// 爬塔单独用的连接和模型（用户 2026-11-27：「把小克爬塔用的模型改成 agycli 的 gemini neon」）：不改她平时聊天的模型。
// 模型名自带努力度的（反重力的 gemini-4-neon-medium 这种），按爬塔的努力度换掉名字后面的努力度
const TIER = /-(low|medium|high|xhigh)$/;
function effortUseOf(cfg, p, room) {
  const effort = (room === 'monster' && cfg.effortMonster) || cfg.effort;
  const own = cfg.play && cfg.play.adapter ? cfg.play : null;
  if (own) {
    let model = String(own.model || '');
    if (effort && TIER.test(model) && /^(low|medium|high|xhigh)$/.test(effort)) model = model.replace(TIER, `-${effort}`);
    return { use: { adapter: own.adapter, model, ...(effort ? { effort } : {}) } };
  }
  if (!effort || !p.models) return {};
  const role = cfg.model === 'idle' ? (p.models.isSet('idle') ? 'idle' : 'chat') : (p.models.isSet('chat') ? 'chat' : 'idle');
  if (!p.models.isSet(role)) return {};
  const c = p.models.cfg(role);
  return { use: { adapter: c.adapter, model: c.model, effort } };
}
const LOG_MAX = 300;
const KEY_TYPES = new Set(['card_reward', 'map', 'shop', 'fake_merchant', 'event', 'rest_site', 'relic_select', 'treasure', 'card_select', 'bundle_select', 'elite', 'boss']);
const ALL_ACTIONS = [...new Set([...Object.values(S.BY_STATE).flat(), 'undo_end_turn'])];

const STEP = {
  type: 'object', additionalProperties: false, required: ['action', 'index', 'target', 'option'],
  properties: {
    action: { type: 'string', enum: ALL_ACTIONS, description: '动作名，只能用「现在能做的动作」里的' },
    index: { type: 'integer', description: '编号：出牌写手牌编号，药水写 slot，奖励 / 地图 / 事件 / 商店 / 选牌写画面上的 index；不需要写 -1' },
    target: { type: 'string', description: '出牌或用药水要选的敌人 entity_id（比如 JAW_WORM_0）；不用选留空' },
    option: { type: 'string', description: 'menu_select 写要点的菜单项；水晶球写 big / small 或格子 "x,y"；其他留空' },
  },
};
const DECIDE_SCHEMA = {
  type: 'object', additionalProperties: false, required: ['say', 'mood', 'plan', 'actions', 'question'],
  properties: {
    say: { type: 'string', description: '想对用户说的一句话（用你自己的口吻，1~40 字）；不用每次都说，没什么好说的留空' },
    question: { type: 'string', description: '真的拿不准、想查一下攻略或思路时写下要查的问题（比如「铁甲战士第一幕该优先拿哪些牌」「这个精英怎么打」），会在后台联网查，查到的以后想的时候能看到；这次还是要照常写 actions。不用查就留空' },
    mood: { type: 'string' },
    plan: { type: 'string', description: '你的打算和理由，简单写（60 字内）' },
    actions: { type: 'array', maxItems: 12, items: STEP, description: '按顺序要做的动作。战斗里把这回合想出的牌按顺序写好，最后写 end_turn；其他画面一般写一步' },
  },
};
const END_SCHEMA = {
  type: 'object', additionalProperties: false, required: ['say', 'mood', 'diary'],
  properties: {
    say: { type: 'string', description: '这一局结束时想对用户说的话（1~60 字）' },
    mood: { type: 'string' },
    diary: { type: 'string', description: '记进你日记的一句话：这局怎么样、记住了什么（60 字内）' },
  },
};

// 复盘时有「和直觉的对照」才加的一段要求：让她拿对照当证据，自己找出是哪条心得、哪种习惯让她选错的
const AUDIT_TASK = '\n还有一段「和直觉的对照」：先看哪一类画面丢得最多、常见的分歧是哪几种，再看代价最大的那几步当时的局面，想想你当时为什么那样选，是哪条心得、哪句给判断模型的说明或者哪种习惯让你那样选的。直觉自己打这个难度能赢六七成，分歧集中、丢得多的地方多半是你这边出了偏差：和它反着来、这局又吃了亏的心得和说明（比如总绕开精英、只挑防御牌、该收手还硬出牌）要改掉或删掉。新心得写你从这些局面里自己看懂的道理（什么局面该怎么做、为什么）；你仍然觉得直觉不对的地方可以坚持，在 changes 里说一句理由。牌和敌人在这一段里写的是内部英文 ID。';
// 几种画面固定带的一句（用户 2026-11-26：「捡遗物只检查和其他遗物或卡牌的配合」「选牌的时候一定要考虑不捡卡的选项」）
const RELIC_HINT = '拿遗物只看一件事：它和你现有的遗物、牌组有没有配合或者冲突。没有冲突就拿，别的不用多想。';
const HINTS = {
  rewards: `这个画面的金币、有空位时的药水、选牌奖励，程序会替你点开，你只管剩下的。药水栏满且奖励里有药水时，比较新药水和身上的药水：想换就先 discard_potion 扔掉一瓶（程序会自动领新的），不换就 proceed。${RELIC_HINT}`,
  treasure: RELIC_HINT, relic_select: RELIC_HINT,
  card_reward: '「不拿牌（跳过）」是正式的选项，每次都要和这几张牌一起比：拿了会不会让牌组变慢、变臃肿，抽到关键牌的机会变少？比不过「不拿」就跳过。',
};
// 选牌画面上遗物多给的按钮（佩尔之翼的「献祭」、重掷）：告诉她有这个按钮、怎么按
const altHint = s => { const al = (s && s.state_type === 'card_reward' && (s.card_reward || {}).alts) || []; return al.length ? `\n这个画面除了拿牌和跳过，还有遗物多给的按钮：${al.map(a => `「${a.label}」（动作 card_reward_alt，index 写 ${a.index}）`).join('、')}。它做什么看那件遗物的说明，要和拿牌、跳过放在一起比。` : ''; };
const NOTES_MAX = L.PER_CAT * 4;   // 心得最多几条：构筑 / 战斗 / 路线 / 通用每类最多 L.PER_CAT 条
const REVIEW_SCHEMA = {
  type: 'object', additionalProperties: false, required: ['say', 'mood', 'diary', 'lessons', 'jev', 'changes', 'enemy_notes', 'tools'],
  properties: {
    ...END_SCHEMA.properties,
    lessons: { type: 'array', maxItems: NOTES_MAX, items: { type: 'string' }, description: `更新后的完整心得（每类最多 ${L.PER_CAT} 条，每条一句话、具体可用）。每条开头写类别：「构筑：」（拿牌、遗物、删牌、升级、商店、整副牌的方向）、「战斗：」（出牌顺序、目标、格挡、药水）、「路线：」（地图怎么走、篝火休息还是升级、事件），比如「路线：血量低于 40% 别走精英」；三类都通用的才不写类别。做决定时只会带上对应那一类。保留还有用的旧心得，合并重复的，删掉被这局证明不对的；没什么新东西就照抄旧的` },
    jev: { type: 'object', additionalProperties: false, required: C.TYPES, description: '每种画面给判断模型的新说明（它只看这段说明和局面给选项打分）。觉得它这局在这种画面选得不好就改写得更具体；不用改的留空字符串', properties: Object.fromEntries(C.TYPES.map(t => [t, { type: 'string' }])) },
    changes: { type: 'string', description: '这次改了什么、为什么（给用户看，80 字内）；什么都没改写「没改」' },
    tools: { type: 'array', maxItems: 2, description: '想新写或修改的小工具（没有就空数组）。工具是一段 JavaScript 函数体，每次画面变了跑一次：能用 state（这个画面的原始数据，和游戏接口给的一样）和 memory（这个工具自己的小本子，对象），要 return { text, memory }：text（300 字内）会在你下次想的时候给你看，memory 存起来下次再给它。只能用普通的 JS 运算（没有 require、网络、文件、定时器、eval），每次最多 200 毫秒。用来记录、统计、算东西帮你做决定，比如数每个敌人每回合打多少、记这局拿过的牌、算这回合能挡多少。改旧工具就用同样的名字', items: { type: 'object', additionalProperties: false, required: ['name', 'purpose', 'code'], properties: { name: { type: 'string' }, purpose: { type: 'string', description: '这个工具干什么（一句话）' }, code: { type: 'string', description: '函数体，比如：memory.n = (memory.n || 0) + 1; return { text: "看过 " + memory.n + " 个画面", memory };' } } } },
    enemy_notes: { type: 'array', maxItems: 6, description: '更新怪物图鉴：这局遇到的敌人里值得记的。看图鉴里的「出招统计」总结它跨回合的出招规律，写下机制和打法；没有就空数组', items: { type: 'object', additionalProperties: false, required: ['enemy', 'pattern', 'mechanic', 'note'], properties: {
      enemy: { type: 'string', description: '敌人名字（照图鉴里的写）' },
      pattern: { type: 'string', description: '跨回合的出招规律，一句话（比如「第 1 回合上负面，之后攻击 3×2 和重击交替」）；看不出来留空' },
      mechanic: { type: 'string', description: '要注意的机制（比如「死了一只，另一只吃尸体加 4 力量」）；没有留空' },
      note: { type: 'string', description: '打法（比如「两只一起压血，别先打死一只」）；没有留空' } } } },
  },
};

module.exports = function makeGame(api) {
  const dir = api.syncDir('spire');           // 往期记录（跟着同步）
  const cfgFile = path.join(api.dataDir, 'config.json');
  for (const d of [dir, api.dataDir]) fs.mkdirSync(d, { recursive: true });
  const histFile = path.join(dir, 'history.json');
  const notesFile = path.join(dir, 'notes.json'), notesHist = path.join(dir, 'notes-history.json');   // 心得和判断模型的说明（跟着同步），旧版本
  const readJson = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } };
  const emptyNotes = () => ({ rev: 0, lessons: [], jev: {}, changes: '', t: 0 });
  let notes = { ...emptyNotes(), ...readJson(notesFile, {}) };
  const saveNotes = (next, why) => {
    const old = readJson(notesHist, []); old.push(notes);
    try { writeAtomic(notesHist, JSON.stringify(old.slice(-20), null, 1)); } catch {}
    notes = { rev: (notes.rev || 0) + 1, lessons: L.cap((next.lessons || []).map(L.norm).filter(Boolean)), jev: Object.fromEntries(C.TYPES.map(t => [t, String((next.jev || {})[t] || '').trim().slice(0, 600)]).filter(([, v]) => v)), changes: String(why || '').slice(0, 300), t: Date.now() };
    try { writeAtomic(notesFile, JSON.stringify(notes, null, 1)); } catch (e) { api.log('心得没存上', e.message); }
    remember();
  };
  const bestiary = makeBestiary(path.join(dir, 'bestiary.json'));   // 怪物图鉴（跟着同步）
  const tools = makeTools({ file: path.join(dir, 'tools.json'), cfg: () => cfg, log: t => add('sys', t) });   // 她写的工具（跟着同步）
  let toolFp = '';
  const instrOf = t => notes.jev[t] || C.DEFAULT_INSTR[t];
  // 复盘和找思路都会改心得：排队轮流改，不会互相覆盖
  let notesLock = Promise.resolve();
  const withNotes = fn => { const r = notesLock.then(fn); notesLock = r.catch(() => {}); return r; };
  const ledger = makeLedger();   // 这局账本（每层血量、局外选择、牌组），复盘用
  let gutTop = '';               // 现在这个画面直觉的第一选择（记进账本）
  let gutView = null;            // 现在这个画面直觉的前三（给直播间的状态栏看）：{ fp, top: [{ label, p }] }
  let rw = { key: '', skips: 0, asked: '' };   // 这一层奖励画面的小本子：跳过了几次选牌、上次让她想时还剩哪些要想的（quick.js）
  let noAutoFp = '';             // 这个画面照直觉直接做没做成：改成让她自己想
  // 读不到楼层（半截画面）时不清零：清了会把刚跳过的卡再点开一次（2026-11-27 真局 16 层，直觉因此断了 4 分钟）
  const rwOf = s => { const key = s && s.run && s.run.floor != null ? `${s.run.act}-${s.run.floor}` : ''; if (key && rw.key !== key) rw = { key, skips: 0, asked: '' }; return rw; };
  let jevLog = [];   // 这局判断模型每次怎么选的（复盘用）
  let cfg = { ...DEFAULTS };
  try {
    const old = JSON.parse(fs.readFileSync(cfgFile, 'utf8'));
    cfg = { ...DEFAULTS, ...old, urls: { ...DEFAULTS.urls, ...(old.urls || {}) }, intuition: { ...DEFAULTS.intuition, ...(old.intuition || {}) } };
    // 以前的设置只有一个地址（STS2MCP 的）：记成 STS2MCP 的地址，底层换成默认的 STS2-Agent
    const was = old.backend || 'sts2mcp';
    if (old.url && !(old.urls || {})[was] && BACKENDS[was]) cfg.urls[was] = old.url;
    if (!old.backend) cfg.backend = 'sts2agent';
  } catch {}
  if (!BACKENDS[cfg.backend]) cfg.backend = 'sts2agent';
  cfg.mode = 'play';   // 用户 2026-11-25：爬塔就是她自己玩，不要「你玩她看 / 出主意」
  cfg.url = cfg.urls[cfg.backend] || BACKENDS[cfg.backend].url;
  const saveCfg = () => { try { writeAtomic(cfgFile, JSON.stringify(cfg, null, 2)); } catch (e) { api.log('设置没存上', e.message); } };
  const intuition = makeIntuition({ cfg: () => cfg.intuition, dataDir: api.dataDir, log: t => add('sys', t) });
  let client = null;
  const useBackend = () => {
    client = BACKENDS[cfg.backend].make(cfg.url);
    if (client.backend === 'sts2agent') client.onAct = (before, body) => { if (running && cfg.mode === 'play') intuition.observe(before, body); };
  };
  useBackend();
  const gutOn = () => !!(cfg.intuition && cfg.intuition.on && client.backend === 'sts2agent' && cfg.mode === 'play' && !client.mp);
  // 作弊模式（用户 2026-11-25）：开局先在后台用种子推演出一条通关路线，再照着一步步走；推演没找到或者路线断了，她就自己打
  const cheatOn = () => gutOn() && !!cfg.intuition.cheat;
  // 双人局推演（用户 2026-11-25）：双人局没有直觉，改成在选牌、商店画面拿她自己的牌组单人试打，比较选项
  // 单人局「想一想」：精英、Boss 战前和选牌、商店时，拿她现在的牌组在引擎里用新的随机试打（不是这局的种子，不算作弊）
  const thinkOn = () => gutOn() && !cheatOn() && cfg.intuition.think !== false;
  const duoOn = () => !!(cfg.intuition && cfg.intuition.on && client.backend === 'sts2agent' && cfg.mode === 'play' && client.mp);

  let running = false, timer = null, busy = false, calling = null, cur = null, curFp = '', lastFp = '', actFp = '', actAt = 0, decidedFp = '', prevType = '', prevRound = 0;
  // 同一层接着一段对话（用户 2026-11-14：「每打完一局或每一层再开新对话」）：这一层里前几步的局面（简版）和她的回答带上，换层、换局重开
  // 每一层一段对话（用户 2026-11-14：每层打完压缩一次）。Claude Code 精简模式下同一层接着同一段对话（session），
  // 前面的话都在缓存里，只发新的画面；换层时把上一层压成一两句（她每步写的打算 + 做了什么），记进 past，下一层开新对话时带上。
  // 别的连接没有 session，就照旧把这一层前面几步（简版）当成对话记录带上。
  let convo = { key: '', turns: [], steps: 0, session: { id: '' } }, past = [];
  const CONVO_MAX = 10;   // 最多带前面几步
  const PAST_MAX = 8;     // 压缩后的前几层，最多带几层
  const squeeze = c => {
    if (!c.turns.length) return '';
    const plans = [...new Set(c.turns.map(t => t.plan).filter(Boolean))], acts = c.turns.flatMap(t => t.acts || []);
    const [act, floor] = c.key.split('-');
    return `第 ${act} 幕第 ${floor} 层：${plans.join('；').slice(0, 220)}${acts.length ? `（做了：${acts.slice(-6).join('、').slice(0, 160)}）` : ''}`;
  };
  const newFloor = key => { const line = squeeze(convo); if (line) { past.push(line); if (past.length > PAST_MAX) past.shift(); } convo = { key, turns: [], steps: 0, session: { id: '' } }; };
  let embarked = false;   // 她刚点了「出发」：接下来读到的新一局是从头开始的，直觉可以从第一步跟
  let ascFp = '', ascWarned = false;   // 开局设进阶：同一个画面只设一次；模组不支持只提醒一次
  let phase = '';   // 她在干什么：think（语言模型在想）/ judge（判断模型在挑）/ act（照着做）/ review（复盘）；空 = 等着
  let conn = { ok: false, text: '还没连', hello: '' }, status = '', proposal = null, failStreak = 0, lastFail = '', userNote = '', overFp = '', runInfo = null;
  const log = [], aiTimes = [], usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, calls: 0, cost: 0, unknown: false, searches: 0 };
  const win = () => api.window('spire');
  const pets = () => api.pets.list().filter(p => p.alive);
  const pet = () => pets().find(p => p.id === cfg.pet) || pets().find(p => p.isMain) || pets()[0] || null;
  // 她在游戏里说的话也广播出去（直播插件开着「联动爬塔」时会念给观众听）
  const emit = (ev, data) => { try { if (api.emit) api.emit(ev, data); } catch {} };
  const add = (kind, text, extra) => {
    log.push({ t: Date.now(), kind, text: String(text || ''), ...extra }); if (log.length > LOG_MAX) log.splice(0, log.length - LOG_MAX);
    if (kind === 'say') { const p = pet(); emit('spire:say', { pet: p ? p.id : '', text: String(text || ''), mood: (extra && extra.mood) || '' }); }
  };
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  // 直播时不等她把话说完再出手（用户 2026-11-27）：游戏照常玩，说话那边自己一句一句排

  const research = makeResearch({
    models: () => { const p = pet(); return p && p.models && p.models.searchConnections ? p.models : null; }, cfg: () => cfg,
    getNotes: () => notes, saveNotes, withNotes, add, push: () => push(),
    // 查到的东西提到了图鉴里的敌人：第一条思路记进那个敌人的打法笔记
    onFound: item => { for (const n of bestiary.names()) if (n && item.q.includes(n) && item.tips[0] && bestiary.addNote(n, item.tips[0])) add('learn', `图鉴：${n} 记了一条打法`); }, onUsage: n => { usage.searches += n || 0; }, maxLessons: NOTES_MAX,
  });

  api.on('model-fallback', f => { if (calling && f.pet === calling) add('sys', `${f.from} 额度用完了，接下来用 ${f.to}（订阅额度）`); });
  api.on('usage', u => {
    if (!(u.role === 'spire-search' || (calling && u.pet === calling))) return;
    usage.input += u.input || 0; usage.output += u.output || 0; usage.cacheRead += u.cacheRead || 0; usage.cacheWrite += u.cacheWrite || 0; usage.calls++;
    const c = api.costOf(u.model, u.input || 0, u.output || 0, undefined, { read: u.cacheRead, write: u.cacheWrite });
    if (c == null) usage.unknown = true; else usage.cost += c;
  });

  const history = () => { try { return JSON.parse(fs.readFileSync(histFile, 'utf8')); } catch { return []; } };
  // 插件记忆：心得、最近几局、复盘也写进她自己的记忆（设置「角色与记忆」→「插件记忆」能看，聊天时她读得到）。
  // 心得的原本还是 notes.json（大家共用、跟着同步），这里是给她看的一份
  function remember(p = pet(), recap = '') {
    if (!p || !api.memory) return;
    try {
      const mine = history().filter(x => !x.pet || x.pet === p.name), n = L.count(notes.lessons);
      if (!mine.length && !notes.lessons.length && !recap) return;   // 还没玩过：不建空页
      const best = mine.reduce((b, x) => (!b || (x.act || 0) * 100 + (x.floor || 0) > (b.act || 0) * 100 + (b.floor || 0) ? x : b), null);
      const line = x => `${new Date(x.t).toLocaleDateString('zh-CN')} ${x.character || '?'} 第 ${x.act || '?'} 幕第 ${x.floor || '?'} 层${x.died ? '倒下' : '结束'}${x.mp ? '（双人）' : ''}`;
      if (recap) api.memory.log(p, '复盘', recap, { max: 20 });
      api.memory.note(p, {
        keywords: ['爬塔', '杀戮尖塔', '尖塔', 'Spire'],
        brief: mine.length || notes.lessons.length ? `《杀戮尖塔2》玩过 ${mine.length} 局${best ? `，最远到 ${best.character || '?'} 第 ${best.act || '?'} 幕第 ${best.floor || '?'} 层` : ''}；心得 ${notes.lessons.length} 条（构筑 ${n.构筑}、战斗 ${n.战斗}、路线 ${n.路线}、通用 ${n.通用}）` : '',
        sections: [{ title: '心得', items: notes.lessons }, { title: '最近几局', items: mine.slice(-15).reverse().map(line) }],
      });
    } catch (e) { api.log('插件记忆没写上', e.message); }
  }
  setTimeout(() => remember(), 8000);   // 开程序时把已有的心得同步过去一次（桌宠窗口要先起来）

  function view() {
    const p = pet();
    return {
      cfg, running, busy, status, indicator: indicator(), conn: { ...conn, mp: client.mp, url: client.url, backend: client.backend, backendName: BACKENDS[cfg.backend].name }, intuition: intuition.view(), proposal, usage, userNote,
      calling: calling && (pets().find(x => x.id === calling) || {}).name,
      pet: p ? { id: p.id, name: p.name, avatar: p.avatar() } : null,
      pets: pets().map(x => ({ id: x.id, name: x.name, avatar: x.avatar() })),
      game: cur ? summary(cur) : null, log: log.slice(-150), history: history().slice(-20).reverse(),
      research: research.view(),
      playConns: (() => { const p = pet(); return p && p.models && p.models.chatConnections ? p.models.chatConnections() : []; })(),
      bestiary: bestiary.list().slice(0, 60),
      tools: tools.list(),
      notes: { ...notes, counts: L.count(notes.lessons), defaults: C.DEFAULT_INSTR, canUndo: readJson(notesHist, []).length > 0 }, judgeSet: !!(p && p.models && p.models.isSet && p.models.isSet('judge')),
    };
  }
  function summary(s) {
    const pl = s.player || {};
    return {
      type: s.state_type, screen: s.menu_screen || '', act: s.run && s.run.act, floor: s.run && s.run.floor, ascension: s.run && s.run.ascension,
      character: pl.character || '', hp: pl.hp, maxHp: pl.max_hp, gold: pl.gold, block: pl.block, energy: pl.energy, maxEnergy: pl.max_energy,
      relics: (pl.relics || []).map(r => r.name), potions: (pl.potions || []).map(x => x.name),
      hand: S.isCombat(s) ? (pl.hand || []).map(c => ({ name: c.name, cost: c.cost, ok: c.can_play !== false, up: !!c.is_upgraded })) : null,
      enemies: S.isCombat(s) ? ((s.battle || {}).enemies || []).map(e => ({ name: e.name, hp: e.hp, maxHp: e.max_hp, block: e.block, intent: (e.intents || []).map(i => `${i.type}${i.label ? ' ' + i.label : ''}`).join(' ') })) : null,
      players: client.mp ? (s.players || []).map(x => ({ character: x.character, hp: x.hp, maxHp: x.max_hp, local: !!x.is_local, alive: x.is_alive !== false })) : null,
      waiting: S.waiting(s),
    };
  }
  // 状态牌（用户 2026-11-14："爬塔模式下，在屏幕上显示正在爬塔的AI，把她的当前状态用几个状态指示来表示出来，例如思考中之类的"）
  // 几盏灯：想（语言 / 判断模型）、出手（照着做）、等（等画面 / 等队友 / 歇一下）、查攻略（后台）、复盘；再加一句现在的状态和这局的进度
  function indicator() {
    const recentErr = log.length && log[log.length - 1].kind === 'err' && Date.now() - log[log.length - 1].t < 8000;
    const st = phase === 'judge' ? 'think' : phase || (!running ? (cfg.mode === 'advise' && windowOpen() ? 'idle' : 'off') : recentErr ? 'error' : 'wait');
    if (st === 'off') return null;
    const TEXT = { think: '思考中', judge: '判断模型在挑', act: '出手中', review: '复盘中' };
    const text = TEXT[phase] || (st === 'error' ? '刚才没做成' : status || (cfg.mode === 'advise' ? '在看你玩' : '等画面'));
    const g = cur ? summary(cur) : null, b = cur && cur.battle, inFight = !!(cur && S.isCombat(cur));
    const place = g && g.floor ? `第 ${g.act || '?'} 幕 · ${g.floor} 层` : '';
    const stats = g && g.floor ? [g.gold != null ? `💰 ${g.gold}` : '', inFight && b && b.round ? `回合 ${b.round}` : '', inFight && g.energy != null ? `⚡ ${g.energy}` : ''].filter(Boolean) : [];
    return {
      title: cfg.mode === 'advise' ? '看你爬塔' : client.mp ? '双排爬塔' : '爬塔', state: st, text, place,
      hp: g && g.maxHp ? [g.hp || 0, g.maxHp] : null, stats,
      tags: research.busy ? ['查攻略'] : [],
      sub: [place, g && g.maxHp ? `❤ ${g.hp}/${g.maxHp}` : '', ...stats].filter(Boolean).join(' · '),
    };
  }
  let shownOn = null, shownKey = '';
  // 直播间（plugins/live 的 room 页）也要这几盏灯和直觉的前三：变了就发 spire:status
  function showIndicator() {
    const p = pet(), full = indicator(), ind = cfg.indicator ? full : null, gut = gutView && gutView.fp === curFp ? gutView.top : null;
    const key = JSON.stringify(ind) + JSON.stringify(full) + JSON.stringify(gut) + (p ? p.id : '');
    if (key === shownKey) return;
    shownKey = key;
    emit('spire:status', { pet: p ? p.id : '', running, ind: full, gut });
    if (shownOn && (!p || shownOn.id !== p.id) && shownOn.activity) { try { shownOn.activity(null); } catch {} }
    shownOn = p;
    if (p && p.activity) { try { p.activity(ind); } catch {} }
  }
  const push = () => { const w = win(); if (w) w.send('spire', view()); showIndicator(); };
  const schedule = ms => { clearTimeout(timer); timer = setTimeout(tick, ms); };
  const windowOpen = () => { const w = win(); return !!(w && w.isOpen); };

  let emitted = { t: 0, running: null };
  async function tick() {
    timer = null;
    if (!running && !windowOpen()) return;          // 没在玩、窗口也关了：不读
    try {
      const s = await client.state();
      if (!conn.ok) { conn = { ok: true, text: '连上了', hello: await client.hello().catch(() => '') }; }
      cur = s; lastFp = curFp; curFp = S.fingerprint(s);
      if (gutOn() && running) intuition.sync(client.raw, { canStartFresh: embarked });
      // 画面变了、开始/停下了、或者隔了 15 秒：告诉直播现在的局面（2026-11-26 彩排：开播前就停在奖励画面，画面一直没变，直播三分钟都以为她没在玩）
      if (curFp !== lastFp || running !== emitted.running || Date.now() - emitted.t > 15e3) { const p = pet(); emitted = { t: Date.now(), running }; emit('spire:state', { pet: p ? p.id : '', running, mode: cfg.mode, game: summary(s) }); }
      try { bestiary.observe(s, S.isCombat(s)); } catch (e) { api.log('图鉴没记上', e.message); }
    } catch (e) {
      const was = conn.ok; conn = { ok: false, text: friendly(e), hello: '' };
      if (was) add('sys', `和游戏断开了：${conn.text}`);
      push(); return schedule(running ? 3000 : 5000);
    }
    let r; try { r = await step(); } catch (e) { add('err', e.message); api.log('爬塔出错', e.stack || e.message); }
    // 画面稳下来、和上次跑工具时不一样：在后台跑一遍她的工具（不等结果）
    if (r !== 'unsettled' && cfg.tools && cur && curFp !== toolFp) { toolFp = curFp; tools.onState(cur).catch(() => {}); }
    if (r !== 'unsettled') {   // 画面还在变时不记「上一个画面」，不然「你玩她看」会错过刚换到的关键画面
      prevType = cur ? cur.state_type : prevType;
      if (cur && S.isCombat(cur)) prevRound = (cur.battle || {}).round || 0; else prevRound = 0;
    }
    // 敌人回合、画面在变、等游戏反应时也读勤一点：回合一轮到她就能接上（2026-11-27 真局：每回合第一步要等 4.6–5.7 秒，大半是 1 秒一读）
    push(); schedule(running ? (r === 'cheat' || r === 'waiting' || r === 'unsettled' || Date.now() < fastUntil ? 400 : 1000) : 2500);
  }

  async function step() {
    const s = cur;
    if (s.run && s.player) runInfo = { act: s.run.act, floor: s.run.floor, ascension: s.run.ascension, character: s.player.character, hp: s.player.hp, maxHp: s.player.max_hp, mp: client.mp };
    if (running && cfg.mode === 'play') ledger.onState(s, client.raw);
    if (s.state_type === 'game_over' && overFp !== curFp && running) { overFp = curFp; return gameOver(s); }
    if (!running) { status = conn.ok ? '' : conn.text; return; }
    if (busy) return;
    // 结算画面记完结果以后只管回主菜单，不交给模型（2026-11-27 真局：STS2-Agent 先要「继续」一次才出「回主菜单」，画面指纹没变，
    // 回主菜单那一步落到了模型手里；它写的动作名不对，连错三次就停下了，没接着开下一局）
    if (s.state_type === 'game_over' && cfg.mode === 'play') {
      if (Date.now() < overRetryAt) return 'waiting';
      overRetryAt = Date.now() + 3000; status = '回主菜单';
      const res = await client.act({ action: 'menu_select', option: 'main_menu' }).catch(e => ({ ok: false, text: e.message }));
      if (res.ok) add('act', '回主菜单');
      return 'waiting';
    }
    // 全屏玩游戏时桌宠会自动进免打扰（真游戏 2026-11-14：塔2 全屏一开，她就停住了）。爬塔本来就是要她在游戏里玩，
    // 所以全屏自动的免打扰不算；只有你自己按的免打扰（老板键、菜单）才停
    // 直播这类插件开的免打扰（why 是 plugin:…）、单独打开插件窗口时的免打扰（standalone）也不算：直播时她照样爬塔
    if (api.quiet && api.quiet() && !(api.quietWhy && /^(fullscreen|plugin:|standalone)/.test(String(api.quietWhy() || '')))) { status = '免打扰中，先停着'; return; }
    if (cfg.indicator && api.quietWhy && api.quietWhy() === 'fullscreen') { const p = pet(); if (p && !p.visible && p.show) p.show(); }   // 让她站在游戏上面，状态牌看得见
    const w = S.waiting(s); if (w) { status = w; return 'waiting'; }
    // 画面刚变（真游戏切画面时会先读到旧画面或半截画面）：连着两次读到一样的才动手，免得照着旧画面做
    if (curFp !== lastFp) { status = '画面在变，等它停下'; return 'unsettled'; }
    // 刚做完的动作游戏还没反应过来（比如点了「出发」还停在选角色画面）：等它变，最多 6 秒
    if (curFp === actFp && Date.now() - actAt < 6000) { status = '等游戏反应'; return 'unsettled'; }
    // 等了 6 秒画面还是没变：模组说做了，其实没做成（比如药水栏满了还领药水），算一次失败，换个做法
    if (curFp === actFp && actAt) { if (autoFp === curFp) noAutoFp = curFp; actFp = ''; actAt = 0; add('err', '做了但游戏没反应（画面没变）'); fail('上一步游戏说做了，但画面没变，可能没做成'); return; }
    // 开局设进阶（用户 2026-11-14：「我可以在小克那里选择进阶吗」）：要新编译的模组（加了 set_ascension 动作，选角色画面带 ascension / max_ascension）
    if (cfg.mode === 'play' && cfg.ascension !== '' && s.state_type === 'menu' && s.menu_screen === 'character_select') {
      if (!Number.isFinite(Number(s.ascension))) { if (!ascWarned) { ascWarned = true; add('sys', '这个模组还不能设进阶（要用加了 set_ascension 的新模组），这局用游戏里上次选的进阶'); } }
      else {
        const want = Math.max(0, Math.min(Number(cfg.ascension), Number.isFinite(Number(s.max_ascension)) ? Number(s.max_ascension) : Number(cfg.ascension)));
        if (Number(s.ascension) !== want && ascFp !== curFp) {
          ascFp = curFp;
          const res = await client.act({ action: 'set_ascension', ascension: want }).catch(e => ({ ok: false, text: friendly(e) }));
          add(res.ok ? 'act' : 'err', res.ok ? `进阶设成 ${want}` : `进阶没设成：${res.text}`);
          actFp = curFp; actAt = Date.now(); return;
        }
      }
    }
    if (cheatOn() && client.raw && client.raw.run && !['menu', 'game_over', 'unknown'].includes(s.state_type)) { const r = await cheatStep(s); if (r) return r; }
    if (curFp === decidedFp) { status = cfg.mode === 'advise' ? '在看你玩' : '等画面变化'; return; }
    if (Date.now() < retryAt) return;   // 模型刚出错，等一下再问（status 在出错时写好了）
    if (cfg.mode === 'advise' && !shouldAdvise(s)) { decidedFp = curFp; status = '在看你玩'; if (proposal && proposal.fp !== curFp) proposal = null; return; }
    const now = Date.now(); while (aiTimes.length && now - aiTimes[0] > 60000) aiTimes.shift();
    if (aiTimes.length >= cfg.perMinute) { status = '想得太快了，歇一下（每分钟次数上限）'; return; }
    await decide(s, curFp, { advise: cfg.mode === 'advise' });
  }

  // 作弊模式的一步：还没推演就开始推演；推演中就等着；有路线就照路线点。返回空 = 照常让她自己想
  async function cheatStep(s) {
    const v = intuition.cheat();
    if (!v.ready) return null;
    if (v.state === 'idle') {
      if (!intuition.solve(r => {
        if (r.win) { add('sys', `作弊模式：推演了 ${r.tries} 次（${r.secs} 秒）找到一条通关路线，照着走`); if (!v.resolve) add('say', '我已经看到这局通关的路了，跟着走就好～'); }
        else add('sys', `作弊模式：推演了 ${r.tries} 次（${r.secs} 秒）没找到通关路线（最远到第 ${(r.act || 0) + 1} 幕第 ${r.floor} 层）${r.why ? '：' + r.why : ''}，这局她自己打`);
        push();
      })) return null;
      add('sys', v.resolve ? `作弊模式：从这里重新推演（第 ${v.resolve} 次重推，最多 ${cfg.intuition.cheatMinutes || 20} 分钟）` : `作弊模式：先在后台用这局的种子推演（最多 ${cfg.intuition.cheatMinutes || 20} 分钟），找到通关路线再走`);
      status = '作弊：推演中'; return 'cheat';
    }
    if (v.state === 'solving') { status = `作弊：推演中（第 ${v.tries || 0} 次，最远第 ${(v.act || 0) + 1} 幕第 ${v.floor || 0} 层，${v.secs || 0} 秒）`; return 'cheat'; }
    if (v.state !== 'found') return null;
    phase = 'act'; push();
    try {
      const p = await intuition.pick(client.raw);
      if (!p || p.off) return null;
      const res = await client.actRaw(p.body).catch(e => ({ ok: false, text: friendly(e) }));
      add(res.ok ? 'act' : 'err', res.ok ? (p.detour ? `路线断了，先走：${p.label}` : `照路线：${p.label}`) : `照路线没点成（${p.label}）：${res.text}`);
      actFp = curFp; actAt = Date.now(); decidedFp = '';
      status = `作弊：照通关路线走（第 ${v.steps + 1}/${v.route} 步）`;
    } finally { phase = ''; }
    return 'cheat';
  }

  function shouldAdvise(s) {
    if (cfg.advise === 'off') return false;
    const t = s.state_type;
    if (t !== prevType && KEY_TYPES.has(t)) return true;
    if (cfg.advise === 'all' && S.isCombat(s) && ((s.battle || {}).round || 0) !== prevRound) return true;
    return false;
  }

  function promptFor(s, md, advise, gut) {
    const p = pet(), mp = client.mp;
    const who = advise
      ? `用户正在玩电子游戏《杀戮尖塔2》（Slay the Spire 2，卡牌构筑爬塔），你在旁边看着。看懂现在的局面，给用户出个主意：plan 写建议怎么做和为什么，actions 写成具体步骤（用户点「照做」时程序会替他按顺序操作）。不确定就说不确定，别装懂。`
      : mp ? `你在和用户双排《杀戮尖塔2》（Slay the Spire 2，卡牌构筑爬塔）多人联机：你操作你自己的角色，用户是你的队友。注意队友的血量和意图，商量着来；结束回合是投票，大家都结束才会结束。`
        : `你在玩电子游戏《杀戮尖塔2》（Slay the Spire 2，卡牌构筑爬塔），这一局由你自己操作，用户在旁边看你玩。`;
    const task = `${who}\n每次给你游戏现在的画面（文字版，游戏原文可能是英文），你决定接下来做什么，按 JSON 回。\n` +
      `规则：actions 只能用「现在能做的动作」里的；index 用画面上写的编号（出牌用手牌编号，药水用 slot）；要选目标的牌和药水在 target 写敌人的 entity_id。` +
      `战斗里一次把这回合要出的牌按顺序写好（程序出完一张会按牌名找回下一张的编号），能量用完或者不想出了最后写 end_turn。别的画面一般一步。` +
      `主要决策分三类：构筑（拿什么牌和遗物、删牌升级、商店，整副牌往哪个方向走）、战斗（出牌顺序、打谁、格挡、药水）、路线（地图怎么走、篝火、事件）。心得也按这三类给你，只给和现在画面有关的那类。\n` +
      `say 是你想对用户说的话，用你自己的口吻，像朋友打游戏时随口说的那样，不用每次都说。别念屏幕上一眼就看得到的事（捡金币、打开奖励）；要做选择、算斩杀、遇到危险的时候才值得说：说说在纠结什么、为什么这么选，偶尔问一句看的人怎么想。` +
      (cfg.character && !advise ? `\n开新局选角色时选 ${cfg.character}。` : '') +
      `\n别点退出游戏、放弃存档、切换存档槽这类菜单。`;
    const cats = L.catsFor(s), mine = L.pick(notes.lessons, cats);
    const recent = log.filter(e => e.kind === 'act' || e.kind === 'plan' || e.kind === 'user').slice(-8).map(e => `- ${e.kind === 'user' ? '用户说：' : ''}${e.text}`).join('\n');
    // 她刚说过的话：别老用同一个口头禅（2026-11-26 直播彩排：4 分钟里说了 4 次「收工」）
    const said = log.filter(e => e.kind === 'say').slice(-6).map(e => `- ${e.text}`).join('\n');
    const content = `现在能做的动作：${S.allowedActions(s, mp).join(', ')}\n\n${S.brief(s, mp)}\n\n游戏画面：\n${String(md || '').slice(0, 14000)}` +
      (recent ? `\n\n刚才：\n${recent}` : '') + (said ? `\n\n你刚说过（say 别重复这些说法和口头禅）：\n${said}` : '') + (lastFail ? `\n\n上一次没做成：${lastFail}（换个做法）` : '') + (userNote ? `\n\n用户刚对你说：${userNote}` : '') +
      (mine.length ? `\n\n你以前打出来的心得（${cats.length ? cats.join('、') + '，加上通用的' : '通用的'}）：\n${mine.map(x => '- ' + x).join('\n')}` : '') +
      (S.isCombat(s) && bestiary.hint(s) ? `\n\n怪物图鉴（你以前记下的，这场的敌人）：\n${bestiary.hint(s)}` : '') +
      (cfg.tools && tools.hint() ? `\n\n你的工具算出来的：\n${tools.hint()}` : '') +
      (research.hint() ? `\n\n你刚查到的攻略思路：\n${research.hint()}` : '') +
      (gut ? `\n\n${gutText(gut)}` : '') +
      (HINTS[s.state_type] && !advise ? `\n\n${HINTS[s.state_type]}${altHint(s)}` : '') +
      `\n\n${advise ? '你的建议？' : '轮到你了。'}`;
    return { task, content, p };
  }

  async function ask(p, opts, ph = 'think') {
    const { room, ...rest } = opts || {};
    busy = true; calling = p.id; phase = ph; push();
    try { const r = await p.actAs({ useChat: cfg.model !== 'idle', label: 'spire', ...effortUseOf(cfg, p, room), ...rest }); aiTimes.push(Date.now()); return r; }
    catch (e) { add('err', `${p.name}：${e.message}`); aiTimes.push(Date.now()); return null; }
    finally { busy = false; calling = null; phase = ''; }
  }

  // 直觉（AlphaDefect 网络）：问一下这一步的前几个选项；没开、跟不上、超时都当没有
  // 默认信直觉（用户 2026-11-26 在「小克出手时该多大程度参考直觉」里选的）：2026-11-26 重放她的 6 局，直觉有七成以上把握的步子她只照做了六成，
  // 按网络的估值每局丢掉的差不多是开局的全部期望。所以直觉有把握的地方默认照做，要改得说出它没算到的具体东西；拿主意的还是她。设置里关掉就和以前一样只当参考
  const trustOn = () => !(cfg.intuition && cfg.intuition.trust === false);
  const TRUST = '直觉自己打这个难度能赢六七成，比你最近的成绩好得多，所以默认照它的来。它把握在七成以上的那一步，只有你能指出它没算到的具体东西（比如这回合能斩杀、不挡这回合会死、它点的牌其实打不出来）才改，在 plan 里写清楚改了哪一步、为什么；心得和它不一样不算理由。它把握不到五成的地方几个选项差不多，你自己拿主意。';
  const MP_LIVE_NOTE = '以上是单人强化学习网络按你自身状态算出的参考（看不到队友手牌、意图和协作）：出牌顺序、单卡强度和路线框架很有参考价值，但若队友能帮你补伤、挡伤、上易伤或已投了别的路线，请结合队友情况自行拿主意。';
  const gutText = g => g.mpLive ? `${g.text}\n${MP_LIVE_NOTE}`
    : g.duo && !g.gut ? `${g.text}\n这只是参考，你自己拿主意；和推演最好的不一样的话，在 plan 里说一句为什么。`
      : `${g.duo ? g.text : `你的直觉（一个打了很多局的强化学习网络；百分比是它觉得该这么走的把握）：\n${g.text}`}\n${trustOn() ? TRUST + (g.duo ? '想一想试打出来的结果和直觉不一样时，算一条具体理由。' : '') : '直觉只是参考，你自己拿主意；和直觉不一样的话，在 plan 里说一句为什么。'}`;
  async function gutFor(s, fp) {
    if (duoOn() && running) {
      const piles = S.isCombat(s) && client.piles ? await client.piles().catch(() => null) : null;
      const live = await intuition.adviseLive(client.raw, fp, { room: s.state_type, piles }).catch(e => { api.log('联机直觉出错', e.message); return null; });
      if (live && live.text && gutShown !== 'mp:' + fp) {
        gutShown = 'mp:' + fp;
        add('gut', live.line ? `单人直觉参考（这回合）：${live.line.map(t => `${t.label || '?'} ${Math.round(t.p * 100)}%`).join(' → ')}` : `单人直觉参考：${live.top.map(t => `${t.label || '?'} ${Math.round(t.p * 100)}%`).join('；')}`);
      }
      const trial = await trialFor(s, fp, false);
      if (live && trial) return { ...trial, top: live.top, line: live.line, skip: live.skip, value: live.value, gut: true, mpLive: true, text: `单人直觉参考（强化学习网络按当前局面算出，未计入队友协作）：\n${live.text}\n\n${trial.text}` };
      if (live) return { ...live, duo: true, gut: true, mpLive: true, text: `单人直觉参考（强化学习网络按当前局面算出，未计入队友协作）：\n${live.text}` };
      return trial;
    }
    if (!gutOn() || !running) return null;
    const think = thinkOn() && makeIntuition.thinkHere(cfg.intuition, s.state_type, client.raw) ? await trialFor(s, fp, true) : null;
    let g = null;
    try {
      g = await intuition.advise(client.raw, fp);
      if (g && g.text && gutShown !== fp) { gutShown = fp; add('gut', g.line ? `直觉这回合：${g.line.map(t => `${t.label || '?'} ${Math.round(t.p * 100)}%`).join(' → ')}` : `直觉：${g.top.map(t => `${t.label || '?'} ${Math.round(t.p * 100)}%`).join('；')}`); }
    } catch (e) { api.log('直觉出错', e.message); g = null; }
    if (!think) return g;
    return { ...think, top: g && g.top, line: g && g.line, gut: !!(g && g.text), text: think.text + (g && g.text ? `\n\n你的直觉（一个打了很多局的强化学习网络；百分比是它觉得该这么走的把握）：\n${g.text}` : '') };
  }
  // 拿她现在的牌组在引擎里试打：联机局的推演，和单人局的「想一想」（solo）
  async function trialFor(s, fp, solo) {
    const word = solo ? '想一想' : '推演';
    try {
      if (S.isCombat(s) && ['elite', 'boss'].includes(s.state_type)) {
        if (!fightAsked.has(s.state_type + ':' + (s.run && s.run.floor))) { fightAsked.add(s.state_type + ':' + (s.run && s.run.floor)); status = `${solo ? '想一想' : '战前推演'}：拿自己的牌组试打这一场`; push(); }
        const g = await intuition.duoFight(client.raw, s.state_type, pr => { status = `${solo ? '想一想' : '战前推演'}中（${pr.secs} 秒）`; push(); }, { solo });
        if (g && gutShown !== 'fight:' + g.encounter + (s.run && s.run.floor)) { gutShown = 'fight:' + g.encounter + (s.run && s.run.floor); add('gut', `${word}：${g.text.split('\n').slice(1).map(l => l.replace(/^- /, '')).join('；')}`); }
        return g;
      }
      if (!makeIntuition.duoOptions(client.raw).length) return null;
      status = `${word}中：拿自己的牌组试打各个选项`; push();
      const g = await intuition.duo(client.raw, fp, pr => { status = `${word}中（${pr.done}/${pr.of} 个选项，${pr.secs} 秒）`; push(); }, { solo });
      if (g && gutShown !== 'trial:' + fp) { gutShown = 'trial:' + fp; add('gut', `${word}：${g.text.split('\n').slice(1).map(l => l.replace(/^- /, '')).join('；')}`); }
      return g;
    } catch (e) { api.log(`${word}出错`, e.message); return null; }
  }
  let gutShown = '';
  const fightAsked = new Set();

  // 不用想的步子（用户 2026-11-26：「商店先点开再开始思考」「除非有金币负面的道具，否则捡金币不用思考；有空格的时候捡药剂也是；
  // 捡遗物只检查和其他遗物或卡牌的配合。选牌的时候，先把牌点开，再进行思考」）。做了返回 true
  const quickOn = () => cfg.mode === 'play' && cfg.quick !== false;
  async function quick(s, fp) {
    const qk = Q.doneKey(s, fp, s.state_type === 'rewards' ? rwOf(s) : null);   // 跳过选牌回来的奖励画面算新的一步
    if (!quickOn() || quickFp === qk) return false;   // 同一个画面只替她做一次：做了画面没变就交给她自己想
    const raw = client.raw, av = raw && Array.isArray(raw.available_actions) ? raw.available_actions : null;
    const rawStep = async (body, done, failed) => {
      phase = 'act'; push();
      try {
        const res = await client.actRaw(body).catch(e => ({ ok: false, text: friendly(e) }));
        add(res.ok ? 'act' : 'err', res.ok ? done : `${failed}：${res.text}`);
        quickFp = qk;
        if (!res.ok) return false;
        actFp = fp; actAt = Date.now(); decidedFp = ''; failStreak = 0; lastFail = ''; fastUntil = Date.now() + 3000;
        return true;
      } finally { phase = ''; }
    };
    if (client.backend === 'sts2agent' && av && ['shop', 'fake_merchant'].includes(s.state_type) && s.shop && s.shop.is_open === false && av.includes('open_shop_inventory')) return rawStep({ action: 'open_shop_inventory' }, '先打开货架看看', '货架没打开');
    // 手里没有能出的牌、也没有能喝的药水：只能结束回合，不用想（用户 2026-11-27：「有时候直觉100%的选项她也会愣神几秒」，
    // 真局 HA0PLY9VSNX2 里这种回合她还想了 12 秒）
    if (!client.mp && client.backend === 'sts2agent' && Q.onlyEndTurn(s, raw)) return rawStep({ action: 'end_turn' }, '没有能出的牌了，结束回合', '结束回合没点成');
    const q = Q.reward(s, rwOf(s));
    if (!q) return false;
    if (q.think) { rw.asked = q.think; return false; }
    decidedFp = fp; quickFp = qk; gutTop = ''; fastUntil = Date.now() + 3000;
    await execute([q.step], s);
    return true;
  }
  let quickFp = '', fastUntil = 0, modelFails = 0, retryAt = 0, overRetryAt = 0;   // fastUntil：刚替她做了一步不用想的，这几秒读画面读勤一点；modelFails / retryAt：模型连着出错几次、下次什么时候再问

  // 直觉很有把握就直接照做（用户 2026-11-26：「大概 90% 以上的直觉，就停顿 0.4 秒后直接按直觉选，不用思考」）。
  // 2026-11-26 重放她的 6 局：直觉最看好的那一步平均把握 87%，一半以上的步子在 97% 以上，九成以上把握的占 64%。做了返回 true
  const autoAt = () => { const v = Number((cfg.intuition || {}).autoAt); return Number.isFinite(v) ? v : makeIntuition.DEFAULTS.autoAt; };
  const autoOn = () => gutOn() && !cheatOn() && autoAt() > 0 && autoAt() <= 1;
  async function autoGut(s, fp) {
    if (!autoOn() || !running || noAutoFp === fp || s.state_type === 'rewards' || s.state_type === 'menu') return false;
    let g = null;
    try { g = await intuition.advise(client.raw, fp, { lineBelow: autoAt() }); } catch (e) { api.log('直觉出错', e.message); return false; }
    const t = g && g.top && g.top[0];
    if (!t || !t.body || !(Number(t.p) >= autoAt())) return false;
    const label = t.label || '?', pc = Math.round(t.p * 100);
    gutView = { fp, top: g.top.slice(0, 3).map(x => ({ label: String(x.label || '?'), p: Math.round((x.p || 0) * 100) })) }; showIndicator();   // xiaoke-local only: live room status bar (gutView is from the OBS room branch)
    status = `直觉 ${pc}%：${label}`; phase = 'act'; push();
    try {
      await sleep(Math.max(0, Math.min(5000, Number((cfg.intuition || {}).autoDelay ?? 400))));
      if (!running) return true;
      const res = await client.actRaw(t.body).catch(e => ({ ok: false, text: friendly(e) }));
      add(res.ok ? 'gut' : 'err', res.ok ? `直觉 ${pc}%，直接照做：${label}` : `照直觉没点成（${label}）：${res.text}`);
      if (!res.ok) { noAutoFp = fp; return false; }
      if (t.skip) rwOf(s).skips++; else if (t.body.action === 'skip_reward_cards') rwOf(s).alt = true;
      ledger.pick(s, `${label}（直觉 ${pc}%，直接照做）`, '');
      actFp = fp; actAt = Date.now(); decidedFp = ''; autoFp = fp; failStreak = 0; lastFail = ''; fastUntil = Date.now() + 3000;
      return true;
    } finally { phase = ''; }
  }
  let autoFp = '';   // 上一次照直觉直接做时的画面：做了画面没变的话，这个画面改成让她自己想

  async function decide(s, fp, { advise = false, manual = false } = {}) {
    const p = pet(); if (!p) { status = '桌面上没有角色'; return; }
    const ch = C.build(s);
    if (ch && ch.direct) {   // 只有一条路：不用问模型
      decidedFp = fp;
      if (advise) { proposal = { fp, plan: '这里只有一个能选', actions: [ch.direct], text: describe(ch.direct, s), manual }; status = '出了个主意'; return; }
      return execute([ch.direct], s);
    }
    // 不用想的步子（用户 2026-11-26）：商店先点开；金币、有空位时的药水直接领；选牌奖励先点开，到了选牌画面再想
    if (!advise && !manual && await quick(s, fp)) return;
    // 直觉九成以上把握：停一下直接照做，不问模型
    if (!advise && !manual && await autoGut(s, fp)) return;
    // 奖励画面不给直觉：网络训练时金币和没坏处的遗物是引擎自动领的，它对「先领哪个」没学过（2026-11-26 重放：224 次里它几乎从不选「领金币」）
    const gut = (ch && ch.direct) || s.state_type === 'rewards' ? null : await gutFor(s, fp);
    gutTop = gut && gut.top && gut.top[0] ? `${gut.top[0].label || '?'} ${Math.round(gut.top[0].p * 100)}%` : '';
    gutView = gut && gut.top && gut.top.length ? { fp, top: gut.top.slice(0, 3).map(t => ({ label: String(t.label || '?'), p: Math.round((t.p || 0) * 100) })) } : null; showIndicator();
    if (ch && cfg.jev && !manual && await byJudge(p, s, fp, ch, advise, gut)) return;
    let md = ''; try { md = await client.state({ markdown: true }); } catch {}
    const { task, content } = promptFor(s, md, advise, gut);
    const ckey = s.run ? `${s.run.act}-${s.run.floor}` : '';
    if (!ckey || ckey !== convo.key) newFloor(ckey);
    const history = [...(past.length ? [{ role: 'user', content: `（这一局前面几层，压缩过的）\n${past.join('\n')}` }, { role: 'assistant', content: '{"plan":"记住了"}' }] : []),
      ...convo.turns.flatMap(t => [{ role: 'user', content: t.q }, { role: 'assistant', content: t.a }])];
    status = `${p.name}在想…`; push();
    const r = await ask(p, { task, content, schema: DECIDE_SCHEMA, sayKeys: ['say', 'plan'], lite: true, history, session: ckey ? convo.session : undefined, room: s.state_type });   // 每一步只带人设，不带她的重点记忆（省 token）；复盘时带全
    // 记进这一层的对话：局面只留简版（完整画面太长），回答留打算和做了什么
    if (r && ckey) {
      const acts = (Array.isArray(r.actions) ? r.actions : []).slice(0, 12).map(a => describe(a, s));
      convo.turns.push({ q: `（之前的局面）\n${S.brief(s, client.mp)}`, a: JSON.stringify({ plan: r.plan || '', say: r.say || '', actions: acts }), plan: String(r.plan || '').trim(), acts });
      // 超了一次去掉一半（不是每步挪一格）：前面的对话不变，提示缓存才接得上
      if (convo.turns.length > CONVO_MAX) convo.turns.splice(0, convo.turns.length - Math.ceil(CONVO_MAX / 2));
      // 一层里走了很多步（长的精英、Boss 战）：对话太长每步读缓存也不少，每 10 步重开一次，带上简版的前 10 步
      if (++convo.steps % CONVO_MAX === 0) convo.session = { id: '' };
    }
    decidedFp = fp; const note = userNote; userNote = '';
    // 模型出错（命令行偶尔报错、网络抖一下）：过一会儿在同一个画面再问，不能一直等画面变（2026-11-27 真局：反重力报了一次
    // 「failed to start conversation」，她在第 37 层干等了 24 分钟）。连着出错 4 次才停下
    if (!r) {
      lastFail = ''; if (note) userNote = note;
      modelFails++; decidedFp = '';
      if (modelFails >= 4) { running = false; modelFails = 0; retryAt = 0; status = ''; add('sys', `${p.name}的模型连着 4 次没回出来，先停下了。看看模型设置，再按「开始」`); return; }
      retryAt = Date.now() + 10000 * modelFails;
      status = `${p.name}没回出来，${10 * modelFails} 秒后再问一次`; return;
    }
    modelFails = 0; retryAt = 0;
    const say = String(r.say || '').trim(), plan = String(r.plan || '').trim();
    if (String(r.question || '').trim()) research.ask(r.question, S.brief(s, client.mp));   // 后台去查，这次照常做
    const actions = Array.isArray(r.actions) ? r.actions.slice(0, 12) : [];
    if (say) { add('say', say, { name: p.name, avatar: p.avatar(), mood: r.mood }); if (cfg.bubble) p.say(say, r.mood); }
    if (advise) {
      proposal = actions.length || plan ? { fp, plan, actions, text: actions.map(a => describe(a, s)).join(' → '), manual } : null;
      if (plan) add('plan', plan, { name: p.name, advice: true });
      status = proposal ? '出了个主意' : '在看你玩';
      return;
    }
    if (plan) add('plan', plan, { name: p.name });
    await execute(actions, s);
  }

  // 选择题交给判断模型：按名字回概率，挑最高的。出错或回答对不上就返回 false，改用语言模型
  async function byJudge(p, s, fp, ch, advise, gut) {
    const gutBlock = !gut ? ''
      : gut.mpLive ? `${gut.text}\n以上是单人网络按你自身状态算出的参考（看不到队友手牌、意图和协作），请结合队友情况自行拿主意。`
        : gut.duo && !gut.gut ? `${gut.text}\n这只是参考，请自行判断。`
          : (gut.duo ? gut.text : `直觉（强化学习网络）的看法：\n${gut.text}`) + (trustOn() && (!gut.duo || gut.gut) ? '\n直觉自己打这个难度能赢六七成：它把握在七成以上的选项，除非眼前局面有它没算到的具体情况，否则就选它；说明和经验同它不一样不算理由。它把握不到五成时照说明和经验来。' : '');
    const state = C.buildState(s, client.raw, {
      mp: client.mp,
      gutBlock,
      lessons: L.pick(notes.lessons, L.catsForChoice(ch.type)),
      hint: (HINTS[ch.type] || '') + altHint(s),
      toolsHint: cfg.tools ? tools.hint() : '',
      researchHint: research.hint(),
      userNote,
    });
    status = `${p.name}在用判断模型挑…`; busy = true; calling = p.id; phase = 'judge'; push();
    let ans = null;
    try { ans = await p.models.judge(state, { pick: { type: 'choice', instructions: instrOf(ch.type), options: ch.options.map(o => o.label) } }); }
    catch (e) { add('err', `判断模型：${e.message}（这次改用语言模型）`); }
    finally { busy = false; calling = null; phase = ''; aiTimes.push(Date.now()); }
    const r = ans && C.pick(ch, ans.pick);
    if (!r) { if (ans) add('err', '判断模型的回答对不上选项（这次改用语言模型）'); return false; }
    decidedFp = fp;
    const top = Object.entries(r.probs).map(([k, v]) => [k, Number(v)]).filter(([, v]) => Number.isFinite(v)).sort((a, b) => b[1] - a[1]).slice(0, 3);
    const pct = v => `${Math.round(v * 100)}%`;
    add('jev', `判断模型选了：${r.option.label}（${pct(r.p)}）${top.length > 1 ? `\n其他：${top.filter(([k]) => k !== r.option.label).map(([k, v]) => `${k.slice(0, 30)} ${pct(v)}`).join('；')}` : ''}`);
    jevLog.push({ type: ch.type, floor: s.run && s.run.floor, hp: s.player && `${s.player.hp}/${s.player.max_hp}`, chosen: r.option.label, p: Math.round(r.p * 100), others: top.filter(([k]) => k !== r.option.label).map(([k, v]) => `${k} ${pct(v)}`) });
    if (jevLog.length > 80) jevLog.shift();
    if (advise) { proposal = { fp, plan: `判断模型：选 ${r.option.label}（${pct(r.p)}）`, actions: [r.option.step], text: describe(r.option.step, s), manual: false }; status = '出了个主意'; return true; }
    await execute([r.option.step], s);
    return true;
  }

  // 照顺序做；画面换了就停（战斗里出牌不算换）
  async function execute(actions, s0) {
    phase = 'act'; push();
    try { return await runSteps(actions, s0); } finally { phase = ''; push(); }
  }
  async function runSteps(actions, s0) {
    if (!actions.length) { add('sys', '她没说要做什么'); return fail('没给动作'); }
    let s = s0, done = 0;
    const hand0 = ((s0.player || {}).hand) || [];
    for (let i = 0; i < actions.length; i++) {
      const a = { ...actions[i] };
      if (i > 0) {
        await sleep(cfg.delay);
        try { s = await client.state(); } catch (e) { add('err', friendly(e)); break; }
        if (s.state_type !== s0.state_type || (s.menu_screen || '') !== (s0.menu_screen || '') || S.waiting(s)) break;
        if ((a.action === 'play_card' || a.action === 'combat_select_card') && S.isCombat(s0) === S.isCombat(s)) {
          const j = S.reindexCard(hand0, (s.player || {}).hand, a.index);
          if (j < 0) { add('sys', `手里已经没有${(hand0.find(c => c.index === a.index) || {}).name || '那张牌'}了，后面的先不出`); break; }
          a.index = j;
        }
      }
      // 能量不够的牌先跳过（模型常把费用算错，真游戏会报 EnergyCostTooHigh），接着做后面的（比如结束回合）
      if (a.action === 'play_card' && S.isCombat(s)) {
        const pl = s.player || {}, c = (pl.hand || []).find(x => x.index === a.index), cost = c ? Number(c.cost) : NaN;
        if (c && Number.isFinite(cost) && Number.isFinite(Number(pl.energy)) && cost > Number(pl.energy)) { add('sys', `能量不够，${c.name} 先不出`); continue; }
      }
      if (a.action === 'menu_select' && /^embark$/i.test(String(a.option || ''))) embarked = true;
      const q = S.toRequest(a, s, client.mp);
      if (q.error) { add('err', q.error); if (!done) return fail(q.error); break; }
      const res = await client.act(q.body).catch(e => ({ ok: false, text: friendly(e) }));
      add(res.ok ? 'act' : 'err', `${describe(a, s)}${res.ok ? '' : '：' + res.text}`);
      if (!res.ok) { if (!done) return fail(`${describe(a, s)}：${res.text}`); break; }
      done++; actFp = S.fingerprint(s); actAt = Date.now();
      if (a.action === 'skip_card_reward') rwOf(s).skips++;
      if (a.action === 'card_reward_alt') rwOf(s).alt = true;
      if (a.action === 'discard_potion') rwOf(s).asked = '';
      if (cfg.mode === 'play') ledger.pick(s, describe(a, s), i === 0 ? gutTop : '');
    }
    if (!done) return fail('能做的都跳过了');
    failStreak = 0; lastFail = '';
  }
  function fail(why) {
    lastFail = why; decidedFp = ''; failStreak++;
    if (failStreak >= 3) { running = false; failStreak = 0; status = ''; add('sys', '连着三次没做成，先停下了。看看游戏里是不是有要手动点的东西，再按「开始」'); }
  }

  // 一步写成人话（记录里看的）
  function describe(a, s) {
    const pl = (s && s.player) || {};
    const card = (pl.hand || []).find(c => c.index === a.index);
    const enemy = ((s && s.battle) || {}).enemies ? s.battle.enemies.find(e => e.entity_id === a.target) : null;
    // 同名的敌人有好几只时标上第几只（真游戏 2026-11-14：四条鳗鱼分不清打的是哪条）
    const same = enemy ? s.battle.enemies.filter(e => e.name === enemy.name) : [];
    const tgt = a.target ? ` → ${enemy ? enemy.name + (same.length > 1 ? `#${same.indexOf(enemy) + 1}` : '') : a.target}` : '';
    switch (a.action) {
      case 'play_card': return `出 ${card ? card.name : `#${a.index}`}${tgt}`;
      case 'end_turn': return '结束回合';
      case 'undo_end_turn': return '撤回结束回合';
      case 'use_potion': return `喝药水 ${((pl.potions || []).find(x => x.slot === a.index) || {}).name || `#${a.index}`}${tgt}`;
      case 'discard_potion': return `扔掉药水 #${a.index}`;
      case 'menu_select': return `点「${a.option}」`;
      case 'choose_map_node': { const n = ((s.map || {}).next_options || []).find(x => x.index === a.index); return `走 ${n ? n.type : '#' + a.index}`; }
      case 'select_card_reward': { const c = ((s.card_reward || {}).cards || []).find(x => x.index === a.index); return `拿 ${c ? c.name : '#' + a.index}`; }
      case 'skip_card_reward': return '这次不拿牌';
      case 'card_reward_alt': { const x = ((s.card_reward || {}).alts || []).find(y => y.index === a.index); return `按「${x ? x.label : '#' + a.index}」`; }
      case 'claim_reward': { const it = ((s.rewards || {}).items || []).find(x => x.index === a.index); return `领 ${it ? it.description || it.type : '#' + a.index}`; }
      case 'choose_event_option': { const o = ((s.event || {}).options || []).find(x => x.index === a.index); return `选「${o ? o.title : '#' + a.index}」`; }
      case 'choose_rest_option': { const o = ((s.rest_site || {}).options || []).find(x => x.index === a.index); return `篝火：${o ? o.name : '选 #' + a.index}`; }
      case 'shop_purchase': { const it = ((s.shop || {}).items || []).find(x => x.index === a.index); return `买 ${it ? `${it.name}（${it.cost} 金）` : '#' + a.index}`; }
      case 'proceed': return '继续往前';
      case 'advance_dialogue': return '接着听对话';
      case 'select_relic': { const r = ((s.relic_select || {}).relics || []).find(x => x.index === a.index); return `拿遗物 ${r ? r.name : '#' + a.index}`; }
      case 'skip_relic_selection': return '这次不拿遗物';
      default: return `${a.action}${a.index >= 0 ? ' #' + a.index : ''}${a.option ? ' ' + a.option : ''}`;
    }
  }

  async function gameOver(s) {
    const info = runInfo || {}, p = pet();
    let recap = '';
    const died = s.player && s.player.hp <= 0;
    bestiary.commit(died ? '这场之后倒下了' : '');
    const result = `${info.character || '?'} 到第 ${info.act || '?'} 幕第 ${info.floor || '?'} 层${died ? '倒下了' : '，这局结束了'}`;
    add('sys', `这局结束：${result}`);
    if (p) {
      const who = `你刚${cfg.mode === 'advise' ? '看用户' : client.mp ? '和用户双排' : '自己'}玩完一局《杀戮尖塔2》。`;
      const base = `结果：${result}\n\n这局最后的记录：\n${log.slice(-30).map(e => '- ' + e.text).join('\n')}`;
      const learn = cfg.learn;
      // 复盘对照（用户 2026-11-26：「我的目标还是提升小克自己的胜率」）：照她这局走过的步子重放，把和直觉不一样、代价最大的几步交给她自己复盘。照通关路线走的局（作弊）不用对照
      let audit = null;
      if (learn && gutOn() && !intuition.cheat().route) {
        status = '复盘对照中…'; push();
        audit = await intuition.audit(pr => { status = `复盘对照中（重放到第 ${pr.floor} 层，${pr.secs} 秒）`; push(); }).catch(() => null);
        if (audit) add('sys', `复盘对照：${audit.decisions} 个要选的地方，和直觉一样 ${audit.agree} 个；直觉很有把握、她却反着选 ${audit.overruled || 0} 次`);
      }
      const r = await withNotes(async () => { const r = learn
        ? await ask(p, { task: `${who}复盘一下：说一句感想，写一句记进日记；再更新你的爬塔心得，并调整给判断模型（Jev，只会按说明给选项打分）的说明，让下一局选得更好。心得按构筑 / 战斗 / 路线三类写（每条开头写类别），想想这局是输在哪一类上；心得和说明都要具体、能照着做，别写空话；没把握的别改。\n先看「这局账本」：血主要掉在哪几层、哪类房间，是哪几个选择（拿牌、跳过、路线、篝火）埋下的祸根，和直觉意见不同的地方事后看谁对。再拿现有心得逐条对照这局：照做了有没有用、没照做出了什么事。最近几局成绩没涨，说明心得多不等于有用：被这局证明没用或者帮不上的删掉，重复的合并，宁可少而准，尽量 20 条以内，最多 30 条。${audit ? AUDIT_TASK : ''}`,
          content: `${base}${ledger.summary() ? `\n\n这局账本：\n${ledger.summary()}` : ''}${audit ? `\n\n${audit.text}` : ''}\n\n最近几局：\n${history().slice(-5).map(h => `- ${h.character} 第 ${h.act} 幕第 ${h.floor} 层${h.died ? ' 倒下' : ''}`).join('\n') || '（这是第一局）'}` +
            `\n\n这局判断模型的选择：\n${jevLog.map(j => `- [${j.type}] 第 ${j.floor} 层 HP ${j.hp}：选了 ${j.chosen}（${j.p}%）${j.others.length ? '；其他 ' + j.others.join('，') : ''}`).join('\n') || '（这局没用判断模型）'}` +
            `\n\n现在的心得：\n${notes.lessons.map(x => '- ' + x).join('\n') || '（还没有）'}` +
            `\n\n现在给判断模型的说明：\n${C.TYPES.map(t => `- ${t}：${instrOf(t)}`).join('\n')}` +
            `\n\n你写的工具（可以改、可以新写，最多 8 个；出错的看错误改）：\n${tools.review() || '（还没有）'}` +
            (bestiary.hint(null, bestiary.recentKeys()) ? `\n\n怪物图鉴（最近遇到的敌人）：\n${bestiary.hint(null, bestiary.recentKeys())}` : ''), schema: REVIEW_SCHEMA, sayKeys: ['say', 'diary', 'changes'] }, 'review')
        : await ask(p, { task: `${who}说一句感想，再写一句记进日记。`, content: base, schema: END_SCHEMA, sayKeys: ['say', 'diary'] }, 'review');
        if (learn && r && Array.isArray(r.enemy_notes)) for (const x of r.enemy_notes.slice(0, 6)) if (x && bestiary.learn(x.enemy, x)) add('learn', `图鉴：${x.enemy}${x.pattern ? ` 规律「${String(x.pattern).slice(0, 40)}」` : ''}${x.mechanic ? ` 机制「${String(x.mechanic).slice(0, 40)}」` : ''}${x.note ? ` 打法「${String(x.note).slice(0, 40)}」` : ''}`);
        if (learn && cfg.tools && r && Array.isArray(r.tools)) for (const x of r.tools.slice(0, 2)) { const res = await tools.propose(x || {}, s); add(res.ok ? 'learn' : 'err', res.text); }
        if (learn && r && Array.isArray(r.lessons)) {
          const jev = { ...notes.jev }; for (const t of C.TYPES) { const v = String((r.jev || {})[t] || '').trim(); if (v) jev[t] = v; }
          const changes = String(r.changes || '').trim() || '没改';
          saveNotes({ lessons: r.lessons, jev }, changes);
          add('learn', `${p.name}复盘（心得第 ${notes.rev} 版，${notes.lessons.length} 条）：${changes}`);
        }
        return r;
      });
      if (r && r.say) { add('say', r.say, { name: p.name, avatar: p.avatar(), mood: r.mood }); if (cfg.bubble) p.say(r.say, r.mood); }
      jevLog = []; ledger.reset();
      // 输了：在后台查查怎么改进（不挡回主菜单、开下一局）
      if (died && learn) research.ask(`${info.character || '这个角色'}在第 ${info.act || '?'} 幕第 ${info.floor || '?'} 层倒下了，这种情况下怎么打得更好`, base.slice(0, 2500), { cooldown: false });
      try { p.noteRoom({ topic: '爬塔', content: `${cfg.mode === 'advise' ? '看用户玩' : client.mp ? '和用户双排' : '自己玩'}《杀戮尖塔2》：${result}。${r && r.diary ? r.diary : ''}`, summary: true }); } catch {}
      recap = `${new Date().toLocaleDateString('zh-CN')} ${result}。${r && r.diary ? r.diary : ''}${r && r.changes ? `（心得改动：${r.changes}）` : ''}`;
    }
    research.newRun(); convo = { key: '', turns: [], steps: 0, session: { id: '' } }; past = []; embarked = false;
    const h = history(); h.push({ t: Date.now(), pet: p ? p.name : '', mode: cfg.mode, mp: client.mp, character: info.character || '', act: info.act || 0, floor: info.floor || 0, died: !!died });
    try { writeAtomic(histFile, JSON.stringify(h.slice(-200), null, 1)); } catch {}
    if (p) remember(p, recap);
    if (cfg.mode === 'play') {
      await sleep(cfg.delay);
      const res = await client.act({ action: 'menu_select', option: 'main_menu' }).catch(e => ({ ok: false, text: e.message }));
      add(res.ok ? 'act' : 'err', res.ok ? '回主菜单' : `回主菜单没成：${res.text}`);
      if (!cfg.keepGoing) { running = false; status = ''; add('sys', '停下了。想再来一局就按「开始」'); }
    }
  }

  function friendly(e) {
    const m = String(e && (e.cause && e.cause.code || e.message) || e);
    const name = BACKENDS[cfg.backend].name;
    if (/ECONNREFUSED|fetch failed/i.test(m)) return `连不上游戏：游戏开着吗？${name} 模组装好、在游戏里打开了吗？${cfg.backend === 'sts2agent' ? '（还在用 STS2MCP 的话，设置里把「底层模组」换回 STS2MCP）' : ''}`;
    if (/timeout|aborted/i.test(m)) return '游戏没回话（超时）';
    // 2026-11-14 在 Mac 上实测：STS2MCP 0.4.0 + 游戏 v0.107.1，进战斗后模组读画面报 MissingMethodException（游戏更新了，模组还没跟上）
    if (/MissingMethodException|Method not found|MissingFieldException|TypeLoadException/i.test(m)) return `${name} 模组和这个游戏版本对不上（读画面时模组自己出错了），要等模组作者更新；游戏本身没事，你可以自己接着玩`;
    return m;
  }

  return {
    view,
    open: () => { api.openWindow({ id: 'spire', page: 'spire.html', title: '爬塔', width: 980, height: 760, minWidth: 560, minHeight: 480 }); setTimeout(() => { push(); if (!timer) tick(); }, 300); },
    start: () => { if (!pet()) return { ok: false, text: '桌面上没有角色' }; running = true; failStreak = 0; modelFails = 0; retryAt = 0; lastFail = ''; research.newRun(); decidedFp = ''; overFp = ''; status = '开始了'; add('sys', cfg.mode === 'advise' ? `${pet().name}开始看你玩` : `${pet().name}开始玩${client.mp ? '（双排）' : ''}`); if (!timer || !busy) schedule(50); push(); return view(); },
    stop: () => { running = false; status = ''; add('sys', '停下了'); push(); return view(); },
    // 你玩她看：现在就问她（不管是不是关键时刻）
    askNow: async () => {
      if (!cur || !conn.ok) return { ok: false, text: conn.text };
      if (busy) return { ok: false, text: '她正在想' };
      await decide(cur, curFp, { advise: true, manual: true });
      push(); return view();
    },
    // 照她的主意做（画面变了就不做了）
    follow: async () => {
      if (!proposal) return { ok: false, text: '没有主意可照做' };
      let s; try { s = await client.state(); } catch (e) { return { ok: false, text: friendly(e) }; }
      if (S.fingerprint(s) !== proposal.fp) { proposal = null; push(); return { ok: false, text: '画面已经变了，这个主意过时了' }; }
      const acts = proposal.actions; proposal = null; add('user', '照她说的做');
      await execute(acts, s); push(); return view();
    },
    dismiss: () => { proposal = null; push(); return view(); },
    say: text => { const t = String(text || '').trim().slice(0, 200); if (!t) return view(); userNote = t; add('user', t); decidedFp = ''; push(); return view(); },
    setCfg: patch => {
      const p = patch || {};
      if ('backend' in p && BACKENDS[p.backend] && p.backend !== cfg.backend) {
        cfg.backend = p.backend; cfg.url = cfg.urls[cfg.backend] || BACKENDS[cfg.backend].url; useBackend(); intuition.reset();
        conn = { ok: false, text: '重新连…', hello: '' }; cur = null; curFp = ''; decidedFp = ''; proposal = null;
        add('sys', `底层模组换成 ${BACKENDS[cfg.backend].name}`);
      }
      if ('url' in p) { try { client.url = p.url || BACKENDS[cfg.backend].url; cfg.url = client.url; cfg.urls = { ...cfg.urls, [cfg.backend]: cfg.url }; conn = { ok: false, text: '重新连…', hello: '' }; } catch (e) { return { ok: false, text: e.message }; } }
      if ('intuition' in p) {
        const x = p.intuition || {}, o = cfg.intuition || {};
        const str = (k, n = 400) => (k in x ? String(x[k] || '').trim().slice(0, n) : o[k] || '');
        const next = { ...makeIntuition.DEFAULTS, ...o, on: 'on' in x ? !!x.on : !!o.on, adDir: str('adDir'), engine: 'engine' in x ? (makeIntuition.ENGINES.includes(x.engine) ? x.engine : '') : o.engine || '', gameDir: str('gameDir'), python: str('python'), dll: str('dll'), dotnet: str('dotnet'),
          topK: 'topK' in x ? Math.max(1, Math.min(5, Math.round(Number(x.topK) || 3))) : o.topK || 3,
          duo: 'duo' in x ? !!x.duo : !!o.duo, duoFights: 'duoFights' in x ? Math.max(1, Math.min(20, Math.round(Number(x.duoFights) || 5))) : o.duoFights || 5,
          think: 'think' in x ? !!x.think : o.think !== false, thinkAt: 'thinkAt' in x ? makeIntuition.THINK_AT.filter(k => [].concat(x.thinkAt || []).includes(k)) : o.thinkAt || makeIntuition.DEFAULTS.thinkAt, thinkShopFights: 'thinkShopFights' in x ? Math.max(1, Math.min(20, Math.round(Number(x.thinkShopFights) || 8))) : o.thinkShopFights || 8, thinkSecs: 'thinkSecs' in x ? Math.max(15, Math.min(300, Math.round(Number(x.thinkSecs) || 60))) : o.thinkSecs || 60,
          autoAt: 'autoAt' in x ? Math.max(0, Math.min(1, Number(x.autoAt) || 0)) : (Number.isFinite(Number(o.autoAt)) ? Number(o.autoAt) : makeIntuition.DEFAULTS.autoAt),
          trust: 'trust' in x ? !!x.trust : o.trust !== false, audit: 'audit' in x ? !!x.audit : o.audit !== false,
          cheat: 'cheat' in x ? !!x.cheat : !!o.cheat, cheatMinutes: 'cheatMinutes' in x ? Math.max(1, Math.min(240, Math.round(Number(x.cheatMinutes) || 20))) : o.cheatMinutes || 20,
          weights: 'weights' in x && x.weights && typeof x.weights === 'object' ? Object.fromEntries(Object.entries(x.weights).map(([k, v]) => [String(k).toUpperCase().slice(0, 40), String(v || '').trim().slice(0, 400)]).filter(([, v]) => v)) : o.weights || {} };
        const moved = ['adDir', 'engine', 'gameDir', 'python', 'dll', 'dotnet'].some(k => next[k] !== o[k]);
        cfg.intuition = next; if (moved || !next.on) intuition.reset();
      }
      if ('pet' in p) cfg.pet = String(p.pet);
      cfg.mode = 'play';
      if ('advise' in p) cfg.advise = ['off', 'key', 'all'].includes(p.advise) ? p.advise : 'key';
      if ('model' in p) cfg.model = p.model === 'idle' ? 'idle' : 'chat';
      if ('effort' in p) cfg.effort = EFFORTS.includes(p.effort) ? p.effort : '';
      if ('effortMonster' in p) cfg.effortMonster = EFFORTS.includes(p.effortMonster) ? p.effortMonster : '';
      if ('perMinute' in p) cfg.perMinute = Math.max(1, Math.min(60, Math.round(Number(p.perMinute) || DEFAULTS.perMinute)));
      if ('delay' in p) cfg.delay = Math.max(0, Math.min(10000, Math.round(Number(p.delay) || 0)));
      if ('toolApproval' in p) cfg.toolApproval = p.toolApproval === 'ask' ? 'ask' : 'auto';
      for (const k of ['bubble', 'keepGoing', 'jev', 'learn', 'tools', 'indicator']) if (k in p) cfg[k] = !!p[k];
      if ('play' in p) { const x = p.play || {}; cfg.play = { adapter: String(x.adapter || '').slice(0, 80), model: String(x.model || '').trim().slice(0, 80) }; }
      if ('search' in p) { const x = p.search || {}; cfg.search = { adapter: String(x.adapter || '').slice(0, 80), model: String(x.model || '').trim().slice(0, 80), effort: EFFORTS.includes(x.effort) ? x.effort : '' }; }
      if ('searchAuto' in p) cfg.searchAuto = !!p.searchAuto;
      if ('searchPerRun' in p) cfg.searchPerRun = Math.max(0, Math.min(10, Math.round(Number(p.searchPerRun) || 0)));
      if ('character' in p) cfg.character = String(p.character || '').trim().slice(0, 40);
      if ('ascension' in p) { const n = String(p.ascension ?? '').trim(); cfg.ascension = n === '' || !Number.isFinite(Number(n)) ? '' : Math.max(0, Math.min(20, Math.round(Number(n)))); ascWarned = false; }
      saveCfg(); if (!timer) schedule(50); push(); return view();
    },
    // 直觉：检查 AlphaDefect 目录、引擎、Python 都准备好了没
    testIntuition: async () => { const r = await intuition.hello().catch(e => ({ ok: false, text: e.message })); push(); return r; },
    test: async () => { try { const h = await client.hello(); const s = await client.state(); conn = { ok: true, text: '连上了', hello: h }; cur = s; curFp = S.fingerprint(s); push(); return { ok: true, text: `${h}（${client.mp ? '多人联机局' : '单人'}，现在在 ${s.state_type}）` }; } catch (e) { conn = { ok: false, text: friendly(e), hello: '' }; push(); return { ok: false, text: conn.text }; } },
    // 心得：看、手动改、退回上一版、清空
    notes: () => ({ ...notes, defaults: C.DEFAULT_INSTR }),
    editNotes: patch => { const p = patch || {}; saveNotes({ lessons: Array.isArray(p.lessons) ? p.lessons : notes.lessons, jev: { ...notes.jev, ...(p.jev || {}) } }, '你手动改的'); add('learn', `你改了心得（第 ${notes.rev} 版）`); push(); return view(); },
    undoNotes: () => {
      const old = readJson(notesHist, []); const prev = old.pop(); if (!prev) return { ok: false, text: '没有更早的版本' };
      notes = prev; try { writeAtomic(notesFile, JSON.stringify(notes, null, 1)); writeAtomic(notesHist, JSON.stringify(old, null, 1)); } catch {}
      add('learn', `心得退回到第 ${notes.rev || 0} 版`); push(); return view();
    },
    resetNotes: () => { saveNotes({ lessons: [], jev: {} }, '清空了'); add('learn', '心得清空了，判断模型的说明恢复默认'); push(); return view(); },
    // 找思路：你在窗口里点的（不受自动查的次数限制）
    research: question => { const r = research.ask(question, cur ? S.brief(cur, client.mp) : '', { auto: false }); push(); return r.ok ? view() : r; },
    // 怪物图鉴：改打法笔记、删一条
    enemyNotes: ({ key, notes: n, mechanics, pattern } = {}) => { if (!bestiary.setNotes(String(key), Array.isArray(n) ? n : [], { mechanics, pattern })) return { ok: false, text: '图鉴里没有这个敌人' }; push(); return view(); },
    toolStatus: ({ name, status } = {}) => { if (!tools.setStatus(String(name), status)) return { ok: false, text: '没有这个工具' }; push(); return view(); },
    toolRemove: name => { tools.remove(String(name)); push(); return view(); },
    removeEnemy: key => { bestiary.remove(String(key)); push(); return view(); },
    get active() { return running; },
  };
};
module.exports.effortUseOf = effortUseOf;   // 测试用
