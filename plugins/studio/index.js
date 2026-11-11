// 工作室插件：选一个 harness 当调度者，把需求拆成任务、分给各个角色，大家在项目里协同干活。设计见 DECISIONS #68-70。
// 我们只做"调用的集合"：记忆和工具都用各家 harness 自己的（CLAUDE.md、AGENTS.md…），工作室里默认不带她的人设和记忆。
const fs = require('fs');
const path = require('path');
const H = require('./harness');
const { run: exec } = require('../../src/core/proc');

const DEFAULTS = {
  dispatcher: { harness: 'claude', model: '', effort: '' },
  team: {},                 // 桌宠 id → { role: '程序员', worker: 'text' | 'claude' | 'codex' | 'agy' | 'dsh', model: '' }
  currency: 'CNY', persona: false,
  overrides: {},            // harness id → { command, model, args: { plan, edit, auto, cloud } }
  projects: [],             // { id, name, type: 'local' | 'github', path, repo, permission: 'plan' | 'edit' | 'auto', cloud, budget }
                            // budget: { amount, currency, period: 'month' | 'total', notify: ['pet', 'system', 'pause'] }，amount 为 0 表示不预警
  active: null,
};
const NOTIFY = { pet: '她在桌面上说一声', system: '系统通知', pause: '暂停工作，等你点继续' };
const PERIOD = { month: '每个月', total: '累计' };
const month = (t = Date.now()) => new Date(t).toISOString().slice(0, 7);
const PERM = { plan: '只出方案（只读）', edit: '可以改文件（运行命令要先问你）', auto: '全自动（什么都不问）' };
const SECRET_FILE = /(^|\/)(\.env(\..*)?|.*\.pem|.*\.key|.*\.p12|.*\.pfx|id_(rsa|dsa|ecdsa|ed25519)|credentials(\.json)?|secrets?\.(json|ya?ml|toml))$/i;
const now = () => Date.now();
const firstJson = s => { const a = s.indexOf('{'), b = s.lastIndexOf('}'); if (a < 0 || b <= a) return null; try { return JSON.parse(s.slice(a, b + 1)); } catch { return null; } };
const short = (s, n) => { s = String(s || ''); return s.length > n ? s.slice(0, n) + '…' : s; };

