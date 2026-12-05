// 工作室的「团队」方式：先问清楚 → 任务书给用户确认 → 分里程碑做 → 每个里程碑有人把关（没过返工）→ 最后逐条核对验收标准。
// 真的工作室插件 + 假的 harness（scripts/fake-harness.js）+ 假的语言模型；不要 Electron。node scripts/test-studio-team.js
const fs = require('fs'), path = require('path'), os = require('os');
let failed = 0; const check = (name, ok, extra) => { console.log((ok ? '通过 ' : '失败 ') + name + (ok || extra === undefined ? '' : `：${JSON.stringify(extra)}`)); if (!ok) failed++; };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const until = async (fn, ms = 60000) => { const t = Date.now(); while (Date.now() - t < ms) { if (await fn()) return true; await sleep(40); } return false; };
const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-team-'));
const FAKE_H = path.join(__dirname, 'fake-harness.js');

// 一份工作室：小克只出文字，大肥鱼和早苗用假的 Claude Code，早苗是把关人
function studio(name, cfg = {}) {
  const dir = path.join(ROOT, name), dataDir = path.join(dir, 'ud', 'plugin-data', 'studio'), proj = path.join(dir, 'proj'), handlers = {};
  fs.mkdirSync(dataDir, { recursive: true }); fs.mkdirSync(proj, { recursive: true }); fs.writeFileSync(path.join(proj, 'README.md'), '# 测试项目\n');
  const args = m => `"${FAKE_H}" ${m} {prompt}`;
  fs.writeFileSync(path.join(dataDir, 'config.json'), JSON.stringify({ dispatcher: { harness: 'claude', model: '' }, overrides: { claude: { command: process.execPath, args: { plan: args('plan'), edit: args('edit'), auto: args('auto') } } },
    team: { main: { role: '产品经理', worker: 'text' }, p1: { role: '程序员', worker: 'claude' }, p2: { role: '测试', worker: 'claude', verifier: true } },
    projects: [{ id: 'px', name: 'p', type: 'local', path: proj, permission: 'auto' }], active: 'px', ...cfg }));
  const pets = [['main', '小克'], ['p1', '大肥鱼'], ['p2', '早苗']].map(([id, pname]) => ({ id, name: pname, isMain: id === 'main', alive: true, calls: [], avatar: () => '', say() {},
    models: { llm: async function (role, o) { pets.find(x => x.id === id).calls.push(o); return `${pname}写的发布说明`; } } }));
  const noop = () => {}, fx = { format: u => '$' + u, rates: () => ({ USD: 1 }), info: () => '', refresh: async () => {}, CURRENCIES: ['USD', 'CNY'] };
  const win = { isOpen: () => false, send: noop, bounds: () => null, focus: noop, close: noop };
  require('../plugins/studio/index.js')({ dataDir, fx, handle: (k, f) => { handlers[k] = f; }, on: noop, emit: noop, addMenuItem: noop, addSettingsPage: noop, openWindow: () => win, window: () => win,
    pets: { list: () => pets, get: id => pets.find(p => p.id === id) || null }, costOf: () => null, notify: noop, openPath: noop, pickFile: noop });
  const call = (k, a) => handlers[k](a), state = () => handlers.state();
  return { proj, pets, call, state, config: () => JSON.parse(fs.readFileSync(path.join(dataDir, 'config.json'), 'utf8')), waitPhase: (phases, ms) => until(() => { const r = state().run; return r && phases.includes(r.phase); }, ms) };
}

