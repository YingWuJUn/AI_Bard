// 跑团桌：一局克苏鲁的呼唤（COC7）。KP 可以是某个角色，也可以是用户；调查员是用户和桌面上的其他角色。
// 骰子全部由程序掷（coc7.js），模型只讲故事、扮演、决定要不要检定。
const fs = require('fs');
const path = require('path');
const { writeAtomic } = require('../../src/core/safe');
const C = require('./coc7');

const DEFAULTS = { kp: 'main', players: [], userPlays: true, userName: '', userOcc: '私家侦探', model: 'chat', perMinute: 8, maxRounds: 60, era: '1920 年代的美国', theme: '' };
const SOURCE_MAX = 12000;   // 导入的模组原文最多给 KP 看这么多字
const USER = 'user';

const KP_SCHEMA = {
  type: 'object', additionalProperties: false, required: ['narration', 'mood', 'checks', 'sanity', 'damage', 'ask', 'memo', 'end', 'epilogue'],
  properties: {
    narration: { type: 'string', description: '这一轮你作为 KP 的描述和 NPC 的台词（30~300 字）' },
    mood: { type: 'string' },
    checks: { type: 'array', description: '要调查员做的技能 / 属性检定；不需要就空数组', items: { type: 'object', additionalProperties: false, required: ['who', 'skill', 'difficulty', 'bonus', 'reason'], properties: {
      who: { type: 'string', description: '调查员名字' }, skill: { type: 'string', description: '技能或属性名，比如 侦查、聆听、图书馆使用、敏捷、幸运' },
      difficulty: { type: 'string', enum: ['普通', '困难', '极难'] }, bonus: { type: 'integer', description: '奖励骰个数，惩罚骰写负数，一般是 0' }, reason: { type: 'string' } } } },
    sanity: { type: 'array', description: '理智检定；不需要就空数组', items: { type: 'object', additionalProperties: false, required: ['who', 'loss', 'reason'], properties: {
      who: { type: 'string' }, loss: { type: 'string', description: '成功扣/失败扣，比如 0/1d3、1/1d6、1d4/1d10' }, reason: { type: 'string' } } } },
    damage: { type: 'array', description: '受伤（正数）或治疗（负数，比如急救成功 -1）；不需要就空数组', items: { type: 'object', additionalProperties: false, required: ['who', 'amount', 'reason'], properties: {
      who: { type: 'string' }, amount: { type: 'string', description: '骰子表达式或数字，比如 1d6、1d3+db、-1' }, reason: { type: 'string' } } } },
    ask: { type: 'array', items: { type: 'string' }, description: '接下来想让哪些调查员行动（写名字）；空数组表示让所有人自由行动' },
    memo: { type: 'string', description: '你自己的进度笔记，玩家看不到（200 字内，写到哪了、哪些线索已经给出、接下来打算），会整个替换旧笔记' },
    end: { type: 'boolean', description: '这一局结束了就 true' },
    epilogue: { type: 'string', description: '结束时写尾声：每个调查员的结局、真相揭晓（100~400 字）；没结束留空' },
  },
};
const SCENARIO_SCHEMA = {
  type: 'object', additionalProperties: false, required: ['title', 'intro', 'secret'],
  properties: {
    title: { type: 'string', description: '模组名（12 字内）' },
    intro: { type: 'string', description: '给玩家看的开场背景，不剧透（100~250 字）' },
    secret: { type: 'string', description: '只有 KP 知道的资料：真相、关键 NPC 和动机、3~5 条线索在哪、需要的检定、神话元素、几种结局条件（300~900 字）' },
  },
};
const PC_SCHEMA = {
  type: 'object', additionalProperties: false, required: ['say', 'mood', 'roll'],
  properties: {
    say: { type: 'string', description: '你的调查员这一轮说的话、做的事（1~100 字，动作写在括号里）' },
    mood: { type: 'string' },
    roll: { type: 'object', additionalProperties: false, required: ['skill', 'difficulty', 'reason'], description: '想主动做检定就写技能名，不需要留空字符串', properties: {
      skill: { type: 'string' }, difficulty: { type: 'string', enum: ['普通', '困难', '极难'] }, reason: { type: 'string' } } },
  },
};
const SHEET_SCHEMA = {
  type: 'object', additionalProperties: false, required: ['occupation', 'age', 'background', 'skills', 'interests'],
  properties: {
    occupation: { type: 'string', enum: Object.keys(C.OCCUPATIONS) },
    age: { type: 'integer' },
    background: { type: 'string', description: '调查员的背景故事（30~120 字）' },
    skills: { type: 'array', items: { type: 'string' }, description: '最擅长的 8 个技能，从技能表里挑，按擅长程度排' },
    interests: { type: 'array', items: { type: 'string' }, description: '另外 4 个兴趣技能' },
  },
};