module.exports = function activate(api) {
  fs.mkdirSync(path.join(api.dataDir, 'runs'), { recursive: true });
  const file = path.join(api.dataDir, 'config.json');
  let cfg = JSON.parse(JSON.stringify(DEFAULTS));
  try { cfg = { ...cfg, ...JSON.parse(fs.readFileSync(file, 'utf8')) }; } catch {}
  const save = () => fs.writeFileSync(file, JSON.stringify(cfg, null, 2));
  const fx = api.fx;
  // 每个项目花了多少（美元）：{ 项目 id: { total, months: { '2026-11': x }, alerted: { 'month:2026-11': true } } }
  const spendFile = path.join(api.dataDir, 'spend.json');
  let spend = {}; try { spend = JSON.parse(fs.readFileSync(spendFile, 'utf8')); } catch {}
  const saveSpend = () => fs.writeFileSync(spendFile, JSON.stringify(spend, null, 1));

  let R = null, abort = null, calling = null;   // 当前这一轮工作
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
  const history = () => histCache || (histCache = fs.readdirSync(path.join(api.dataDir, 'runs')).filter(f => /^\w+\.json$/.test(f)).sort().reverse().slice(0, 30).map(f => { try { const r = JSON.parse(fs.readFileSync(path.join(api.dataDir, 'runs', f), 'utf8')); return { id: r.id, request: short(r.request, 40), phase: r.phase, started: r.started, projectId: r.projectId }; } catch { return null; } }).filter(Boolean));
  const log = text => { if (!R) return; R.log.push({ t: now(), text }); if (R.log.length > 400) R.log.shift(); push(); };
  const member = id => { const p = pets().find(x => x.id === id); const t = cfg.team[id] || {}; return p && { pet: p, role: t.role || (p.isMain ? '产品经理' : '程序员'), worker: t.worker || 'text', model: t.model || '' }; };

  // 没填模型就按这个 harness 的默认模型算价
  const priceModel = (id, model) => model || (cfg.overrides[id] || {}).model || (H.HARNESSES[id] || {}).priceModel || id;
  // 花费：harness 自己报的（Claude Code 有 total_cost_usd），或者按 token 和单价算，没有单价的只记 token
  const addCost = (task, usage, costUsd, model) => {
    const c = costUsd != null ? costUsd : api.costOf(model, usage.input || 0, usage.output || 0);
    for (const o of [R.cost, task].filter(Boolean)) {
      o.input = (o.input || 0) + (usage.input || 0); o.output = (o.output || 0) + (usage.output || 0);
      if (c == null) o.partial = true; else o.usd = (o.usd || 0) + c;
      if (usage.estimated) o.estimated = true;
    }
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
    if (!R || !calling || u.pet !== calling.pet || calling.run !== R) return;
    addCost(calling.task, { input: u.input, output: u.output }, null, u.model);
  });

  function view() {
    return {
      cfg, perms: PERM, notifyKinds: NOTIFY, periods: PERIOD, budget: project() ? budgetInfo(project()) : null, harnesses: detect(), currencies: fx.CURRENCIES, fxInfo: fx.info(),
      pets: pets().map(p => ({ id: p.id, name: p.name, avatar: p.avatar(), isMain: p.isMain })),
      run: R && { ...R, costText: R.cost.usd != null ? `≈ ${fx.format(R.cost.usd, cfg.currency)}${R.cost.partial ? '+' : ''}` : '', tasks: R.tasks.map(t => ({ ...t, costText: t.usd != null ? fx.format(t.usd, cfg.currency) : '' })) },
      history: history().map(h => ({ ...h, project: (project(h.projectId) || {}).name })),
    };
  }
  // 合并短时间里的多次刷新，一次只发一份
  let pushT = null;
  const push = () => { if (pushT) return; pushT = setTimeout(() => { pushT = null; win().send('studio', view()); }, 50); };

  // ---------- 调度者 ----------
  const teamText = () => pets().map(p => { const m = member(p.id); return `- ${p.name}：工作角色「${m.role}」，${m.worker === 'text' ? '只能输出文字（方案、文案、评审意见），不能改文件' : `可以在项目里改文件、写代码（用 ${H.HARNESSES[m.worker].name}）`}`; }).join('\n');
  // 有的 harness（DeepSeek Harness）没法从这里限制权限：用到只读或要确认的档位时明说，别让人以为它一定不会改文件
  const warned = new Set();
  function warnPerm(id, perm) {
    const h = H.HARNESSES[id]; if (!h || !h.noReadOnly || perm === 'auto' || ((cfg.overrides[id] || {}).args || {})[perm]) return;
    const key = `${R && R.id}:${id}`; if (warned.has(key)) return; warned.add(key);
    log(`注意：${h.name} 没有命令行开关能限制权限，「${PERM[perm] || perm}」对它不保证生效，实际能做什么按它自己的设置（默认可以改文件）`);
  }
  async function dispatcher(prompt, permission = 'plan', allow) {
    const p = project(), d = cfg.dispatcher;
    const perm = p.cloud && (cfg.overrides[d.harness] || {}).args && cfg.overrides[d.harness].args.cloud ? 'cloud' : permission;
    const me = R;
    warnPerm(d.harness, perm);
    const r = await H.run(d.harness, { prompt, model: d.model, effort: d.effort, permission: perm, cwd: p.path, overrides: cfg.overrides, signal: abort.signal, allow });
    live(me);
    addCost(null, r.usage, r.costUsd, priceModel(d.harness, d.model));
    if (r.error) throw new Error(r.error);
    return r;
  }
  const PLAN_FORMAT = '最后只输出一个 JSON，不要别的文字：{"tasks":[{"id":"t1","assignee":"名字","title":"十几个字的标题","detail":"具体要做什么、做完的标准","deps":[]}],"notes":"给用户的一句话说明"}';
  function toTasks(list, offset = 0) {
    const byName = new Map(pets().map(p => [p.name, p.id]));
    return (list || []).slice(0, 30).map((t, i) => ({
      id: String(t.id || `t${offset + i + 1}`), assignee: byName.get(String(t.assignee || '').trim()) || 'dispatcher',
      title: short(t.title || '未命名任务', 40), detail: String(t.detail || ''), deps: Array.isArray(t.deps) ? t.deps.map(String) : [],
      status: 'todo', output: '', input: 0, output_tokens: 0,
    }));
  }

  async function plan({ request, projectId }) {
    if (R && ['planning', 'running', 'reporting', 'waiting'].includes(R.phase)) return { ok: false, text: '还有一轮工作在进行，先停下来' };
    const p = project(projectId); if (!p) return { ok: false, text: '先选一个项目' };
    if (!p.path || !fs.existsSync(p.path)) { if (p.type !== 'github') return { ok: false, text: '项目文件夹不存在' }; }
    detCache = null;   // 真要开工时重新找一遍，刚装好的也能认出来
    if (!detect()[cfg.dispatcher.harness].found) return { ok: false, text: `没找到调度者 ${H.HARNESSES[cfg.dispatcher.harness].name}，先装好再来` };
    const me = R = { id: new Date().toISOString().replace(/[-:T.]/g, '').slice(0, 17) + Math.random().toString(36).slice(2, 4), projectId: p.id, request: String(request || '').trim(), started: now(), phase: 'planning', tasks: [], log: [], cost: { input: 0, output: 0 }, report: '', notes: '', round: 1 };
    abort = new AbortController();
    api.emit('studio-work', { state: 'start', pets: pets().map(x => x.id) });
    push();
    try {
      if (p.type === 'github') { await ensureClone(p); live(me); }
      log(`${H.HARNESSES[cfg.dispatcher.harness].name} 在看项目、拆任务…`);
      const r = await dispatcher(`你是一个小团队的调度者，现在在项目文件夹里（这一步只读文件了解项目，不要改任何东西）。\n\n用户的需求：\n${R.request}\n\n团队成员（任务只能分给这些人；你自己也可以接，名字写「调度者」）：\n${teamText()}\n\n把需求拆成几个任务，按执行顺序列出，每个任务交给最合适的人。${PLAN_FORMAT}`);
      const j = firstJson(r.text);
      if (!j || !Array.isArray(j.tasks) || !j.tasks.length) throw new Error('调度者没给出任务表：' + short(r.text, 300));
      R.tasks = toTasks(j.tasks); R.notes = String(j.notes || ''); R.phase = 'review';
      log(`拆好了 ${R.tasks.length} 个任务，等你点「开始」`);
    } catch (e) { if (e.stale || R !== me) return { ok: false }; R.phase = e.message === '已停止' ? 'stopped' : 'error'; R.error = e.message; failDoing(R.phase); log('出错：' + e.message); }
    if (R !== me) return { ok: false };
    api.emit('studio-work', { state: 'stop', pets: pets().map(x => x.id) });
    saveRun(); push(); return { ok: R.phase === 'review' };
  }

  // ---------- 开工前：分支 / 快照 ----------
  // git 命令也跟着「停止」一起停（克隆、推送可能要很久）
  const git = (args, cwd, env) => exec('git', args, { cwd, timeout: 600000, env, signal: abort ? abort.signal : undefined });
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
      const ident = { GIT_AUTHOR_NAME: 'studio', GIT_AUTHOR_EMAIL: 'studio@localhost', GIT_COMMITTER_NAME: 'studio', GIT_COMMITTER_EMAIL: 'studio@localhost' };
      const sha = (await git(['commit-tree', tree, ...(head ? ['-p', head] : []), '-m', '工作室开工前的快照'], p.path, ident)).out.trim();
      await git(['update-ref', `refs/studio/${id}`, sha], p.path);
      return { type: 'git', sha, head, keep: true };
    } finally { fs.rmSync(idx, { force: true }); }
  }
  async function prepare(p) {
    if (p.permission === 'plan') return;
    const me = R;
    const isGit = fs.existsSync(path.join(p.path, '.git'));
    if (p.type === 'github') {
      await checkOrigin(p); live(me);
      // 干完会把这个文件夹里的改动提交、推送出去：开工前必须是干净的，不然你自己没提交的东西会被一起带上
      const st = (await git(['status', '--porcelain'], p.path)).out.trim(); live(me);
      if (st) throw new Error(`项目文件夹里有 ${st.split('\n').length} 处还没提交的改动。工作室不会替你提交它们：先自己提交或收起来（git stash），再开工`);
      const branch = `studio/${me.id}`;
      await git(['checkout', '-b', branch], p.path); live(me);
      me.branch = branch;
      log(`在新分支 ${branch} 上干活，不动主分支`);
      return;
    }
    if (isGit) {
      const snap = await gitSnapshot(p, me.id); live(me);
      me.snapshot = snap;
      log(`开工前存了快照（${snap.sha.slice(0, 7)}，没动你的分支和没提交的改动），做坏了可以还原`);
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

  // ---------- 干活 ----------
  // allow：用户刚同意放行的那几个操作（只对 Claude Code 有效，见 harness.js）
  async function doTask(t, permOverride, allow) {
    const me = R;
    const p = project(), done = R.tasks.filter(x => x.status === 'done');
    const ctx = done.length ? `\n\n前面已经完成的任务：\n${done.map(x => `- ${x.id}（${x.who}）${x.title}：${short(x.output, 1200)}`).join('\n')}` : '';
    t.status = 'doing'; t.started = now(); push();
    if (t.assignee === 'dispatcher') {
      t.who = '调度者'; log(`调度者在做：${t.title}`);
      const r = await dispatcher(`你是这个团队的调度者，现在亲自做一个任务。\n\n用户的需求：${R.request}\n\n你的任务：${t.title}\n${t.detail}${ctx}\n\n做完后用几句话说明做了什么、改了哪些文件。`, permOverride || p.permission, allow);
      return finishTask(t, r);
    }
    const m = member(t.assignee); if (!m) throw new Error('这个角色不在桌面上了');
    t.who = m.pet.name;
    const persona = cfg.persona ? `（你是${m.pet.name}，说话可以带一点自己的性格，但活要干好。）` : '';
    const prompt = `你是团队里的「${m.role}」${persona}。\n\n用户的需求：${R.request}\n\n你的任务：${t.title}\n${t.detail}${ctx}\n\n做完后用几句话说明你做了什么${m.worker === 'text' ? '，然后给出完整的产出' : '、改了哪些文件'}。`;
    api.emit('studio-work', { state: 'start', pets: [m.pet.id], title: t.title });
    m.pet.say(`在做：${short(t.title, 14)}`, undefined, 4000);
    log(`${m.pet.name}（${m.role}）在做：${t.title}`);
    try {
      if (m.worker === 'text') {
        calling = { pet: m.pet.id, task: t, run: R };
        const text = await m.pet.models.llm('chat', { system: `你是一个小团队里的「${m.role}」，认真完成分给你的任务。${persona}`, messages: [{ role: 'user', content: prompt }] });
        calling = null; live(me);
        return finishTask(t, { text: String(text), usage: { input: 0, output: 0 }, costUsd: 0, denials: [], skipCost: true });
      }
      warnPerm(m.worker, permOverride || p.permission);
      const r = await H.run(m.worker, { prompt, model: m.model, permission: permOverride || p.permission, cwd: p.path, overrides: cfg.overrides, signal: abort.signal, allow });
      live(me);
      addCost(t, r.usage, r.costUsd, priceModel(m.worker, m.model));
      if (r.error) { t.output = [r.text, r.stderr].filter(Boolean).join('\n\n'); throw new Error(r.error); }
      return finishTask(t, r);
    } finally { calling = null; api.emit('studio-work', { state: 'stop', pets: [m.pet.id] }); }
  }
  function finishTask(t, r) {
    t.output = r.text; t.ms = now() - t.started;
    if (r.denials && r.denials.length && project().permission !== 'auto') {
      // 能只放行这几项就只放行这几项；写不成规则的（命令里有括号等）只能整个任务改用全自动重做，界面上要说清楚
      const raw = (r.denialsRaw || []).slice(0, 8), fine = raw.length === r.denials.slice(0, 8).length && H.allowedTools(raw).length === raw.length;
      t.status = 'waiting'; R.phase = 'waiting'; R.confirm = { task: t.id, denials: r.denials.slice(0, 8), raw, whole: !fine };
      log(`${t.who} 想做的事需要你同意：${r.denials.slice(0, 3).join('；')}`);
      return false;
    }
    t.status = 'done'; log(`${t.who} 做完了：${t.title}`); return true;
  }

  // 出错或停下时，正在做的任务不能还显示「在做」
  const failDoing = phase => { if (R) for (const t of R.tasks) if (t.status === 'doing') t.status = phase === 'stopped' ? 'todo' : 'failed'; };
  function budgetStop() {
    if (!R.budgetPause) return false;
    R.budgetPause = false; R.phase = 'waiting'; R.confirm = { type: 'budget', denials: [R.budgetAlert.text, '要继续做的话点「继续」，这一轮不会再因为额度停下'] };
    log('超过预警额度，先停下等你决定'); saveRun(); push(); return true;
  }
  async function runAll() {
    const p = project(), me = R;
    while (true) {
      for (const t of R.tasks) {
        if (t.status === 'done' || t.status === 'skipped') continue;
        if (abort.signal.aborted) throw new Error('已停止');
        if (budgetStop()) return;
        const ok = await doTask(t, t.allowOnce ? 'auto' : null, t.allow || null); live(me);
        t.allowOnce = false; t.allow = null; saveRun(); push();
        if (!ok) return;   // 等用户确认
      }
      // 都做完了：调度者检查，决定再加任务还是收尾
      if (budgetStop()) return;
      R.phase = 'reporting'; push(); log('调度者在检查结果…');
      const results = R.tasks.map(x => `- ${x.id}（${x.who}）${x.title}：${short(x.output, 1500)}`).join('\n');
      const r = await dispatcher(`你是这个团队的调度者。用户的需求：\n${R.request}\n\n这一轮任务都做完了，结果如下：\n${results}\n\n请检查项目文件夹里的实际改动，判断需求是否完成。\n- 还需要继续做：只输出 JSON {"done":false,"tasks":[...同之前的格式...]}\n- 已经完成，或者需要用户来决定才能继续：只输出 JSON {"done":true,"report":"给用户的总结报告，Markdown 格式：做了什么、改了哪些文件、每个人做了什么、还剩什么问题或需要用户决定的事"}`);
      const j = firstJson(r.text);
      if (j && j.done === false && Array.isArray(j.tasks) && j.tasks.length) {
        R.round++; const more = toTasks(j.tasks, R.tasks.length); R.tasks.push(...more);
        R.phase = 'running'; log(`调度者觉得还没做完，又加了 ${more.length} 个任务（第 ${R.round} 轮）`); continue;
      }
      R.report = (j && j.report) || r.text;
      break;
    }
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
    const files = (await git(['diff', '--cached', '--name-only'], p.path)).out.split('\n').map(x => x.trim()).filter(Boolean); live(me);
    const held = files.filter(f => SECRET_FILE.test(f));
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
    if (!R || R.phase !== 'waiting' || !R.confirm) return view();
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
    if (R.confirm.type === 'deliver') {
      R.confirm = null;
      if (!allow) { log(`你没同意推送。改动留在本地分支 ${R.branch} 上，没有提交也没有推送`); wrapUp(); return view(); }
      R.phase = 'reporting'; abort = new AbortController(); push();
      deliver(project()).then(() => { if (R === me) wrapUp(); }).catch(fail);
      return view();
    }
    const c = R.confirm, t = R.tasks.find(x => x.id === c.task); R.confirm = null;
    if (allow && !c.whole && c.raw && c.raw.length) { t.status = 'todo'; t.allow = c.raw; log(`你同意了这 ${c.raw.length} 项，${t.who} 重新做这个任务（只放行这几项，别的照样要问）`); }
    else if (allow) { t.status = 'todo'; t.allowOnce = true; log(`你同意了，${t.who} 用「全自动」重新做这个任务（这个任务里它做什么都不再问）`); }
    else { t.status = 'done'; t.output += '\n（用户没同意运行需要确认的操作，这部分没做）'; log('你没同意，跳过这一步'); }
    R.phase = 'running'; abort = new AbortController(); push();
    runAll().catch(e => { if (e.stale || R !== me) return; R.phase = e.message === '已停止' ? 'stopped' : 'error'; R.error = e.message; failDoing(R.phase); log('出错：' + e.message); saveRun(); push(); });
    return view();
  }
  async function restore() {
    if (!R || !R.snapshot) return { ok: false, text: '这一轮没有快照' };
    const p = project();
    if (['planning', 'running', 'reporting'].includes(R.phase)) return { ok: false, text: '还在干活，先停下来再还原' };
    const sn = R.snapshot;
    if (sn.type === 'git' && sn.keep) {
      // 新式快照：分支指回开工前的提交；只把和快照不一样的文件换回去（没变的文件一个字节都不碰，
      // 不然 Windows 上 git 默认会把换行改成 CRLF，等于改了你没提交的文件）；这一轮新建的文件删掉
      if (sn.head) await git(['reset', '-q', sn.head], p.path);
      const idx = path.join(api.dataDir, `restore-${Date.now().toString(36)}.index`), env = { GIT_INDEX_FILE: idx };
      const list = async args => (await git(args, p.path, env)).out.split('\0').filter(Boolean);
      try {
        await git(['read-tree', sn.sha], p.path, env);
        await git(['update-index', '-q', '--refresh'], p.path, env).catch(() => {});   // 有文件不一样时它会报非零，正常
        const changed = await list(['diff-files', '--name-only', '-z']);
        if (changed.length) await exec('git', ['checkout-index', '-f', '-q', '-z', '--stdin'], { cwd: p.path, env, input: changed.join('\0') + '\0', timeout: 600000 });
        for (const f of await list(['ls-files', '-o', '--exclude-standard', '-z'])) { const full = path.resolve(p.path, f); if (full.startsWith(path.resolve(p.path) + path.sep)) fs.rmSync(full, { force: true }); }
      } finally { fs.rmSync(idx, { force: true }); }
      if (!sn.head) await git(['rm', '-r', '-q', '--cached', '.'], p.path).catch(() => {});
    }
    else if (sn.type === 'git') await git(['reset', '--hard', sn.sha], p.path);   // 旧版存的快照（那时是提交在你的分支上）
    else await fs.promises.cp(sn.dir, p.path, { recursive: true, force: true });
    log('已经还原到开工前'); saveRun(); push(); return { ok: true };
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
  api.handle('restore', () => restore().catch(e => ({ ok: false, text: '没还原成：' + e.message })));
  api.handle('load', ({ id }) => { if (R && ['planning', 'running', 'reporting', 'waiting'].includes(R.phase)) return view(); try { R = JSON.parse(fs.readFileSync(path.join(api.dataDir, 'runs', String(id).replace(/\W/g, '') + '.json'), 'utf8')); } catch {} push(); return view(); });
  api.handle('pickFolder', () => api.pickFile({ title: '选项目文件夹', directory: true }));
  api.handle('setConfig', patch => {
    patch = patch || {};
    if (patch.dispatcher) {
      // 换了调度者：模型和努力度清空（各家的名字不通用）
      if (patch.dispatcher.harness && patch.dispatcher.harness !== cfg.dispatcher.harness && !('model' in patch.dispatcher)) patch.dispatcher = { ...patch.dispatcher, model: '', effort: '' };
      cfg.dispatcher = { ...cfg.dispatcher, ...patch.dispatcher };
    }
    if (patch.team) for (const [id, v] of Object.entries(patch.team)) cfg.team[id] = { ...(cfg.team[id] || {}), ...v };
    if (patch.currency && fx.CURRENCIES.includes(patch.currency)) cfg.currency = patch.currency;
    if ('persona' in patch) cfg.persona = !!patch.persona;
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
    cfg.projects = cfg.projects.filter(x => x.id !== item.id).concat(item); cfg.active = item.id; save(); push(); return view();
  });
  api.handle('removeProject', ({ id }) => { cfg.projects = cfg.projects.filter(x => x.id !== id); if (cfg.active === id) cfg.active = (cfg.projects[0] || {}).id || null; save(); push(); return view(); });
  api.handle('openReport', () => { if (!R || !R.report) return false; const f = path.join(api.dataDir, 'runs', R.id + '-report.md'); fs.writeFileSync(f, R.report); api.openPath(f); return true; });
  api.on('ready', () => fx.refresh().then(push));
};