(async () => {
  // ---------- 工作方式的设置 ----------
  const S = studio('a');
  check('旧配置（没有 mode）：没开蜂群就是排队', S.state().cfg.mode === 'queue' && S.state().cfg.swarm === false);
  check('旧配置里开着蜂群的：工作方式是蜂群', studio('old', { swarm: true }).state().cfg.mode === 'swarm');
  S.call('setConfig', { swarm: true }); const m1 = S.state().cfg.mode; S.call('setConfig', { swarm: false }); const m2 = S.state().cfg.mode;
  check('旧写法（swarm 开关）还能用', m1 === 'swarm' && m2 === 'queue');
  S.call('setConfig', { mode: 'bogus' }); const m3 = S.state().cfg.mode;
  S.call('setConfig', { mode: 'team' });
  check('选「团队」：存下来了，蜂群开关跟着是关的；不认识的方式不收', m3 === 'queue' && S.config().mode === 'team' && S.config().swarm === false);

  // ---------- 先问清楚 → 任务书 ----------
  let r = await S.call('plan', { request: '做一个导出功能', projectId: 'px' });
  let R = S.state().run;
  check('调度者先问问题，还没有任务', r.ok && R.collab === 'team' && R.phase === 'scoping' && R.questions.length === 2 && R.questions[0].q === '导出要支持哪些格式？' && R.tasks.length === 0, R);
  check('没到问答这一步时，回答和改任务书都不起作用', (await S.call('revise', { text: '改一下' })).run.phase === 'scoping');
  await S.call('scope', { answers: ['CSV', ''] });
  R = S.state().run;
  check('答完写出任务书：目标里用上了回答，有验收标准和两个里程碑，等确认', R.phase === 'review' && /格式：CSV/.test(R.brief) && R.accept.length === 2 && R.milestones.length === 2 && R.milestones[0].id === 'm1' && R.milestones.every(m => m.status === 'todo') && R.questions[0].a === 'CSV' && R.questions[1].a === '', R);
  await S.call('revise', { text: '先不做导入' });
  R = S.state().run;
  check('提修改意见：调度者重写任务书，还是等确认', R.phase === 'review' && /已按意见修改：先不做导入/.test(R.brief) && R.milestones.length === 2);

  // ---------- 开工：里程碑、探路、把关、返工、验收 ----------
  S.call('start');
  check('这一轮做完了', await S.waitPhase(['done', 'error', 'stopped', 'waiting'], 120000) && S.state().run.phase === 'done', S.state().run.error || S.state().run.confirm);
  R = S.state().run;
  const T = id => R.tasks.find(t => t.id === id), seq = R.tasks.map(t => `${t.mile}:${t.kind === 'gate' ? '把关' : t.explore ? '探路' : '动手'}:${t.who}`);
  check('任务按里程碑排：m1 探路、动手、把关、返工、再把关，m2 动手、把关', seq.join(' ') === 'm1:探路:大肥鱼 m1:动手:大肥鱼 m1:把关:早苗 m1:动手:大肥鱼 m1:把关:早苗 m2:动手:小克 m2:把关:早苗', seq);
  check('探路任务是只读的（项目是全自动，它也只读）', /探路完成（只读）/.test(R.tasks[0].output), R.tasks[0].output);
  check('把关人是勾了「当把关人」的早苗，在自己的文件夹里看得到别人的改动', R.tasks[2].assignee === 'p2' && /没写版本号/.test(R.tasks[2].output) && !/看不到 m1\.txt/.test(R.tasks[2].output));
  check('第一次把关没过：调度者只针对问题安排返工，返工后再把关通过', R.milestones[0].gates.length === 2 && R.milestones[0].gates[0].pass === false && R.milestones[0].gates[0].issues[0].what === 'm1.txt 没写版本号' && R.milestones[0].gates[1].pass === true && R.milestones[0].status === 'passed' && /返工/.test(R.tasks[3].title));
  check('第二个里程碑：只出文字的成员写，她看得到任务书和前一个里程碑的结果', R.milestones[1].status === 'passed' && /小克写的发布说明/.test(T(R.tasks[5].id).output) && /任务书：/.test(S.pets[0].calls[0].messages[0].content) && /m1「写出 m1\.txt」：已通过把关/.test(S.pets[0].calls[0].messages[0].content));
  check('最后逐条核对验收标准，报告里有验收和里程碑两段', R.audit.length === 2 && R.audit.every(a => a.pass) && /总结（团队）/.test(R.report) && /## 验收\n- ✓ 有 m1\.txt 而且写了版本号/.test(R.report) && /## 里程碑\n- m1「写出 m1\.txt」：通过把关（第 2 次）/.test(R.report), R.report);
  check('改动合并进了项目文件夹', fs.existsSync(path.join(S.proj, 'm1.txt')) && /版本号 1\.0/.test(fs.readFileSync(path.join(S.proj, 'm1.txt'), 'utf8')));
  check('花费记在各个任务和这一轮上', R.cost.usd > 0 && R.tasks[2].usd > 0);

  // ---------- 没有要问的：直接出任务书；把关一直不过：停下来问你 ----------
  const B = studio('b', { mode: 'team', team: { main: { role: '产品经理', worker: 'text' }, p1: { role: '程序员', worker: 'claude' } } });
  await B.call('plan', { request: '不用问，直接做，但是一直不过', projectId: 'px' });
  check('调度者没有要问的：直接写任务书', B.state().run.phase === 'review' && !B.state().run.questions && B.state().run.milestones.length === 2);
  B.call('start');
  check('返工两次还是没过把关：停下来等你决定', await B.waitPhase(['done', 'error', 'stopped', 'waiting'], 120000) && B.state().run.phase === 'waiting' && B.state().run.confirm.type === 'gate' && /返工后还是没通过把关/.test(B.state().run.confirm.denials[0]) && B.state().run.confirm.denials.some(x => /没写版本号/.test(x)), B.state().run.error || B.state().run.confirm);
  R = B.state().run;
  check('没有人当把关人时由调度者自己把关；一共把关 3 次、返工 2 次', R.milestones[0].gates.length === 3 && R.milestones[0].status === 'failed' && R.tasks.filter(t => t.kind === 'gate').every(t => t.assignee === 'dispatcher') && R.tasks.filter(t => /返工/.test(t.title)).length === 2 && R.mi === 0);
  B.call('answer', { allow: true });
  check('你放行：接着做下一个里程碑，做完', await B.waitPhase(['done', 'error', 'stopped'], 120000) && B.state().run.phase === 'done', B.state().run.error);
  R = B.state().run;
  check('报告里如实写着：这个里程碑没过、是你放行的；验收里那一条是没做到', R.milestones[0].status === 'waived' && R.milestones[1].status === 'passed' && /m1「写出 m1\.txt」：把关没过，你放行了/.test(R.report) && R.audit[0].pass === false && /- ✗ 有 m1\.txt/.test(R.report), R.report);

  const C = studio('c', { mode: 'team', team: { main: { role: '产品经理', worker: 'text' }, p1: { role: '程序员', worker: 'claude' } } });
  await C.call('plan', { request: '不用问，直接做，但是一直不过', projectId: 'px' });
  C.call('start');
  await C.waitPhase(['waiting', 'error', 'done'], 120000);
  C.call('answer', { allow: false });
  check('你不放行：这一轮停下', C.state().run.phase === 'stopped' && C.state().run.milestones[0].status === 'failed');

  // ---------- 把关本身没做成（没给出结论）：再把关一次，还不成就问你，不让大家白返工 ----------
  const D = studio('d', { mode: 'team', team: { main: { role: '产品经理', worker: 'text' }, p1: { role: '程序员', worker: 'claude' } } });
  await D.call('plan', { request: '不用问，直接做，把关不说话', projectId: 'px' });
  D.call('start');
  check('把关人两次都没给出结论：停下来等你决定，写明是把关没做成', await D.waitPhase(['done', 'error', 'stopped', 'waiting'], 120000) && D.state().run.phase === 'waiting' && D.state().run.confirm.type === 'gate' && /把关没做成，没人检查过这一段/.test(D.state().run.confirm.denials[0]), D.state().run.error || D.state().run.confirm);
  R = D.state().run;
  check('没有安排返工（活儿本身没人说有问题），把关一共做了两次', R.tasks.filter(t => t.kind === 'gate').length === 2 && !R.tasks.some(t => /返工/.test(t.title)) && R.milestones[0].gates.length === 2 && R.milestones[0].gates.every(g => g.broken && !g.pass), R.tasks.map(t => t.title));
  D.call('stop');

  // ---------- 把关结论自相矛盾、把关的工具出错：都算把关没做成（再来一次，还不成问你），不算通过、也不让整轮报错 ----------
  for (const [name, word, re] of [['e', '把关自相矛盾', /自相矛盾/], ['f', '把关出错', /把关没做成/]]) {
    const E = studio(name, { mode: 'team', team: { main: { role: '产品经理', worker: 'text' }, p1: { role: '程序员', worker: 'claude' } } });
    await E.call('plan', { request: `不用问，直接做，${word}`, projectId: 'px' });
    E.call('start');
    check(`${word}：停下来等你决定，写明没人检查过这一段`, await E.waitPhase(['done', 'error', 'stopped', 'waiting'], 120000) && E.state().run.phase === 'waiting' && E.state().run.confirm.type === 'gate' && /把关没做成，没人检查过这一段/.test(E.state().run.confirm.denials[0]) && re.test(E.state().run.confirm.denials.join('\n')), E.state().run.error || E.state().run.confirm);
    R = E.state().run;
    check(`${word}：把关做了两次，没有白返工，里程碑没算通过`, R.tasks.filter(t => t.kind === 'gate').length === 2 && !R.tasks.some(t => /返工/.test(t.title)) && R.milestones[0].gates.every(g => g.broken && !g.pass) && R.milestones[0].status === 'failed', R.tasks.map(t => `${t.id}:${t.status}`));
    E.call('stop');
  }

  // ---------- 调度者写得不像样：空的任务不要；任务编号和把关任务撞了也分得清；验收只认真正的「通过」 ----------
  const G = studio('g', { mode: 'team', team: { main: { role: '产品经理', worker: 'text' }, p1: { role: '程序员', worker: 'claude' } } });
  await G.call('plan', { request: '不用问，直接做，撞号，验收写字符串', projectId: 'px' });
  G.call('start');
  check('空的任务不要、编号撞了照样做完', await G.waitPhase(['done', 'error', 'stopped', 'waiting'], 120000) && G.state().run.phase === 'done', G.state().run.error || G.state().run.confirm);
  R = G.state().run;
  check('调度者写的 [null, {}, 任务]：只留像样的那一个', R.tasks.filter(t => t.mile === 'm1' && t.kind === 'task' && !/返工/.test(t.title)).length === 1 && R.tasks.every(t => t.title && t.title !== '未命名任务'), R.tasks.map(t => t.title));
  check('把关任务的编号不和别的任务重', new Set(R.tasks.map(t => t.id)).size === R.tasks.length && R.tasks.some(t => t.id === 'g1-1' && t.kind === 'task') && R.tasks.filter(t => t.kind === 'gate' && t.mile === 'm1').every(t => t.id !== 'g1-1'), R.tasks.map(t => t.id));
  check('验收：写成字符串 "false" 的不算通过，漏掉的那条写明没核对', R.audit.length === 1 && R.audit[0].pass === false && /- ✗ 有 m1\.txt/.test(R.report) && /只核对了 1 条，剩下 1 条没核对/.test(R.report), R.report);

  // ---------- 探路任务一直只读：它想做的事被拦下时不问你（问了你一同意它就拿着全自动重跑了） ----------
  const X = studio('x', { mode: 'team', team: { main: { role: '产品经理', worker: 'text' }, p1: { role: '程序员', worker: 'claude' } }, projects: [{ id: 'px', name: 'p', type: 'local', path: path.join(ROOT, 'x', 'proj'), permission: 'edit' }] });
  await X.call('plan', { request: '不用问，直接做，探路要权限', projectId: 'px' });
  X.call('start');
  check('探路任务想改文件被拦下：不停下来问，这一轮照样做完', await X.waitPhase(['done', 'error', 'stopped', 'waiting'], 120000) && X.state().run.phase === 'done', X.state().run.error || X.state().run.confirm);
  R = X.state().run;
  check('探路任务的产出里写明哪些操作没做，全程只读', /探路完成（只读）/.test(R.tasks[0].output) && /探路任务只读，这些操作没做：Write/.test(R.tasks[0].output) && R.tasks[0].status === 'done', R.tasks[0]);

  // ---------- 排队方式不受影响 ----------
  const Q = studio('q');
  await Q.call('plan', { request: '做个小东西', projectId: 'px' });
  check('排队方式照旧：直接拆任务，没有问答和任务书', Q.state().run.collab === 'sequential' && Q.state().run.phase === 'review' && Q.state().run.tasks.length === 2 && !Q.state().run.brief);
  Q.call('stop');

  fs.rmSync(ROOT, { recursive: true, force: true });
  console.log(failed ? `\n${failed} 项失败` : '\n全部通过');
  process.exit(failed ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