module.exports = function makeTable(api) {
  const dir = api.syncDir('trpg');            // 每一局的记录（跟着同步）
  const cfgFile = path.join(api.dataDir, 'config.json');
  fs.mkdirSync(dir, { recursive: true }); fs.mkdirSync(api.dataDir, { recursive: true });
  let cfg = { ...DEFAULTS };
  try { cfg = { ...DEFAULTS, ...JSON.parse(fs.readFileSync(cfgFile, 'utf8')) }; } catch {}
  const saveCfg = () => { try { writeAtomic(cfgFile, JSON.stringify(cfg, null, 2)); } catch (e) { api.log('设置没存上', e.message); } };

  let game = null, timer = null, busy = false, paused = false, endAsked = false, lastError = null, calling = null, callingGame = null;
  const aiTimes = [];
  const win = () => api.window('table');
  const pets = () => api.pets.list().filter(p => p.alive);
  const petById = id => pets().find(p => p.id === id);
  const fileOf = id => path.join(dir, String(id).replace(/[^\w]/g, '') + '.json');
  const save0 = g => { try { writeAtomic(fileOf(g.id), JSON.stringify(g, null, 1)); } catch (e) { api.log('这一局没存上', e.message); } };
  const save = () => { if (game) save0(game); };
  const log = (entry, g = game) => { g.log.push({ t: Date.now(), ...entry }); };
  const kpName = g => (g.kp === USER ? '你' : (petById(g.kp) || {}).name || g.kpName || 'KP');
  const player = (g, who) => {
    const s = String(who || '').trim().replace(/^@/, ''); if (!s) return null;
    return g.players.find(p => p.sheet && p.sheet.name === s) || g.players.find(p => p.name === s)
      || (/^(你|用户|玩家)$/.test(s) ? g.players.find(p => p.id === USER) : null)
      || g.players.find(p => p.sheet && (p.sheet.name.includes(s) || s.includes(p.sheet.name)));
  };
  const userPlayer = g => g.players.find(p => p.id === USER);

  // 用量：替这一局说话时产生的 token 算进这一局
  api.on('usage', u => {
    const g = callingGame;
    if (!g || !calling || u.pet !== calling) return;
    g.usage.input += u.input || 0; g.usage.output += u.output || 0;
    const c = api.costOf(u.model, u.input || 0, u.output || 0);
    if (c == null) g.usage.unknown = true; else g.usage.cost += c;
  });

  // 上次没跑完的那一局：打开时接着跑（先暂停，等用户点继续）
  try {
    const last = list().find(x => !x.ended);
    if (last) { game = JSON.parse(fs.readFileSync(fileOf(last.id), 'utf8')); paused = true; }
  } catch {}

  function list() {
    try {
      return fs.readdirSync(dir).filter(f => f.endsWith('.json')).map(f => {
        try { const g = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')); return { id: g.id, title: g.title || '（还在准备）', started: g.started, ended: g.ended, kp: g.kpName, n: g.log.length }; } catch { return null; }
      }).filter(Boolean).sort((a, b) => b.started - a.started).slice(0, 50);
    } catch { return []; }
  }

  // 给窗口看的：守秘人资料和 KP 笔记在结束前不给看（用户自己当 KP 时没有这些）
  function view(g = game) {
    const live = pets();
    const avatar = id => { const p = live.find(x => x.id === id); return p ? p.avatar() : null; };
    return {
      cfg, paused, busy, lastError, calling,
      pets: live.map(p => ({ id: p.id, name: p.name, isMain: p.isMain })),
      occupations: Object.keys(C.OCCUPATIONS), help: C.HELP,
      game: g && {
        id: g.id, title: g.title, started: g.started, ended: g.ended, kp: g.kp, kpName: g.kpName, era: g.era, phase: g.phase, round: g.round, wait: g.wait, usage: g.usage,
        scenario: g.scenario && { title: g.scenario.title, intro: g.scenario.intro, secret: g.ended ? g.scenario.secret : undefined },
        memo: g.ended ? g.memo : undefined, epilogue: g.epilogue,
        players: g.players.map(p => ({ ...p, avatar: p.id === USER ? null : avatar(p.id) })),
        pending: g.pending, queue: g.queue,
        log: g.log.filter(e => !e.hidden || g.ended).map(e => ({ ...e, avatar: e.who && e.who !== USER ? avatar(e.who) : null })),
      },
      archive: list(),
    };
  }
  const push = () => { const w = win(); if (w) w.send('table', view()); };

  // ---------- 开一局 ----------
  function newGame(opts = {}) {
    if (game && !game.ended) { game.ended = true; game.epilogue = game.epilogue || '（中途换了一局，没跑完）'; save(); finish(); }
    for (const k of ['kp', 'userName', 'userOcc', 'model', 'era', 'theme']) if (k in opts) cfg[k] = String(opts[k] ?? '');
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
    const players = aiIds.map(id => ({ id, name: petById(id).name, sheet: null }));
    if (userPlays) {
      const occ = C.OCCUPATIONS[cfg.userOcc] ? cfg.userOcc : '私家侦探';
      players.unshift({ id: USER, name: '你', sheet: C.makeSheet({ name: cfg.userName.trim() || '无名调查员', occupation: occ }) });
    }
    game = {
      id: Date.now().toString(36), rules: 'coc7', title: '', started: Date.now(), kp, kpName: kp === USER ? '你' : petById(kp).name, era: cfg.era || DEFAULTS.era,
      theme: String(opts.theme ?? cfg.theme ?? '').slice(0, 300), source: opts.source ? String(opts.source).slice(0, SOURCE_MAX) : '', sourceName: opts.sourceName || '',
      players, scenario: null, log: [], memo: '', pending: [], queue: [], wait: null, waitAfter: false, phase: 'prep', round: 0, ended: false, epilogue: '',
      useChat: cfg.model !== 'idle', usage: { input: 0, output: 0, cost: 0, unknown: false },
    };
    endAsked = false; paused = false; lastError = null;
    const up = userPlayer(game);
    if (up) log({ kind: 'sys', text: `你的调查员：${sheetLine(up.sheet)}。属性是随机掷的，想改用 .st，比如 .st 侦查70` });
    if (kp === USER) { game.title = String(opts.title || game.theme || '你主持的一局').slice(0, 30); }
    save(); push();
    api.emit('peer-talk', { state: 'start', pets: [kp, ...aiIds].filter(id => id !== USER), room: true });
    schedule(300);
    return { ok: true };
  }
  function finish() {
    if (!game) return;
    api.emit('peer-talk', { state: 'stop', pets: [game.kp, ...game.players.map(p => p.id)].filter(id => id !== USER), room: true });
    clearTimeout(timer); timer = null;
  }
  const sheetLine = s => `${s.name}，${s.age} 岁${s.occupation}，HP ${s.hp}/${s.hpMax} SAN ${s.san} 幸运 ${s.luck}`;
  const topSkills = s => (s.picked || []).map(k => `${k}${s.skills[k]}`).join(' ');
  const sheetBrief = s => `${sheetLine(s)}；${C.ATTRS.map(k => `${C.ATTR_ZH[k]}${s.attrs[k]}`).join(' ')}；擅长：${topSkills(s)}${s.status.length ? `；状态：${s.status.join('、')}` : ''}`;

  // ---------- 掷骰 ----------
  // 某个调查员做一次检定，结果写进记录。返回记录条目
  function doCheck(g, p, { skill, value = null, difficulty = 'regular', bonus = 0, reason = '' }) {
    let label = skill, v = value;
    if (v == null) { const f = C.valueOf(p.sheet, skill); if (!f) { log({ kind: 'roll', who: p.id, name: p.sheet.name, text: `${p.sheet.name}卡上没有「${skill}」，按 0 算：失败` }, g); return { success: false }; } label = f.label; v = f.value; }
    const r = C.check(v, { difficulty, bonus });
    const tag = `${C.DIFF[r.difficulty] === '普通' ? '' : C.DIFF[r.difficulty]}${label}${r.bonus > 0 ? `（奖励骰×${r.bonus}）` : r.bonus < 0 ? `（惩罚骰×${-r.bonus}）` : ''}`;
    log({ kind: 'roll', who: p.id, name: p.sheet.name, text: `${p.sheet.name}的${tag}检定${reason ? `（${reason}）` : ''}：${r.text}`, level: r.level, success: r.success }, g);
    return r;
  }
  function doSan(g, p, { loss, reason = '' }) {
    const r = C.sanCheck(p.sheet.san, loss);
    p.sheet.san = r.after;
    if (r.after <= 0 && !p.sheet.status.includes('永久疯狂')) p.sheet.status.push('永久疯狂');
    log({ kind: 'roll', who: p.id, name: p.sheet.name, text: `${p.sheet.name}的${r.text}${reason ? `（${reason}）` : ''}${r.notes.length ? '。' + r.notes.join('；') : ''}`, level: r.check.level, success: r.check.success }, g);
    return r;
  }
  function doDamage(g, p, { amount, reason = '' }) {
    const s = String(amount || '').trim(); const neg = /^-/.test(s);
    const rr = C.roll(neg ? s.slice(1) : s, { db: p.sheet.db }); const n = neg ? -rr.total : rr.total;
    const r = C.damage(p.sheet, n);
    log({ kind: 'roll', who: p.id, name: p.sheet.name, text: `${p.sheet.name}${n >= 0 ? '受伤' : '恢复'} ${rr.text.includes('=') ? rr.text : Math.abs(n)}${reason ? `（${reason}）` : ''}，HP ${r.before} → ${r.after}${r.notes.length ? '。' + r.notes.join('；') : ''}` }, g);
  }

  // 用户的骰子指令。actor 是用户自己的调查员（当 KP 时为 null，要用 @名字 指定）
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
      case 'roll': {
        const r = C.roll(c.expr, { db: who ? who.sheet.db : '0' });
        log({ kind: 'roll', who: who ? who.id : USER, name: who ? who.sheet.name : '你', text: `${who ? who.sheet.name : '你'}掷骰${c.reason ? `（${c.reason}）` : ''}：${r.text}` });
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
        doCheck(g, who, { skill: c.skill || (pend && pend.skill), value: c.value, difficulty: c.difficulty !== 'regular' ? c.difficulty : pend ? pend.difficulty : 'regular', bonus: c.bonus || (pend ? pend.bonus : 0), reason: pend ? pend.reason : '' });
        return;
      }
      case 'san': {
        const i = g.pending.findIndex(x => x.kind === 'san' && x.who === who.id); if (i >= 0) g.pending.splice(i, 1);
        if (c.value != null) who.sheet.san = c.value;
        doSan(g, who, { loss: c.loss }); return;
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
        const f = C.valueOf(who.sheet, c.skill); const v = c.value ?? (f ? f.value : null);
        if (v == null) throw new Error(`卡上没有「${c.skill}」`);
        const r = C.growth(v); if (f && r.up) C.setValue(who.sheet, f.key, '=', r.after);
        log({ kind: 'roll', who: who.id, name: who.sheet.name, text: `${who.sheet.name}的${f ? f.label : c.skill}成长：${r.text}` }); return;
      }
      default: throw new Error(`不认识这个指令。打 .help 看看能用哪些`);
    }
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
    if (game.phase === 'prep' && game.kp !== USER) return { ok: false, text: 'KP 还在准备，等一下' };
    if (game.kp === USER) {
      log({ kind: 'kp', who: USER, name: 'KP（你）', text });
      // 点了名的先行动，没点名就大家轮一遍
      const ai = game.players.filter(p => p.id !== USER);
      const named = ai.filter(p => text.includes(p.name) || (p.sheet && text.includes(p.sheet.name)));
      game.queue = (named.length ? named : ai).map(p => p.id);
      game.round++;
    } else {
      const me = userPlayer(game);
      log({ kind: 'user', who: USER, name: me ? me.sheet.name : '你', text });
      autoRollLeft();
    }
    game.wait = null; game.waitAfter = false;
    for (const p of game.players) if (p.id !== USER) { const pet = petById(p.id); if (pet) pet.noteRoom({ topic: `跑团：${game.title}`, name: null, content: text }); }
    save(); push(); if (!paused) schedule(600);
    return { ok: true };
  }
  // 用户没掷就继续了：剩下等着用户掷的检定程序替他掷
  function autoRollLeft() {
    const g = game, left = g.pending.filter(x => x.who === USER || !g.players.some(p => p.id === x.who));
    g.pending = g.pending.filter(x => !left.includes(x));
    for (const x of left) { const p = g.players.find(q => q.id === x.who); if (!p) continue; x.kind === 'san' ? doSan(g, p, x) : doCheck(g, p, x); }
  }
  // 「这轮不行动」/ 继续
  function skip() {
    if (!game || game.ended) return view();
    if (paused) { paused = false; schedule(200); push(); return view(); }
    if (game.wait) { autoRollLeft(); game.wait = null; log({ kind: 'sys', text: game.kp === USER ? '（你让大家继续）' : '（你这轮没有行动）' }); save(); schedule(200); }
    push(); return view();
  }
  function rollPending(i) {
    const g = game; const x = g && g.pending[i];
    if (!x) return view();
    const p = g.players.find(q => q.id === x.who); g.pending.splice(i, 1);
    if (p) x.kind === 'san' ? doSan(g, p, x) : doCheck(g, p, x);
    save(); push(); return view();
  }

  // ---------- 推进 ----------
  function schedule(ms) { clearTimeout(timer); timer = setTimeout(() => step().catch(e => { lastError = e.message; busy = false; push(); }), ms); }
  async function step() {
    const g = game;
    if (!g || g.ended || paused || busy) return;
    if (api.quiet && api.quiet()) return schedule(30000);   // 免打扰：先停着
    const now = Date.now();
    while (aiTimes.length && now - aiTimes[0] > 60e3) aiTimes.shift();
    if (aiTimes.length >= cfg.perMinute) return schedule(aiTimes[0] + 60e3 - now + 200);
    if (g.phase === 'prep') return prep(g);
    if (g.wait) return;
    const next = g.queue[0];
    if (next) return pcTurn(g, next);
    if (g.waitAfter || g.kp === USER) { g.wait = USER; g.waitAfter = false; save(); push(); return; }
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
      const task = `你要当一场「克苏鲁的呼唤」第七版跑团的守秘人（KP）。先准备一个 1~2 小时能跑完的短模组。时代：${g.era}。调查员 ${g.players.length} 人。` +
        (g.source ? '用户给了一份模组（在下面），把它整理成开场背景和守秘人资料，忠于原作。' : `主题：${g.theme || '你自由发挥，经典的克苏鲁式调查，有悬疑、有线索、有恐怖但别血腥过头'}。`) +
        '开场背景只写调查员一开始就知道的事，不剧透。';
      const r = await act(g, kp, { task, content: g.source ? `模组原文：\n${g.source}` : '开始准备吧。', schema: SCENARIO_SCHEMA, sayKeys: ['intro'], label: 'trpg' });
      if (stale(g)) return;
      if (!r || !r.intro) { push(); return schedule(15000); }
      g.scenario = { title: String(r.title || '无名的模组').slice(0, 30), intro: String(r.intro), secret: String(r.secret || '') };
      g.title = g.scenario.title;
      log({ kind: 'intro', who: g.kp, name: kp.name, text: `《${g.scenario.title}》\n${g.scenario.intro}` }, g);
      save(); push(); return schedule(800);
    }
    const todo = g.players.find(p => !p.sheet);
    if (todo) {
      const pet = petById(todo.id);
      if (!pet) { g.players = g.players.filter(p => p !== todo); log({ kind: 'sys', text: `${todo.name}不在桌面上，这局不参加了` }, g); save(); push(); return schedule(300); }
      const task = `你要参加一场「克苏鲁的呼唤」第七版跑团，当调查员。调查员就是你自己，生活在${g.era}：名字就用你的名字「${pet.name}」，性格照你自己的来。` +
        `从职业表里挑一个最像你的，写一段背景，从技能表里挑最擅长的 8 个和 4 个兴趣技能。技能表：${Object.keys(C.SKILLS).join('、')}。数值由程序算，你不用写。`;
      const r = await act(g, pet, { task, content: g.scenario ? `这次的模组：《${g.scenario.title}》\n${g.scenario.intro}` : '这次由用户当 KP。', schema: SHEET_SCHEMA, sayKeys: ['background'], label: 'trpg' });
      if (stale(g)) return;
      todo.sheet = C.makeSheet({ name: pet.name, occupation: r && r.occupation, age: r && r.age, background: r && r.background, skills: r && r.skills, interests: r && r.interests });
      if (!r) todo.sheet.background = '（没想好背景，程序替她随便车了一张）';
      lastError = null;
      log({ kind: 'sys', who: todo.id, text: `${pet.name}车好了卡：${sheetLine(todo.sheet)}；擅长 ${topSkills(todo.sheet)}${todo.sheet.background ? `\n${todo.sheet.background}` : ''}` }, g);
      save(); push(); return schedule(800);
    }
    g.phase = 'play';
    if (g.kp === USER) { log({ kind: 'sys', text: '大家都准备好了。你是 KP，描述开场吧。要谁检定就打 .ra 技能 @名字' }, g); g.wait = USER; }
    save(); push(); schedule(300);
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
    const task = `你是这场「克苏鲁的呼唤」第七版跑团的守秘人（KP），用你自己的说话风格主持，但要有克苏鲁的氛围。时代：${g.era}。\n` +
      `# 调查员\n${g.players.filter(p => p.sheet).map(p => `- ${p.sheet.name}（${p.id === USER ? '用户扮演' : `${p.name}扮演`}）：${sheetBrief(p.sheet)}`).join('\n')}\n` +
      `# 模组《${g.scenario.title}》\n开场背景（玩家知道）：${g.scenario.intro}\n守秘人资料（不要直接告诉玩家，让他们自己调查出来）：${g.scenario.secret}\n` +
      (g.source ? `模组原文（节选）：\n${g.source}\n` : '') +
      `# 你的笔记\n${g.memo || '（还没有）'}\n` +
      `# 规则\n- 骰子由程序掷，你绝对不要自己编骰子结果或替调查员决定检定成败。需要检定时写进 checks（技能用卡上的名字），理智检定写进 sanity，受伤写进 damage，下一轮你会看到结果再描述后果。\n` +
      `- 只有结果不确定、失败有代价时才要检定；困难、极难用在确实难的事上。看到恐怖的东西才过理智（常见 0/1d3、1/1d6，神话生物 1/1d10 起）。\n` +
      `- 描述场景和 NPC 的言行，给调查员留下行动空间，不要替调查员行动或说话。每轮 30~300 字。\n` +
      `- ask 写这轮想让谁行动；${userPlayer(g) ? '写了用户的调查员名字时，会等用户回复。' : ''}\n- ${rules}`;
    const r = await act(g, kp, { task, content: `最近的记录：\n${transcript(g)}\n\n轮到你（KP）了。`, schema: KP_SCHEMA, sayKeys: ['narration', 'epilogue'], label: 'trpg' });
    if (stale(g)) return;
    if (!r || !String(r.narration || '').trim()) { push(); return schedule(15000); }
    g.round++;
    const say = String(r.narration).trim();
    log({ kind: 'kp', who: g.kp, name: kp.name, text: say, mood: r.mood }, g);
    kp.say(say.length > 70 ? say.slice(0, 68) + '…' : say, r.mood, Math.min(12000, 3000 + Math.min(say.length, 70) * 150));
    if (typeof r.memo === 'string' && r.memo.trim()) g.memo = r.memo.trim().slice(0, 600);
    const arr = x => (Array.isArray(x) ? x : []);
    for (const x of arr(r.damage)) { const p = player(g, x.who); if (p && p.sheet) { try { doDamage(g, p, x); } catch (e) { api.log('伤害没算', e.message); } } }
    for (const x of arr(r.checks)) {
      const p = player(g, x.who); if (!p || !p.sheet || !x.skill) continue;
      const item = { kind: 'check', who: p.id, skill: String(x.skill), difficulty: C.normDiff(x.difficulty), bonus: Math.max(-2, Math.min(2, Math.round(Number(x.bonus) || 0))), reason: String(x.reason || '') };
      if (p.id === USER) g.pending.push(item); else doCheck(g, p, item);
    }
    for (const x of arr(r.sanity)) {
      const p = player(g, x.who); if (!p || !p.sheet) continue;
      const item = { kind: 'san', who: p.id, loss: String(x.loss || '0/1d3'), reason: String(x.reason || '') };
      if (p.id === USER) g.pending.push(item); else { try { doSan(g, p, item); } catch (e) { api.log('理智检定没算', e.message); } }
    }
    if (r.end || phase === 'mustEnd') return endGame(g, String(r.epilogue || '').trim());
    // 接下来谁行动
    const asked = arr(r.ask).map(n => player(g, n)).filter(Boolean);
    const ai = (asked.length ? asked : g.players).filter(p => p.id !== USER && p.sheet && !p.sheet.status.includes('死亡'));
    g.queue = [...new Set(ai.map(p => p.id))];
    const up = userPlayer(g);
    g.waitAfter = !!(up && (!asked.length || asked.includes(up) || g.pending.some(x => x.who === USER)));
    for (const p of g.players) if (p.id !== USER) { const pet = petById(p.id); if (pet) pet.noteRoom({ topic: `跑团：${g.title}`, name: `KP ${kp.name}`, content: say }); }
    save(); push(); schedule(Math.max(2500, 1200 + say.length * 40));
  }

  // AI 调查员的一轮
  async function pcTurn(g, id) {
    const p = g.players.find(x => x.id === id), pet = petById(id);
    if (!p || !pet || !p.sheet) { g.queue.shift(); save(); return schedule(200); }
    const task = `你在和用户一起跑团（「克苏鲁的呼唤」第七版），KP 是${kpName(g)}。你扮演的调查员就是你自己：${sheetBrief(p.sheet)}。\n背景：${p.sheet.background}\n` +
      `其他调查员：${g.players.filter(x => x !== p && x.sheet).map(x => `${x.sheet.name}（${x.id === USER ? '用户' : x.name}）`).join('、') || '没有'}。\n` +
      `根据 KP 最新的描述和大家的行动，说出你这一轮做什么、说什么（1~100 字，动作写在括号里），带着你自己的性格。` +
      `想做一件结果不确定的事（比如搜查房间、偷听、说服 NPC），就在 roll.skill 写技能名（用你卡上有的），程序会替你掷；不需要就留空。` +
      `别替 KP 描述结果，别替别的调查员行动，别自己编骰子结果。${p.sheet.status.length ? `你现在的状态：${p.sheet.status.join('、')}，按这个状态来演。` : ''}`;
    const r = await act(g, pet, { task, content: `最近的记录：\n${transcript(g, id)}\n\n轮到你（${p.sheet.name}）了。`, schema: PC_SCHEMA, sayKeys: ['say'], label: 'trpg' });
    if (stale(g)) return;
    if (g.queue[0] === id) g.queue.shift();
    if (!r || !String(r.say || '').trim()) { save(); push(); return schedule(3000); }
    const say = String(r.say).trim();
    log({ kind: 'pc', who: id, name: p.sheet.name, text: say, mood: r.mood }, g);
    pet.say(say.length > 70 ? say.slice(0, 68) + '…' : say, r.mood, Math.min(10000, 2500 + Math.min(say.length, 70) * 150));
    const roll = r.roll && String(r.roll.skill || '').trim();
    if (roll) doCheck(g, p, { skill: roll, difficulty: C.normDiff(r.roll.difficulty), reason: String(r.roll.reason || '') });
    for (const x of g.players) if (x.id !== USER) { const pt = petById(x.id); if (pt) pt.noteRoom({ topic: `跑团：${g.title}`, name: x.id === id ? null : p.sheet.name, content: say, mine: x.id === id }); }
    save(); push(); schedule(Math.max(2000, 1000 + say.length * 40));
  }

  // 给模型看的最近记录
  function transcript(g, me) {
    return g.log.slice(-40).map(e => {
      if (e.kind === 'kp') return `【KP】${e.text}`;
      if (e.kind === 'intro') return `【开场背景】${e.text}`;
      if (e.kind === 'roll') return `【骰子】${e.text}`;
      if (e.kind === 'sys') return `【系统】${e.text}`;
      return `${e.who === me ? '（你）' : ''}${e.name}${e.kind === 'user' ? '（用户）' : ''}：${e.text}`;
    }).join('\n');
  }

  function endGame(g, epilogue) {
    g.ended = true; g.epilogue = epilogue || '（这局结束了）'; g.wait = null; g.queue = []; g.pending = [];
    log({ kind: 'sys', text: `这局结束了。\n${g.epilogue}` }, g);
    const fates = g.players.filter(p => p.sheet).map(p => `${p.sheet.name} HP${p.sheet.hp} SAN${p.sheet.san}${p.sheet.status.length ? '（' + p.sheet.status.join('、') + '）' : ''}`).join('，');
    for (const id of [g.kp, ...g.players.map(p => p.id)]) {
      if (id === USER) continue; const pet = petById(id);
      if (pet) pet.noteRoom({ topic: `跑团：${g.title}`, content: `一起跑完了《${g.title}》（KP 是${kpName(g)}）。${g.epilogue.slice(0, 300)} 最后：${fates}`, summary: true });
    }
    save(); push(); finish();
  }

  return {
    view, newGame, userSay, skip, rollPending,
    open: () => { api.openWindow({ id: 'table', page: 'table.html', title: '跑团', width: 1100, height: 860, minWidth: 640, minHeight: 520 }); setTimeout(push, 300); },
    pause: on => { paused = !!on; if (!paused) schedule(300); push(); return view(); },
    end: () => {
      if (!game || game.ended) return view();
      if (game.kp === USER) { endGame(game, '（KP 宣布这局结束）'); return view(); }
      endAsked = true; paused = false; autoRollLeft(); game.wait = null; game.waitAfter = false; game.queue = []; schedule(200); push(); return view();
    },
    load: id => { try { return view(JSON.parse(fs.readFileSync(fileOf(id), 'utf8'))).game; } catch { return null; } },
    // 当前这一局没结束时，接着上次的跑（换成那一局）
    resume: id => {
      try {
        const g = JSON.parse(fs.readFileSync(fileOf(id), 'utf8')); if (g.ended) return view();
        if (game && game.id !== g.id && !game.ended) { save(); finish(); }
        game = g; paused = true; push(); return view();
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
