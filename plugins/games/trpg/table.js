// 跑团桌：一局克苏鲁的呼唤（COC7）。KP 可以是某个角色，也可以是用户；调查员是用户和桌面上的其他角色（几个都行）。
// 骰子全部由程序掷（coc7.js），模型只讲故事、扮演、决定要不要检定。
//
// 一轮怎么走（多个 AI 调查员时）：
//   KP 描述 → 程序掷 KP 要的检定（AI 的直接掷，用户的放进「等你掷」）→ 行动队列：
//     平时：KP 点名的人（没点名就所有人，每轮换一个人先说），用户在队尾；
//     战斗：所有人按敏捷从高到低，用户排在自己敏捷的位置；
//   AI 调查员可以对另一个调查员说话（to），被叫到的会插进队列回一句（每轮最多插两次），队友之间能商量；
//   KP 可以给某个调查员悄悄话（whispers），只有那个人看得到；心理学这类检定可以暗骰（secret），结果只给 KP。
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');
const { writeAtomic } = require('../../../src/core/safe');
const C = require('./coc7');
const { sections } = require('./importer');

const DEFAULTS = { kp: 'main', players: [], userPlays: true, userName: '', userOcc: '私家侦探', userAge: 30, userGender: '', sheetMode: 'standard', pcMode: 'self', model: 'chat', perMinute: 12, maxRounds: 60, era: '1920 年代的美国', theme: '' };
const FULL_MAX = 24000;    // 模组不超过这么多字：每轮整份给 KP；超过：给目录和 KP 要看的小节
const READ_MAX = 16000;    // 长模组每轮给 KP 看的小节总字数
const CHAIN_MAX = 2;       // 每轮 AI 调查员之间最多互相接几次话
const USER = 'user';

const DIFF_ENUM = ['普通', '困难', '极难'];
const KP_SCHEMA = {
  type: 'object', additionalProperties: false, required: ['narration', 'mood', 'checks', 'sanity', 'damage', 'whispers', 'show', 'read', 'combat', 'ask', 'recap', 'newDay', 'memo', 'end', 'epilogue'],
  properties: {
    narration: { type: 'string', description: '这一轮你作为 KP 的描述和 NPC 的台词（30~300 字），所有调查员都看得到' },
    mood: { type: 'string' },
    checks: { type: 'array', description: '要调查员做的技能 / 属性检定；不需要就空数组', items: { type: 'object', additionalProperties: false, required: ['who', 'skill', 'difficulty', 'bonus', 'opposed', 'secret', 'damage', 'reason'], properties: {
      who: { type: 'string', description: '调查员名字' }, skill: { type: 'string', description: '技能或属性名，比如 侦查、聆听、图书馆使用、敏捷、幸运' },
      difficulty: { type: 'string', enum: DIFF_ENUM }, bonus: { type: 'integer', description: '奖励骰个数，惩罚骰写负数，一般是 0' },
      opposed: { type: 'integer', description: '对抗检定时写 NPC 的技能值（比如 NPC 的潜行 50 对调查员的侦查），不是对抗写 0' },
      secret: { type: 'boolean', description: '暗骰：结果只有你知道（心理学、调查员不该知道成败的检定）' },
      damage: { type: 'string', description: '这次检定输了 / 失败了调查员要受的伤（比如怪物攻击：skill 写闪避或格斗(斗殴)，opposed 写怪物的攻击技能，damage 写怪物的伤害 1d6+1d4）；不会受伤留空' },
      reason: { type: 'string' } } } },
    sanity: { type: 'array', description: '理智检定；不需要就空数组', items: { type: 'object', additionalProperties: false, required: ['who', 'loss', 'reason'], properties: {
      who: { type: 'string' }, loss: { type: 'string', description: '成功扣/失败扣，比如 0/1d3、1/1d6、1d4/1d10' }, reason: { type: 'string' } } } },
    damage: { type: 'array', description: '调查员受伤（正数）或治疗（负数，比如急救成功 -1）；不需要就空数组', items: { type: 'object', additionalProperties: false, required: ['who', 'amount', 'reason'], properties: {
      who: { type: 'string' }, amount: { type: 'string', description: '骰子表达式或数字，比如 1d6、1d3+db、-1' }, reason: { type: 'string' } } } },
    whispers: { type: 'array', description: '只给某个调查员看的悄悄话（他一个人发现的线索、私下的感觉）；没有就空数组', items: { type: 'object', additionalProperties: false, required: ['who', 'text'], properties: { who: { type: 'string' }, text: { type: 'string' } } } },
    show: { type: 'array', items: { type: 'string' }, description: '给调查员看的资料图（模组里的图片文件名，地图、信件、手稿）；没有就空数组' },
    read: { type: 'array', items: { type: 'string' }, description: '下一轮你想翻看的模组小节（写目录里的标题，最多 3 个）；不需要就空数组' },
    combat: { type: 'boolean', description: '现在是战斗轮（大家按敏捷顺序行动）就 true' },
    ask: { type: 'array', items: { type: 'string' }, description: '接下来想让哪些调查员行动（写名字）；空数组表示让所有人自由行动。战斗时可以只写这一轮要行动的人（还是按敏捷排）' },
    recap: { type: 'string', description: '公开线索板：调查员们已经知道的线索、去过的地方、要找的人（每条一行，300 字内），所有人都看得到，会整个替换旧的；没变化就照抄上一版' },
    newDay: { type: 'boolean', description: '故事里过了一夜、到了新的一天就 true（每日理智损失重新算，没有重伤的调查员自然恢复 1 点体力）' },
    memo: { type: 'string', description: '你自己的进度笔记，玩家看不到（300 字内：到哪了、给过哪些线索、NPC 和怪物的状态、接下来打算），会整个替换旧笔记' },
    end: { type: 'boolean', description: '这一局结束了就 true' },
    epilogue: { type: 'string', description: '结束时写尾声：每个调查员的结局、真相揭晓（100~400 字）；没结束留空' },
  },
};
const SCENARIO_SCHEMA = {
  type: 'object', additionalProperties: false, required: ['title', 'intro', 'secret'],
  properties: {
    title: { type: 'string', description: '模组名（12 字内）' },
    intro: { type: 'string', description: '给玩家看的开场背景，不剧透（100~250 字）' },
    secret: { type: 'string', description: '只有 KP 知道的资料：真相、关键 NPC 和动机、3~5 条线索在哪、需要的检定、神话元素和数值、几种结局条件（300~1200 字）' },
  },
};
const PC_SCHEMA = {
  type: 'object', additionalProperties: false, required: ['say', 'mood', 'to', 'roll', 'push'],
  properties: {
    say: { type: 'string', description: '你的调查员这一轮说的话、做的事（1~100 字，动作写在括号里）' },
    mood: { type: 'string' },
    to: { type: 'string', description: '这句话主要是对哪个调查员说的（写名字，想听他回答时才写）；对 KP / NPC 说或者自言自语就留空' },
    roll: { type: 'object', additionalProperties: false, required: ['skill', 'difficulty', 'weapon', 'reason'], description: '想主动做检定就写技能名，不需要留空字符串', properties: {
      skill: { type: 'string' }, difficulty: { type: 'string', enum: DIFF_ENUM }, weapon: { type: 'string', description: '攻击时用的武器（卡上有的），不是攻击留空' }, reason: { type: 'string' } } },
    push: { type: 'boolean', description: '孤注一掷：上一次检定失败了、你决定冒更大的风险再试一次时为 true（失败会有严重后果）' },
  },
};
const SHEET_SCHEMA = {
  type: 'object', additionalProperties: false, required: ['name', 'occupation', 'age', 'gender', 'residence', 'birthplace', 'look', 'ideology', 'people', 'place', 'treasure', 'traits', 'background', 'skills', 'interests', 'weapons'],
  properties: {
    name: { type: 'string' }, occupation: { type: 'string', enum: Object.keys(C.OCCUPATIONS) }, age: { type: 'integer' }, gender: { type: 'string' }, residence: { type: 'string' }, birthplace: { type: 'string' },
    look: { type: 'string', description: '形象描述（20~60 字）' }, ideology: { type: 'string', description: '思想与信念' }, people: { type: 'string', description: '重要之人' },
    place: { type: 'string', description: '意义非凡之地' }, treasure: { type: 'string', description: '宝贵之物' }, traits: { type: 'string', description: '特质' },
    background: { type: 'string', description: '背景故事（30~150 字）' },
    skills: { type: 'array', items: { type: 'string' }, description: '本职技能：照职业的本职技能表挑 8 个（「社交」挑魅惑 / 话术 / 恐吓 / 说服之一，「任意」挑你想要的），按重要程度排' },
    interests: { type: 'array', items: { type: 'string' }, description: '另外 4~6 个兴趣技能，按重要程度排' },
    weapons: { type: 'array', items: { type: 'string', enum: Object.keys(C.WEAPONS) }, description: '随身武器（0~2 件）' },
  },
};

// 这个时代能选的职业（有些职业只在 1920 年代或现代有）
const occupationsFor = era => Object.keys(C.OCCUPATIONS).filter(k => { const e = C.OCCUPATIONS[k].era; return !e || (e === 'modern') === C.isModern(era); });

