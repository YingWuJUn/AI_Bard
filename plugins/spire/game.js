// 爬塔：让桌面上的角色玩《杀戮尖塔2》，或者看你玩、给你出主意。
//
// 两种玩法：
//   她来玩（play）：她操作连着的那个游戏。单人局就是她自己爬；多人联机局里她是你的队友（她要有自己的游戏客户端）。
//   你玩她看（advise）：她只读画面，到关键的时候说两句、出主意；你点「照做」程序才替你操作，不点就当没听见。
//
// 每秒读一次画面（本机接口，不花钱）。只有画面变了、轮到自己、没在等队友时才问模型；
// 战斗里一次让她把这回合要出的牌按顺序写好，程序一张张出（出完一张手牌编号会变，按牌名找回来），画面变了就停下重新问。
const fs = require('fs');
const path = require('path');
const { writeAtomic } = require('../../src/core/safe');
const S = require('./sts2');

const DEFAULTS = { url: S.DEFAULT_URL, pet: 'main', mode: 'play', advise: 'key', model: 'chat', perMinute: 8, delay: 1200, bubble: true, keepGoing: false, character: '' };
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
  type: 'object', additionalProperties: false, required: ['say', 'mood', 'plan', 'actions'],
  properties: {
    say: { type: 'string', description: '想对用户说的一句话（用你自己的口吻，1~40 字）；不用每次都说，没什么好说的留空' },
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

module.exports = function makeGame(api) {
  const dir = api.syncDir('spire');           // 往期记录（跟着同步）
  const cfgFile = path.join(api.dataDir, 'config.json');
  for (const d of [dir, api.dataDir]) fs.mkdirSync(d, { recursive: true });
  const histFile = path.join(dir, 'history.json');
  let cfg = { ...DEFAULTS };
  try { cfg = { ...DEFAULTS, ...JSON.parse(fs.readFileSync(cfgFile, 'utf8')) }; } catch {}
  const saveCfg = () => { try { writeAtomic(cfgFile, JSON.stringify(cfg, null, 2)); } catch (e) { api.log('设置没存上', e.message); } };
  const client = S.makeClient(cfg.url);

  let running = false, timer = null, busy = false, calling = null, cur = null, curFp = '', decidedFp = '', prevType = '', prevRound = 0;
  let conn = { ok: false, text: '还没连', hello: '' }, status = '', proposal = null, failStreak = 0, lastFail = '', userNote = '', overFp = '', runInfo = null;
  const log = [], aiTimes = [], usage = { input: 0, output: 0, cost: 0, unknown: false };
  const win = () => api.window('spire');
  const pets = () => api.pets.list().filter(p => p.alive);
  const pet = () => pets().find(p => p.id === cfg.pet) || pets().find(p => p.isMain) || pets()[0] || null;
  const add = (kind, text, extra) => { log.push({ t: Date.now(), kind, text: String(text || ''), ...extra }); if (log.length > LOG_MAX) log.splice(0, log.length - LOG_MAX); };
  const sleep = ms => new Promise(r => setTimeout(r, ms));

  api.on('usage', u => {
    if (!calling || u.pet !== calling) return;
    usage.input += u.input || 0; usage.output += u.output || 0;
    const c = api.costOf(u.model, u.input || 0, u.output || 0);
    if (c == null) usage.unknown = true; else usage.cost += c;
  });

  const history = () => { try { return JSON.parse(fs.readFileSync(histFile, 'utf8')); } catch { return []; } };

  function view() {
    const p = pet();
    return {
      cfg, running, busy, status, conn: { ...conn, mp: client.mp, url: client.url }, proposal, usage, userNote,
      calling: calling && (pets().find(x => x.id === calling) || {}).name,
      pet: p ? { id: p.id, name: p.name, avatar: p.avatar() } : null,
      pets: pets().map(x => ({ id: x.id, name: x.name, avatar: x.avatar() })),
      game: cur ? summary(cur) : null, log: log.slice(-150), history: history().slice(-20).reverse(),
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
  const push = () => { const w = win(); if (w) w.send('spire', view()); };
  const schedule = ms => { clearTimeout(timer); timer = setTimeout(tick, ms); };
  const windowOpen = () => { const w = win(); return !!(w && w.isOpen); };

  async function tick() {
    timer = null;
    if (!running && !windowOpen()) return;          // 没在玩、窗口也关了：不读
    try {
      const s = await client.state();
      if (!conn.ok) { conn = { ok: true, text: '连上了', hello: await client.hello().catch(() => '') }; }
      cur = s; curFp = S.fingerprint(s);
    } catch (e) {
      const was = conn.ok; conn = { ok: false, text: friendly(e), hello: '' };
      if (was) add('sys', `和游戏断开了：${conn.text}`);
      push(); return schedule(running ? 3000 : 5000);
    }
    try { await step(); } catch (e) { add('err', e.message); api.log('爬塔出错', e.stack || e.message); }
    prevType = cur ? cur.state_type : prevType;
    if (cur && S.isCombat(cur)) prevRound = (cur.battle || {}).round || 0; else prevRound = 0;
    push(); schedule(running ? 1000 : 2500);
  }

  async function step() {
    const s = cur;
    if (s.run && s.player) runInfo = { act: s.run.act, floor: s.run.floor, ascension: s.run.ascension, character: s.player.character, hp: s.player.hp, maxHp: s.player.max_hp, mp: client.mp };
    if (s.state_type === 'game_over' && overFp !== curFp && running) { overFp = curFp; return gameOver(s); }
    if (!running) { status = conn.ok ? '' : conn.text; return; }
    if (busy) return;
    if (api.quiet && api.quiet()) { status = '免打扰中，先停着'; return; }
    const w = S.waiting(s); if (w) { status = w; return; }
    if (curFp === decidedFp) { status = cfg.mode === 'advise' ? '在看你玩' : '等画面变化'; return; }
    if (cfg.mode === 'advise' && !shouldAdvise(s)) { decidedFp = curFp; status = '在看你玩'; if (proposal && proposal.fp !== curFp) proposal = null; return; }
    const now = Date.now(); while (aiTimes.length && now - aiTimes[0] > 60000) aiTimes.shift();
    if (aiTimes.length >= cfg.perMinute) { status = '想得太快了，歇一下（每分钟次数上限）'; return; }
    await decide(s, curFp, { advise: cfg.mode === 'advise' });
  }

  function shouldAdvise(s) {
    if (cfg.advise === 'off') return false;
    const t = s.state_type;
    if (t !== prevType && KEY_TYPES.has(t)) return true;
    if (cfg.advise === 'all' && S.isCombat(s) && ((s.battle || {}).round || 0) !== prevRound) return true;
    return false;
  }

  function promptFor(s, md, advise) {
    const p = pet(), mp = client.mp;
    const who = advise
      ? `用户正在玩电子游戏《杀戮尖塔2》（Slay the Spire 2，卡牌构筑爬塔），你在旁边看着。看懂现在的局面，给用户出个主意：plan 写建议怎么做和为什么，actions 写成具体步骤（用户点「照做」时程序会替他按顺序操作）。不确定就说不确定，别装懂。`
      : mp ? `你在和用户双排《杀戮尖塔2》（Slay the Spire 2，卡牌构筑爬塔）多人联机：你操作你自己的角色，用户是你的队友。注意队友的血量和意图，商量着来；结束回合是投票，大家都结束才会结束。`
        : `你在玩电子游戏《杀戮尖塔2》（Slay the Spire 2，卡牌构筑爬塔），这一局由你自己操作，用户在旁边看你玩。`;
    const task = `${who}\n每次给你游戏现在的画面（文字版，游戏原文可能是英文），你决定接下来做什么，按 JSON 回。\n` +
      `规则：actions 只能用「现在能做的动作」里的；index 用画面上写的编号（出牌用手牌编号，药水用 slot）；要选目标的牌和药水在 target 写敌人的 entity_id。` +
      `战斗里一次把这回合要出的牌按顺序写好（程序出完一张会按牌名找回下一张的编号），能量用完或者不想出了最后写 end_turn。别的画面一般一步。` +
      `say 是你想对用户说的话，用你自己的口吻，像朋友打游戏时随口说的那样，不用每次都说。` +
      (cfg.character && !advise ? `\n开新局选角色时选 ${cfg.character}。` : '') +
      `\n别点退出游戏、放弃存档、切换存档槽这类菜单。`;
    const recent = log.filter(e => e.kind === 'act' || e.kind === 'plan' || e.kind === 'user').slice(-8).map(e => `- ${e.kind === 'user' ? '用户说：' : ''}${e.text}`).join('\n');
    const content = `现在能做的动作：${S.allowedActions(s, mp).join(', ')}\n\n${S.brief(s, mp)}\n\n游戏画面：\n${String(md || '').slice(0, 14000)}` +
      (recent ? `\n\n刚才：\n${recent}` : '') + (lastFail ? `\n\n上一次没做成：${lastFail}（换个做法）` : '') + (userNote ? `\n\n用户刚对你说：${userNote}` : '') +
      `\n\n${advise ? '你的建议？' : '轮到你了。'}`;
    return { task, content, p };
  }

  async function ask(p, opts) {
    busy = true; calling = p.id; push();
    try { const r = await p.actAs({ useChat: cfg.model !== 'idle', label: 'spire', ...opts }); aiTimes.push(Date.now()); return r; }
    catch (e) { add('err', `${p.name}：${e.message}`); aiTimes.push(Date.now()); return null; }
    finally { busy = false; calling = null; }
  }

  async function decide(s, fp, { advise = false, manual = false } = {}) {
    const p = pet(); if (!p) { status = '桌面上没有角色'; return; }
    let md = ''; try { md = await client.state({ markdown: true }); } catch {}
    const { task, content } = promptFor(s, md, advise);
    status = `${p.name}在想…`; push();
    const r = await ask(p, { task, content, schema: DECIDE_SCHEMA, sayKeys: ['say', 'plan'] });
    decidedFp = fp; const note = userNote; userNote = '';
    if (!r) { lastFail = ''; status = `${p.name}没回出来（模型没设好，或者被审核拦下）`; if (note) userNote = note; return; }
    const say = String(r.say || '').trim(), plan = String(r.plan || '').trim();
    const actions = Array.isArray(r.actions) ? r.actions.slice(0, 12) : [];
    if (say) { add('say', say, { name: p.name, avatar: p.avatar() }); if (cfg.bubble) p.say(say, r.mood); }
    if (advise) {
      proposal = actions.length || plan ? { fp, plan, actions, text: actions.map(a => describe(a, s)).join(' → '), manual } : null;
      if (plan) add('plan', plan, { name: p.name, advice: true });
      status = proposal ? '出了个主意' : '在看你玩';
      return;
    }
    if (plan) add('plan', plan, { name: p.name });
    await execute(actions, s);
  }

  // 照顺序做；画面换了就停（战斗里出牌不算换）
  async function execute(actions, s0) {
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
      const q = S.toRequest(a, s, client.mp);
      if (q.error) { add('err', q.error); if (!done) return fail(q.error); break; }
      const res = await client.act(q.body).catch(e => ({ ok: false, text: friendly(e) }));
      add(res.ok ? 'act' : 'err', `${describe(a, s)}${res.ok ? '' : '：' + res.text}`);
      if (!res.ok) { if (!done) return fail(`${describe(a, s)}：${res.text}`); break; }
      done++;
    }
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
    const tgt = a.target ? ` → ${enemy ? enemy.name : a.target}` : '';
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
      case 'claim_reward': { const it = ((s.rewards || {}).items || []).find(x => x.index === a.index); return `领 ${it ? it.description || it.type : '#' + a.index}`; }
      case 'choose_event_option': { const o = ((s.event || {}).options || []).find(x => x.index === a.index); return `选「${o ? o.title : '#' + a.index}」`; }
      case 'choose_rest_option': return `篝火：选 #${a.index}`;
      case 'shop_purchase': return `买 #${a.index}`;
      case 'proceed': return '继续往前';
      default: return `${a.action}${a.index >= 0 ? ' #' + a.index : ''}${a.option ? ' ' + a.option : ''}`;
    }
  }

  async function gameOver(s) {
    const info = runInfo || {}, p = pet();
    const died = s.player && s.player.hp <= 0;
    const result = `${info.character || '?'} 到第 ${info.act || '?'} 幕第 ${info.floor || '?'} 层${died ? '倒下了' : '，这局结束了'}`;
    add('sys', `这局结束：${result}`);
    if (p) {
      const r = await ask(p, { task: `你刚${cfg.mode === 'advise' ? '看用户' : client.mp ? '和用户双排' : '自己'}玩完一局《杀戮尖塔2》。说一句感想，再写一句记进日记。`, content: `结果：${result}\n\n这局最后的记录：\n${log.slice(-20).map(e => '- ' + e.text).join('\n')}`, schema: END_SCHEMA, sayKeys: ['say', 'diary'] });
      if (r && r.say) { add('say', r.say, { name: p.name, avatar: p.avatar() }); if (cfg.bubble) p.say(r.say, r.mood); }
      try { p.noteRoom({ topic: '爬塔', content: `${cfg.mode === 'advise' ? '看用户玩' : client.mp ? '和用户双排' : '自己玩'}《杀戮尖塔2》：${result}。${r && r.diary ? r.diary : ''}`, summary: true }); } catch {}
    }
    const h = history(); h.push({ t: Date.now(), pet: p ? p.name : '', mode: cfg.mode, mp: client.mp, character: info.character || '', act: info.act || 0, floor: info.floor || 0, died: !!died });
    try { writeAtomic(histFile, JSON.stringify(h.slice(-200), null, 1)); } catch {}
    if (cfg.mode === 'play') {
      await sleep(cfg.delay);
      const res = await client.act({ action: 'menu_select', option: 'main_menu' }).catch(e => ({ ok: false, text: e.message }));
      add(res.ok ? 'act' : 'err', res.ok ? '回主菜单' : `回主菜单没成：${res.text}`);
      if (!cfg.keepGoing) { running = false; status = ''; add('sys', '停下了。想再来一局就按「开始」'); }
    }
  }

  function friendly(e) {
    const m = String(e && (e.cause && e.cause.code || e.message) || e);
    if (/ECONNREFUSED|fetch failed/i.test(m)) return '连不上游戏：游戏开着吗？STS2MCP 模组装好、在游戏设置里打开了吗？';
    if (/timeout|aborted/i.test(m)) return '游戏没回话（超时）';
    return m;
  }

  return {
    view,
    open: () => { api.openWindow({ id: 'spire', page: 'spire.html', title: '爬塔', width: 980, height: 760, minWidth: 560, minHeight: 480 }); setTimeout(() => { push(); if (!timer) tick(); }, 300); },
    start: () => { if (!pet()) return { ok: false, text: '桌面上没有角色' }; running = true; failStreak = 0; lastFail = ''; decidedFp = ''; overFp = ''; status = '开始了'; add('sys', cfg.mode === 'advise' ? `${pet().name}开始看你玩` : `${pet().name}开始玩${client.mp ? '（双排）' : ''}`); if (!timer || !busy) schedule(50); push(); return view(); },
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
      if ('url' in p) { try { client.url = p.url; cfg.url = client.url; conn = { ok: false, text: '重新连…', hello: '' }; } catch (e) { return { ok: false, text: e.message }; } }
      if ('pet' in p) cfg.pet = String(p.pet);
      if ('mode' in p) { cfg.mode = p.mode === 'advise' ? 'advise' : 'play'; proposal = null; decidedFp = ''; }
      if ('advise' in p) cfg.advise = ['off', 'key', 'all'].includes(p.advise) ? p.advise : 'key';
      if ('model' in p) cfg.model = p.model === 'idle' ? 'idle' : 'chat';
      if ('perMinute' in p) cfg.perMinute = Math.max(1, Math.min(60, Math.round(Number(p.perMinute) || DEFAULTS.perMinute)));
      if ('delay' in p) cfg.delay = Math.max(0, Math.min(10000, Math.round(Number(p.delay) || 0)));
      for (const k of ['bubble', 'keepGoing']) if (k in p) cfg[k] = !!p[k];
      if ('character' in p) cfg.character = String(p.character || '').trim().slice(0, 40);
      saveCfg(); if (!timer) schedule(50); push(); return view();
    },
    test: async () => { try { const h = await client.hello(); const s = await client.state(); conn = { ok: true, text: '连上了', hello: h }; cur = s; curFp = S.fingerprint(s); push(); return { ok: true, text: `${h}（${client.mp ? '多人联机局' : '单人'}，现在在 ${s.state_type}）` }; } catch (e) { conn = { ok: false, text: friendly(e), hello: '' }; push(); return { ok: false, text: conn.text }; } },
    get active() { return running; },
  };
};
