// 工作室插件：选一个 harness 当调度者，把需求拆成任务、分给各个角色，大家在项目里协同干活。设计见 DECISIONS #68-70。
// 我们只做"调用的集合"：记忆和工具都用各家 harness 自己的（CLAUDE.md、AGENTS.md…），工作室里默认不带她的人设和记忆。
const fs = require('fs');
const path = require('path');
const H = require('./harness');
const Remote = require('./remote');
const { run: exec } = require('../../src/core/proc');

const DEFAULTS = {
  dispatcher: { harness: 'claude', model: '', effort: '' },
  team: {},                 // 桌宠 id → { role: '程序员', worker: 'text' | 'claude' | 'codex' | 'agy' | 'dsh', model: '', verifier: false（蜂群模式的验证员） }
                            // 联机房间里别的电脑带来的角色（id 是 r:电脑:角色）只有 { role, off: true（这一轮不让它参加） }
  serve: false,             // 我在别人的联机房间里时，接不接房主工作室派来的活（remote.js）。默认不接
  currency: 'CNY', persona: false,
  mode: '',                 // 工作方式：'queue' 排队 / 'swarm' 蜂群 / 'team' 团队。空着的是旧配置，看下面的 swarm
  swarm: false,             // 蜂群模式（照 Antigravity /swarm，DECISIONS #101）。和 mode 一起存着（mode === 'swarm'），旧版本只认这个
  parallel: 3,              // 蜂群模式下最多几个任务同时做
  branches: true,           // 每个 AI 在 项目/.studio/自己名字 的子文件夹里干活，那是它自己的分支；做完由指挥者决定合并哪些（用户 2026-11-11，DECISIONS #102）
  overrides: {},            // harness id → { command, model, args: { plan, edit, auto, cloud } }
  projects: [],             // { id, name, type: 'local' | 'github', path, repo, permission: 'plan' | 'edit' | 'auto', cloud, budget }
                            // budget: { amount, currency, period: 'month' | 'total', notify: ['pet', 'system', 'pause'] }，amount 为 0 表示不预警
  active: null,
};
const NOTIFY = { pet: '她在桌面上说一声', system: '系统通知', pause: '暂停工作，等你点继续' };
const PERIOD = { month: '每个月', total: '累计' };
const month = (t = Date.now()) => { const d = new Date(t); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`; };   // 按本地时间算月份
const PERM = { plan: '只出方案（只读）', edit: '可以改文件（运行命令要先问你；Codex 例外，它会在自己的沙盒里直接运行）', auto: '全自动（什么都不问）' };
const IDENT = { GIT_AUTHOR_NAME: 'studio', GIT_AUTHOR_EMAIL: 'studio@localhost', GIT_COMMITTER_NAME: 'studio', GIT_COMMITTER_EMAIL: 'studio@localhost' };
const SECRET_FILE = /(^|\/)(\.env(\..*)?|.*\.pem|.*\.key|.*\.p12|.*\.pfx|.*\.jks|.*\.keystore|id_(rsa|dsa|ecdsa|ed25519)|credentials(\.json)?|secrets?\.(json|ya?ml|toml)|\.npmrc|\.pypirc|\.netrc|_netrc|\.git-credentials|kubeconfig|.*service[-_]?account.*\.json)$/i;
const NOT_SECRET = /(^|\/)\.env\.(example|sample|template|dist)$/i;
const isSecret = f => SECRET_FILE.test(f) && !NOT_SECRET.test(f);
const now = () => Date.now();
// AI 的回复里找 JSON：先看 ```json 代码块，再从后往前找能解析的 {…}（前面带说明文字、文字里有花括号都不怕）
function firstJson(s) {
  s = String(s || '');
  const tryParse = x => { try { const v = JSON.parse(x); return v && typeof v === 'object' && !Array.isArray(v) ? v : null; } catch { return null; } };
  const fences = [...s.matchAll(/```(?:json)?\s*\n([\s\S]*?)```/gi)].map(m => m[1].trim()).reverse();
  for (const f of fences) { const v = tryParse(f); if (v) return v; }
  // 找每个 { 对应的配对 }（跳过字符串里的括号），从最后一个开始试
  const objs = [];
  for (let i = 0; i < s.length; i++) {
    if (s[i] !== '{') continue;
    let depth = 0, str = false, esc = false;
    for (let j = i; j < s.length; j++) {
      const c = s[j];
      if (str) { if (esc) esc = false; else if (c === '\\') esc = true; else if (c === '"') str = false; continue; }
      if (c === '"') str = true; else if (c === '{') depth++; else if (c === '}' && --depth === 0) { objs.push([i, j]); i = j; break; }
    }
  }
  for (const [a, b] of objs.reverse()) { const v = tryParse(s.slice(a, b + 1)); if (v) return v; }
  return null;
}
const short = (s, n) => { s = String(s || ''); return s.length > n ? s.slice(0, n) + '…' : s; };

module.exports = function activate(api) {
  fs.mkdirSync(path.join(api.dataDir, 'runs'), { recursive: true });
  const file = path.join(api.dataDir, 'config.json');
  let cfg = JSON.parse(JSON.stringify(DEFAULTS));
  try { cfg = { ...cfg, ...JSON.parse(fs.readFileSync(file, 'utf8')) }; } catch {}
  const MODES = ['queue', 'swarm', 'team'];
  if (!MODES.includes(cfg.mode)) cfg.mode = cfg.swarm ? 'swarm' : 'queue';
  cfg.swarm = cfg.mode === 'swarm';
  const save = () => fs.writeFileSync(file, JSON.stringify(cfg, null, 2));
  const fx = api.fx;
  // 每个项目花了多少（美元）：{ 项目 id: { total, months: { '2026-11': x }, alerted: { 'month:2026-11': true } } }
  const spendFile = path.join(api.dataDir, 'spend.json');
  let spend = {}; try { spend = JSON.parse(fs.readFileSync(spendFile, 'utf8')); } catch {}
  const saveSpend = () => fs.writeFileSync(spendFile, JSON.stringify(spend, null, 1));

  let R = null, abort = null;   // 当前这一轮工作
  const calling = new Map();   // 只出文字的角色正在做哪个任务（桌宠 id → { task, run }）：公屏方式下几个人同时做，用量要记到各自的任务上
  // 每段异步操作开始时记下是哪一轮（me），等完回来如果 R 已经换成新的一轮，就当这段已经停了，什么都不改（issue #15）
  const STALE = () => Object.assign(new Error('已停止'), { stale: true });
  const live = me => { if (R !== me) throw STALE(); };
  const win = () => api.window('main');
  const pets = () => api.pets.list().filter(p => p.alive);
  const project = (id = R ? R.projectId : cfg.active) => cfg.projects.find(p => p.id === id);
  const saveRun = () => { if (R) { fs.writeFileSync(path.join(api.dataDir, 'runs', R.id + '.json'), JSON.stringify(R, null, 1)); histCache = null; } };
  // 找 harness 要扫一遍 PATH，读以前的工作要读一堆文件，都是同步的：存起来，别每次刷新界面都做一遍（不然点按钮会卡一下）
  let detCache = null, detAt = 0, histCache = null;
  const detect = () => { if (!detCache || now() - detAt > 60000) { detCache = H.detect(cfg.overrides); detAt = now(); } return detCache; };
  const pickInfo = () => { try { return api.models && api.models.pickInfo ? api.models.pickInfo(Object.values(detect())) : null; } catch { return null; } };
  const history = () => histCache || (histCache = fs.readdirSync(path.join(api.dataDir, 'runs')).filter(f => /^\w+\.json$/.test(f)).sort().reverse().slice(0, 80).map(f => { try { const r = JSON.parse(fs.readFileSync(path.join(api.dataDir, 'runs', f), 'utf8')); return { id: r.id, request: short(r.request, 40), phase: r.phase, started: r.started, projectId: r.projectId }; } catch { return null; } }).filter(Boolean));
  const log = text => { if (!R) return; R.log.push({ t: now(), text }); if (R.log.length > 400) R.log.shift(); push(); };
  // 联机 · 工作室（remote.js）：开着联机房间时，别的电脑带来的、那边打开了「接活」的、这边没勾掉的角色也算团队成员，只出文字
  const remote = Remote.create(api, { serving: () => !!cfg.serve, localNames: () => [...pets().map(p => p.name), '调度者', '全体', '你', '用户'], changed: () => push(), joined: () => joinedHint() });
  // 团队分工和调度者跟着项目走（用户 2026-12-04：团队分工放在项目设置里）。项目自己还没设过的，用以前全局那一份
  const activeProject = () => cfg.projects.find(p => p.id === cfg.active);
  // 这个项目有一轮还没做完：它的调度者、团队分工、文件夹和权限先不让改（后面的任务会按改过的设置跑，前后对不上）
  const busyRun = id => !!R && R.projectId === id && ['planning', 'running', 'reporting', 'waiting'].includes(R.phase);
  const LOCKED = '这个项目还在干活，等这一轮做完（或者先点「停下」）再改';
  const teamCfg = (p = project()) => (p && p.team) || cfg.team;
  const dispCfg = (p = project()) => (p && p.dispatcher) || cfg.dispatcher;
  const team = pr => [...pets(), ...remote.members().filter(p => p.open && !(teamCfg(pr)[p.id] || {}).off)];
  const member = (id, pr) => { const p = team(pr).find(x => x.id === id); const t = teamCfg(pr)[id] || {}; if (p && p.remote) return { pet: p, role: t.role || '顾问', worker: 'text', model: '', effort: '', verifier: false, lead: false, remote: true }; return p && { pet: p, role: t.role || (p.isMain ? '产品经理' : '程序员'), worker: t.worker || 'text', model: t.model || '', effort: t.effort || '', verifier: !!t.verifier && !t.lead && !!t.worker && t.worker !== 'text', lead: !!t.lead }; };
  // 指挥者：团队里勾了「当指挥者」的那个角色就是调度者本人（用上面选的调度者工具干活）。指挥者和验证员也能接任务、和大家同时做（用户 2026-11-11 晚）
  const lead = () => pets().find(p => (teamCfg()[p.id] || {}).lead);

  // 没填模型就按这个 harness 的默认模型算价
  const priceModel = (id, model) => model || (cfg.overrides[id] || {}).model || (H.HARNESSES[id] || {}).priceModel || id;
  // 花费：harness 自己报的（Claude Code 有 total_cost_usd），或者按 token 和单价算，没有单价的只记 token
  // 任务上的 output 是它的产出文字，token 数记在 input / output_tokens 里（Carbon #14）。
  // log：harness 的用量也发一份到「用量统计」（只出文字的角色走她自己的连接，那边已经记过了）
  const addCost = (task, usage, costUsd, model, logAs) => {
    const c = costUsd != null ? costUsd : api.costOf(model, usage.input || 0, usage.output || 0);
    const add = (o, outKey) => {
      o.input = (o.input || 0) + (usage.input || 0); o[outKey] = (o[outKey] || 0) + (usage.output || 0);
      if (c == null) o.partial = true; else o.usd = (o.usd || 0) + c;
      if (usage.estimated) o.estimated = true;
    };
    add(R.cost, 'output'); if (task) add(task, 'output_tokens');
    if (logAs) api.emit('usage', { t: now(), studio: true, role: 'studio', provider: 'studio-' + logAs.harness, providerName: `工作室 · ${(H.HARNESSES[logAs.harness] || {}).name || logAs.harness}`, type: logAs.harness, model: model || '', input: usage.input || 0, output: usage.output || 0, total: (usage.input || 0) + (usage.output || 0), estimated: !!usage.estimated, pet: logAs.pet || 'studio', petName: logAs.petName || '工作室' });
    if (c) { const s = spend[R.projectId] = spend[R.projectId] || { total: 0, months: {}, alerted: {} }; s.total += c; s.months[month()] = (s.months[month()] || 0) + c; saveSpend(); checkBudget(); }
  };

  // ---------- 额度预警 ----------
  const budgetOf = p => { const b = (p && p.budget) || {}; return { amount: +b.amount > 0 ? +b.amount : 0, currency: fx.CURRENCIES.includes(b.currency) ? b.currency : cfg.currency, period: PERIOD[b.period] ? b.period : 'month', notify: Array.isArray(b.notify) ? b.notify.filter(k => NOTIFY[k]) : ['pet', 'system'] }; };
  const spentUsd = (id, period) => { const s = spend[id]; return !s ? 0 : period === 'total' ? s.total : (s.months[month()] || 0); };
  const toCur = (usd, cur) => usd * (fx.rates()[cur] || 1);
  function budgetInfo(p) {
    const b = budgetOf(p), used = spentUsd(p.id, b.period);
    return { ...b, used: toCur(used, b.currency), usedText: fx.format(used, b.currency), over: !!b.amount && toCur(used, b.currency) >= b.amount, amountText: b.amount ? fx.format(b.amount / (fx.rates()[b.currency] || 1), b.currency) : '' };
  }
  function checkBudget() {
    const p = project(); if (!p || !R) return;
    const b = budgetInfo(p); if (!b.over) return;
    const s = spend[p.id], key = b.period === 'total' ? `total:${b.amount}${b.currency}` : `month:${month()}:${b.amount}${b.currency}`;
    if (s.alerted[key]) return;
    s.alerted[key] = true; saveSpend();
    const text = `「${p.name}」${b.period === 'total' ? '累计' : '这个月'}的花费到了 ${b.usedText}，超过了你设的预警额度 ${b.amountText}`;
    R.budgetAlert = { text, t: now() }; log('额度预警：' + text);
    if (b.notify.includes('pet')) { const m = api.pets.get('main'); if (m) m.say(`工作室那边花了 ${b.usedText}，超过预警额度了`, undefined, 10000); }
    if (b.notify.includes('system') && api.notify) api.notify({ title: '工作室额度预警', body: text, onClick: () => win().focus() });
    if (b.notify.includes('pause')) R.budgetPause = true;   // 当前这个任务做完后停下
  }
  api.on('usage', u => {   // 只出文字的角色用的是她自己的连接，用量从这里来
    const c = calling.get(u.pet);
    if (u.studio || !R || !c || c.run !== R) return;
    addCost(c.task, { input: u.input, output: u.output }, null, u.model);
  });

  function view() {
    return {
      cfg, perms: PERM, notifyKinds: NOTIFY, periods: PERIOD, budget: activeProject() ? budgetInfo(activeProject()) : null, locked: !!activeProject() && busyRun(activeProject().id), harnesses: detect(), currencies: fx.CURRENCIES, fxInfo: fx.info(),
      pets: [...pets().map(p => ({ id: p.id, name: p.name, avatar: p.avatar(), isMain: p.isMain })), ...remote.members().map(p => ({ id: p.id, name: p.name, avatar: p.avatar(), remote: true, owner: p.owner, open: p.open, why: p.why }))],
      lan: remote.info(),   // 联机：我是房主（别的电脑的角色列在 pets 里）还是在别人的房间里（接不接活、最近帮过什么）
      pick: pickInfo(),   // 选模型控件用：哪些模型算旧的、要不要列旧模型（和设置页一致）
      members: swarmMembers(),
      // 新界面用：现在选中的项目的团队分工和调度者、看板上的每一列、每个 AI 的实时进度
      team: teamCfg(activeProject()), dispatcher: dispCfg(activeProject()), crew: crew(),
      live: R && liveRun === R.id && R.projectId === cfg.active ? Object.fromEntries([...liveLines].map(([k, a]) => [k, a.slice(-80)])) : {},
      run: R && { ...R, costText: R.cost.usd != null ? `≈ ${fx.format(R.cost.usd, cfg.currency)}${R.cost.partial ? '+' : ''}` : '', tasks: R.tasks.map(t => ({ ...t, costText: t.usd != null ? fx.format(t.usd, cfg.currency) : '' })) },
      history: history().map(h => ({ ...h, project: (project(h.projectId) || {}).name })),
    };
  }
  // 看板上的每一列：调度者 + 团队里的每个成员（工作角色、用什么干活、现在闲着、在做还是等你确认）。
  // 现在显示的这一轮是别的项目的（那个项目还在干活，你切到了另一个标签）时，列的是选中项目的团队，都算闲着
  function crew() {
    const mine = !!R && R.projectId === cfg.active, pr = mine ? project() : activeProject();
    const busy = new Set(mine ? R.tasks.filter(t => t.status === 'doing').map(t => t.assignee) : []);
    const asking = new Set(mine ? R.tasks.filter(t => t.status === 'waiting').map(t => t.assignee) : []);   // 它的任务停着等你确认
    const stateOf = id => (busy.has(id) ? 'active' : asking.has(id) ? 'waiting' : 'idle');
    const d = dispCfg(pr), L = pets().find(p => (teamCfg(pr)[p.id] || {}).lead);
    const kind = h => ((H.HARNESSES[h] || {}).kind === 'agent' ? 'agent' : 'cli');
    return [{ id: 'dispatcher', pet: L ? L.id : '', name: L ? L.name : '调度者', avatar: L ? L.avatar() : '', role: L ? '指挥者' : '拆任务、检查、写报告', worker: d.harness, tool: (H.HARNESSES[d.harness] || {}).name || d.harness, kind: kind(d.harness), model: d.model || '', state: mine && ['planning', 'reporting'].includes(R.phase) ? 'active' : stateOf('dispatcher') },
      ...team(pr).filter(p => !member(p.id, pr).lead).map(p => { const m = member(p.id, pr); return { id: p.id, name: p.name, avatar: p.avatar(), role: m.role, verifier: !!m.verifier, worker: m.worker, remote: !!m.remote, owner: m.remote ? p.owner : '', tool: m.remote || m.worker === 'text' ? '' : (H.HARNESSES[m.worker] || {}).name || m.worker, kind: m.remote || m.worker === 'text' ? 'text' : kind(m.worker), model: m.model || '', state: stateOf(p.id) }; })];
  }
  // 实时进度（不存盘）：每个 AI 最近说了什么、在用什么工具。工作室里点开那个 AI 就能看到
  const liveLines = new Map();   // 'dispatcher' / 角色 id → [{ t, kind, text, task }]
  let liveRun = null, liveT = null;
  function feed(who, kind, text, task) {
    if (!R) return;
    if (liveRun !== R.id) { liveLines.clear(); liveRun = R.id; }
    let a = liveLines.get(who); if (!a) liveLines.set(who, a = []);
    a.push({ t: now(), kind, text: String(text).slice(0, 500), task: task || '' }); if (a.length > 120) a.splice(0, a.length - 120);
    if (!liveT) liveT = setTimeout(() => { liveT = null; push(); }, 400);   // 一秒最多推两三次
  }
  const watch = (harness, who, task) => { const run = R; return line => { if (R !== run) return; for (const x of H.progress(harness, line)) feed(who, x.kind, x.text, task); }; };
  // 合并短时间里的多次刷新，一次只发一份
  let pushT = null;
  const push = () => { if (pushT) return; pushT = setTimeout(() => { pushT = null; win().send('studio', view()); }, 50); };

  // ---------- 调度者 ----------
  const teamText = () => team().filter(p => !member(p.id).lead).map(p => { const m = member(p.id); return `- ${p.name}：工作角色「${m.role}」${R && R.collab === 'swarm' && m.verifier ? '（也是验证员：别人改完文件会自动交给它检查；它也能接普通任务）' : ''}，${m.remote ? '在别的电脑上（联机成员），只能输出文字，看不到这边的项目文件：要它看的内容得写进任务的 detail 里' : m.worker === 'text' ? '只能输出文字（方案、文案、评审意见），不能改文件' : `可以在项目里改文件、写代码（用 ${H.HARNESSES[m.worker].name}）`}`; }).join('\n');
  // 有的 harness（DeepSeek Harness）没法从这里限制权限：用到只读或要确认的档位时明说，别让人以为它一定不会改文件
  const warned = new Set();
  function warnPerm(id, perm) {
    const h = H.HARNESSES[id]; if (!h || !h.noReadOnly || perm === 'auto' || ((cfg.overrides[id] || {}).args || {})[perm]) return;
    const key = `${R && R.id}:${id}`; if (warned.has(key)) return; warned.add(key);
    log(`注意：${h.name} 没有命令行开关能限制权限，「${PERM[perm] || perm}」对它不保证生效，实际能做什么按它自己的设置（默认可以改文件）`);
  }
  async function dispatcher(prompt, permission = 'plan', allow, cwd) {
    const p = project(), d = dispCfg(), L = lead();
    if (L) { const m = member(L.id); if (m) m.pet.say('我想想怎么安排…', undefined, 3000); }
    const perm = p.cloud && (cfg.overrides[d.harness] || {}).args && cfg.overrides[d.harness].args.cloud ? 'cloud' : permission;
    const me = R;
    warnPerm(d.harness, perm);
    feed('dispatcher', 'note', perm === 'plan' ? '在看项目、想怎么安排（只读）' : '在动手做');
    const r = await H.run(d.harness, { prompt, model: d.model, effort: d.effort, permission: perm, cwd: cwd || p.path, overrides: cfg.overrides, signal: abort.signal, allow, onLine: watch(d.harness, 'dispatcher') });
    live(me);
    addCost(null, r.usage, r.costUsd, priceModel(d.harness, d.model), { harness: d.harness, pet: L ? L.id : 'studio', petName: L ? L.name : '调度者' });
    if (r.error) throw new Error(r.error);
    return r;
  }
  const MAX_ROUNDS = 8;   // 调度者最多加几轮任务：验收一直不满意也不会无限做下去（Carbon #3）
  const PLAN_FORMAT = '最后只输出一个 JSON，不要别的文字：{"tasks":[{"id":"t1","assignee":"名字","title":"十几个字的标题","detail":"具体要做什么、做完的标准","deps":[],"files":["会改的文件或文件夹，只出文字的任务留空"]}],"notes":"给用户的一句话说明"}';
  const SWARM_RULES = '\n\n这一轮用「蜂群模式」：大家在一块公屏上用 @名字 说话，被 @ 到的人会接着干；每个任务开工时，它的任务书会贴在公屏上。你负责拆活、看结果、汇报，也可以自己接任务（assignee 写「调度者」），但别把活都揽在自己身上；验证员也能接普通任务，不过它还要检查别人的改动，别给它分太多。没有依赖关系（deps）的任务会同时开工，所以：后面的任务要用前面的结果，就写进 deps；会改同一个文件的任务也要用 deps 排先后；每个改文件的任务都在 files 里写清它负责哪些文件，别的文件它不该碰；detail 里写清做到什么算完。';
  // 调度者后来加的任务 id 可能和已有的重复：重名的换个新 id，deps 跟着换
  // 调度者写的一条任务像不像样：得是个对象，标题和说明至少有一样（[null]、[{}] 这种不要：没有说明的任务照样会按项目权限去跑）
  const okTask = t => !!t && typeof t === 'object' && !Array.isArray(t) && !!(String(t.title || '').trim() || String(t.detail || '').trim());
  function toTasks(list, offset = 0) {
    const byName = new Map(team().map(p => [p.name, p.id]));
    const L = lead(); if (L) byName.set(L.name, 'dispatcher');   // 分给指挥者的就是调度者自己
    const used = new Set((R && R.tasks || []).map(t => t.id)), rename = new Map();
    const items = (list || []).filter(okTask).slice(0, 30).map((t, i) => {
      let id = String(t.id || `t${offset + i + 1}`);
      if (used.has(id)) { let n = offset + i + 1; while (used.has(`t${n}`)) n++; rename.set(id, `t${n}`); id = `t${n}`; }
      used.add(id);
      return {
        id, assignee: byName.get(String(t.assignee || '').trim()) || 'dispatcher', kind: 'task',
        title: short(t.title || '未命名任务', 40), detail: String(t.detail || ''), deps: Array.isArray(t.deps) ? t.deps.map(String) : [],
        files: Array.isArray(t.files) ? t.files.map(String).filter(Boolean).slice(0, 40) : [],
        status: 'todo', output: '', input: 0, output_tokens: 0,
      };
    });
    for (const t of items) t.deps = t.deps.map(d => rename.get(d) || d);
    return items;
  }

  async function plan({ request, projectId }) {
    if (R && ['planning', 'running', 'reporting', 'waiting'].includes(R.phase)) return { ok: false, text: '还有一轮工作在进行，先停下来' };
    const p = project(projectId); if (!p) return { ok: false, text: '先选一个项目' };
    if (!p.path || !fs.existsSync(p.path)) { if (p.type !== 'github') return { ok: false, text: '项目文件夹不存在' }; }
    { const bad = badPath(p.path); if (bad) return { ok: false, text: bad }; }
    detCache = null;   // 真要开工时重新找一遍，刚装好的也能认出来
    if (!detect()[dispCfg(p).harness].found) return { ok: false, text: `没找到调度者 ${H.HARNESSES[dispCfg(p).harness].name}，先装好再来` };
    const me = R = { id: new Date().toISOString().replace(/[-:T.]/g, '').slice(0, 17) + Math.random().toString(36).slice(2, 4), projectId: p.id, request: String(request || '').trim(), started: now(), phase: 'planning', tasks: [], log: [], cost: { input: 0, output: 0 }, report: '', notes: '', round: 1, collab: cfg.mode === 'swarm' ? 'swarm' : cfg.mode === 'team' ? 'team' : 'sequential', board: [], seen: 0 };
    abort = new AbortController();
    api.emit('studio-work', { state: 'start', pets: pets().map(x => x.id) });
    push();
    try {
      if (p.type === 'github') { await ensureClone(p); live(me); }
      if (R.collab === 'team') await teamScope();
      else {
      log(`${H.HARNESSES[dispCfg().harness].name} 在看项目、拆任务…`);
      const r = await dispatcher(`你是一个小团队的调度者，现在在项目文件夹里（这一步只读文件了解项目，不要改任何东西）。\n\n用户的需求：\n${R.request}\n\n团队成员（任务只能分给这些人；你自己也可以接，名字写「调度者」）：\n${teamText()}\n\n把需求拆成几个任务，按执行顺序列出，每个任务交给最合适的人。${R.collab === 'swarm' ? SWARM_RULES : ''}${PLAN_FORMAT}`);
      const j = firstJson(r.text);
      if (!j || !Array.isArray(j.tasks) || !j.tasks.length) throw new Error('调度者没给出任务表：' + short(r.text, 300));
      R.tasks = toTasks(j.tasks); R.notes = String(j.notes || ''); R.phase = 'review';
      log(`拆好了 ${R.tasks.length} 个任务，等你点「开始」`);
      }
    } catch (e) { if (e.stale || R !== me) return { ok: false }; R.phase = e.message === '已停止' ? 'stopped' : 'error'; R.error = e.message; failDoing(R.phase); log('出错：' + e.message); }
    if (R !== me) return { ok: false };
    api.emit('studio-work', { state: 'stop', pets: pets().map(x => x.id) });
    saveRun(); push(); return { ok: R.phase === 'review' || R.phase === 'scoping' };
  }

  // ---------- 开工前：分支 / 快照 ----------
  // git 命令也跟着「停止」一起停（克隆、推送可能要很久）
  const git = (args, cwd, env) => exec('git', args, { cwd, timeout: 600000, env, signal: abort ? abort.signal : undefined });
  // 收拾残局用的（删临时 worktree、取消合并、还原）：点了停止也要做完（Carbon #13）
  const gitNA = (args, cwd, env) => exec('git', args, { cwd, timeout: 600000, env });
  // 工作室自己做的提交：不签名、不跑项目的 hooks（GPG 弹窗、pre-commit 失败都会让它卡住或悄悄不提交，Carbon #4）
  const NOHOOKS = path.join(api.dataDir, 'no-hooks'); fs.mkdirSync(NOHOOKS, { recursive: true });
  const QUIET = ['-c', 'commit.gpgsign=false', '-c', 'tag.gpgsign=false', '-c', `core.hooksPath=${NOHOOKS}`];
  // 新建 git 仓库时默认不算进来的东西（依赖、构建产物、工作室产出）
  const EXCLUDE_DEFAULT = ['node_modules/', 'dist/', 'build/', '.venv/', 'venv/', '__pycache__/', '*.pyc', '.DS_Store', 'Thumbs.db', '工作室产出/'];
  function addExclude(gitDir, lines) {
    const ex = path.join(gitDir, 'info', 'exclude');
    fs.mkdirSync(path.dirname(ex), { recursive: true });
    const cur = fs.existsSync(ex) ? fs.readFileSync(ex, 'utf8') : '', have = new Set(cur.split(/\r?\n/));
    const add = lines.filter(l => !have.has(l));
    if (add.length) fs.appendFileSync(ex, (cur && !cur.endsWith('\n') ? '\n' : '') + add.join('\n') + '\n');
  }
  const repoOf = url => { const m = String(url || '').trim().match(/github\.com[:/]+([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/i); return m ? m[1].toLowerCase() : ''; };
  // 文件夹里的仓库必须就是选的那个 GitHub 仓库：不然提交、推送会发到别的地方
  async function checkOrigin(p) {
    let url = ''; try { url = (await git(['remote', 'get-url', 'origin'], p.path)).out.trim(); } catch {}
    if (repoOf(url) !== String(p.repo).toLowerCase()) throw new Error(`这个文件夹里的仓库连的是 ${url || '（没有 origin）'}，不是你选的 ${p.repo}。换一个文件夹，或者把项目里的仓库改对`);
    return url;
  }
  async function ensureClone(p) {
    if (!p.path) throw new Error('GitHub 项目要选一个本地文件夹放代码');
    if (fs.existsSync(path.join(p.path, '.git'))) { await checkOrigin(p); return; }
    if (fs.existsSync(p.path) && fs.readdirSync(p.path).length) throw new Error('选的文件夹里已经有别的东西，又不是这个仓库。换一个空文件夹来放代码');
    fs.mkdirSync(path.dirname(p.path), { recursive: true });
    log(`第一次用这个仓库，正在克隆 ${p.repo} …`);
    await git(['clone', `https://github.com/${p.repo}.git`, p.path]);
  }
  // 本地 git 项目的快照：把现在的样子（包括没提交、没跟踪的文件）存成一个提交，只挂在 refs/studio/ 下面。
  // 不动你的分支、暂存区和工作区，也不会被推送出去
  async function gitSnapshot(p, id) {
    const idx = path.join(api.dataDir, `snap-${id}.index`), env = { GIT_INDEX_FILE: idx };
    try {
      let head = ''; try { head = (await git(['rev-parse', '--verify', '-q', 'HEAD'], p.path)).out.trim(); } catch {}
      if (head) await git(['read-tree', head], p.path, env);
      await git(['add', '-A'], p.path, env);
      const tree = (await git(['write-tree'], p.path, env)).out.trim();
      const sha = (await git(['commit-tree', tree, ...(head ? ['-p', head] : []), '-m', '工作室开工前的快照'], p.path, IDENT)).out.trim();
      await git(['update-ref', `refs/studio/${id}`, sha], p.path);
      return { type: 'git', sha, head, keep: true };
    } finally { fs.rmSync(idx, { force: true }); }
  }
  async function prepare(p) {
    if (p.permission === 'plan') return;
    const me = R;
    let isGit = fs.existsSync(path.join(p.path, '.git'));
    // 每人一个分支要用 git：项目文件夹还不是 git 仓库的，先 git init（只在本地，不连任何远程）
    if (cfg.branches && !isGit && p.type !== 'github') {
      await git(['init', '-q'], p.path); live(me);
      addExclude(path.join(p.path, '.git'), EXCLUDE_DEFAULT);
      await git([...QUIET, 'commit', '-q', '--no-verify', '--allow-empty', '-m', '工作室：初始化'], p.path, IDENT); live(me);
      isGit = true; log('项目文件夹还不是 git 仓库：已经 git init，好让每个 AI 有自己的分支');
    }
    if (p.type === 'github') {
      await checkOrigin(p); live(me);
      // 干完会把这个文件夹里的改动提交、推送出去：开工前必须是干净的，不然你自己没提交的东西会被一起带上
      const st = (await git(['status', '--porcelain'], p.path)).out.trim(); live(me);
      if (st) throw new Error(`项目文件夹里有 ${st.split('\n').length} 处还没提交的改动。工作室不会替你提交它们：先自己提交或收起来（git stash），再开工`);
      // 上一轮留在工作室的分支上的话，先回到主分支：不然这一轮会叠在上一轮的改动上（Carbon #17）
      const cur = (await git(['rev-parse', '--abbrev-ref', 'HEAD'], p.path)).out.trim(); live(me);
      if (cur.startsWith('studio/')) {
        let main = ''; try { main = (await git(['symbolic-ref', '--short', 'refs/remotes/origin/HEAD'], p.path)).out.trim().replace(/^origin\//, ''); } catch {}
        if (!main) for (const b of ['main', 'master']) { try { await git(['rev-parse', '--verify', '-q', `refs/heads/${b}`], p.path); main = b; break; } catch {} }
        if (!main) throw new Error(`项目现在在上一轮的分支 ${cur} 上，找不到主分支。先自己切回主分支再开工`);
        await git(['checkout', '-q', main], p.path); live(me);
        log(`项目还在上一轮的分支 ${cur} 上，先切回 ${main}`);
      }
      const branch = `studio/${me.id}`;
      await git(['checkout', '-b', branch], p.path); live(me);
      me.branch = branch;
      log(`在新分支 ${branch} 上干活，不动主分支`);
      if (cfg.branches) me.wt = { base: (await git(['rev-parse', 'HEAD'], p.path)).out.trim(), dirs: {} };
      return;
    }
    if (isGit) {
      const snap = await gitSnapshot(p, me.id); live(me);
      me.snapshot = snap;
      log(`开工前存了快照（${snap.sha.slice(0, 7)}，没动你的分支和没提交的改动），做坏了可以还原`);
      if (cfg.branches) me.wt = { base: snap.sha, dirs: {} };   // 各人的分支从快照开始：你没提交的改动她们也看得到
    } else {
      const dst = path.join(api.dataDir, 'snapshots', me.id);
      try { await fs.promises.cp(p.path, dst, { recursive: true, filter: s => !/[\\/](node_modules|\.git)([\\/]|$)/.test(s) }); }
      catch (e) { fs.rmSync(dst, { recursive: true, force: true }); throw e; }
      // 复制要一阵子：这期间点了停止、又开了新一轮的话，这份快照不能记到新一轮头上
      if (R !== me || abort.signal.aborted) { fs.rmSync(dst, { recursive: true, force: true }); throw abort.signal.aborted && R === me ? new Error('已停止') : STALE(); }
      me.snapshot = { type: 'copy', dir: dst };
      log('开工前把项目文件夹复制了一份，做坏了可以还原');
    }
  }

  // ---------- 每人一个分支（DECISIONS #102）----------
  // 每个 AI 在「项目文件夹/它的名字」里干活：那是一个 git worktree，分支 studio/<这一轮>/<桌宠 id>，从开工时的样子开始。
  // 只出文字的 AI，产出存成 工作室产出/<名字>/<任务>.md 提交在它的分支上。做完以后指挥者看各分支，决定合并哪些到项目文件夹。
  // 各人的子文件夹都放在 项目/.studio/名字 下（用户 2026-11-11）：点开头的文件夹，项目的测试、打包工具大多不会去扫
  const STUDIO_DIR = '.studio';
  const safeName = s => String(s || '').replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').replace(/[. ]+$/, '').trim() || 'ai';
  const wtGit = (args, dir) => git([...QUIET, ...args], dir, IDENT);
  const pathKey = d => { let r = path.resolve(d); try { r = fs.realpathSync.native(r); } catch {} return process.platform === 'win32' ? r.toLowerCase() : r; };
  // 建 worktree、并分支要排队做：几个人同时动 .git 会抢锁（Carbon #6）
  let wtLock = Promise.resolve();
  const locked = fn => { const r = wtLock.then(fn, fn); wtLock = r.catch(() => {}); return r; };
  async function ensureWt(id) {
    const p = project(), w = R.wt;
    if (w.dirs[id] && fs.existsSync(w.dirs[id].dir)) return w.dirs[id];
    // 手动删掉的子文件夹，git 里的登记还在：先清掉
    await gitNA(['worktree', 'prune'], p.path).catch(() => {});
    const name = safeName(nameOf(id)), branch = (w.dirs[id] || {}).branch || `studio/${R.id}/${String(id).replace(/[^\w.-]/g, '_')}`;
    const list = (await git(['worktree', 'list', '--porcelain'], p.path)).out;
    const wts = new Set(list.split('\n').filter(l => l.startsWith('worktree ')).map(l => pathKey(l.slice(9).trim())));
    const mine = new Set(Object.values(w.dirs).map(x => pathKey(x.dir)));
    // 上一轮留下的同名子文件夹：是工作室的 worktree 就收掉（分支还在），不是就换个名字，不碰你的东西
    let dir = null;
    for (let i = 0; i < 30 && !dir; i++) {
      const cand = path.join(p.path, STUDIO_DIR, i === 0 ? name : i === 1 ? `${name}-工作室` : `${name}-工作室-${i}`), k = pathKey(cand);
      if (mine.has(k)) continue;
      if (!fs.existsSync(cand)) dir = cand;
      else if (wts.has(k)) { await gitNA(['worktree', 'remove', '--force', cand], p.path); dir = cand; }
    }
    if (!dir) throw new Error(`${STUDIO_DIR} 里叫「${name}」的子文件夹太多了，先收拾一下`);
    fs.mkdirSync(path.dirname(dir), { recursive: true });
    let has = false; try { await git(['rev-parse', '--verify', '-q', `refs/heads/${branch}`], p.path); has = true; } catch {}
    await git([...QUIET, 'worktree', 'add', '-q', ...(has ? [dir, branch] : ['-b', branch, dir, w.base])], p.path);
    // 子文件夹别算进项目本身的改动里；只出文字的产出（工作室产出/）不进任何提交
    try {
      let common = (await git(['rev-parse', '--git-common-dir'], p.path)).out.trim(); if (!path.isAbsolute(common)) common = path.join(p.path, common);
      addExclude(common, [`/${STUDIO_DIR}/`, '工作室产出/']);
    } catch {}
    w.dirs[id] = { dir, branch, name: nameOf(id) };
    log(`${nameOf(id)} 的分支 ${branch}，在子文件夹「${STUDIO_DIR}/${path.basename(dir)}」里`);
    saveRun(); return w.dirs[id];
  }
  // 把别人的分支并进 dir：有冲突就放弃这次合并，记下来
  async function mergeInto(dir, who, a) {
    try { await wtGit(['merge', '-q', '--no-edit', '--no-verify', R.wt.dirs[a].branch], dir); return true; }
    catch (e) { await gitNA([...QUIET, 'merge', '--abort'], dir, IDENT).catch(() => {}); log(`把 ${nameOf(a)} 的分支并给 ${who} 时有冲突，没并：${short(e.message, 200)}`); return false; }
  }
  async function enterWt(t) {
    const me = R;
    return locked(async () => {
      live(me);
      const W = await ensureWt(t.assignee); live(me);
      // 前面任务那些人的成果先并进来（排队方式：所有做完的人；蜂群：deps 里的人）
      const fromTasks = t.deps.length ? t.deps.map(d => R.tasks.find(x => x.id === d)).filter(x => x && x.status === 'done') : (R.collab === 'swarm' ? [] : R.tasks.filter(x => x.status === 'done'));
      const from = [...new Set(fromTasks.map(x => x.assignee).filter(a => a !== t.assignee && R.wt.dirs[a]))];
      for (const a of from) { await mergeInto(W.dir, nameOf(t.assignee), a); live(me); }
      let note = `\n\n你在自己的文件夹里干活：${W.dir}（这是你自己的 git 分支 ${W.branch}，从开工时的项目开始）。新建和修改的文件都放在这里，不要改这个文件夹以外的东西；做完会自动提交，最后由指挥者决定合并哪些。`;
      // 验证员：先把要检查的那个人的分支并进自己的文件夹，再在自己这里跑测试（Carbon #11）
      const watch = t.kind === 'reply' && t.from && R.wt.dirs[t.from] && member(t.assignee) && member(t.assignee).verifier ? R.wt.dirs[t.from] : null;
      if (watch) {
        const ok = await mergeInto(W.dir, nameOf(t.assignee), t.from); live(me);
        note += ok
          ? `\n要检查的是 ${watch.name} 的改动：已经并进你的文件夹了，就在这里看、在这里跑测试。和开工时比用 git diff ${R.wt.base}；只看 ${watch.name} 的分支用 git diff ${R.wt.base} ${watch.branch}。你自己写的测试也放在这里。`
          : `\n要检查的是 ${watch.name} 的改动（分支 ${watch.branch}，文件夹 ${watch.dir}），但它和你文件夹里的东西有冲突、没能并进来：用 git diff ${R.wt.base} ${watch.branch} 看改动，把冲突的情况告诉调度者。`;
      }
      return { ...W, note };
    });
  }
  // 做完一个任务：只出文字的把产出存成 工作室产出/<任务>.md（不进提交，见 addExclude）；然后把这个人文件夹里的改动提交到它的分支。
  // 提交失败要说出来（返回一句说明，接在产出后面），不能悄悄丢掉
  async function commitWt(t, text, isText) {
    const W = R.wt && R.wt.dirs[t.assignee]; if (!W) return '';
    return locked(async () => {
      try {
        if (isText) { const f = path.join(W.dir, '工作室产出', `${t.id}-${safeName(short(t.title, 30))}.md`); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, `# ${t.title}\n\n${text}\n`); }
        await wtGit(['add', '-A'], W.dir);
        if ((await wtGit(['status', '--porcelain'], W.dir)).out.trim()) await wtGit(['commit', '-q', '--no-verify', '-m', `${W.name}：${short(t.title, 60)}`], W.dir);
        return '';
      } catch (e) { log(`${W.name} 的分支没提交成：${short(e.message, 200)}`); return `\n\n（工作室提示：这次的改动没能提交到 ${W.branch}：${short(e.message, 300)}）`; }
    });
  }
  // 各分支和开工时比改了什么：给调度者验收用（它自己的工作目录是项目文件夹，看不到子文件夹里的改动，Carbon #3）
  async function branchStats() {
    const p = project(), w = R.wt; if (!w) return '';
    const rows = [];
    for (const W of Object.values(w.dirs)) {
      let stat = ''; try { stat = (await git(['diff', '--stat=120', w.base, W.branch], p.path)).out.trim(); } catch {}
      rows.push(`- ${W.name}：文件夹 ${W.dir}，分支 ${W.branch}\n${stat ? short(stat, 1500).split('\n').map(l => '  ' + l).join('\n') : '  （还没有改动）'}`);
    }
    return rows.length ? `\n\n各人的分支（和开工时比，用 git diff ${w.base} 分支名 看具体改动）：\n${rows.join('\n')}` : '';
  }
  // 把合并好的提交放进项目文件夹：只动这一轮改了的文件，用临时索引按 git 的换行设置写出来（Windows 上 CRLF 不会出错，也不碰你的暂存区）。
  // 开工后你自己又改过的文件不覆盖，列出来
  async function applyToProject(p, base, tip) {
    const raw = (await gitNA(['diff', '--name-status', '-z', '--no-renames', base, tip], p.path)).out.split('\0').filter(Boolean);
    const items = []; for (let i = 0; i + 1 < raw.length; i += 2) items.push({ st: raw[i][0], f: raw[i + 1] });
    if (!items.length) return [];
    const idx = path.join(api.dataDir, `apply-${Date.now().toString(36)}.index`), env = { GIT_INDEX_FILE: idx };
    try {
      await gitNA(['read-tree', base], p.path, env);
      await gitNA(['update-index', '-q', '--refresh'], p.path, env).catch(() => {});
      const dirty = new Set((await gitNA(['diff-files', '--name-only', '-z'], p.path, env)).out.split('\0').filter(Boolean));
      const inRoot = f => { const full = path.resolve(p.path, f); return full.startsWith(path.resolve(p.path) + path.sep) ? full : null; };
      const conflicts = items.filter(x => dirty.has(x.f) || (x.st === 'A' && inRoot(x.f) && fs.existsSync(inRoot(x.f))));
      const ok = items.filter(x => !conflicts.includes(x));
      await gitNA(['read-tree', tip], p.path, env);
      const writes = ok.filter(x => x.st !== 'D').map(x => x.f);
      if (writes.length) await exec('git', ['checkout-index', '-f', '-q', '-z', '--stdin'], { cwd: p.path, env, input: writes.join('\0') + '\0', timeout: 600000 });
      for (const x of ok.filter(x => x.st === 'D')) { const full = inRoot(x.f); if (full) fs.rmSync(full, { force: true }); }
      return conflicts.map(x => x.f);
    } finally { fs.rmSync(idx, { force: true }); }
  }
  // 收尾前：指挥者看各分支，决定合并哪些；合并 = 把分支和开工时的差别放进项目文件夹（和以前直接改项目文件夹的效果一样，可以还原）
  async function mergeBranches() {
    const p = project(), me = R, w = R.wt;
    if (!w || R.mergeDone) return;
    const rows = [];
    for (const [id, W] of Object.entries(w.dirs)) {
      const stat = (await git(['diff', '--stat=120', w.base, W.branch], p.path)).out.trim(); live(me);
      const commits = (await git(['log', '--format=- %s', `${w.base}..${W.branch}`], p.path)).out.trim(); live(me);
      const revs = new Set((await git(['rev-list', `${w.base}..${W.branch}`], p.path)).out.split('\n').filter(Boolean)); live(me);
      if (stat) rows.push({ id, W, stat, commits, revs });
    }
    // 一个分支里已经并了别人的分支（排队方式下后做的人会先并前面的人）：合并它就会把别人的改动一起带上
    for (const x of rows) x.contains = rows.filter(y => y !== x && [...y.revs].some(r => x.revs.has(r))).map(y => y.W.name);
    R.mergeDone = true; R.merges = [];
    if (!rows.length) { log('各分支都没有改动，不用合并'); return; }
    log(`${nameOf('dispatcher')}在看 ${rows.length} 个分支，决定合并哪些…`);
    R.phase = 'reporting'; push();
    const r = await dispatcher(`你是这个团队的指挥者。每个人在项目的 .studio/自己名字 子文件夹里干活，那是他们各自的 git 分支。现在要决定哪些分支可以合并进项目。\n\n用户的需求：\n${R.request}\n\n${R.report ? `你写的总结：\n${short(R.report, 3000)}\n\n` : ''}各分支（和开工时比）：\n${rows.map(x => `- ${x.W.name}（分支 ${x.W.branch}，文件夹 ${x.W.dir}）${x.contains.length ? `\n  注意：这个分支里已经包含了 ${x.contains.join('、')} 的提交，合并它就会把那些改动一起带进来` : ''}\n  提交：\n${short(x.commits, 2000).split('\n').map(l => '  ' + l).join('\n')}\n  改动：\n${short(x.stat, 2000).split('\n').map(l => '  ' + l).join('\n')}`).join('\n')}\n\n可以用 git diff ${w.base} 分支名 看具体改动。哪些分支可以合并？没完成、没通过验证、和需求无关、或者会和别的分支冲突的不要合并。只输出一个 JSON，不要别的文字：{"merge":["名字"],"skip":{"名字":"不合并的理由"}}`, 'plan');
    live(me);
    const j = firstJson(r.text) || {}, want = new Set((Array.isArray(j.merge) ? j.merge : []).map(x => canon(String(x).replace(/^@/, '').trim())));
    for (const x of rows) {
      const ok = want.has(x.W.name) || want.has(canon(x.W.name));
      if (!ok) { R.merges.push({ name: x.W.name, branch: x.W.branch, merged: false, why: String((j.skip || {})[x.W.name] || '指挥者没选') }); continue; }
      R.merges.push({ name: x.W.name, branch: x.W.branch, merged: null, contains: x.contains });
    }
    // 先在一个临时的合并分支上（项目文件夹外）依次 git merge 选中的分支：各分支之间互相并过也没关系，git 会处理；
    // 有冲突的那个跳过。最后把合并结果和开工时的差别放进项目文件夹
    const pick = R.merges.filter(m => m.merged === null);
    const skipped = new Set(R.merges.filter(m => m.merged === false).map(m => m.name));
    for (const m of pick) { const carried = (m.contains || []).filter(n => skipped.has(n)); if (carried.length) m.note = `它里面带着没选的 ${carried.join('、')} 的改动，也一起进来了`; }
    if (pick.length) {
      const tmp = path.join(api.dataDir, 'merge', R.id), mb = `studio/${R.id}/合并`;
      fs.rmSync(tmp, { recursive: true, force: true }); fs.mkdirSync(path.dirname(tmp), { recursive: true });
      await gitNA(['worktree', 'prune'], p.path).catch(() => {});
      await git([...QUIET, 'worktree', 'add', '-q', '-B', mb, tmp, w.base], p.path); live(me);
      try {
        for (const m of pick) {
          try { await wtGit(['merge', '-q', '--no-edit', '--no-verify', m.branch], tmp); m.merged = true; }
          catch (e) { await gitNA([...QUIET, 'merge', '--abort'], tmp, IDENT).catch(() => {}); m.merged = false; m.why = '和前面合并的分支有冲突：' + short(e.message, 200); }
          live(me);
        }
        if (pick.some(m => m.merged)) {
          const kept = await applyToProject(p, w.base, mb);
          if (kept.length) { R.mergeKept = kept; log(`这些文件开工后你自己也改过，没有覆盖（合并结果在分支 ${mb}）：${kept.slice(0, 10).join('、')}${kept.length > 10 ? ' 等' : ''}`); }
        }
      } catch (e) { for (const m of pick) if (m.merged) { m.merged = false; m.why = '放进项目文件夹时出错：' + short(e.message, 200); } log('合并出错：' + e.message); }
      finally { await gitNA(['worktree', 'remove', '--force', tmp], p.path).catch(() => {}); }
    }
    log('合并：' + R.merges.map(m => `${m.name}${m.merged ? ' 合并了' : ' 没合并'}`).join('，'));
    R.report = (R.report || '') + `\n\n## 各人的分支\n${R.merges.map(m => `- ${m.name}（${m.branch}）：${m.merged ? '已合并进项目文件夹' + (m.note ? `（${m.note}）` : '') : '没合并，' + m.why}`).join('\n')}${R.mergeKept && R.mergeKept.length ? `\n\n这些文件开工后你自己也改过，工作室没有覆盖，合并后的版本在分支 studio/${R.id}/合并：${R.mergeKept.join('、')}` : ''}\n\n分支和子文件夹都还在，可以自己再看或者手动合并。`;
    saveRun(); push();
  }

  // ---------- 干活 ----------
  // allow：用户刚同意放行的那几个操作（只对 Claude Code 有效，见 harness.js）
  async function doTask(t, permOverride, allow) {
    const me = R, stop = abort.signal;
    const alive = () => { live(me); if (stop.aborted) throw new Error('已停止'); };
    const p = project(), done = R.tasks.filter(x => x.status === 'done');
    const swarm = R.collab === 'swarm';
    let ctx = done.length ? `\n\n前面已经完成的任务：\n${done.map(x => `- ${x.id}（${x.who}）${x.title}：${short(x.output, 1200)}`).join('\n')}` : '';
    if (swarm) ctx = swarmContext(t);
    if (R.collab === 'team') ctx = teamContext(t);
    const gate = t.kind === 'gate';
    // 探路任务只读：重做时也一样（它想做的事要确认时不问你，直接记成没做，见 finishTask；不然你点一下同意，它就拿着「全自动」重跑了）
    if (t.explore) { permOverride = 'plan'; allow = null; }
    t.status = 'doing'; t.started = now(); push();
    // 每人一个分支：在它自己的子文件夹里干活，开工前把前面任务那些人的分支并进来
    const W = R.wt ? await enterWt(t) : null; live(me);
    if (W && !Remote.isRemote(t.assignee)) ctx += W.note;   // 联机成员在别的电脑上，这边的文件夹路径对它没用，也不该发过去
    if (t.assignee === 'dispatcher') {
      t.who = nameOf('dispatcher'); log(`${t.who}（调度者）在做：${t.title}`);
      const r = await dispatcher(`你是这个团队的调度者，现在亲自做一个任务。\n\n用户的需求：${R.request}\n\n你的任务：${t.title}\n${t.detail}${ctx}\n\n${gate ? GATE : `做完后用几句话说明做了什么、改了哪些文件。${swarm ? SWARM_TALK : ''}`}`, permOverride || p.permission, allow, W && W.dir);
      if (W) r.text += await commitWt(t, r.text);
      return finishTask(t, r);
    }
    const m = member(t.assignee); if (!m) throw new Error(Remote.isRemote(t.assignee) ? `${nameOf(t.assignee)} 那台电脑已经不在房间里，或者那边关掉了「接联机工作室的活」` : '这个角色不在桌面上了');
    t.who = m.pet.name;
    const persona = cfg.persona ? `（你是${m.pet.name}，说话可以带一点自己的性格，但活要干好。）` : '';
    const prompt = swarm && t.kind === 'reply'
      ? `你是团队里的「${m.role}」${persona}。${m.verifier ? VERIFIER : ''}\n\n用户的需求：${R.request}${ctx}\n\n${t.detail}${SWARM_TALK}`
      : `你是团队里的「${m.role}」${persona}。\n\n用户的需求：${R.request}\n\n你的任务：${t.title}\n${t.detail}${ctx}\n\n${gate ? GATE : `做完后用几句话说明你做了什么${m.worker === 'text' ? '，然后给出完整的产出' : '、改了哪些文件'}。${swarm ? SWARM_TALK : ''}`}`;
    api.emit('studio-work', { state: 'start', pets: [m.pet.id], title: t.title });
    m.pet.say(`在做：${short(t.title, 14)}`, undefined, 4000);
    log(`${m.pet.name}（${m.role}${m.remote ? `，在 ${m.pet.owner} 的电脑上，用那边的模型` : ''}）在做：${t.title}`);
    try {
      if (m.remote) {
        // 联机成员：任务说明发到它那台电脑，用那边的模型写，花的是那边的额度（这边不记用量）
        (R.remoteNames = R.remoteNames || {})[m.pet.id] = m.pet.name;
        feed(m.pet.id, 'note', `任务发到 ${m.pet.owner} 的电脑上了，等那边写完发回来`, t.id);
        const text = await remote.ask(m.pet, { system: `你是一个小团队里的「${m.role}」，认真完成分给你的任务，只输出文字。`, prompt, title: t.title, signal: abort.signal });
        alive();
        const note = W ? await commitWt(t, text, true) : '';
        alive();   // 并分支的时候点了「停下」（或者已经开了新的一轮）：这份产出不再记进来
        return finishTask(t, { text: text + note, usage: { input: 0, output: 0 }, costUsd: 0, denials: [], skipCost: true });
      }
      if (m.worker === 'text') {
        calling.set(m.pet.id, { task: t, run: R });
        feed(m.pet.id, 'note', '用她自己的语言模型在写（这种方式没有中间过程，写完一起出来）', t.id);
        const text = await m.pet.models.llm('chat', { system: `你是一个小团队里的「${m.role}」，认真完成分给你的任务。${persona}`, messages: [{ role: 'user', content: prompt }] });
        calling.delete(m.pet.id); alive();
        const note = W ? await commitWt(t, String(text), true) : '';
        alive();
        return finishTask(t, { text: String(text) + note, usage: { input: 0, output: 0 }, costUsd: 0, denials: [], skipCost: true });
      }
      warnPerm(m.worker, permOverride || p.permission);
      feed(m.pet.id, 'note', `开工：${t.title}`, t.id);
      const r = await H.run(m.worker, { prompt, model: m.model, effort: m.effort, permission: permOverride || p.permission, cwd: W ? W.dir : p.path, overrides: cfg.overrides, signal: abort.signal, allow, onLine: watch(m.worker, m.pet.id, t.id) });
      live(me);
      addCost(t, r.usage, r.costUsd, priceModel(m.worker, m.model), { harness: m.worker, pet: m.pet.id, petName: m.pet.name });
      if (r.error) { t.output = [r.text, r.stderr].filter(Boolean).join('\n\n'); throw new Error(r.error); }
      if (W) r.text += await commitWt(t, r.text);
      return finishTask(t, r);
    } catch (e) {
      // 联机成员没交回来（掉线、那边不接、超时）：不拖垮这一轮，记成失败，让调度者看着办
      if (!m.remote || e.stale || R !== me || e.message === '已停止' || abort.signal.aborted || R.collab === 'swarm') throw e;
      t.status = 'failed'; t.output = '出错：' + e.message; t.ms = now() - t.started; log(`${m.pet.name} 没交回来：${e.message}`);
      return true;
    } finally { if ((calling.get(m.pet.id) || {}).task === t) calling.delete(m.pet.id); api.emit('studio-work', { state: 'stop', pets: [m.pet.id] }); }
  }
  function finishTask(t, r) {
    t.output = r.text; t.ms = now() - t.started;
    feed(t.assignee, 'say', short(r.text || '（没有产出）', 400), t.id); feed(t.assignee, 'note', `交了：${t.title}`, t.id);
    if (t.explore && r.denials && r.denials.length) t.output = (r.text || '') + `\n（探路任务只读，这些操作没做：${r.denials.slice(0, 8).join('；')}）`;
    else if (r.denials && r.denials.length && project().permission !== 'auto') {
      // 能只放行这几项就只放行这几项；写不成规则的（命令里有括号等）只能整个任务改用全自动重做，界面上要说清楚
      const raw = (r.denialsRaw || []).slice(0, 8), fine = raw.length === r.denials.slice(0, 8).length && raw.every(d => H.allowedTools([d]).length === 1);   // 两个一样的命令去重后少一条，不算写不成规则
      t.status = 'waiting'; t.confirm = { task: t.id, denials: r.denials.slice(0, 8), raw, whole: !fine };
      // 蜂群模式：别人还在干活，循环不停；确认卡先亮出来，你点了只叫醒这个任务（Carbon #2）。排队方式：停下等你
      if (R.collab === 'swarm') { if (!R.confirm) R.confirm = t.confirm; }
      else if (!R.confirm) { R.phase = 'waiting'; R.confirm = t.confirm; }
      log(`${t.who} 想做的事需要你同意：${r.denials.slice(0, 3).join('；')}`);
      return false;
    }
    t.status = 'done'; log(`${t.who} 做完了：${t.title}`);
    if (R.collab === 'swarm') swarmDone(t, r.text);
    return true;
  }

  // 出错或停下时，正在做的任务不能还显示「在做」
  const failDoing = phase => { if (R) for (const t of R.tasks) if (t.status === 'doing') t.status = phase === 'stopped' ? 'todo' : 'failed'; };
  function budgetStop() {
    if (!R.budgetPause) return false;
    R.budgetPause = false; R.phase = 'waiting'; R.confirm = { type: 'budget', denials: [R.budgetAlert.text, '要继续做的话点「继续」，这一轮不会再因为额度停下'] };
    log('超过预警额度，先停下等你决定'); saveRun(); push(); return true;
  }
  async function runAll() {
    if (R.collab === 'swarm') return runSwarm();
    if (R.collab === 'team') return runTeam();
    const p = project(), me = R;
    while (true) {
      for (const t of R.tasks) {
        if (t.status === 'done' || t.status === 'skipped' || t.status === 'failed') continue;
        if (abort.signal.aborted) throw new Error('已停止');
        if (budgetStop()) return;
        const ok = await doTask(t, t.allowOnce ? 'auto' : null, t.allow || null); live(me);
        t.allowOnce = false; t.allow = null; saveRun(); push();
        if (!ok) return;   // 等用户确认
      }
      // 都做完了：调度者检查，决定再加任务还是收尾
      if (budgetStop()) return;
      R.phase = 'reporting'; push(); log('调度者在检查结果…');
      let results = R.tasks.map(x => `- ${x.id}（${x.who}）${x.title}${x.status === 'failed' ? '【没做成】' : ''}：${short(x.output, 1500)}`).join('\n');
      if (results.length > 24000) results = '…（更早的任务太多，只列后面的）\n' + results.slice(-24000);
      const stats = await branchStats(); live(me);
      const r = await dispatcher(`你是这个团队的调度者。用户的需求：\n${R.request}\n\n这一轮任务都做完了，结果如下：\n${results}${stats}\n\n请检查${R.wt ? '各人子文件夹（各自的分支）' : '项目文件夹'}里的实际改动，判断需求是否完成。\n- 还需要继续做：只输出 JSON {"done":false,"tasks":[...同之前的格式...]}\n- 已经完成，或者需要用户来决定才能继续：只输出 JSON {"done":true,"report":"给用户的总结报告，Markdown 格式：做了什么、改了哪些文件、每个人做了什么、还剩什么问题或需要用户决定的事"}`);
      const j = firstJson(r.text);
      if (j && j.done === false && Array.isArray(j.tasks) && j.tasks.length && R.round >= MAX_ROUNDS) log(`已经加到第 ${MAX_ROUNDS} 轮了，不再加任务，先收尾给你看`);
      else if (j && j.done === false && Array.isArray(j.tasks) && j.tasks.length) {
        R.round++; const more = toTasks(j.tasks, R.tasks.length); R.tasks.push(...more);
        R.phase = 'running'; log(`调度者觉得还没做完，又加了 ${more.length} 个任务（第 ${R.round} 轮）`); continue;
      }
      R.report = (j && j.report) || (j && j.done === false ? `调度者觉得还没做完，但已经做了 ${R.round} 轮，先停在这里。它的意见：\n\n${short(r.text, 4000)}` : r.text);
      break;
    }
    return finishRun();
  }
  // ---------- 团队方式（照 Antigravity Teamwork 的做法）----------
  // 适合大一点、要做很久的活：先问清楚 → 写任务书给你确认（只确认这一次）→ 分里程碑做 → 每个里程碑做完有人把关
  // （评审、挑战、审计三个角度），没过就返工，返工两次还不过停下来问你 → 全部做完再对着验收标准逐条核对。
  // 这一轮的状态都存在 R 上（questions、brief、accept、milestones、mi），中途等你确认、点继续时从停下的地方接着走。
  // 没照搬的：Antigravity 里同一个里程碑的工人是并行的，这里按顺序做（要并行用蜂群）；没有 demo / benchmark 这类诚信档位。
  const MAX_QUESTIONS = 5, MAX_MILESTONES = 8, MAX_FIX = 2;
  const GATE = '你是这个里程碑的把关人，从三个角度检查，不要改实现代码：\n1. 评审：对照里程碑的目标和过关标准，改动对不对、全不全。\n2. 挑战：运行项目的测试，想反例和边界情况，试着把它弄坏。\n3. 审计：有没有糊弄——写死的结果、被跳过或删掉的测试、空的实现、说做了其实没做。\n最后只输出一个 JSON，不要别的文字：{"pass":true 或 false,"issues":[{"who":"该谁改（名字）","what":"问题是什么","where":"在哪个文件、怎么复现"}],"notes":"一句话结论"}。没有必须改的问题就 pass 为 true、issues 留空；只要有一条必须改的就 pass 为 false。';
  const TEAM_INTRO = '这一轮用「团队」方式：先把需求问清楚、写成任务书给用户确认，再分里程碑做，每个里程碑做完有人把关。';
  // 第一步：调度者读项目，列出动工前要问你的问题；没有要问的就直接写任务书
  async function teamScope() {
    log(`${H.HARNESSES[dispCfg().harness].name} 在看项目，想想有什么要先问你…`);
    const r = await dispatcher(`你是一个小团队的调度者，现在在项目文件夹里（这一步只读文件了解项目，不要改任何东西）。\n\n用户的需求：\n${R.request}\n\n${TEAM_INTRO}\n现在是第一步：读项目，然后列出动工前必须向用户问清楚的问题。只问会改变做法、而且你从项目里看不出答案的；最多 ${MAX_QUESTIONS} 个；都清楚就留空。\n只输出一个 JSON，不要别的文字：{"questions":["问题"]}`);
    const j = firstJson(r.text) || {};
    const qs = (Array.isArray(j.questions) ? j.questions : []).map(q => short(String(q || '').trim(), 300)).filter(Boolean).slice(0, MAX_QUESTIONS);
    if (!qs.length) return teamBrief();
    R.questions = qs.map(q => ({ q, a: '' })); R.phase = 'scoping';
    log(`调度者有 ${qs.length} 个问题要先问你`);
  }
  // 第二步：写任务书（目标、范围、验收标准、里程碑）。feedback 是你看完上一版后的修改意见
  async function teamBrief(feedback) {
    log(feedback ? '调度者在按你的意见改任务书…' : '调度者在写任务书…');
    const qa = (R.questions || []).map(x => `问：${x.q}\n答：${x.a || '（用户没回答，你按最稳妥的做法定，并在任务书里写明这个假设）'}`).join('\n\n');
    const r = await dispatcher(`你是一个小团队的调度者，现在在项目文件夹里（这一步只读文件，不要改任何东西）。\n\n用户的需求：\n${R.request}\n\n${TEAM_INTRO}\n${qa ? `你问过用户的问题：\n${qa}\n\n` : ''}${feedback && R.brief ? `你上一版的任务书：\n${short(R.brief, 6000)}\n\n用户看完后的修改意见：\n${feedback}\n\n` : ''}团队成员：\n${teamText()}\n\n现在写任务书给用户确认（用户只确认这一次，之后就照它做到底）：\n- brief：Markdown，写清目标、范围、明确不做什么、你做的假设。\n- accept：验收标准，一条一条，每条都要能检查（最后会逐条核对）。\n- milestones：1 到 ${MAX_MILESTONES} 个里程碑，按先后排；每个是一段能单独检查的成果，goal 写要交出什么，accept 写做到什么算过。\n只输出一个 JSON，不要别的文字：{"brief":"…","accept":["…"],"milestones":[{"title":"十几个字","goal":"…","accept":"…"}],"notes":"给用户的一句话"}`);
    const j = firstJson(r.text);
    // 里程碑逐个看：得是个对象，标题和目标至少有一样
    const miles = j && Array.isArray(j.milestones) ? j.milestones.filter(m => !!m && typeof m === 'object' && !Array.isArray(m) && !!(String(m.title || '').trim() || String(m.goal || '').trim())) : [];
    if (!miles.length) throw new Error('调度者没写出任务书：' + short(r.text, 300));
    R.brief = String(j.brief || ''); R.accept = (Array.isArray(j.accept) ? j.accept : []).map(x => short(String(x || '').trim(), 400)).filter(Boolean).slice(0, 20);
    R.milestones = miles.slice(0, MAX_MILESTONES).map((m, i) => ({ id: `m${i + 1}`, title: short(String(m.title || '').trim() || `里程碑 ${i + 1}`, 40), goal: String(m.goal || ''), accept: String(m.accept || ''), status: 'todo', planned: false, gates: [] }));
    R.mi = 0; R.notes = String(j.notes || ''); R.phase = 'review';
    log(`任务书写好了（${R.milestones.length} 个里程碑），你看过同意后点「开工」`);
  }
  // 问答、改任务书：和拆任务一样是调度者在想，能停；改任务书出错的话留着上一版
  async function teamStep(fn, keep) {
    const me = R; R.phase = 'planning'; R.error = ''; abort = new AbortController(); push();
    try { await fn(); }
    catch (e) {
      if (e.stale || R !== me) return view();
      if (keep && e.message !== '已停止') { R.phase = 'review'; log('没改成，任务书还是上一版：' + e.message); }
      else { R.phase = e.message === '已停止' ? 'stopped' : 'error'; R.error = e.message; log(R.phase === 'stopped' ? '停下了' : '出错：' + e.message); }
    }
    if (R !== me) return view();
    saveRun(); push(); return view();
  }
  // 开工时给干活的人看的：任务书、现在是哪个里程碑、前面的里程碑、这个里程碑里已经做完的
  function teamContext(t) {
    const M = R.milestones.find(m => m.id === t.mile) || R.milestones[R.mi] || {};
    const before = R.milestones.slice(0, R.milestones.indexOf(M)).map(m => `- ${m.id}「${m.title}」：${m.status === 'passed' ? '已通过把关' : m.status === 'waived' ? '把关没过，用户放行了' : m.status}${m.gates.length && m.gates[m.gates.length - 1].notes ? `（${short(m.gates[m.gates.length - 1].notes, 200)}）` : ''}`).join('\n');
    const done = R.tasks.filter(x => x.mile === M.id && x.status === 'done' && x !== t);
    let c = `\n\n任务书：\n${short(R.brief, 3000)}\n\n现在在做里程碑 ${M.id}「${M.title}」：${M.goal}\n过关标准：${M.accept}`;
    if (before) c += `\n\n前面的里程碑：\n${before}`;
    if (done.length) c += `\n\n这个里程碑里已经完成的任务：\n${done.map(x => `- ${x.id}（${x.who}）${x.title}：${short(x.output, 1200)}`).join('\n')}`;
    const bad = R.tasks.filter(x => x.mile === M.id && x.status === 'failed' && x.kind !== 'gate' && x !== t);
    if (bad.length) c += `\n\n这个里程碑里没做成的任务（没有产出，要算进去）：\n${bad.map(x => `- ${x.id}（${x.who || nameOf(x.assignee)}）${x.title}：${short(x.output, 300)}`).join('\n')}`;
    if (t.explore) c += '\n\n这是探路任务：只读，不要改任何文件，把看到的、查到的写清楚给后面的人用。';
    if (t.files && t.files.length) c += `\n\n你负责的文件：${t.files.join('、')}。别的文件不要动。`;
    return c;
  }
  // 把关人：团队里勾了「当把关人」的（用它的工具）；没有就是调度者自己
  const gateKeeper = () => { const v = pets().find(p => (member(p.id) || {}).verifier); return v ? v.id : 'dispatcher'; };
  const teamTasks = (list, M, extra = {}) => { const src = (list || []).filter(okTask).slice(0, 30), more = toTasks(src, R.tasks.length); more.forEach((t, i) => { t.mile = M.id; if (src[i] && src[i].explore) t.explore = true; Object.assign(t, extra); }); return more; };
  async function runTeam() {
    const me = R;
    while (R.mi < R.milestones.length) {
      const M = R.milestones[R.mi];
      if (abort.signal.aborted) throw new Error('已停止');
      if (R.tasks.length > 200) throw new Error('这一轮的任务已经超过 200 个，先停下。看看任务书是不是太大了，拆成几轮来做');
      if (!M.planned) {
        if (budgetStop()) return;
        M.status = 'doing'; R.phase = 'running'; push();
        log(`里程碑 ${M.id}「${M.title}」：调度者在安排任务…`);
        const r = await dispatcher(`你是一个小团队的调度者，现在在项目文件夹里（这一步只读，不要改任何东西）。\n\n用户的需求：\n${R.request}${teamContext({ mile: M.id })}\n\n团队成员（任务只能分给这些人；你自己也可以接，名字写「调度者」）：\n${teamText()}\n\n给这个里程碑安排任务，按执行顺序列出（它们会一个接一个做）：\n- 需要先弄清楚的事，安排探路任务（"explore": true）：只读，看代码、查资料，把发现写出来。\n- 动手的任务在 files 里写清它负责哪些文件；两个任务不要负责同一个文件。\n- 不要安排「检查」「验收」任务：这个里程碑做完会有把关人专门检查。\n最后只输出一个 JSON，不要别的文字：{"tasks":[{"assignee":"名字","title":"十几个字的标题","detail":"具体要做什么、做完的标准","explore":false,"files":["会改的文件或文件夹"]}]}`);
        const j = firstJson(r.text);
        if (!j || !Array.isArray(j.tasks) || !j.tasks.length) throw new Error(`调度者没给里程碑 ${M.id} 安排任务：` + short(r.text, 300));
        const more = teamTasks(j.tasks, M);
        if (!more.length) throw new Error(`调度者给里程碑 ${M.id} 安排的任务不像样（没有标题也没有说明）：` + short(r.text, 300));
        R.tasks.push(...more); M.planned = true;
        log(`里程碑 ${M.id}：${more.length} 个任务`); saveRun(); push();
      }
      R.phase = 'running';
      for (const t of R.tasks.filter(x => x.mile === M.id)) {
        if (t.status === 'done' || t.status === 'skipped' || t.status === 'failed') continue;
        if (abort.signal.aborted) throw new Error('已停止');
        if (budgetStop()) return;
        let ok;
        try { ok = await doTask(t, t.allowOnce ? 'auto' : null, t.allow || null); }
        catch (e) {
          // 把关人的工具出错了：不是活儿有问题，按「把关没做成」走（再把关一次，还不成停下来问你），不让整轮直接报错
          if (t.kind !== 'gate' || e.stale || R !== me || e.message === '已停止' || abort.signal.aborted) throw e;
          t.status = 'failed'; t.output = [t.output, '出错：' + e.message].filter(Boolean).join('\n\n'); t.ms = now() - (t.started || now()); log(`${t.who || nameOf(t.assignee)} 把关时出错了：${e.message}`); ok = true;
        }
        live(me);
        t.allowOnce = false; t.allow = null; saveRun(); push();
        if (!ok) return;   // 等用户确认
      }
      // 这个里程碑的任务都做完了：把关。把关也是一个任务（把关人在自己的文件夹里并上大家的改动来看、来跑测试）
      const last = R.tasks.filter(x => x.mile === M.id).pop();
      const addGate = why => {
        const keeper = gateKeeper();
        // 编号不能和已有的任务重（调度者自己给任务起名 g1-1 的话，确认时会找错任务）
        const base = `g${M.id.slice(1)}-${M.gates.length + 1}`; let gid = base; for (let k = 2; R.tasks.some(x => x.id === gid); k++) gid = `${base}-${k}`;
        R.tasks.push({ id: gid, kind: 'gate', mile: M.id, assignee: keeper, title: `把关：${M.title}`, detail: `检查里程碑 ${M.id}「${M.title}」。\n目标：${M.goal}\n过关标准：${M.accept}`, deps: [], files: [], status: 'todo', output: '', input: 0, output_tokens: 0 });
        log(`里程碑 ${M.id} ${why}，${nameOf(keeper)}在把关…`); saveRun(); push();
      };
      if (!last || last.kind !== 'gate') { addGate('做完了'); continue; }   // 回到上面那个循环去做它
      // 把关的结论只判一次（判完以后可能因为额度预警停下，回来时不能再记一遍）
      let g = M.gates[M.gates.length - 1];
      if (!last.judged) {
        const j = firstJson(last.output), issues = (j && Array.isArray(j.issues) ? j.issues : []).slice(0, 12).map(x => ({ who: short(String((x && x.who) || ''), 40), what: short(String((x && x.what) || (typeof x === 'string' ? x : '')), 600), where: short(String((x && x.where) || ''), 300) })).filter(x => x.what);
        // 把关本身没做成（没给出结论、你没同意它要运行的命令、工具出错）：不是活儿有问题，不让大家白返工。再把关一次，还不成就停下来问你
        // 说通过、又列了必须改的问题：结论自相矛盾，也算没做成
        const mixed = !!j && j.pass === true && issues.length > 0;
        g = j && typeof j.pass === 'boolean' && last.status === 'done' && !mixed ? { pass: j.pass, issues, notes: short(String(j.notes || ''), 400) }
          : { pass: false, broken: true, issues: [{ who: '', what: mixed ? '把关结论自相矛盾（说通过，又列了要改的问题）：' + issues.map(x => x.what).join('；').slice(0, 300) : '把关没做成（没给出结论）：' + short(last.output, 300), where: '' }], notes: '' };
        if (!g.pass && !g.issues.length) g.issues = [{ who: '', what: g.notes || '把关人说没过，但没写具体问题', where: '' }];
        last.judged = true; M.gates.push(g);
        if (g.pass) { M.status = 'passed'; log(`里程碑 ${M.id} 通过把关${g.notes ? '：' + g.notes : ''}`); R.mi++; saveRun(); push(); continue; }
        log(`里程碑 ${M.id} 没通过把关（第 ${M.gates.length} 次）：${g.issues.map(x => x.what).join('；').slice(0, 300)}`); saveRun();
        if (g.broken && M.gates.filter(x => x.broken).length < 2) { addGate('的把关没给出结论，再来一次'); continue; }
      }
      let more = [];
      // 返工次数只数真的没过的那几次（没做成的把关不占次数）
      if (M.gates.filter(x => !x.broken && !x.pass).length <= MAX_FIX && !g.broken) {
        if (budgetStop()) return;
        const r = await dispatcher(`你是一个小团队的调度者（这一步只读，不要改任何东西）。\n\n用户的需求：\n${R.request}${teamContext({ mile: M.id })}\n\n这个里程碑没通过把关，把关人指出的问题：\n${g.issues.map((x, i) => `${i + 1}. ${x.who ? `（${x.who}）` : ''}${x.what}${x.where ? `　位置：${x.where}` : ''}`).join('\n')}\n\n团队成员：\n${teamText()}\n\n只针对这些问题安排返工任务。最后只输出一个 JSON，不要别的文字：{"tasks":[{"assignee":"名字","title":"…","detail":"…","explore":false,"files":["…"]}]}`);
        live(me);
        const jj = firstJson(r.text);
        more = jj && Array.isArray(jj.tasks) ? teamTasks(jj.tasks, M) : [];
      }
      if (more.length) { R.tasks.push(...more); R.round++; log(`调度者安排了 ${more.length} 个返工任务`); saveRun(); push(); continue; }
      // 返工两次还不过（或者调度者不知道怎么改了）：停下来问你
      M.status = 'failed'; R.phase = 'waiting';
      R.confirm = { type: 'gate', denials: [g.broken ? `里程碑 ${M.id}「${M.title}」的把关没做成，没人检查过这一段：` : `里程碑 ${M.id}「${M.title}」返工后还是没通过把关：`, ...g.issues.slice(0, 8).map(x => `${x.who ? `（${x.who}）` : ''}${x.what}`)] };
      log(`里程碑 ${M.id} 没过把关，等你决定`); saveRun(); push(); win().focus();
      return;
    }
    // 全部里程碑走完：对着任务书的验收标准逐条核对，写报告
    if (budgetStop()) return;
    R.phase = 'reporting'; push(); log('调度者在对着验收标准逐条核对…');
    const stats = await branchStats(); live(me);
    const r = await dispatcher(`你是这个团队的调度者，现在做最后的验收（这一步只读，不要改任何东西）。\n\n用户的需求：\n${R.request}\n\n任务书：\n${short(R.brief, 4000)}\n\n验收标准：\n${R.accept.map((x, i) => `${i + 1}. ${x}`).join('\n') || '（任务书里没列，按需求本身判断）'}\n\n里程碑：\n${R.milestones.map(m => `- ${m.id}「${m.title}」：${m.status === 'passed' ? '通过把关' : '把关没过，用户放行了'}`).join('\n')}${stats}\n\n请检查${R.wt ? '各人子文件夹（各自的分支）' : '项目文件夹'}里的实际改动，逐条核对验收标准：做到了要有依据（哪个文件、哪条测试），没做到就如实写没做到。\n只输出一个 JSON，不要别的文字：{"criteria":[{"text":"验收标准原文","pass":true,"evidence":"依据"}],"report":"给用户的总结报告，Markdown：做了什么、改了哪些文件、每个人做了什么、还剩什么问题或需要用户决定的事"}`);
    const j = firstJson(r.text) || {};
    R.audit = (Array.isArray(j.criteria) ? j.criteria : []).slice(0, 20).map(x => ({ text: short(String((x && x.text) || ''), 400), pass: !!x && x.pass === true, evidence: short(String((x && x.evidence) || ''), 600) })).filter(x => x.text);
    const missing = Math.max(0, R.accept.length - R.audit.length);
    R.report = (j.report ? String(j.report) : r.text)
      + (R.audit.length || missing ? `\n\n## 验收\n${[...R.audit.map(x => `- ${x.pass ? '✓' : '✗'} ${x.text}${x.evidence ? `：${x.evidence}` : ''}`), ...(missing ? [`- ？ 任务书里有 ${R.accept.length} 条验收标准，调度者只核对了 ${R.audit.length} 条，剩下 ${missing} 条没核对`] : [])].join('\n')}` : '')
      + `\n\n## 里程碑\n${R.milestones.map(m => `- ${m.id}「${m.title}」：${m.status === 'passed' ? `通过把关（第 ${m.gates.length} 次）` : '把关没过，你放行了'}`).join('\n')}`;
    return finishRun();
  }

  // ---------- 蜂群模式（照 Antigravity /swarm 的做法，DECISIONS #101）----------
  // 公屏帖子：{ n, t, from: 桌宠 id | 'dispatcher' | 'user', name, to: ['名字' | '全体' | '调度者'], text, task }
  // 大家在公屏上用 @名字 说话，被 @ 到的人醒来接着干（没被 @ 的不调用、不花钱）；调度者只拆活、看结果、汇报。
  // 验证员（团队分工里勾上的）也能接普通任务；另外，别人改完文件，产出自动交给验证员看改动、跑测试，有问题 @ 写的人返工。
  const VERIFIER = '你是验证员：只检查，不改任何文件。看这次的改动（git diff）、运行项目的测试；发现问题就单独一行写「@写代码的人 问题是什么、怎么复现」；全部没问题就写「验证通过」，不要 @ 任何人。';
  const SWARM_TALK = '\n\n你的回复会贴到公屏上。要找别人（问问题、请人返工、交代后续），就单独一行写「@名字 要说的话」，对方会被叫醒；找调度者写 @调度者。没有要找的人就不用 @。';
  const MAX_WAKES = 8;   // 每个人每轮最多被 @ 醒几次，防止两个 AI 互相 @ 停不下来
  const nameOf = id => id === 'dispatcher' ? ((lead() || {}).name || '调度者') : id === 'user' ? '你' : ((team().find(p => p.id === id) || {}).name || remoteName(id) || id);
  // 联机成员走了以后，记录里还要叫得出它的名字
  const remoteName = id => (Remote.isRemote(id) && R && R.remoteNames && R.remoteNames[id]) || '';
  // 名字统一：@指挥者 就是 @调度者
  const canon = nm => { const L = lead(); return L && nm === L.name ? '调度者' : nm; };
  const idOf = nm => (team().find(p => p.name === nm) || {}).id;
  // 一段话里 @ 到的名字（只认团队里的人、调度者和「全体」）
  // anywhere 为假（AI 的产出）：只认行首的 @（可以连着几个），正文里顺带提到的 @某人 不算叫醒（Carbon #12）；你自己说的话哪里写 @ 都算
  const mentions = (text, anywhere) => {
    const ok = new Set([...team().map(p => p.name), '调度者', '全体']), NAME = /@([^\s@，,：:。！!？?、]+)/g;
    const src = anywhere ? [String(text || '')] : String(text || '').split(/\r?\n/).map(l => (l.match(/^\s*(?:[-*>]\s*)?((?:@[^\s@，,：:。！!？?、]+[\s,，、]*)+)/) || [])[1] || '');
    return [...new Set(src.flatMap(x => [...x.matchAll(NAME)].map(m => m[1])).filter(n => ok.has(n)).map(canon))];
  };
  function post(from, to, text, task) {
    if (!R) return null;
    R.board = R.board || [];
    R.postN = (R.postN || R.board.length) + 1;
    const b = { n: R.postN, t: now(), from, name: nameOf(from), to: [...new Set((to || []).map(String).filter(Boolean).map(canon))].slice(0, 12), text: String(text || '').slice(0, 20000), task: task || null };
    R.board.push(b);
    if (R.board.length > 300) R.board.splice(0, R.board.length - 300);
    for (const nm of b.to) {
      // @全体：叫醒团队里所有人（不含发帖的人；指挥者就是调度者，它会在看公屏时看到）
      const ids = nm === '全体' ? team().filter(p => { const m = member(p.id); return m && !m.lead; }).map(p => p.id) : [idOf(nm)];
      for (const id of ids) if (id && id !== from) wakeMember(id, b);
    }
    wake(); push();
    return b;
  }
  // 被 @ 到：手上还有没开工的任务，开工时就会看到这条（不另外叫醒）；不然排一个「回应」任务
  function wakeMember(id, b) {
    if (R.collab !== 'swarm' || !['review', 'running', 'waiting', 'reporting'].includes(R.phase)) return;
    // 你或调度者 @ 的：它手上还没开工的任务会在开工时看到这条，不另外叫醒。
    // 别人 @ 的（比如验证员请它返工）：要单独排一个回应任务，不能被普通任务吞掉；同一个人连着 @ 的并成一个（Carbon #7）
    const todo = R.tasks.filter(t => t.assignee === id && t.status === 'todo');
    if ((b.from === 'user' || b.from === 'dispatcher') && todo.length) return;
    const same = todo.find(t => t.kind === 'reply' && t.from === b.from);
    if (same) { same.detail += `\n\n${b.name}（#${b.n}）又说：${b.text}`; return; }
    R.wakes = R.wakes || {};
    if ((R.wakes[id] = (R.wakes[id] || 0) + 1) > MAX_WAKES) { log(`${nameOf(id)} 这一轮已经被 @ 了 ${MAX_WAKES} 次，不再叫醒（调度者会看到这条）`); return; }
    const owned = [...new Set(R.tasks.filter(t => t.assignee === id).flatMap(t => t.files || []))];
    R.tasks.push({ id: `r${b.n}`, kind: 'reply', assignee: id, from: b.from, title: `回应 ${b.name} 的帖子 #${b.n}`, detail: `公屏上 ${b.name}（#${b.n}）@ 了你：\n${b.text}`, deps: [], files: owned, status: 'todo', output: '', input: 0, output_tokens: 0 });
  }
  // 开工时给这个人看的：它的任务书、@ 它的帖子、它自己之前说过的
  function swarmContext(t) {
    const nm = nameOf(t.assignee), board = R.board || [];
    const inbox = board.filter(x => x.from !== t.assignee && (x.to.includes(nm) || x.to.includes('全体'))).slice(-8);
    const mine = board.filter(x => x.from === t.assignee).slice(-3);
    let c = '';
    if (inbox.length) c += `\n\n公屏上 @ 你的帖子：\n${inbox.map(x => `- [#${x.n}] ${x.name}：${short(x.text, 3000)}`).join('\n')}`;
    if (mine.length) c += `\n\n你之前在公屏上说过：\n${mine.map(x => `- [#${x.n}] ${short(x.text, 1200)}`).join('\n')}`;
    if (t.files && t.files.length) c += `\n\n你负责的文件：${t.files.join('、')}。别人可能正在同时改别的文件，不要动不归你管的文件。`;
    return c;
  }
  // 验证员：选手上活最少的那个
  // 验证员醒来检查别人改动的那种回应任务（只读）；验证员自己接的普通任务照常改文件
  const isReview = t => t.kind === 'reply' && t.assignee !== 'dispatcher' && !!(member(t.assignee) || {}).verifier;
  const verifierFor = (not) => { const vs = pets().filter(p => member(p.id).verifier && p.id !== not).map(p => p.id); if (!vs.length) return null; const load = v => R.tasks.filter(t => t.assignee === v && t.status !== 'done').length; return vs.sort((a, b) => load(a) - load(b))[0]; };
  // 做完一个任务：贴到公屏。写了 @ 的发给那些人；没写的：改了文件的交给验证员，验证员的结论和其他的交给调度者
  function swarmDone(t, text) {
    const m = t.assignee !== 'dispatcher' && member(t.assignee);
    // 联机成员的产出是别的电脑上写的：不让它直接 @ 这边的成员（那等于让别人指挥这边能改文件的工具），一律先给调度者看
    // （看任务当初派给谁，不看现在的名单：它交完就离开房间的话名单里已经没有它了）
    let to = Remote.isRemote(t.assignee) ? ['调度者'] : mentions(text);
    if (!to.length) {
      // 改了文件的（调度者、验证员自己接的普通任务也算）交给验证员，不交给自己；验证员检查完的结论交给调度者
      const editing = !isReview(t) && (t.assignee === 'dispatcher' || (m && m.worker !== 'text')) && project().permission !== 'plan';
      // 返工完（是验证员叫醒的）交回给那个验证员；其他的交给手上活最少的另一个验证员
      const back = t.kind === 'reply' && t.from && t.from !== 'user' && t.from !== 'dispatcher' && t.from !== t.assignee && member(t.from) && member(t.from).verifier ? t.from : null;
      const v = editing && (back || verifierFor(t.assignee));
      to = v ? [nameOf(v)] : ['调度者'];
    }
    post(t.assignee, to, text || '（没有产出）', t.id);
    if (m) m.pet.say('做完了，贴到公屏上了', undefined, 3000);
  }
  // 公屏上来了新帖子、或者你发了话：叫醒正在等的循环
  let kick = null;
  const wake = () => { if (kick) { const k = kick; kick = null; k(); } };
  const relay = x => x.from === 'dispatcher' && !x.task;   // 调度者自己发的
  const forCoord = x => x.n > R.seen && !relay(x) && x.to.includes('调度者');   // 要调度者看的新帖子

  // 调度者看一次公屏：@ 人、加任务；idle 为真时（大家都没动静了）还要决定收不收尾
  async function coordinate(idle) {
    const me = R, upto = R.postN || 0, older = R.board.filter(x => x.n <= R.seen).slice(-10);
    // 喂给调度者的帖子有总量上限（提示词太长 Windows 命令行会放不下，Carbon #5）：新的优先，最多 20 条、约 24000 字
    const allFresh = R.board.filter(x => x.n > R.seen && !relay(x)), fresh = [];
    for (let i = allFresh.length - 1, n = 0; i >= 0 && fresh.length < 20; i--) { n += Math.min(4000, allFresh[i].text.length); if (n > 24000 && fresh.length) break; fresh.unshift(allFresh[i]); }
    const dropped = allFresh.length - fresh.length;
    const stats = idle ? await branchStats() : ''; live(me);
    const nm = x => x.to.length ? `${x.name} → ${x.to.join('、')}` : x.name;
    const table = R.tasks.map(x => `- ${x.id}（${x.who || nameOf(x.assignee)}）${x.title}：${({ todo: '等着做', doing: '在做', done: '做完了', waiting: '等用户确认', skipped: '跳过', failed: '失败了' })[x.status] || x.status}`).join('\n');
    log(idle ? '监工：大家都没动静了，叫醒调度者看看是不是做完了…' : `调度者在看公屏上的 ${fresh.length} 条新帖子…`);
    const r = await dispatcher(`你是一个小团队的调度者，大家在一块「公屏」上用 @名字 协作（蜂群模式）。你负责拆活、看结果、汇报，也可以给自己加任务（assignee 写「调度者」）。被 @ 到的人会被叫醒接着干，没被 @ 的人在待命、不花钱。\n\n用户的需求：\n${R.request}\n\n团队成员：\n${teamText()}\n\n任务表：\n${table}\n\n${older.length ? `之前的帖子（你已经看过）：\n${older.map(x => `- ${nm(x)}：${short(x.text, 300)}`).join('\n')}\n\n` : ''}公屏上新的帖子${dropped ? `（更早的 ${dropped} 条太长没列出）` : ''}：\n${fresh.length ? fresh.map(x => `- [${x.n}] ${nm(x)}${x.task ? `（${x.task}）` : ''}：${short(x.text, 4000)}`).join('\n') : '（没有）'}\n\n` +
      `${stats ? stats + '\n\n' : ''}${idle ? `现在没有人在做事，也没有等着做的任务。请检查${R.wt ? '各人子文件夹（各自的分支）' : '项目文件夹'}里的实际改动，判断需求是否完成：完成了（或者需要用户决定才能继续）就写总结报告；没完成就 @ 人或者加任务。` : '还有人在做事，不用等他们。只处理新帖子：需要的话 @ 相关的人（交代、追问、请人返工），或者加新任务。没什么要做的就都留空。'}\n` +
      `@ 人：posts 里写 {"to":["名字"或"全体"],"text":"要说的话"}，被 @ 的人会被叫醒、看到这条。加任务：tasks 用和之前一样的格式（assignee、title、detail、deps、files），可以分给任何人，包括调度者自己和验证员。\n` +
      `只输出一个 JSON，不要别的文字：{"posts":[],"tasks":[],"done":false,"report":""}。done 为 true 时 report 写给用户的总结报告（Markdown：做了什么、改了哪些文件、每个人做了什么、验证结果、还剩什么问题或需要用户决定的事）。`, 'plan');
    live(me);
    R.seen = Math.max(R.seen, upto);   // 它想的时候新来的帖子还没看，下次再看
    const j = firstJson(r.text) || {};
    const capped = R.round >= MAX_ROUNDS && Array.isArray(j.tasks) && j.tasks.length;
    if (capped) log(`调度者已经加过 ${MAX_ROUNDS} 次任务了，这次不再加`);
    const more = !capped && Array.isArray(j.tasks) && j.tasks.length ? toTasks(j.tasks, R.tasks.length) : [];
    if (more.length) { R.tasks.push(...more); R.round++; log(`调度者加了 ${more.length} 个任务`); }
    let woke = 0;
    for (const x of (Array.isArray(j.posts) ? j.posts : []).slice(0, 12)) {
      const to = (Array.isArray(x.to) ? x.to : [x.to]).map(v => String(v || '').replace(/^@/, '').trim()).filter(Boolean);
      if (x.text && to.length) { const before = R.tasks.length; post('dispatcher', to, x.text); woke += R.tasks.length - before; }
    }
    saveRun(); push();
    // 大家都没动静、调度者也没再安排什么：收尾。轮数到顶了也收尾（不然 @ 来 @ 去停不下来）
    if (idle && ((!more.length && !woke) || R.round >= MAX_ROUNDS && R.idleCapped)) { R.report = j.report || (j.done ? '' : r.text) || '调度者没写报告'; return true; }
    if (idle && R.round >= MAX_ROUNDS) R.idleCapped = true;
    return false;
  }

  let swarmLoop = null;   // 正在跑循环的那一轮
  async function runSwarm() {
    const me = R;
    if (swarmLoop === me) return;   // 已经有一个循环在跑了
    swarmLoop = me;
    try { return await swarmLoopBody(me); }
    catch (e) { if (!e.stale && R === me && abort && !abort.signal.aborted) abort.abort(); throw e; }   // 出错了：并行的其他任务也一起停（Carbon #16）
    finally { if (swarmLoop === me) swarmLoop = null; }
  }
  async function swarmLoopBody(me) {
    const limit = Math.max(1, Math.min(6, +cfg.parallel || 3));
    R.board = R.board || []; R.seen = R.seen || 0;
    const running = new Map();
    let coord = null, halt = null;
    const isText = t => t.assignee !== 'dispatcher' && (member(t.assignee) || {}).worker === 'text';
    // 前面的任务做完、它的人没有还在返工的、交给调度者的帖子调度者也看过了，才开工
    const ready = t => t.deps.every(d => {
      const x = R.tasks.find(y => y.id === d); if (!x) return true;
      if (x.status !== 'done') return false;   // 前置任务被跳过、失败的，这个也不开工（下面会一路标成跳过，Carbon #16）
      // 它还在返工、或者验证员还在看它的改动
      if (R.tasks.some(y => y.kind === 'reply' && (y.assignee === x.assignee || y.from === x.assignee) && ['todo', 'doing', 'waiting'].includes(y.status))) return false;
      return !R.board.some(b => b.from === x.assignee && b.to.includes('调度者') && b.n > R.seen);
    });
    // 会改文件的任务：和正在做的任务负责的文件有重叠、或者有一方没写负责哪些文件，就先不同时做
    const norm = f => String(f).replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '').toLowerCase();
    const overlap = (a, b) => a.some(x => b.some(y => { x = norm(x); y = norm(y); return x === y || x.startsWith(y + '/') || y.startsWith(x + '/'); }));
    // 同一个人一次只做一件事；验证员只读，不和别人抢文件
    const reads = t => isText(t) || project().permission === 'plan' || isReview(t);
    const clash = t => { for (const id of running.keys()) if ((R.tasks.find(x => x.id === id) || {}).assignee === t.assignee) return true; if (reads(t)) return false; for (const id of running.keys()) { const o = R.tasks.find(x => x.id === id); if (!o || reads(o)) continue; if (!t.files.length || !o.files.length || overlap(t.files, o.files)) return true; } return false; };
    const launch = t => {
      // 任务书贴到公屏上（回应别人的不用）
      if (t.kind !== 'reply' && !t.briefed) { t.briefed = true; post('dispatcher', [nameOf(t.assignee)], `任务书 ${t.id}「${t.title}」\n${t.detail}${t.files && t.files.length ? `\n负责的文件：${t.files.join('、')}（别的文件不要动）` : ''}${t.deps.length ? `\n接着这些任务做：${t.deps.join('、')}` : ''}`); }
      const pr = doTask(t, t.allowOnce ? 'auto' : null, t.allow || null).then(() => { live(me); t.allowOnce = false; t.allow = null; })
        .catch(e => {
          if (e.stale || R !== me || e.message === '已停止' || abort.signal.aborted) { halt = halt || e; return; }
          // 一个人出错不拖垮大家：记成失败、贴到公屏，调度者决定怎么办
          t.status = 'failed'; t.output = [t.output, '出错：' + e.message].filter(Boolean).join('\n\n'); log(`${t.who || nameOf(t.assignee)} 出错了：${e.message}`);
          post(t.assignee, ['调度者'], `${t.id}「${t.title}」失败了：${short(e.message, 600)}`, t.id);
        })
        .finally(() => { running.delete(t.id); saveRun(); push(); });
      running.set(t.id, pr);
    };
    R.peak = R.peak || 0;
    while (true) {
      if (halt) throw halt;
      if (abort.signal.aborted) throw new Error('已停止');
      live(me);
      const asking = R.tasks.find(t => t.status === 'waiting' && t.confirm);
      if (!asking && !R.budgetPause) {
        for (const t of R.tasks) {
          if (running.size >= limit) break;
          if (t.status !== 'todo' || running.has(t.id) || !ready(t) || clash(t)) continue;
          launch(t);
        }
        R.peak = Math.max(R.peak, running.size);
      }
      if (!coord && R.board.some(forCoord)) coord = coordinate(false).finally(() => { coord = null; });
      if (!running.size && !coord) {
        if (asking) { R.phase = 'waiting'; R.confirm = R.confirm || asking.confirm; log(`${asking.who} 想做的事需要你同意：${asking.confirm.denials.slice(0, 3).join('；')}`); saveRun(); push(); win().focus(); return; }
        if (budgetStop()) return;
        if (!R.tasks.some(t => t.status === 'todo' && ready(t))) {
          // 监工：没人在做、也没有能开工的了（都做完，或者剩下的等的前置任务失败了）：叫醒调度者收尾或者接着安排
          R.phase = 'reporting'; push();
          const done = await coordinate(true); live(me);
          if (done) break;
          // 前置任务失败或被跳过的，一路往下都跳过（隔几代的也算）
          for (let changed = true; changed;) {
            changed = false;
            for (const t of R.tasks) if (t.status === 'todo' && t.deps.some(d => ['failed', 'skipped'].includes((R.tasks.find(y => y.id === d) || {}).status))) { t.status = 'skipped'; t.output = '前置任务失败或被跳过了，这个也跳过'; changed = true; }
          }
          R.phase = 'running'; push();
          continue;
        }
      }
      const waits = [...running.values()]; if (coord) waits.push(coord.catch(e => { halt = halt || e; }));
      waits.push(new Promise(res => { kick = res; }));
      await Promise.race(waits); kick = null;
    }
    return finishRun();
  }

  // 成员列表（照 /swarm 的 Members）：在做 / 待命，用什么模型，最近一条帖子
  function swarmMembers() {
    if (!R || R.collab !== 'swarm') return [];
    const busy = new Set(R.tasks.filter(t => t.status === 'doing').map(t => t.assignee));
    const last = id => { const b = (R.board || []).filter(x => x.from === id).pop(); return b ? b.n : null; };
    const d = dispCfg();
    const L = lead();
    return [{ id: 'dispatcher', name: nameOf('dispatcher'), avatar: L ? L.avatar() : '', role: L ? '指挥者' : '总指挥', state: ['planning', 'reporting'].includes(R.phase) || busy.has('dispatcher') ? 'active' : 'waiting', model: `${(H.HARNESSES[d.harness] || {}).name || d.harness}${d.model ? ' · ' + d.model : ''}`, last: last('dispatcher') },
      ...team().filter(p => !member(p.id).lead).map(p => { const m = member(p.id); return { id: p.id, name: p.name, avatar: p.avatar(), role: m.verifier ? '验证员' : m.role, state: busy.has(p.id) ? 'active' : 'waiting', model: m.remote ? `${p.owner} 电脑上的模型` : m.worker === 'text' ? '她自己的语言模型' : `${H.HARNESSES[m.worker].name}${m.model ? ' · ' + m.model : ''}`, last: last(p.id) }; })];
  }

  async function finishRun() {
    const p = project(), me = R;
    if (R.wt && !R.mergeDone) { R.phase = 'reporting'; push(); await mergeBranches(); live(me); }
    // GitHub 项目：推送之前先给你看要提交哪些文件、推到哪里（全自动的项目不问）
    if (p.type === 'github' && p.permission !== 'plan' && R.branch) {
      const d = await stage(p); live(me);
      if (d.files.length && p.permission !== 'auto') {
        R.phase = 'waiting';
        R.confirm = { type: 'deliver', denials: [`要把 ${d.files.length} 个文件的改动提交到分支 ${R.branch}，推送到 ${d.remote}：`, ...d.files.slice(0, 40), ...(d.files.length > 40 ? [`…还有 ${d.files.length - 40} 个`] : []), ...(d.held.length ? [`这些文件看起来像密钥或私人配置，没有放进提交：${d.held.join('、')}`] : [])] };
        log('做完了，推送之前等你看一眼要提交的文件'); saveRun(); push(); win().focus(); return;
      }
      await deliver(p); live(me);
    }
    wrapUp();
  }
  function wrapUp() {
    R.phase = 'done'; R.finished = now(); saveRun(); push();
    const m = api.pets.get('main'); if (m) m.say('工作室那边做完啦，报告在工作室窗口里', undefined, 8000);
    win().focus();
  }

  // GitHub 项目：把这一轮的改动放进暂存区（开工时文件夹是干净的，所以这些都是这一轮改的），返回文件清单和要推送到的地址。
  // 看起来像密钥、私人配置的文件不放进去
  async function stage(p) {
    const me = R, remote = await checkOrigin(p); live(me);
    await git(['add', '-A'], p.path); live(me);
    // -z：中文等路径不会被 git 加上引号和转义（不然密钥规则对不上，Carbon #1）
    const files = (await git(['diff', '--cached', '--name-only', '-z'], p.path)).out.split('\0').filter(Boolean); live(me);
    const held = files.filter(isSecret);
    if (held.length) { await git(['reset', '-q', '--', ...held], p.path); live(me); log(`这些文件看起来像密钥或私人配置，没有放进提交：${held.join('、')}`); }
    return { remote, files: files.filter(f => !held.includes(f)), held };
  }
  // 提交、推送、开 PR（推送和开 PR 用你电脑上 git / gh 的登录）。提交钩子照常运行；每一步之前都看一眼是不是已经喊停
  async function deliver(p) {
    if (p.type !== 'github' || p.permission === 'plan' || !R.branch) return;
    const me = R, { branch, id, request, report } = R, say = t => { if (R === me) log(t); };
    const go = () => { if (R !== me) throw STALE(); if (abort.signal.aborted) throw new Error('已停止'); };
    try {
      go(); await checkOrigin(p);
      go(); const staged = (await git(['diff', '--cached', '--name-only'], p.path)).out.trim();
      if (staged) { go(); await git(['commit', '-m', `工作室：${short(request, 60)}`], p.path); }
      go(); await git(['push', '-u', 'origin', branch], p.path);
      say(`已推送分支 ${branch}`);
      if (H.which('gh')) {
        go();
        const body = path.join(api.dataDir, 'runs', id + '-pr.md'); fs.writeFileSync(body, report || request);
        const r = await exec('gh', ['pr', 'create', '--head', branch, '--title', `工作室：${short(request, 60)}`, '--body-file', body], { cwd: p.path, timeout: 120000, signal: abort.signal });
        me.pr = r.out.trim().split('\n').pop(); say(`开好了 PR：${me.pr}`);
      } else say('没找到 gh 命令，PR 要你自己在 GitHub 上开');
    } catch (e) {
      if (e.stale || R !== me) throw STALE();
      if (e.message === '已停止') throw e;
      say('推送或开 PR 失败：' + e.message);
    }
  }

  async function start() {
    if (!R || R.phase !== 'review') return { ok: false, text: '先让调度者拆好任务' };
    R.phase = 'running'; abort = new AbortController(); push();
    const me = R;
    try { await prepare(project()); await runAll(); }
    catch (e) { if (e.stale || R !== me) return { ok: false }; R.phase = e.message === '已停止' ? 'stopped' : 'error'; R.error = e.message; failDoing(R.phase); log((R.phase === 'stopped' ? '停下了' : '出错：') + (R.phase === 'stopped' ? '' : e.message)); saveRun(); push(); }
    return { ok: true };
  }
  async function answer({ allow }) {
    // 蜂群模式的循环还在跑的时候也能答（确认卡是提前亮出来的）
    const looping = R && swarmLoop === R && R.phase !== 'waiting';
    if (!R || !R.confirm || (R.phase !== 'waiting' && !looping)) return view();
    const me = R;
    if (R.confirm.type === 'budget') {
      R.confirm = null;
      if (!allow) { R.phase = 'stopped'; log('超过额度，你让大家停下'); saveRun(); push(); return view(); }
      log('你让大家接着做');
      R.phase = 'running'; abort = new AbortController(); push();
      runAll().catch(e => { if (e.stale || R !== me) return; R.phase = e.message === '已停止' ? 'stopped' : 'error'; R.error = e.message; failDoing(R.phase); log('出错：' + e.message); saveRun(); push(); });
      return view();
    }
    const fail = e => { if (e.stale || R !== me) return; R.phase = e.message === '已停止' ? 'stopped' : 'error'; R.error = e.message; failDoing(R.phase); log(R.phase === 'stopped' ? '停下了' : '出错：' + e.message); saveRun(); push(); };
    if (R.confirm.type === 'gate') {
      R.confirm = null;
      const M = R.milestones[R.mi];
      if (!allow) { R.phase = 'stopped'; log('里程碑没过把关，你让大家停下'); saveRun(); push(); return view(); }
      if (M) { M.status = 'waived'; R.mi++; }
      log('你放行了，接着做');
      R.phase = 'running'; abort = new AbortController(); push();
      runAll().catch(fail);
      return view();
    }
    if (R.confirm.type === 'deliver') {
      R.confirm = null;
      if (!allow) { log(`你没同意推送。改动留在本地分支 ${R.branch} 上，没有提交也没有推送`); wrapUp(); return view(); }
      R.phase = 'reporting'; abort = new AbortController(); push();
      deliver(project()).then(() => { if (R === me) wrapUp(); }).catch(fail);
      return view();
    }
    const c = R.confirm, t = R.tasks.find(x => x.id === c.task); R.confirm = null; if (t) t.confirm = null;
    if (allow && !c.whole && c.raw && c.raw.length) { t.status = 'todo'; t.allow = c.raw; log(`你同意了这 ${c.raw.length} 项，${t.who} 重新做这个任务（只放行这几项，别的照样要问）`); }
    else if (allow) { t.status = 'todo'; t.allowOnce = true; log(`你同意了，${t.who} 用「全自动」重新做这个任务（这个任务里它做什么都不再问）`); }
    // 把关任务没拿到同意：算把关没做成（它之前写的结论不作数），不算通过
    else { t.status = t.kind === 'gate' ? 'failed' : 'done'; t.output += '\n（用户没同意运行需要确认的操作，这部分没做）'; log('你没同意，跳过这一步'); if (R.collab === 'swarm') swarmDone(t, t.output); }
    // 还有别的任务在等确认：接着亮下一张
    const next = R.tasks.find(x => x.status === 'waiting' && x.confirm); if (next) R.confirm = next.confirm;
    if (looping) { saveRun(); push(); wake(); return view(); }   // 循环还在：只叫醒它，不另开一个、不换掉「停止」用的开关
    R.phase = 'running'; abort = new AbortController(); push();
    runAll().catch(e => { if (e.stale || R !== me) return; R.phase = e.message === '已停止' ? 'stopped' : 'error'; R.error = e.message; failDoing(R.phase); log('出错：' + e.message); saveRun(); push(); });
    return view();
  }
  async function restore() {
    if (!R || !R.snapshot) return { ok: false, text: '这一轮没有快照' };
    const p = project();
    if (['planning', 'running', 'reporting'].includes(R.phase)) return { ok: false, text: '还在干活，先停下来再还原' };
    const sn = R.snapshot;
    // 只能还原这个项目最新的一轮：加载旧记录点还原，会把之后几轮（和你自己）做的事一起抹掉（Carbon #10）
    const newer = history().find(h => h.projectId === R.projectId && h.id > R.id);
    if (newer) return { ok: false, text: `这个项目后来又做过一轮（${short(newer.request, 20)}），只能还原最新的一轮。要回到更早的样子请自己用 git 处理` };
    if (sn.type === 'git' && sn.keep) {
      let head = ''; try { head = (await gitNA(['rev-parse', '--verify', '-q', 'HEAD'], p.path)).out.trim(); } catch {}
      if (sn.head && head !== sn.head) return { ok: false, text: '开工以后项目的分支已经有了新的提交（可能是你自己提交的），工作室不替你抹掉它们。要还原请自己用 git 处理' };
      // 新式快照：分支指回开工前的提交；只把和快照不一样的文件换回去（没变的文件一个字节都不碰，
      // 不然 Windows 上 git 默认会把换行改成 CRLF，等于改了你没提交的文件）；这一轮新建的文件删掉
      if (sn.head) await gitNA(['reset', '-q', sn.head], p.path);
      const idx = path.join(api.dataDir, `restore-${Date.now().toString(36)}.index`), env = { GIT_INDEX_FILE: idx };
      const list = async args => (await gitNA(args, p.path, env)).out.split('\0').filter(Boolean);
      try {
        await gitNA(['read-tree', sn.sha], p.path, env);
        await gitNA(['update-index', '-q', '--refresh'], p.path, env).catch(() => {});   // 有文件不一样时它会报非零，正常
        const changed = await list(['diff-files', '--name-only', '-z']);
        if (changed.length) await exec('git', ['checkout-index', '-f', '-q', '-z', '--stdin'], { cwd: p.path, env, input: changed.join('\0') + '\0', timeout: 600000 });
        for (const f of await list(['ls-files', '-o', '--exclude-standard', '-z'])) { const full = path.resolve(p.path, f); if (full.startsWith(path.resolve(p.path) + path.sep)) fs.rmSync(full, { recursive: true, force: true }); }
      } finally { fs.rmSync(idx, { force: true }); }
      if (!sn.head) await gitNA(['rm', '-r', '-q', '--cached', '.'], p.path).catch(() => {});
    }
    else if (sn.type === 'git') await gitNA(['reset', '--hard', sn.sha], p.path);   // 旧版存的快照（那时是提交在你的分支上）
    else await fs.promises.cp(sn.dir, p.path, { recursive: true, force: true });
    log('已经还原到开工前'); saveRun(); push(); return { ok: true };
  }

  // 项目文件夹不能是相对路径、盘符根目录、主目录，也不能是桌宠自己的程序或数据文件夹（AI 会在里面改文件、git init，Carbon #9）
  function badPath(dir) {
    if (!dir) return '';
    if (!path.isAbsolute(dir)) return '项目文件夹要写完整路径（比如 E:\\AI\\我的项目）';
    const win32 = process.platform === 'win32', norm = x => { let r = path.resolve(x); try { r = fs.realpathSync.native(r); } catch {} r = r.replace(/[\\/]+$/, ''); return win32 ? r.toLowerCase() : r; };
    const d = norm(dir), inside = (a, b) => a === b || a.startsWith(b + path.sep) || (win32 && a.startsWith(b + '/'));
    if (path.parse(path.resolve(dir)).root.replace(/[\\/]+$/, '').toLowerCase() === d.toLowerCase() || d === '') return '不能直接用整个盘（根目录）当项目文件夹，选一个子文件夹';
    if (d === norm(require('os').homedir())) return '不能用整个主目录当项目文件夹，选一个子文件夹';
    const appRoot = norm(path.join(__dirname, '..', '..')), ud = norm(path.join(api.dataDir, '..', '..'));
    if (inside(d, appRoot) || inside(appRoot, d)) return '不能用桌宠自己的程序文件夹当项目文件夹';
    if (inside(d, ud) || inside(ud, d)) return '不能用桌宠的数据文件夹当项目文件夹';
    return '';
  }

  // 进了别人的联机房间、又没打开接活：头几次提醒一句在哪里开（不然房主那边看到的是「那台电脑没打开」，这边的人不知道有这回事）
  function joinedHint() {
    if (cfg.serve || (cfg.serveHinted || 0) >= 3) return;
    cfg.serveHinted = (cfg.serveHinted || 0) + 1; save();
    const m = api.pets.get('main'); if (m) m.say('想让房主的工作室也能给我们派活的话，在「设置 → 工作室」里打开', undefined, 9000);
  }

  // ---------- 桌面 / 设置 ----------
  const open = () => { api.openWindow({ id: 'main', page: 'studio.html', title: '工作室', width: 980, height: 720, minWidth: 640 }); setTimeout(push, 300); };
  api.addMenuItem({ label: '打开工作室', place: 'quick', order: 3, toggle: 'studio', click: open });   // 「生活方式」页打开「右键显示工作室」才在右键菜单里（用户 2026-11-11）
  api.addSettingsPage({ id: 'studio', title: '工作室', icon: 'desk', script: 'page.js' });
  api.handle('open', () => { open(); return true; });
  api.handle('state', () => view());
  api.handle('plan', opts => plan(opts || {}));
  api.handle('start', () => { start(); return view(); });
  api.handle('stop', () => { if (abort) abort.abort(); if (R && ['planning', 'running', 'reporting', 'waiting'].includes(R.phase)) { R.phase = 'stopped'; failDoing('stopped'); log('你让大家停下'); saveRun(); } push(); return view(); });
  api.handle('answer', a => answer(a || {}));
  // 你在公屏上说话：发给调度者（写了 @名字 就是让调度者转给那个人），调度者下次看公屏时处理
  api.handle('say', ({ text } = {}) => {
    text = String(text || '').trim();
    if (!text) return view();
    if (!R || R.collab !== 'swarm' || !['review', 'running', 'waiting', 'reporting'].includes(R.phase)) return { ok: false, text: '现在没有蜂群模式的工作在进行' };
    const to = mentions(text, true);
    post('user', to.length ? to : ['调度者'], text); saveRun(); return view();
  });
  // 团队方式：回答调度者的问题（可以留空）→ 写任务书；看完任务书提修改意见 → 重写
  api.handle('scope', ({ answers } = {}) => {
    if (!R || R.collab !== 'team' || R.phase !== 'scoping') return view();
    (R.questions || []).forEach((x, i) => { x.a = short(String((Array.isArray(answers) ? answers[i] : '') || '').trim(), 2000); });
    return teamStep(() => teamBrief());
  });
  api.handle('revise', ({ text } = {}) => {
    text = String(text || '').trim().slice(0, 4000);
    if (!R || R.collab !== 'team' || R.phase !== 'review' || !text) return view();
    return teamStep(() => teamBrief(text), true);
  });
  api.handle('restore', () => restore().catch(e => ({ ok: false, text: '没还原成：' + e.message })));
  api.handle('load', ({ id }) => { if (R && ['planning', 'running', 'reporting', 'waiting'].includes(R.phase)) return view(); try { R = JSON.parse(fs.readFileSync(path.join(api.dataDir, 'runs', String(id).replace(/\W/g, '') + '.json'), 'utf8')); } catch {} push(); return view(); });
  // 左边任务选单的「新任务」：把现在显示的这一轮收起来（它已经存着了，选单里还能点回来）
  api.handle('new', () => { if (R && !['planning', 'running', 'reporting', 'waiting'].includes(R.phase)) R = null; push(); return view(); });
  api.handle('pickFolder', () => api.pickFile({ title: '选项目文件夹', directory: true }));
  api.handle('setConfig', patch => {
    patch = patch || {};
    // 调度者和团队分工改的是现在选中的那个项目的；第一次改时先把全局那份抄过来。还没有项目时改全局的（新项目从它开始）
    const ap = activeProject();
    if (ap && busyRun(ap.id) && (patch.dispatcher || patch.team)) return { ok: false, text: LOCKED };
    if (patch.dispatcher) {
      const cur = dispCfg(ap);
      // 换了调度者：模型和努力度清空（各家的名字不通用）
      if (patch.dispatcher.harness && patch.dispatcher.harness !== cur.harness && !('model' in patch.dispatcher)) patch.dispatcher = { ...patch.dispatcher, model: '', effort: '' };
      if (ap) ap.dispatcher = { ...cur, ...patch.dispatcher }; else cfg.dispatcher = { ...cur, ...patch.dispatcher };
    }
    if (patch.team && ap && !ap.team) ap.team = JSON.parse(JSON.stringify(cfg.team));
    const tm = ap ? ap.team : cfg.team;
    if (patch.team) for (const [id, v] of Object.entries(patch.team)) {
      if (Remote.isRemote(id)) { const o = { ...(tm[id] || {}) }; if ('role' in v) o.role = String(v.role || '').slice(0, 40); if ('off' in v) o.off = !!v.off; tm[id] = { role: o.role || '', off: !!o.off }; continue; }   // 联机成员只有这两样能设（当不了指挥者，也不会顶掉现在的指挥者）
      if (v.lead) for (const k of Object.keys(tm)) if (k !== id) tm[k] = { ...tm[k], lead: false };   // 指挥者只有一个
      tm[id] = { ...(tm[id] || {}), ...v };
    }
    if ('serve' in patch) { cfg.serve = !!patch.serve; remote.tellOpen(); }
    if (patch.currency && fx.CURRENCIES.includes(patch.currency)) cfg.currency = patch.currency;
    if ('persona' in patch) cfg.persona = !!patch.persona;
    if ('swarm' in patch && !('mode' in patch)) patch.mode = patch.swarm ? 'swarm' : (cfg.mode === 'swarm' ? 'queue' : cfg.mode);   // 旧写法
    if ('mode' in patch && MODES.includes(patch.mode)) { cfg.mode = patch.mode; cfg.swarm = cfg.mode === 'swarm'; }
    if ('branches' in patch) cfg.branches = !!patch.branches;
    if ('parallel' in patch) cfg.parallel = Math.max(1, Math.min(6, Math.round(+patch.parallel) || 3));
    if (patch.overrides) for (const [id, v] of Object.entries(patch.overrides)) cfg.overrides[id] = { ...(cfg.overrides[id] || {}), ...v, args: { ...((cfg.overrides[id] || {}).args || {}), ...(v.args || {}) } }; if (patch.overrides) detCache = null;
    if ('active' in patch) cfg.active = patch.active;
    save(); push(); return view();
  });
  api.handle('saveProject', p => {
    p = p || {};
    const item = { id: p.id || 'p' + now().toString(36), name: String(p.name || '').trim() || '新项目', type: p.type === 'github' ? 'github' : 'local', path: String(p.path || '').trim(), repo: String(p.repo || '').trim().replace(/^https:\/\/github\.com\//, '').replace(/\.git$/, ''), permission: PERM[p.permission] ? p.permission : 'edit', cloud: !!p.cloud,
      budget: { amount: Math.max(0, +(p.budget || {}).amount || 0), currency: fx.CURRENCIES.includes((p.budget || {}).currency) ? p.budget.currency : cfg.currency, period: PERIOD[(p.budget || {}).period] ? p.budget.period : 'month', notify: Array.isArray((p.budget || {}).notify) ? p.budget.notify.filter(k => NOTIFY[k]) : ['pet', 'system'] } };
    if (item.budget.amount && !item.budget.notify.length) return { ok: false, text: '设了预警额度的话，至少选一种提醒方式' };
    if (item.type === 'github' && !/^[\w.-]+\/[\w.-]+$/.test(item.repo)) return { ok: false, text: 'GitHub 仓库写成 用户名/仓库名' };
    { const bad = badPath(item.path); if (bad) return { ok: false, text: bad }; }
    // 改已有的项目：团队分工、调度者留着，标签的位置也不变
    const at = cfg.projects.findIndex(x => x.id === item.id);
    // 还在干活的项目：名字和额度预警可以改，文件夹、仓库、权限这些决定「在哪干、能做到哪一步」的不行
    const was = cfg.projects[at] || {}, same = { type: was.type === 'github' ? 'github' : 'local', path: String(was.path || '').trim(), repo: String(was.repo || ''), permission: PERM[was.permission] ? was.permission : 'edit', cloud: !!was.cloud };
    if (at >= 0 && busyRun(item.id) && Object.keys(same).some(k => same[k] !== item[k])) return { ok: false, text: LOCKED.replace('再改', '再改文件夹和权限') };
    if (at >= 0) { for (const k of ['team', 'dispatcher']) if (cfg.projects[at][k]) item[k] = cfg.projects[at][k]; cfg.projects[at] = item; } else cfg.projects.push(item);
    cfg.active = item.id; save(); push(); return view();
  });
  api.handle('removeProject', ({ id }) => {
    // 正在干活的项目不让删（跑到一半项目没了，后面的任务找不到文件夹和团队）
    if (R && R.projectId === id && ['planning', 'running', 'reporting', 'waiting'].includes(R.phase)) return { ok: false, text: '这个项目还在干活，先点「停下」再删' };
    cfg.projects = cfg.projects.filter(x => x.id !== id); if (cfg.active === id) cfg.active = (cfg.projects[0] || {}).id || null;
    save(); push(); return view();
  });
  api.handle('openReport', () => { if (!R || !R.report) return false; const f = path.join(api.dataDir, 'runs', R.id + '-report.md'); fs.writeFileSync(f, R.report); api.openPath(f); return true; });
  api.on('ready', () => fx.refresh().then(push));
};
module.exports.firstJson = firstJson;   // 给测试用

module.exports.DEFAULTS = DEFAULTS;   // 给测试用（scripts/test-decided-defaults.js）