module.exports = function makeTable(api) {
  const dir = api.syncDir('trpg');            // 每一局的记录、导入的模组（跟着同步）
  const modDir = path.join(dir, 'modules');
  const cfgFile = path.join(api.dataDir, 'config.json');
  for (const d of [dir, modDir, api.dataDir]) fs.mkdirSync(d, { recursive: true });
  let cfg = { ...DEFAULTS };
  try { cfg = { ...DEFAULTS, ...JSON.parse(fs.readFileSync(cfgFile, 'utf8')) }; } catch {}
  const saveCfg = () => { try { writeAtomic(cfgFile, JSON.stringify(cfg, null, 2)); } catch (e) { api.log('设置没存上', e.message); } };

  let game = null, timer = null, busy = false, paused = false, endAsked = false, lastError = null, calling = null, callingGame = null, cooldown = 0;
  let kpSnap = null;   // KP 上一轮说话前的样子（「让 KP 重说」用，只放在内存里）
  const aiTimes = [];
  const win = () => api.window('table');
  const pets = () => api.pets.list().filter(p => p.alive);
  const petById = id => pets().find(p => p.id === id);
  const fileOf = id => path.join(dir, String(id).replace(/[^\w]/g, '') + '.json');
  const save0 = g => { try { writeAtomic(fileOf(g.id), JSON.stringify(g, null, 1)); } catch (e) { api.log('这一局没存上', e.message); } };
  const save = () => { if (game) save0(game); };
  // 每条记录、局面变化都广播出去（直播插件开着「联动跑团」时用；暗骰、悄悄话直播那边自己不念）
  const emit = (ev, data) => { try { if (api.emit) api.emit(ev, data); } catch {} };
  const log = (entry, g = game) => { const e = { t: Date.now(), ...entry }; g.log.push(e); emit('trpg:log', { game: g.id, title: g.title, entry: e }); };
  let stateFp = '';
  // 直播联动：主播是这局里的人（KP 或调查员），她在直播里还有游戏里的话没说完，就等她说完再往下跑（用户 2026-11-24）；最多等 60 秒
  let live = { n: 0, since: 0, pet: '' };
  if (api.on) api.on('live:backlog', d => { const n = Number(d && d.n) || 0; live = { n, since: n > 0 ? (live.n > 0 ? live.since : Date.now()) : 0, pet: (d && d.pet) || '' }; if (!n && game && !game.ended && !paused) schedule(300); });
  const liveWait = g => live.n > 0 && (!live.pet || g.kp === live.pet || g.players.some(p => p.id === live.pet)) && Date.now() - live.since < 60e3;
  function emitState(g = game) {
    const d = g ? {
      id: g.id, title: g.title, ended: !!g.ended, phase: g.phase, round: g.round, day: g.day || 1, combat: !!g.combat, recap: g.recap || '',
      kp: g.kp, kpName: g.kp === USER ? '用户' : kpName(g),
      players: g.players.map(p => ({ id: p.id, name: p.sheet ? p.sheet.name : p.name, hp: p.sheet ? p.sheet.hp : null, hpMax: p.sheet ? p.sheet.hpMax : null, san: p.sheet ? p.sheet.san : null, status: p.sheet ? p.sheet.status : [] })),
    } : null;
    const fp = JSON.stringify(d); if (fp === stateFp) return; stateFp = fp;
    emit('trpg:state', d);
  }
  const kpName = g => (g.kp === USER ? '你' : (petById(g.kp) || {}).name || g.kpName || 'KP');
  // 按名字找调查员：先找完全一样的；对不上再模糊找（两个字以上、只对上一个人才算，免得「小」把「小克」「小林」都对上）
  const player = (g, who) => {
    const s = String(who || '').trim().replace(/^[@＠]/, ''); if (!s) return null;
    const exact = g.players.find(p => p.sheet && p.sheet.name === s) || g.players.find(p => p.name === s);
    if (exact) return exact;
    if (/^(你|用户|玩家)$/.test(s)) return g.players.find(p => p.id === USER) || null;
    if (s.length < 2) return null;
    const hits = g.players.filter(p => [p.sheet && p.sheet.name, p.id !== USER && p.name].some(n => n && n.length >= 2 && (n.includes(s) || s.includes(n))));
    return hits.length === 1 ? hits[0] : null;
  };
  // 一段话里提到了哪些调查员（名字两个字以上）
  const mentioned = (g, text, list = g.players) => list.filter(p => [p.sheet && p.sheet.name, p.id !== USER && p.name].some(n => n && n.length >= 2 && text.includes(n)));
  const userPlayer = g => g.players.find(p => p.id === USER);
  const alive = p => p.sheet && !p.sheet.status.some(s => s === '死亡' || s === '昏迷' || s === '永久疯狂');
  const nameOf = (g, id) => { const p = g.players.find(x => x.id === id); return p && p.sheet ? p.sheet.name : id === USER ? '你' : (petById(id) || {}).name || id; };

  // 用量：替这一局说话时产生的 token 算进这一局
  api.on('usage', u => {
    const g = callingGame;
    if (!g || !calling || u.pet !== calling) return;
    g.usage.input += u.input || 0; g.usage.output += u.output || 0;
    const c = api.costOf(u.model, u.input || 0, u.output || 0);
    if (c == null) g.usage.unknown = true; else g.usage.cost += c;
  });

  // 上次没跑完的那一局：打开时接着跑（先暂停，等用户点继续）
  try { const last = list().find(x => !x.ended); if (last) { game = JSON.parse(fs.readFileSync(fileOf(last.id), 'utf8')); paused = true; } } catch {}

  function list() {
    try {
      return fs.readdirSync(dir).filter(f => f.endsWith('.json')).map(f => {
        try { const g = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')); return { id: g.id, title: g.title || '（还在准备）', started: g.started, ended: g.ended, kp: g.kpName, n: g.log.length }; } catch { return null; }
      }).filter(Boolean).sort((a, b) => b.started - a.started).slice(0, 50);
    } catch { return []; }
  }

  // ---------- 模组 ----------
  const modPath = (id, ...p) => path.join(modDir, String(id).replace(/[^\w-]/g, ''), ...p);
  function saveModule({ title, md, images, notes }) {
    const id = Date.now().toString(36);
    fs.mkdirSync(modPath(id, 'images'), { recursive: true });
    fs.writeFileSync(modPath(id, 'module.md'), md);
    for (const im of images) fs.writeFileSync(modPath(id, 'images', im.name), im.data);
    const info = { id, title, chars: md.length, images: images.map(i => i.name), notes, sections: sections(md).length, imported: Date.now() };
    writeAtomic(modPath(id, 'info.json'), JSON.stringify(info, null, 1));
    return info;
  }
  function moduleInfo(id) { try { return JSON.parse(fs.readFileSync(modPath(id, 'info.json'), 'utf8')); } catch { return null; } }
  function modules() {
    try { return fs.readdirSync(modDir).map(moduleInfo).filter(Boolean).sort((a, b) => b.imported - a.imported); } catch { return []; }
  }
  function removeModule(id) { const info = moduleInfo(id); if (!info) return false; fs.rmSync(modPath(id), { recursive: true, force: true }); return true; }
  const moduleText = id => { try { return fs.readFileSync(modPath(id, 'module.md'), 'utf8'); } catch { return ''; } };
  // KP 这一轮能看到的模组内容：短模组整份；长模组给目录 + 要看的小节
  function moduleContext(g, { prep = false } = {}) {
    if (!g.module) return '';
    const md = moduleText(g.module.id); if (!md) return '（模组文件找不到了）';
    if (md.length <= FULL_MAX) return `模组全文：\n${md}`;
    const secs = sections(md);
    const outline = secs.map(s => `${'  '.repeat(Math.max(0, s.level - 1))}- ${s.title}（${s.text.length} 字）`).join('\n');
    if (prep) return `模组目录：\n${outline}\n\n模组开头：\n${md.slice(0, READ_MAX)}`;
    const want = (g.reading || []).map(t => secs.find(s => s.title === t) || secs.find(s => s.title.includes(t) || t.includes(s.title))).filter(Boolean);
    let left = READ_MAX; const parts = [];
    for (const s of want) { if (left <= 0) break; const t = s.text.slice(0, left); parts.push(`## ${s.title}\n${t}`); left -= t.length; }
    return `模组很长，这里是目录，想看哪节就写进 read，下一轮给你：\n${outline}\n\n${parts.length ? `你要看的小节：\n${parts.join('\n\n')}` : '（这一轮没有翻看小节）'}`;
  }

  // 给窗口看的：守秘人资料、KP 笔记、暗骰、别人的悄悄话在结束前不给看
  function view(g = game) {
    const live = pets();
    const avatar = id => { const p = live.find(x => x.id === id); return p ? p.avatar() : null; };
    const userKp = g && g.kp === USER;
    const seen = e => g.ended || (!e.hidden && (!e.to || e.to === USER || userKp));
    const img = name => { try { const f = modPath(g.module.id, 'images', path.basename(name)); return fs.existsSync(f) ? pathToFileURL(f).href : null; } catch { return null; } };
    return {
      cfg, paused, busy, lastError, calling, cooldown: cooldown > Date.now() ? cooldown : 0, canRedo: !!(kpSnap && g && kpSnap.id === g.id && g === game),
      pets: live.map(p => ({ id: p.id, name: p.name, isMain: p.isMain })),
      occupations: Object.entries(C.OCCUPATIONS).map(([k, o]) => ({ name: k, formula: C.pointsFormula(o), cr: o.cr, skills: o.skills, era: o.era || '' })),
      skillsList: Object.keys(C.SKILLS), weapons: C.WEAPONS, backstoryFields: C.BACKSTORY, help: C.HELP, modules: modules(),
      game: g && {
        id: g.id, title: g.title, started: g.started, ended: g.ended, kp: g.kp, kpName: g.kpName, era: g.era, phase: g.phase, round: g.round, wait: g.wait, combat: g.combat, usage: g.usage, recap: g.recap || '', userReady: !!g.userReady, day: g.day || 1,
        module: g.module, scenario: g.scenario && { title: g.scenario.title, intro: g.scenario.intro, secret: g.ended ? g.scenario.secret : undefined },
        memo: g.ended ? g.memo : undefined, epilogue: g.epilogue,
        players: g.players.map(p => ({ ...p, avatar: p.id === USER ? null : avatar(p.id) })),
        pending: g.pending, queue: g.queue, lastFail: g.lastFail && g.lastFail.who === USER ? g.lastFail : null,
        log: g.log.filter(seen).map(e => ({ ...e, avatar: e.who && e.who !== USER ? avatar(e.who) : null, url: e.kind === 'handout' ? img(e.file) : undefined, toName: e.to ? nameOf(g, e.to) : undefined })),
      },
      archive: list(),
    };
  }
  const push = () => { emitState(); const w = win(); if (w) w.send('table', view()); };

  // ---------- 开一局 ----------
  function userSheet(o = {}) {
    return C.makeSheet({
      name: String(o.userName || cfg.userName || '').trim() || '无名调查员', occupation: o.userOcc || cfg.userOcc, age: o.userAge || cfg.userAge, gender: o.userGender || cfg.userGender,
      mode: cfg.sheetMode, era: cfg.era, player: '你',
    });
  }
  function newGame(opts = {}) {
    if (game && !game.ended) { game.ended = true; game.epilogue = game.epilogue || '（中途换了一局，没跑完）'; save(); finish(); }
    for (const k of ['kp', 'userName', 'userOcc', 'userGender', 'model', 'era', 'theme']) if (k in opts) cfg[k] = String(opts[k] ?? '');
    if ('userAge' in opts) cfg.userAge = Math.max(15, Math.min(89, Math.round(Number(opts.userAge) || 30)));
    if ('sheetMode' in opts) cfg.sheetMode = opts.sheetMode === 'quick' ? 'quick' : 'standard';
    if ('pcMode' in opts) cfg.pcMode = opts.pcMode === 'new' ? 'new' : 'self';
    if (Array.isArray(opts.players)) cfg.players = opts.players.map(String);
    if ('userPlays' in opts) cfg.userPlays = !!opts.userPlays;
    saveCfg();
    const live = pets();
    const kp = cfg.kp === USER ? USER : live.some(p => p.id === cfg.kp) ? cfg.kp : (live[0] || {}).id;
    if (!kp) return { ok: false, text: '桌面上没有角色能当 KP' };
    const aiIds = cfg.players.filter(id => id !== kp && live.some(p => p.id === id));
    const userPlays = kp !== USER && cfg.userPlays;
    if (!aiIds.length && !userPlays) return { ok: false, text: '至少要有一个调查员：勾上「我也当调查员」，或者再选一个角色' };
    if (kp === USER && !aiIds.length) return { ok: false, text: '你当 KP 的话，至少选一个角色当调查员' };
    const mod = opts.moduleId ? moduleInfo(opts.moduleId) : null;
    if (opts.moduleId && !mod) return { ok: false, text: '找不到这个模组了，重新导入一下' };
    const players = aiIds.map(id => ({ id, name: petById(id).name, sheet: null }));
    if (userPlays) players.unshift({ id: USER, name: '你', sheet: userSheet(opts) });
    game = {
      id: Date.now().toString(36), rules: 'coc7', title: '', started: Date.now(), kp, kpName: kp === USER ? '你' : petById(kp).name, era: cfg.era || DEFAULTS.era,
      theme: String(opts.theme ?? cfg.theme ?? '').slice(0, 300), module: mod && { id: mod.id, title: mod.title, chars: mod.chars, images: mod.images },
      pcMode: cfg.pcMode, players, scenario: null, log: [], memo: '', recap: '', day: 1, userReady: !userPlays, ooc: [], reading: [], pending: [], queue: [], wait: null, combat: false, chain: 0, lead: 0,
      phase: 'prep', round: 0, ended: false, epilogue: '', lastFail: null, useChat: cfg.model !== 'idle', usage: { input: 0, output: 0, cost: 0, unknown: false },
    };
    endAsked = false; paused = false; lastError = null; kpSnap = null;
    const up = userPlayer(game);
    if (up) log({ kind: 'sys', text: `你的调查员：${sheetLine(up.sheet)}。点右边的卡打开调查员页，可以改名字、背景、分技能点。弄好了点下面的「车卡完成，开团」。` });
    if (kp === USER) game.title = String(opts.title || game.theme || '你主持的一局').slice(0, 30);
    save(); push();
    api.emit('peer-talk', { state: 'start', pets: [kp, ...aiIds].filter(id => id !== USER), room: true });
    schedule(300);
    return { ok: true };
  }
  // 桌面上的角色进入 / 离开「在跑团」状态（别的插件据此不去打扰她们）
  const talkPets = g => [g.kp, ...g.players.map(p => p.id)].filter(id => id !== USER);
  function talkStart() { if (game && !game.ended) api.emit('peer-talk', { state: 'start', pets: talkPets(game), room: true }); }
  function finish() {
    if (!game) return;
    api.emit('peer-talk', { state: 'stop', pets: [game.kp, ...game.players.map(p => p.id)].filter(id => id !== USER), room: true });
    clearTimeout(timer); timer = null;
  }
  const sheetLine = s => `${s.name}，${s.age} 岁${s.gender ? s.gender : ''}${s.occupation}，HP ${s.hp}/${s.hpMax} SAN ${s.san} 幸运 ${s.luck}`;
  const topSkills = s => [...new Set([...(s.occSkills || []), ...(s.intSkills || [])])].map(k => `${k}${s.skills[k]}`).join(' ');
  const sheetBrief = s => `${sheetLine(s)}；${C.ATTRS.map(k => `${C.ATTR_ZH[k]}${s.attrs[k]}`).join(' ')}；闪避${s.skills.闪避}；擅长：${topSkills(s)}；武器：${(s.weapons || []).join('、')}${s.status.length ? `；状态：${s.status.join('、')}` : ''}`;

  // ---------- 用户在调查员页改卡 ----------
  function editSheet(patch = {}) {
    const g = game, me = g && userPlayer(g);
    if (!me) throw new Error('你这局没有调查员');
    const s = me.sheet;
    const early = g.phase === 'prep' || g.round <= 1;
    if (patch.reroll) {
      if (!early) throw new Error('开团后不能重新车卡了，用 .st 改');
      me.sheet = userSheet({ userName: s.name, userOcc: patch.occupation || s.occupation, userAge: patch.age || s.age, userGender: s.gender });
      log({ kind: 'sys', text: `你重新车了卡：${sheetLine(me.sheet)}` }); save(); push(); return view();
    }
    for (const k of ['name', 'gender', 'residence', 'birthplace', 'background']) if (typeof patch[k] === 'string') s[k] = patch[k].slice(0, k === 'background' ? 300 : 30);
    if (patch.backstory) for (const k of Object.keys(C.BACKSTORY)) if (typeof patch.backstory[k] === 'string') s.backstory[k] = patch.backstory[k].slice(0, 300);
    if (Array.isArray(patch.weapons)) s.weapons = [...new Set(['徒手', ...patch.weapons.filter(w => w in C.WEAPONS)])].slice(0, 6);
    if (patch.occSkills || patch.intSkills) {
      if (!early) throw new Error('开团后不能换本职技能了');
      if (patch.occSkills) s.occSkills = C.resolveOccSkills(s.occupation, patch.occSkills);
      if (patch.intSkills) s.intSkills = patch.intSkills.map(C.canon).filter(k => k in C.SKILLS).slice(0, 10);
      s.alloc.occ = Object.fromEntries(Object.entries(s.alloc.occ).filter(([k]) => k === '信用评级' || s.occSkills.includes(k)));
      C.recalc(s);
    }
    if (patch.alloc) { if (!early) throw new Error('开团后不能重新分点了，用 .st 改'); C.setAlloc(s, patch.alloc); }
    save(); push(); return view();
  }

  // ---------- 掷骰 ----------
  // 某个调查员做一次检定，结果写进记录
  function doCheck(g, p, { skill, value = null, difficulty = 'regular', bonus = 0, reason = '', opposed = 0, secret = false, weapon = '', pushed = false, damage = '' }) {
    let label = skill, v = value;
    if (v == null) {
      const f = C.valueOf(p.sheet, skill);
      if (!f) { log({ kind: 'roll', who: p.id, name: p.sheet.name, text: `${p.sheet.name}卡上没有「${skill}」，按 0 算：失败`, hidden: secret || undefined }, g); return { success: false }; }
      label = f.label; v = f.value;
    }
    const r = C.check(v, { difficulty: opposed ? 'regular' : difficulty, bonus });
    const tag = `${pushed ? '孤注一掷：' : ''}${!opposed && C.DIFF[r.difficulty] !== '普通' ? C.DIFF[r.difficulty] : ''}${label}${r.bonus > 0 ? `（奖励骰×${r.bonus}）` : r.bonus < 0 ? `（惩罚骰×${-r.bonus}）` : ''}`;
    let text = `${p.sheet.name}的${tag}检定${reason ? `（${reason}）` : ''}：${r.text}`, success = r.success, won = success ? 1 : -1;
    // 对抗：至少普通成功才能赢，成功等级高的赢，等级一样技能高的赢，都失败谁也没赢
    if (opposed > 0) {
      const npc = C.check(opposed); won = C.opposed(r, npc); success = won > 0;
      text += `；对手 ${npc.text}，${won > 0 ? '调查员赢了' : won < 0 ? '调查员输了' : '两边都没成功，谁也没占到便宜'}`;
    }
    if (secret) text = `【暗骰】${text}`;
    log({ kind: 'roll', who: p.id, name: p.sheet.name, text, level: r.level, success, hidden: secret || undefined }, g);
    // 攻击打中了：程序掷武器伤害（打在 NPC 身上，KP 按伤害描述）
    // 输了要受伤（怪物攻击、陷阱）：程序直接掷伤害扣体力
    const dmg = String(damage || '').trim();
    if (dmg && won < 0) { try { doDamage(g, p, { amount: dmg, reason: reason || '被打中了' }); } catch (e) { api.log('伤害没算', e.message); } }
    if (weapon && success && C.WEAPONS[weapon]) { try { const dmg = C.weaponDamage(p.sheet, weapon, { extreme: r.level === 'extreme' || r.level === 'critical' }); log({ kind: 'roll', who: p.id, name: p.sheet.name, text: `${p.sheet.name}的伤害：${dmg.text}` }, g); } catch (e) { api.log('伤害没算', e.message); } }
    // 记下最近一次能孤注一掷的失败（战斗、理智、幸运、对抗、已经孤注一掷过的不能再推）
    if (!success && !pushed && !opposed && !secret && !g.combat && r.level !== 'fumble' && !/^(LUCK|SAN)$/.test(C.canon(skill))) g.lastFail = { who: p.id, skill: label, difficulty: r.difficulty, bonus: r.bonus, reason, value: r.value, target: r.target, luckNeed: r.value - r.target };
    else if (g.lastFail && g.lastFail.who === p.id) g.lastFail = null;
    if (r.success && C.canon(label) in C.SKILLS && !/^(信用评级|克苏鲁神话)$/.test(C.canon(label))) { p.sheet.marks = [...new Set([...(p.sheet.marks || []), C.canon(label)])]; }   // 成长标记（跑完后 .en）
    return { ...r, success };
  }
  // 孤注一掷：重掷最近一次失败的检定
  function pushRoll(g, p) {
    const f = g.lastFail; if (!f || f.who !== p.id) throw new Error('现在没有能孤注一掷的失败检定（战斗、理智、幸运、大失败、已经推过的不能推）');
    g.lastFail = null;
    const r = doCheck(g, p, { skill: f.skill, difficulty: f.difficulty, bonus: f.bonus, reason: f.reason, pushed: true });
    if (!r.success) log({ kind: 'sys', text: `${p.sheet.name}孤注一掷失败了：KP 会给出很糟的后果。` }, g);
    return r;
  }
  // 花幸运把失败变成功（规则书的可选规则：差多少点花多少点，理智、幸运、战斗、孤注一掷的不能用）
  function spendLuck(g, p) {
    const f = g.lastFail; if (!f || f.who !== p.id) throw new Error('现在没有能花幸运补救的检定');
    if (p.sheet.luck < f.luckNeed) throw new Error(`幸运不够：要 ${f.luckNeed} 点，只有 ${p.sheet.luck}`);
    p.sheet.luck -= f.luckNeed; g.lastFail = null;
    log({ kind: 'roll', who: p.id, name: p.sheet.name, text: `${p.sheet.name}花了 ${f.luckNeed} 点幸运，${f.skill}检定算作成功（幸运 ${p.sheet.luck + f.luckNeed} → ${p.sheet.luck}）`, success: true }, g);
  }
  function doSan(g, p, { loss, reason = '' }) {
    if (p.sheet.sanDayStart == null) p.sheet.sanDayStart = p.sheet.san;   // 今天开始时的理智（不定性疯狂按它的五分之一算）
    const r = C.sanCheck(p.sheet.san, loss);
    p.sheet.san = r.after;
    const notes = [];
    if (r.after <= 0 && !p.sheet.status.includes('永久疯狂')) { p.sheet.status.push('永久疯狂'); notes.push('理智归零：永久疯狂'); }
    else if (r.lost >= 5) {
      // 一次失去 5 点以上：过智力检定，成功（明白了自己看到了什么）就临时疯狂，掷一次疯狂发作
      const intc = C.check(p.sheet.attrs.INT);
      if (intc.success) { if (!p.sheet.status.includes('临时疯狂')) p.sheet.status.push('临时疯狂'); notes.push(`智力 ${intc.text}：陷入临时疯狂（1d10 小时）。疯狂发作：${C.bout()}`); }
      else notes.push(`智力 ${intc.text}：没意识到自己看到了什么，逃过一劫`);
    }
    p.sheet.sanToday = (p.sheet.sanToday || 0) + r.lost;
    if (!p.sheet.status.includes('不定性疯狂') && r.lost > 0 && p.sheet.sanToday >= Math.max(1, Math.floor(p.sheet.sanDayStart / 5)) && r.after > 0) { p.sheet.status.push('不定性疯狂'); notes.push('今天失去的理智达到五分之一：陷入不定性疯狂'); }
    log({ kind: 'roll', who: p.id, name: p.sheet.name, text: `${p.sheet.name}的${r.text}${reason ? `（${reason}）` : ''}${notes.length ? '。' + notes.join('；') : ''}`, level: r.check.level, success: r.check.success }, g);
    return r;
  }
  // 新的一天：每日理智损失重新算；没有重伤的自然恢复 1 点体力
  function newDay(g) {
    g.day = (g.day || 1) + 1; const healed = [];
    for (const p of g.players) {
      const s = p.sheet; if (!s) continue;
      s.sanToday = 0; s.sanDayStart = s.san;
      if (s.hp > 0 && s.hp < s.hpMax && !s.status.includes('重伤') && !s.status.includes('死亡')) { s.hp++; healed.push(s.name); }
    }
    log({ kind: 'sys', text: `第 ${g.day} 天。每日理智损失重新算${healed.length ? `；${healed.join('、')}休息了一晚，恢复 1 点体力` : ''}。` }, g);
  }
  function doDamage(g, p, { amount, reason = '' }) {
    const s = String(amount || '').trim(); const neg = /^-/.test(s);
    const rr = C.roll(neg ? s.slice(1) : s, { db: '0' }); const n = neg ? -rr.total : Math.max(0, rr.total);
    const r = C.damage(p.sheet, n);
    log({ kind: 'roll', who: p.id, name: p.sheet.name, text: `${p.sheet.name}${n >= 0 ? '受伤' : '恢复'} ${rr.text.includes('=') ? rr.text : Math.abs(n)}${reason ? `（${reason}）` : ''}，HP ${r.before} → ${r.after}${r.notes.length ? '。' + r.notes.join('；') : ''}` }, g);
  }

  // 用户的骰子指令。用户当 KP 时要用 @名字 指定调查员
  function command(c) {
    const g = game; if (!g) throw new Error('先开一局');
    const me = userPlayer(g);
    const target = c.target ? player(g, c.target) : me;
    if (c.target && !target) throw new Error(`没有叫「${c.target}」的调查员`);
    const who = target || null;
    switch (c.cmd) {
      case 'help': log({ kind: 'sys', text: C.HELP }); return;
      case 'coc': {
        const sets = Array.from({ length: c.n }, () => C.rollAttrs());
        log({ kind: 'roll', who: USER, name: '你', text: sets.map((a, i) => `第${i + 1}组：${C.ATTRS.map(k => `${C.ATTR_ZH[k]}${a[k]}`).join(' ')} 幸运${a.LUCK}（共 ${C.attrSum(a)}，含幸运 ${C.attrSum(a) + a.LUCK}）`).join('\n') + (me ? '\n想用哪组就 .st 力量60 体质50 … 改上去' : '') });
        return;
      }
      case 'ti': log({ kind: 'roll', who: USER, name: '你', text: `疯狂发作：${C.bout()}` }); return;
      // KP 用的指令
      case 'whisper': case 'show': case 'combat': case 'day': {
        if (g.kp !== USER) throw new Error('这是 KP 用的指令，这局 KP 不是你');
        if (c.cmd === 'whisper') { log({ kind: 'whisper', who: USER, name: 'KP（你）', to: who.id, text: c.text.slice(0, 1000) }); return; }
        if (c.cmd === 'show') {
          const imgs = (g.module && g.module.images) || [];
          const f = imgs.find(x => x === c.file) || imgs.find(x => x.includes(c.file) || c.file.includes(x));
          if (!f) throw new Error(imgs.length ? `模组里没有这张图。有：${imgs.join('、')}` : '这局的模组没有资料图');
          log({ kind: 'handout', who: USER, name: 'KP（你）', file: f, text: `资料图：${f}` }); return;
        }
        if (c.cmd === 'combat') { g.combat = c.on; log({ kind: 'sys', text: c.on ? '战斗开始：大家按敏捷从高到低行动。' : '战斗结束。' }); return; }
        newDay(g); return;
      }
      case 'roll': {
        const r = C.roll(c.expr, { db: who && who.sheet ? who.sheet.db : '0' });
        log({ kind: 'roll', who: who ? who.id : USER, name: who && who.sheet ? who.sheet.name : '你', text: `${who && who.sheet ? who.sheet.name : '你'}${c.hidden ? '暗骰' : '掷骰'}${c.reason ? `（${c.reason}）` : ''}：${r.text}`, hidden: c.hidden && g.kp !== USER ? true : undefined });
        return;
      }
    }
    if (!who) throw new Error('你是 KP：在指令后面加 @调查员名字，比如 .ra 侦查 @小克');
    if (!who.sheet) throw new Error(`${who.name}还没车卡`);
    switch (c.cmd) {
      case 'check': {
        if (!c.skill && c.value == null) throw new Error('写上技能名，比如 .ra 侦查');
        // 有等着这个人掷的检定：用 KP 定的难度
        const i = g.pending.findIndex(x => x.kind === 'check' && x.who === who.id && (!c.skill || C.canon(x.skill) === C.canon(c.skill)));
        const pend = i >= 0 ? g.pending.splice(i, 1)[0] : null;
        doCheck(g, who, { skill: c.skill || (pend && pend.skill), value: c.value, difficulty: c.difficulty !== 'regular' ? c.difficulty : pend ? pend.difficulty : 'regular', bonus: c.bonus || (pend ? pend.bonus : 0), reason: pend ? pend.reason : '', opposed: pend ? pend.opposed : 0, damage: pend ? pend.damage : '' });
        return;
      }
      case 'san': {
        const i = g.pending.findIndex(x => x.kind === 'san' && x.who === who.id); if (i >= 0) g.pending.splice(i, 1);
        if (c.value != null) who.sheet.san = c.value;
        doSan(g, who, { loss: c.loss }); return;
      }
      case 'push': pushRoll(g, who); return;
      case 'luck': spendLuck(g, who); return;
      case 'dmg': {
        const w = c.weapon ? Object.keys(C.WEAPONS).find(k => k === c.weapon || k.includes(c.weapon)) : (who.sheet.weapons || [])[1] || '徒手';
        if (!w) throw new Error(`没有这件武器：${c.weapon}。能用的：${Object.keys(C.WEAPONS).join('、')}`);
        const r = C.weaponDamage(who.sheet, w, { extreme: c.extreme });
        log({ kind: 'roll', who: who.id, name: who.sheet.name, text: `${who.sheet.name}的伤害：${r.text}` }); return;
      }
      case 'set': {
        const out = [];
        for (const o of c.ops) {
          const amt = /d/i.test(o.amount) ? C.roll(o.amount).total : Number(o.amount);
          const r = C.setValue(who.sheet, o.name, o.op, amt);
          out.push(`${C.ATTR_ZH[r.key] || r.key} ${r.before}→${r.after}${/d/i.test(o.amount) ? `（${o.amount}=${amt}）` : ''}`);
        }
        log({ kind: 'sys', text: `${who.sheet.name}的卡：${out.join('，')}` }); return;
      }
      case 'growth': {
        // .en 不写技能：把这局成功过（有成长标记）的技能都做一次成长检定；写了技能也要有成长标记才改卡
        const list = c.skill ? [c.skill] : (who.sheet.marks || []);
        if (!list.length) throw new Error('这局还没有成功过的技能（没有成长标记）。成功过的技能跑完后才能做成长检定');
        growAll(g, who, list, c.value); return;
      }
      default: throw new Error('不认识这个指令。打 .help 看看能用哪些');
    }
  }

  // 成长检定：list 里的技能各掷一次，成长了写回卡上
  // 规则：只有这局成功过（有成长标记）的技能能成长，每个标记用一次；.en 技能 数值 只是按那个数掷一次看看，不改卡
  function growAll(g, p, list, value = null) {
    const s = p.sheet, lines = [], used = [];
    for (const sk of list) {
      const f = C.valueOf(s, sk);
      if (value != null) { lines.push(`${f ? f.label : sk}（按 ${value} 掷，不改卡）：${C.growth(value).text}`); continue; }
      if (!f || !(f.key in s.skills)) { lines.push(`卡上没有「${sk}」这个技能`); continue; }
      if (!(s.marks || []).includes(f.key)) { lines.push(`${f.label}：这局没成功过，没有成长标记`); continue; }
      const r = C.growth(f.value);
      if (r.up) {
        if (s.extra && f.key in s.extra) s.extra[f.key] = Math.min(99, s.extra[f.key] + r.up);   // .st 直接改过的技能：加在改过的值上
        else s.growth = { ...(s.growth || {}), [f.key]: ((s.growth || {})[f.key] || 0) + r.up };
        C.recalc(s);
      }
      used.push(f.key); lines.push(`${f.label}：${r.text}`);
    }
    s.marks = (s.marks || []).filter(k => !used.includes(k));
    log({ kind: 'roll', who: p.id, name: s.name, text: `${s.name}的成长检定\n${lines.join('\n')}` }, g);
  }

  // 用户说话：骰子指令，或者调查员的行动 / KP 的描述
  function userSay(text) {
    text = String(text || '').trim(); if (!text) return { ok: false };
    if (!game || game.ended) return { ok: false, text: '先开一局：点「新的一局」' };
    let c;
    try { c = C.parse(text); } catch (e) { return { ok: false, text: e.message }; }
    if (c) {
      try { command(c); } catch (e) { save(); push(); return { ok: false, text: e.message }; }
      save(); push(); return { ok: true };
    }
    const g = game;
    // 场外（// 、双括号「（（」或「场外：」开头）：问 KP 规则、问刚才发生了什么，不占行动。单括号是动作，不算场外
    const ooc = text.match(/^(?:\/\/|[（(]{2}|(?:场外|ooc)\s*[:：]|[（(](?:场外|ooc)[）):：]?)\s*([\s\S]*?)\s*[）)]*$/i);
    if (ooc && ooc[1].trim()) {
      const me = userPlayer(g);
      log({ kind: 'ooc', who: USER, name: g.kp === USER ? 'KP（你）' : me ? me.sheet.name : '你', text: ooc[1].trim() });
      if (g.kp !== USER) { g.ooc = [...(g.ooc || []), ooc[1].trim()].slice(-3); if (!paused) schedule(300); }
      save(); push(); return { ok: true };
    }
    if (g.phase === 'prep' && g.kp !== USER) return { ok: false, text: g.wait === 'ready' ? '大家都车好卡了：看完自己的卡，点「车卡完成，开团」' : 'KP 还在准备，等一下' };
    if (g.phase === 'prep') return { ok: false, text: '调查员还在车卡，等一下' };
    if (g.kp === USER) {
      log({ kind: 'kp', who: USER, name: 'KP（你）', text });
      // 点了名的先行动，没点名就大家轮一遍；战斗轮按敏捷
      const ai = g.players.filter(p => p.id !== USER && alive(p));
      const named = mentioned(g, text, ai);
      const list = named.length ? named : rotate(ai, g);
      g.queue = (g.combat ? [...list].sort((a, b) => b.sheet.attrs.DEX - a.sheet.attrs.DEX) : list).map(p => p.id); g.chain = 0;
      g.round++;
    } else {
      const me = userPlayer(g);
      log({ kind: 'user', who: USER, name: me ? me.sheet.name : '你', text });
      autoRollLeft();
      if (g.queue[0] === USER) g.queue.shift();
      // 对某个 AI 队友说话（只提到一个人时）：让她接一句
      const named = mentioned(g, text, g.players.filter(p => p.id !== USER && alive(p)));
      const to = named.length === 1 ? named[0] : null;
      if (to && !g.queue.includes(to.id) && g.chain < CHAIN_MAX && !g.combat) { g.queue.unshift(to.id); g.chain++; }
    }
    g.wait = null;
    for (const p of g.players) if (p.id !== USER) { const pet = petById(p.id); if (pet) pet.noteRoom({ topic: `跑团：${g.title}`, name: null, content: text }); }
    save(); push(); if (!paused) schedule(600);
    return { ok: true };
  }
  // 用户没掷就继续了：剩下等着用户掷的检定程序替他掷
  function autoRollLeft() {
    const g = game, left = g.pending.filter(x => x.who === USER || !g.players.some(p => p.id === x.who));
    g.pending = g.pending.filter(x => !left.includes(x));
    for (const x of left) { const p = g.players.find(q => q.id === x.who); if (!p) continue; x.kind === 'san' ? doSan(g, p, x) : doCheck(g, p, x); }
  }
  // 用户车好卡了：开团
  function ready() {
    const g = game; if (!g || g.ended || g.userReady) return view();
    g.userReady = true; if (g.wait === 'ready') g.wait = null;
    log({ kind: 'sys', text: '你车好卡了。' }); save(); push(); if (!paused) schedule(200); return view();
  }
  // 让 KP 重说上一轮：回到 KP 上一次说话之前（那之后的骰子、发言都撤掉），KP 重新想一遍
  function redo() {
    const g = game;
    if (!g || !kpSnap || kpSnap.id !== g.id) throw new Error('现在没有能重说的 KP 发言');
    const back = JSON.parse(kpSnap.data); kpSnap = null;
    back.usage = g.usage;   // 用量不回退
    const wasEnded = g.ended; game = back; endAsked = false;
    log({ kind: 'sys', text: '（你让 KP 把上一轮重说一遍）' }, back);
    if (wasEnded) api.emit('peer-talk', { state: 'start', pets: [back.kp, ...back.players.map(p => p.id)].filter(id => id !== USER), room: true });
    save(); push(); if (!paused) schedule(300); return view();
  }
  // 把这一局的记录导出成 Markdown（结束了的局包括守秘人资料）
  function exportMd(id) {
    let g = game && (!id || game.id === id) ? game : null;
    if (!g) { try { g = JSON.parse(fs.readFileSync(fileOf(id), 'utf8')); } catch { throw new Error('找不到这一局'); } }
    const v = view(g).game, when = new Date(g.started).toLocaleString('zh-CN');
    const lines = [`# ${g.title || '跑团记录'}`, '', `- 开始：${when}`, `- KP：${g.kpName}`, `- 时代：${g.era}`, ...(g.module ? [`- 模组：${g.module.title}`] : []), ''];
    lines.push('## 调查员', '', ...g.players.filter(p => p.sheet).map(p => `- ${sheetBrief(p.sheet)}（${p.id === USER ? '你' : p.name}扮演）`), '');
    if (g.scenario) lines.push('## 开场背景', '', g.scenario.intro, '');
    lines.push('## 记录', '');
    for (const e of v.log) {
      const t = String(e.text || '').replace(/\n/g, '  \n');
      if (e.kind === 'kp' || e.kind === 'intro') lines.push(`**KP（${e.name}）**：${t}`, '');
      else if (e.kind === 'whisper') lines.push(`> KP 悄悄告诉${e.toName}：${t}`, '');
      else if (e.kind === 'handout') lines.push(`*KP 给大家看了资料图：${e.file}*`, '');
      else if (e.kind === 'roll') lines.push(`🎲 ${t}`, '');
      else if (e.kind === 'ooc' || e.kind === 'kpooc') lines.push(`*（场外）${e.name}：${t}*`, '');
      else if (e.kind === 'sys') lines.push(`*${t}*`, '');
      else lines.push(`**${e.name}**：${t}`, '');
    }
    if (g.recap) lines.push('## 线索板', '', g.recap, '');
    if (g.ended && g.scenario && g.scenario.secret) lines.push('## 守秘人资料', '', g.scenario.secret, '');
    if (g.ended && g.memo) lines.push('## KP 的笔记', '', g.memo, '');
    const outDir = path.join(api.dataDir, 'exports'); fs.mkdirSync(outDir, { recursive: true });
    const f = path.join(outDir, `${String(g.title || '跑团记录').replace(/[\\/:*?"<>|\s]/g, '_').slice(0, 40)}-${g.id}.md`);
    fs.writeFileSync(f, lines.join('\n'));
    return f;
  }
  // 「这轮不行动」/ 继续
  function skip() {
    if (!game || game.ended) return view();
    if (paused) { paused = false; talkStart(); schedule(200); push(); return view(); }
    if (game.wait) {
      autoRollLeft(); game.wait = null; if (game.queue[0] === USER) game.queue.shift();
      log({ kind: 'sys', text: game.kp === USER ? '（你让大家继续）' : '（你这轮没有行动）' }); save(); schedule(200);
    }
    push(); return view();
  }
  function rollPending(i) {
    const g = game; const x = g && g.pending[i];
    if (!x) return view();
    const p = g.players.find(q => q.id === x.who); g.pending.splice(i, 1);
    if (p) x.kind === 'san' ? doSan(g, p, x) : doCheck(g, p, x);
    save(); push(); return view();
  }
  function userAction(kind) {
    const g = game, me = g && userPlayer(g); if (!me) throw new Error('你这局没有调查员');
    kind === 'push' ? pushRoll(g, me) : spendLuck(g, me);
    save(); push(); return view();
  }
  // 平时没点名：所有人轮流，每轮换一个人先说
  function rotate(list, g) { if (!list.length) return list; const k = (g.lead++) % list.length; return [...list.slice(k), ...list.slice(0, k)]; }

  // ---------- 推进 ----------
  function schedule(ms) { clearTimeout(timer); timer = setTimeout(() => step().catch(e => { lastError = e.message; busy = false; push(); }), ms); }
  async function step() {
    const g = game;
    if (!g || g.ended || paused || busy) return;
    // 免打扰：先停着（直播插件开播时的免打扰、单独打开直播时不算，直播里照样能跑团）
    if (api.quiet && api.quiet() && !(api.quietWhy && /^(plugin:|standalone)/.test(String(api.quietWhy() || '')))) return schedule(30000);
    const now = Date.now();
    while (aiTimes.length && now - aiTimes[0] > 60e3) aiTimes.shift();
    if (aiTimes.length >= cfg.perMinute) { cooldown = aiTimes[0] + 60e3 + 200; push(); return schedule(cooldown - now); }   // 每分钟发言数到了：界面上显示还要等多久
    cooldown = 0;
    if (g.phase !== 'prep' && liveWait(g)) return schedule(1000);
    if (g.phase === 'prep') return prep(g);
    if (g.ooc && g.ooc.length && g.kp !== USER) return oocTurn(g);
    if (g.wait) return;
    // 调查员全倒下了（死亡、昏迷、永久疯狂）：KP 收尾
    if (g.kp !== USER && !g.players.some(alive)) endAsked = true;
    let next = g.queue[0];
    while (next && !alive(g.players.find(p => p.id === next) || {})) { g.queue.shift(); next = g.queue[0]; }
    if (next === USER) { g.wait = USER; save(); push(); return; }
    if (next) return pcTurn(g, next);
    if (g.kp === USER) { g.wait = USER; save(); push(); return; }
    return kpTurn(g);
  }
  // 包一层：记下谁在说话（算用量）、出错记下来
  async function act(g, pet, opts) {
    busy = true; calling = pet.id; callingGame = g; push();
    try { const r = await pet.actAs({ useChat: g.useChat, ...opts }); lastError = r ? null : `${pet.name}没说出话（模型没设好或者被审核拦下）`; aiTimes.push(Date.now()); return r; }
    catch (e) { lastError = `${pet.name}：${e.message}`; return null; }
    finally { busy = false; calling = null; callingGame = null; }
  }
  const stale = g => game !== g || g.ended;

  // 开团前：KP 准备模组，AI 调查员各自车卡（一步做一件，界面能看到进度）
  async function prep(g) {
    if (g.kp !== USER && !g.scenario) {
      const kp = petById(g.kp); if (!kp) { lastError = 'KP 不在桌面上'; push(); return; }
      const task = `你要当一场「克苏鲁的呼唤」第七版跑团的守秘人（KP）。时代：${g.era}。调查员 ${g.players.length} 人。` +
        (g.module ? '用户给了一份模组（在下面），把它整理成开场背景和守秘人资料，忠于原作，别漏掉关键线索、NPC 数值和结局条件。' : `先准备一个 1~2 小时能跑完的短模组。主题：${g.theme || '你自由发挥，经典的克苏鲁式调查，有悬疑、有线索、有恐怖但别血腥过头'}。`) +
        '开场背景只写调查员一开始就知道的事，不剧透。';
      const r = await act(g, kp, { task, content: g.module ? moduleContext(g, { prep: true }) : '开始准备吧。', schema: SCENARIO_SCHEMA, sayKeys: ['intro'], label: 'trpg' });
      if (stale(g)) return;
      if (!r || !r.intro) { push(); return schedule(15000); }
      g.scenario = { title: String(r.title || (g.module && g.module.title) || '无名的模组').slice(0, 30), intro: String(r.intro), secret: String(r.secret || '') };
      g.title = g.scenario.title;
      log({ kind: 'intro', who: g.kp, name: kp.name, text: `《${g.scenario.title}》\n${g.scenario.intro}` }, g);
      save(); push(); return schedule(800);
    }
    const todo = g.players.find(p => !p.sheet);
    if (todo) {
      const pet = petById(todo.id);
      if (!pet) { g.players = g.players.filter(p => p !== todo); log({ kind: 'sys', text: `${todo.name}不在桌面上，这局不参加了` }, g); save(); push(); return schedule(300); }
      const occs = occupationsFor(g.era);
      const occList = occs.map(k => `${k}（${C.OCCUPATIONS[k].skills.join('、').replace(/\|/g, '或').replace(/\(\*\)/g, '(任一)')}）`).join('\n');
      const who = g.pcMode === 'new' ? `你要扮演一个新创造的调查员（不是你自己），名字、性格你来定，生活在${g.era}。` : `调查员就是你自己，生活在${g.era}：名字就用「${pet.name}」，性格照你自己的来。`;
      const others = g.players.filter(p => p.sheet).map(p => `${p.sheet.name}（${p.sheet.occupation}）`).join('、');
      const task = `你要参加一场「克苏鲁的呼唤」第七版跑团，当调查员，先车卡。${who}\n` +
        `从职业表里挑一个，本职技能按职业表挑 8 个（括号里是这个职业的本职技能），再挑 4~6 个兴趣技能。${others ? `已经车好卡的队友：${others}，尽量和他们互补。` : ''}\n` +
        `职业表：\n${occList}\n技能表：${Object.keys(C.SKILLS).filter(k => C.isModern(g.era) || !C.MODERN_ONLY.includes(k)).join('、')}\n属性和技能点由程序按规则书算，你不用写数字。`;
      const schema = { ...SHEET_SCHEMA, properties: { ...SHEET_SCHEMA.properties, occupation: { type: 'string', enum: occs } } };
      const r = await act(g, pet, { task, content: g.scenario ? `这次的模组：《${g.scenario.title}》\n${g.scenario.intro}` : '这次由用户当 KP。', schema, sayKeys: ['background'], label: 'trpg' });
      if (stale(g)) return;
      const nm = g.pcMode === 'new' && r && String(r.name || '').trim() ? String(r.name).trim() : pet.name;
      todo.sheet = C.makeSheet({
        name: nm, player: pet.name, occupation: r && r.occupation, age: r && r.age, gender: r && r.gender, residence: r && r.residence, birthplace: r && r.birthplace, background: r && r.background,
        skills: r && r.skills, interests: r && r.interests, weapons: r && r.weapons, mode: cfg.sheetMode, era: g.era,
        backstory: r ? { look: r.look, ideology: r.ideology, people: r.people, place: r.place, treasure: r.treasure, traits: r.traits } : {},
      });
      if (!r) todo.sheet.background = '（没想好背景，程序替她随便车了一张）';
      lastError = null;
      log({ kind: 'sys', who: todo.id, text: `${pet.name}车好了卡：${sheetLine(todo.sheet)}；擅长 ${topSkills(todo.sheet)}${todo.sheet.background ? `\n${todo.sheet.background}` : ''}` }, g);
      save(); push(); return schedule(800);
    }
    // 用户还在看自己的卡：等用户点「车卡完成，开团」
    if (!g.userReady && userPlayer(g)) { if (g.wait !== 'ready') { g.wait = 'ready'; save(); push(); } return; }
    g.phase = 'play'; g.wait = null;
    if (g.kp === USER) { log({ kind: 'sys', text: '大家都准备好了。你是 KP，描述开场吧。要谁检定就打 .ra 技能 @名字' }, g); g.wait = USER; }
    save(); push(); schedule(300);
  }

  // 场外提问：KP 简短回答，不推进剧情、不占谁的行动
  const OOC_SCHEMA = { type: 'object', additionalProperties: false, required: ['answer'], properties: { answer: { type: 'string', description: '场外回答（1~150 字）' } } };
  async function oocTurn(g) {
    const kp = petById(g.kp), q = g.ooc.shift(); if (!kp || !q) { save(); return schedule(200); }
    const task = `你是这场「克苏鲁的呼唤」第七版跑团的守秘人（KP）。用户在场外问了一句（不是调查员的行动）。用一两句话回答：规则怎么用、刚才发生了什么、现在的处境。不要推进剧情，不要剧透守秘人资料，不要替调查员决定。\n` +
      `# 公开线索板\n${g.recap || '（还没有）'}\n# 规则速查\n${C.HELP}`;
    const r = await act(g, kp, { task, content: `最近的记录：\n${transcript(g, USER)}\n\n用户场外问：${q}`, schema: OOC_SCHEMA, sayKeys: ['answer'], label: 'trpg' });
    if (stale(g)) return;
    if (r && String(r.answer || '').trim()) log({ kind: 'kpooc', who: g.kp, name: kp.name, text: String(r.answer).trim().slice(0, 400) }, g);
    save(); push(); schedule(600);
  }

  // KP 的一轮
  async function kpTurn(g) {
    const kp = petById(g.kp); if (!kp) { lastError = 'KP 不在桌面上了'; push(); return; }
    const phase = g.round === 0 ? 'open' : (endAsked || g.round >= cfg.maxRounds) ? 'mustEnd' : g.round >= cfg.maxRounds * 0.6 ? 'canEnd' : 'play';
    const rules = {
      open: '这是第一轮：描述开场场景，让调查员知道他们在哪、为什么在这里，然后把行动交给他们。',
      play: '根据调查员的行动和检定结果，描述后果、推进剧情。',
      canEnd: '已经跑了挺久了：如果调查员已经接近真相或结局，可以开始收尾，结局到了就 end 设 true 并写尾声。',
      mustEnd: '这一轮必须结束这局：给出结局，end 设 true，epilogue 写尾声（每个调查员的结局、真相揭晓）。',
    }[phase];
    const images = g.module && g.module.images && g.module.images.length ? `\n资料图（可以用 show 给调查员看）：${g.module.images.join('、')}` : '';
    const task = `你是这场「克苏鲁的呼唤」第七版跑团的守秘人（KP），用你自己的说话风格主持，但要有克苏鲁的氛围。时代：${g.era}。\n` +
      `# 调查员\n${g.players.filter(p => p.sheet).map(p => `- ${p.sheet.name}（${p.id === USER ? '用户扮演' : `${p.name}扮演`}）：${sheetBrief(p.sheet)}`).join('\n')}\n` +
      `# 模组《${g.scenario.title}》\n开场背景（玩家知道）：${g.scenario.intro}\n守秘人资料（不要直接告诉玩家，让他们自己调查出来）：${g.scenario.secret}${images}\n` +
      (g.module ? `${moduleContext(g)}\n` : '') +
      `# 你的笔记\n${g.memo || '（还没有）'}\n# 公开线索板（上一版）\n${g.recap || '（还没有）'}\n现在是故事里的第 ${g.day || 1} 天。\n` +
      `# 规则\n- 骰子由程序掷，你绝对不要自己编骰子结果或替调查员决定检定成败。需要检定时写进 checks（技能用卡上的名字），理智检定写进 sanity，调查员受伤写进 damage，下一轮你会看到结果再描述后果。\n` +
      `- 只有结果不确定、失败有代价时才要检定；困难、极难用在确实难的事上；和 NPC 较量用对抗（opposed 写 NPC 的技能值）；心理学这类让调查员不该知道成败的检定用暗骰（secret）。看到恐怖的东西才过理智（常见 0/1d3、1/1d6，神话生物 1/1d10 起）。\n` +
      `- 调查员检定失败后可能会「孤注一掷」重试；孤注一掷再失败时，给出严重的后果。\n` +
      `- 战斗时 combat 设 true，大家会按敏捷顺序行动；调查员攻击的命中和伤害程序会掷出来，你来描述 NPC 和怪物受到的影响（NPC 的体力记在笔记里）。怪物攻击调查员：在 checks 里让被攻击的人做闪避或格斗(斗殴)的对抗检定（opposed 写怪物的攻击技能，damage 写怪物的伤害），调查员输了程序会扣血。\n` +
      `- recap 是公开线索板，调查员都看得到：记下他们已经知道的线索和要点。故事里过了一夜就把 newDay 设 true。\n` +
      `- 只有某个调查员能发现的东西，用 whispers 悄悄告诉他。\n` +
      `- 描述场景和 NPC 的言行，给调查员留下行动空间，不要替调查员行动或说话。每轮 30~300 字。几个调查员时照顾到每个人。\n` +
      `- ask 写这轮想让谁行动；${userPlayer(g) ? '写了用户的调查员名字，或者 ask 为空时，会等用户回复。' : ''}\n- ${rules}`;
    const r = await act(g, kp, { task, content: `最近的记录：\n${transcript(g, g.kp, true)}\n\n轮到你（KP）了。`, schema: KP_SCHEMA, sayKeys: ['narration', 'epilogue'], label: 'trpg' });
    if (stale(g)) return;
    if (!r || !String(r.narration || '').trim()) { push(); return schedule(15000); }
    kpSnap = { id: g.id, data: JSON.stringify(g) };   // 「让 KP 重说」回到这里
    g.round++; g.chain = 0;
    const say = String(r.narration).trim();
    log({ kind: 'kp', who: g.kp, name: kp.name, text: say, mood: r.mood }, g);
    kp.say(say.length > 70 ? say.slice(0, 68) + '…' : say, r.mood, Math.min(12000, 3000 + Math.min(say.length, 70) * 150));
    if (typeof r.memo === 'string' && r.memo.trim()) g.memo = r.memo.trim().slice(0, 900);
    const arr = x => (Array.isArray(x) ? x : []);
    g.reading = arr(r.read).map(String).slice(0, 3);
    g.combat = !!r.combat;
    if (typeof r.recap === 'string' && r.recap.trim()) g.recap = r.recap.trim().slice(0, 600);
    if (r.newDay) newDay(g);
    for (const name of arr(r.show)) {
      const f = g.module && (g.module.images || []).find(x => x === name || x.includes(name) || name.includes(x));
      if (f) log({ kind: 'handout', who: g.kp, name: kp.name, file: f, text: `资料图：${f}` }, g);
    }
    for (const x of arr(r.whispers)) { const p = player(g, x.who); if (p && String(x.text || '').trim()) log({ kind: 'whisper', who: g.kp, name: kp.name, to: p.id, text: String(x.text).trim() }, g); }
    for (const x of arr(r.damage)) { const p = player(g, x.who); if (p && p.sheet) { try { doDamage(g, p, x); } catch (e) { api.log('伤害没算', e.message); } } }
    for (const x of arr(r.checks)) {
      const p = player(g, x.who); if (!p || !p.sheet || !x.skill) continue;
      let dmg = String(x.damage || '').trim(); try { if (dmg) C.roll(dmg.replace(/^-/, ''), { db: '0' }); } catch { dmg = ''; }
      const item = { kind: 'check', who: p.id, skill: String(x.skill), difficulty: C.normDiff(x.difficulty), bonus: Math.max(-2, Math.min(2, Math.round(Number(x.bonus) || 0))), opposed: Math.max(0, Math.min(200, Math.round(Number(x.opposed) || 0))), secret: !!x.secret, damage: dmg.replace(/^-/, ''), reason: String(x.reason || '') };
      // 用户的明骰等用户掷；暗骰和 AI 的直接掷
      if (p.id === USER && !item.secret) g.pending.push(item); else doCheck(g, p, item);
    }
    for (const x of arr(r.sanity)) {
      const p = player(g, x.who); if (!p || !p.sheet) continue;
      const item = { kind: 'san', who: p.id, loss: String(x.loss || '0/1d3'), reason: String(x.reason || '') };
      if (p.id === USER) g.pending.push(item); else { try { doSan(g, p, item); } catch (e) { api.log('理智检定没算', e.message); } }
    }
    if (r.end || phase === 'mustEnd') return endGame(g, String(r.epilogue || '').trim());
    // 接下来谁行动
    // 接下来谁行动：只算还能行动的人。战斗按敏捷（KP 可以只点这一轮行动的几个人）；平时轮流，每轮换一个人先说，用户也在轮换里
    const asked = [...new Set(arr(r.ask).map(n => player(g, n)).filter(p => p && alive(p)))];
    const up = userPlayer(g), pool = (asked.length ? asked : g.players).filter(alive);
    let order = g.combat ? [...pool].sort((a, b) => b.sheet.attrs.DEX - a.sheet.attrs.DEX).map(p => p.id) : rotate(pool, g).map(p => p.id);
    if (up && alive(up) && g.pending.some(x => x.who === USER) && !order.includes(USER)) order.push(USER);
    g.queue = order;
    if (!order.length && g.kp !== USER) endAsked = true;   // 没人能行动了：下一轮 KP 收尾
    for (const p of g.players) if (p.id !== USER) { const pet = petById(p.id); if (pet) pet.noteRoom({ topic: `跑团：${g.title}`, name: `KP ${kp.name}`, content: say }); }
    save(); push(); schedule(Math.max(2500, 1200 + say.length * 40));
  }

  // AI 调查员的一轮
  async function pcTurn(g, id) {
    const p = g.players.find(x => x.id === id), pet = petById(id);
    if (!p || !pet || !p.sheet || !alive(p)) { g.queue.shift(); save(); return schedule(200); }
    const self = g.pcMode === 'new' ? `你扮演调查员「${p.sheet.name}」（你创造的角色，按这个角色的性格演，但说话可以带一点你自己的味道）` : '你扮演的调查员就是你自己';
    const mates = g.players.filter(x => x !== p && x.sheet).map(x => `${x.sheet.name}（${x.id === USER ? '用户' : x.name}扮演，${x.sheet.occupation}）`).join('、') || '没有';
    const canPush = g.lastFail && g.lastFail.who === id;
    const task = `你在和用户一起跑团（「克苏鲁的呼唤」第七版），KP 是${kpName(g)}。${self}：${sheetBrief(p.sheet)}。\n背景：${p.sheet.background}${p.sheet.backstory && p.sheet.backstory.ideology ? `；信念：${p.sheet.backstory.ideology}` : ''}\n` +
      `队友：${mates}。你们是一个小队，可以分头行动，也可以互相商量、配合（对某个队友说话就把他的名字写进 to，他会回你）。\n` +
      (g.combat ? '现在是战斗轮，轮到你行动：攻击（roll 写格斗或射击技能，weapon 写武器）、闪避、逃跑、掩护队友都行，说清楚对谁做什么。\n' : '') +
      (g.recap ? `公开线索板：\n${g.recap}\n` : '') +
      `根据 KP 最新的描述和大家的行动，说出你这一轮做什么、说什么（1~100 字，动作写在括号里），带着你自己的性格。一轮只做一件事，给队友留出行动的空间，别一个人把事情都做完。` +
      `想做一件结果不确定的事（搜查房间、偷听、说服 NPC），就在 roll.skill 写技能名（用你卡上有的），程序会替你掷；不需要就留空。` +
      (canPush ? `你刚才的「${g.lastFail.skill}」检定失败了，可以孤注一掷（push 设 true，说明你怎么冒更大的风险再试）；失败会有严重后果。` : '') +
      `别替 KP 描述结果，别替别的调查员行动，别自己编骰子结果；悄悄话只有你知道，要不要告诉队友你自己决定。${p.sheet.status.length ? `你现在的状态：${p.sheet.status.join('、')}，按这个状态来演。` : ''}`;
    const r = await act(g, pet, { task, content: `最近的记录：\n${transcript(g, id)}\n\n轮到你（${p.sheet.name}）了。`, schema: PC_SCHEMA, sayKeys: ['say'], label: 'trpg' });
    if (stale(g)) return;
    if (g.queue[0] === id) g.queue.shift();
    if (!r || !String(r.say || '').trim()) { save(); push(); return schedule(3000); }
    const say = String(r.say).trim();
    log({ kind: 'pc', who: id, name: p.sheet.name, text: say, mood: r.mood }, g);
    pet.say(say.length > 70 ? say.slice(0, 68) + '…' : say, r.mood, Math.min(10000, 2500 + Math.min(say.length, 70) * 150));
    if (r.push && canPush) { try { pushRoll(g, p); } catch {} }
    else {
      const roll = r.roll && String(r.roll.skill || '').trim();
      if (roll) { const w = String(r.roll.weapon || '').trim(); doCheck(g, p, { skill: roll, difficulty: C.normDiff(r.roll.difficulty), reason: String(r.roll.reason || ''), weapon: (p.sheet.weapons || []).includes(w) ? w : '' }); }
    }
    // 对队友说话：被叫到的接一句（每轮最多 CHAIN_MAX 次，战斗时不接，按敏捷顺序来）
    const to = r.to ? player(g, r.to) : null;
    if (to && to !== p && alive(to) && !g.combat && g.chain < CHAIN_MAX && !g.queue.includes(to.id)) { g.queue.unshift(to.id); g.chain++; }
    for (const x of g.players) if (x.id !== USER) { const pt = petById(x.id); if (pt) pt.noteRoom({ topic: `跑团：${g.title}`, name: x.id === id ? null : p.sheet.name, content: say, mine: x.id === id }); }
    save(); push(); schedule(Math.max(2000, 1000 + say.length * 40));
  }

  // 给模型看的最近记录：me 是谁在看（悄悄话只给收到的人和 KP 看，暗骰只给 KP 看）
  function transcript(g, me, isKp = false) {
    return g.log.filter(e => (!e.hidden || isKp) && (!e.to || isKp || e.to === me)).slice(-45).map(e => {
      if (e.kind === 'kp') return `【KP】${e.text}`;
      if (e.kind === 'intro') return `【开场背景】${e.text}`;
      if (e.kind === 'roll') return `【骰子】${e.text}`;
      if (e.kind === 'sys') return `【系统】${e.text}`;
      if (e.kind === 'handout') return `【KP 给大家看了资料图】${e.file}`;
      if (e.kind === 'whisper') return `【KP 悄悄告诉${isKp ? nameOf(g, e.to) : '你'}】${e.text}`;
      if (e.kind === 'ooc') return `【场外】${e.name}：${e.text}`;
      if (e.kind === 'kpooc') return `【KP 场外回答】${e.text}`;
      return `${e.who === me ? '（你）' : ''}${e.name}${e.kind === 'user' ? '（用户）' : ''}：${e.text}`;
    }).join('\n');
  }

  function endGame(g, epilogue) {
    g.ended = true; g.epilogue = epilogue || '（这局结束了）'; g.wait = null; g.queue = []; g.pending = [];
    log({ kind: 'sys', text: `这局结束了。\n${g.epilogue}\n\n想给这局成功过的技能做成长检定：打 .en（你当 KP 时 .en @名字）。` }, g);
    // AI 调查员的成长检定程序直接做
    for (const p of g.players) if (p.id !== USER && p.sheet && (p.sheet.marks || []).length) growAll(g, p, p.sheet.marks);
    const fates = g.players.filter(p => p.sheet).map(p => `${p.sheet.name} HP${p.sheet.hp} SAN${p.sheet.san}${p.sheet.status.length ? '（' + p.sheet.status.join('、') + '）' : ''}`).join('，');
    for (const id of [g.kp, ...g.players.map(p => p.id)]) {
      if (id === USER) continue; const pet = petById(id);
      if (pet) pet.noteRoom({ topic: `跑团：${g.title}`, content: `一起跑完了《${g.title}》（KP 是${kpName(g)}）。${g.epilogue.slice(0, 300)} 最后：${fates}`, summary: true });
      // 插件记忆：每局一条（设置「角色与成长」→「插件记忆」能看，聊天时她读得到）
      if (pet && api.memory) try {
        const mine = g.players.find(p => p.id === id), role = id === g.kp ? '我当 KP' : mine && mine.sheet ? `我扮演${mine.sheet.name}（${mine.sheet.occupation}）` : '我参加了';
        api.memory.note(pet, { keywords: ['跑团', '克苏鲁', 'COC', 'KP', '调查员', g.title].filter(Boolean) });
        api.memory.log(pet, '跑过的团', `${new Date().toLocaleDateString('zh-CN')}《${g.title}》${role}，KP 是${kpName(g)}。${g.epilogue.slice(0, 300)} 最后：${fates}`, { max: 30 });
      } catch (e) { api.log('插件记忆没写上', e.message); }
    }
    save(); push(); finish();
  }

  return {
    view, newGame, userSay, skip, rollPending, userAction, editSheet, ready, redo, exportMd,
    importModule: async file => saveModule(await require('./importer').importModule(file)),
    modules, removeModule, moduleText, moduleDir: id => modPath(id),
    open: () => { api.openWindow({ id: 'table', page: 'table.html', title: '跑团', width: 1180, height: 880, minWidth: 640, minHeight: 520 }); setTimeout(push, 300); },
    pause: on => { paused = !!on; if (!paused) { talkStart(); schedule(300); } push(); return view(); },
    end: () => {
      if (!game || game.ended) return view();
      if (game.kp === USER) { endGame(game, '（KP 宣布这局结束）'); return view(); }
      endAsked = true; paused = false; autoRollLeft(); game.wait = null; game.queue = []; game.combat = false; schedule(200); push(); return view();
    },
    load: id => { try { return view(JSON.parse(fs.readFileSync(fileOf(id), 'utf8'))).game; } catch { return null; } },
    // 接着跑一局没跑完的（换成那一局）
    resume: id => {
      try {
        const g = JSON.parse(fs.readFileSync(fileOf(id), 'utf8')); if (g.ended) return view();
        if (game && game.id !== g.id && !game.ended) { save(); finish(); }
        game = g; paused = true; kpSnap = null; endAsked = false; push(); return view();
      } catch { return view(); }
    },
    setCfg: patch => {
      for (const k of ['perMinute', 'maxRounds']) if (k in patch) cfg[k] = Math.max(1, Math.min(k === 'perMinute' ? 60 : 500, Math.round(Number(patch[k]) || DEFAULTS[k])));
      if ('model' in patch) { cfg.model = patch.model === 'idle' ? 'idle' : 'chat'; if (game && !game.ended) game.useChat = cfg.model !== 'idle'; }
      saveCfg(); push(); return view();
    },
    get active() { return !!(game && !game.ended && !paused); },
    _game: () => game,
  };
};
