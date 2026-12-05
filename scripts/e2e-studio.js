// 端到端测试：工作室。假调度者（scripts/fake-harness.js，模仿 Claude Code 的输出）+ 假语言模型（scripts/fake-llm.js）。
// 检查：拆任务 → 开始 → 开工前快照 → 需要确认时停下 → 同意后继续 → 调度者写报告 → 花费显示。
// 界面（2026-12-04 改版）：项目标签、任务选单、看板（一个 AI 一列）、项目设置浮层里的团队分工、点 AI 看实时进度。
// npm i --no-save playwright-core && node scripts/e2e-studio.js [输出文件夹]
const { _electron: electron } = require('playwright-core');
const fs = require('fs'), path = require('path'), os = require('os');
const { execFileSync } = require('child_process');
const APP = path.join(__dirname, '..'), OUT = path.resolve(process.argv[2] || path.join(os.tmpdir(), 'xiaoke-studio')), DATA = path.join(OUT, 'data'), PROJ = path.join(OUT, 'proj');
const sleep = ms => new Promise(r => setTimeout(r, ms));
let failed = 0; const check = (name, ok) => { console.log((ok ? '通过 ' : '失败 ') + name); if (!ok) failed++; };
require('./out-dir').prepare(OUT); fs.mkdirSync(DATA, { recursive: true }); fs.mkdirSync(PROJ, { recursive: true });
fs.writeFileSync(path.join(PROJ, 'README.md'), '# 测试项目\n');
const g = a => execFileSync('git', a, { cwd: PROJ, stdio: 'ignore' });
g(['init', '-q']); g(['-c', 'user.email=t@t', '-c', 'user.name=t', 'add', '-A']); g(['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'init']);
execFileSync('git', ['config', 'user.email', 't@t'], { cwd: PROJ }); execFileSync('git', ['config', 'user.name', 't'], { cwd: PROJ });
fs.writeFileSync(path.join(PROJ, 'dirty.txt'), '没提交的改动\n');

const FAKE_LLM = path.join(__dirname, 'fake-llm.js'), FAKE_H = path.join(__dirname, 'fake-harness.js');
fs.writeFileSync(path.join(DATA, 'settings.json'), JSON.stringify({ providers: [{ id: 'fake', type: 'command', name: '假模型', options: { command: process.execPath, args: `"${FAKE_LLM}"`, promptVia: 'stdin' } }], models: { idle: { adapter: 'fake', model: '' }, chat: { adapter: 'fake', model: '' }, judge: { adapter: '', model: '' }, image: { adapter: '', model: '' } }, moderation: { politics: false, r18: false } }));
fs.writeFileSync(path.join(DATA, 'profiles.json'), JSON.stringify([{ id: 'p1', name: '大肥鱼', character: 'dafeiyu', models: {}, scale: null, x: null, y: null, created: Date.now() }, { id: 'p2', name: '早苗', character: 'dafeiyu', models: {}, scale: null, x: null, y: null, created: Date.now() }]));
const args = m => `"${FAKE_H}" ${m} {prompt}`;
fs.mkdirSync(path.join(DATA, 'plugin-data', 'studio'), { recursive: true });
fs.writeFileSync(path.join(DATA, 'plugin-data', 'studio', 'config.json'), JSON.stringify({
  dispatcher: { harness: 'claude', model: '' }, currency: 'CNY',
  team: { main: { role: '产品经理', worker: 'text' }, p1: { role: '程序员', worker: 'claude' }, p2: { role: '测试', worker: 'claude', verifier: true } },
  overrides: { claude: { command: process.execPath, args: { plan: args('plan'), edit: args('edit'), auto: args('auto') } } },
  projects: [{ id: 'px', name: '测试项目', type: 'local', path: PROJ, permission: 'edit' }], active: 'px',
}));
fs.mkdirSync(path.join(DATA, 'plugin-data', 'lifestyle'), { recursive: true });
fs.writeFileSync(path.join(DATA, 'plugin-data', 'lifestyle', 'config.json'), JSON.stringify({ mode: 'studio', nightQuiet: false, awaySeconds: 99999 }));   // 旧配置：工作室模式会换成「干活时走到工位旁」等开关（下面检查桌宠走到工位旁）

(async () => {
  const app = await electron.launch({ executablePath: require('electron'), args: [APP, ...(process.platform === 'linux' ? ['--no-sandbox'] : [])], env: { ...process.env, XIAOKE_PET_DATA: DATA }, cwd: APP });
  app.process().stderr.on('data', d => fs.appendFileSync(path.join(OUT, 'app.log'), d)); app.process().stdout.on('data', d => fs.appendFileSync(path.join(OUT, 'app.log'), d));
  const pet = await app.firstWindow(); await sleep(4000);
  await pet.evaluate(() => window.pet.plugin.call('studio', 'open')); await sleep(2500);
  const w = app.windows().find(x => x.url().includes('studio.html'));
  await w.setViewportSize({ width: 1100, height: 820 }).catch(() => {});
  const state = () => w.evaluate(() => window.pet.plugin.call('studio', 'state'));
  const waitPhase = async (ph, n = 40) => { for (let i = 0; i < n; i++) { const s = await state(); if (s.run && ph.includes(s.run.phase)) return s; await sleep(1000); } return state(); };
  // 插件窗口的权限（Astra 审查 #02）：只能调自己的插件，拿不到设置、聊天这些接口
  check('插件窗口拿不到设置、聊天接口', await w.evaluate(() => !window.pet.settings && !window.pet.chat && !window.pet.init));
  check('插件窗口不能调别的插件', await w.evaluate(() => window.pet.plugin.call('core-sync', 'state').then(() => false, e => /不能调用别的插件/.test(e.message))));
  // 项目设置是一张浮层：基本 / 团队分工 / 其他
  const openSet = async pg => { if (await w.isHidden('#sheet')) { await w.click('#openSettings'); await sleep(300); } await w.click(`#sheetNav [data-pg=${pg}]`); await sleep(200); };
  const closeSet = async () => { await w.keyboard.press('Escape'); await sleep(250); };
  // 写新需求：上一轮还显示着的话先点「新任务」
  const newTask = async text => { if (await w.isHidden('#composer')) { await w.click('#newTask'); await sleep(500); } await w.fill('#req', text); await w.click('#plan'); };
  check('顶上是项目标签，现在的项目选中着', await w.locator('#projTabs .ptab').count() === 1 && await w.getAttribute('#projTabs .ptab', 'aria-selected') === 'true' && /测试项目/.test(await w.textContent('#projTabs .ptab')));
  check('还没有任务：左边任务选单是空的，右边看板一个 AI 一列（调度者 + 三个角色），都在待命', /还没有任务/.test(await w.textContent('#runs')) && await w.locator('#tasks .col').count() === 4 && await w.locator('#tasks .col .tcard').count() === 0 && /Claude Code（CLI）/.test(await w.textContent('#tasks [data-col=p1] .sub')) && /只出文字/.test(await w.textContent('#tasks [data-col=main] .sub')));
  await w.screenshot({ path: path.join(OUT, 'studio-empty.png') });
  check('团队分工不在主页面上，在项目设置里', await w.isHidden('#team') && await w.isHidden('#sheet'));
  await openSet('team');
  check('项目设置 → 团队分工', await w.isVisible('#team') && await w.isVisible('#dPick') && /测试项目/.test(await w.textContent('#sheetTitle')));
  // 调度者的模型和努力度：下拉选
  await w.selectOption('#dPick .mp-model', 'claude-sonnet-5-5'); await sleep(300);
  await w.selectOption('#dPick .mp-effort', 'high'); await sleep(300);
  let st0 = await state();
  check('调度者可以选模型和努力度，存在这个项目里', st0.dispatcher.model === 'claude-sonnet-5-5' && st0.dispatcher.effort === 'high' && st0.cfg.projects[0].dispatcher.model === 'claude-sonnet-5-5');
  await w.selectOption('#dPick select.mp-model', { label: '自己填…' }); await w.fill('#dPick .mp-custom', 'claude-opus-4-8'); await w.locator('#dPick .mp-custom').blur(); await sleep(300);
  st0 = await state();
  check('也可以自己填模型名', st0.dispatcher.model === 'claude-opus-4-8' && await w.inputValue('#dPick select.mp-model') === 'claude-opus-4-8');
  // 团队成员用的是同一个控件：工具 + 模型 + 努力度
  const p1 = '#team .mp[data-pick="p1"]';
  check('团队成员和调度者是同一个选模型控件', await w.locator(`${p1} select`).count() === 3 && await w.inputValue(`${p1} .mp-conn`) === 'claude');
  await w.selectOption(`${p1} select.mp-model`, 'claude-haiku-5-5'); await sleep(300);
  await w.selectOption(`${p1} .mp-effort`, 'low'); await sleep(300);
  st0 = await state();
  check('团队成员可以单独选模型和努力度，团队分工跟着项目走', st0.team.p1.worker === 'claude' && st0.team.p1.model === 'claude-haiku-5-5' && st0.team.p1.effort === 'low' && st0.cfg.projects[0].team.p1.model === 'claude-haiku-5-5' && !st0.cfg.team.p1.model);
  check('看板上那一列跟着显示用的工具和模型', /Claude Code（CLI） · Haiku 5\.5/.test(await w.textContent('#tasks [data-col=p1] .sub')));
  check('只出文字的成员不选模型', await w.isHidden('#team .mp[data-pick="main"] select.mp-model'));
  await w.screenshot({ path: path.join(OUT, 'studio-dispatcher.png') });
  await w.selectOption(`${p1} select.mp-model`, ''); await sleep(200); await w.selectOption(`${p1} .mp-effort`, ''); await sleep(200);
  await w.selectOption('#dPick select.mp-model', ''); await sleep(200); await w.selectOption('#dPick .mp-effort', ''); await sleep(300);
  await w.click('#sheetNav [data-pg=more]'); await sleep(200);
  check('项目设置 → 其他：币种和人设', await w.isVisible('#currency') && await w.isHidden('#team'));
  await w.mouse.click(8, 400); await sleep(250);
  check('点浮层外面就关上', await w.isHidden('#sheet'));
  await newTask('加一个 hello.txt');
  let s = await waitPhase(['review', 'error']);
  check('调度者拆好了任务（2 个，分给两个人）', s.run.phase === 'review' && s.run.tasks.length === 2 && s.run.tasks[0].assignee === 'main' && s.run.tasks[1].assignee === 'p1');
  check('看板：任务出现在分到的那个 AI 的列里，左边任务选单多了这一轮', await w.locator('#tasks [data-col=main] .tcard').count() === 1 && await w.locator('#tasks [data-col=p1] .tcard').count() === 1 && await w.locator('#tasks [data-col=p2] .tcard').count() === 0 && await w.locator('#runs .run[aria-current=true]').count() === 1 && /加一个 hello\.txt/.test(await w.textContent('#runs .run')) && await w.isHidden('#composer') && /加一个 hello\.txt/.test(await w.textContent('#reqShow')));
  check('调度者拆任务的过程记进了实时进度', ((s.live || {}).dispatcher || []).some(l => l.kind === 'tool' && /读 README\.md/.test(l.text)));
  await w.screenshot({ path: path.join(OUT, 'studio-review.png') });
  await w.click('#start');
  s = await waitPhase(['waiting', 'error', 'done']);
  check('需要权限时停下来等确认', s.run.phase === 'waiting' && s.run.confirm && s.run.confirm.denials[0].includes('npm test'));
  const porcelain = () => execFileSync('git', ['status', '--porcelain'], { cwd: PROJ }).toString().trim().split('\n').sort().join(',');
  check('开工前存了 git 快照，没动分支和没提交的改动', s.run.snapshot && s.run.snapshot.type === 'git' && porcelain() === '?? dirty.txt' && execFileSync('git', ['log', '--oneline'], { cwd: PROJ }).toString().trim().split('\n').length === 1);
  // 每人一个分支（DECISIONS #102）：大肥鱼在 项目/大肥鱼 子文件夹（它的分支）里改，项目文件夹本身还没动；子文件夹不算项目的改动
  check('每人一个分支：大肥鱼在自己的子文件夹里干活', fs.existsSync(path.join(PROJ, '.studio', '大肥鱼', 'hello.txt')) && !fs.existsSync(path.join(PROJ, 'hello.txt')) && /studio\/.+\/p1/.test(execFileSync('git', ['branch', '--list', 'studio/*'], { cwd: PROJ }).toString()));
  check('确认框写明只放行这几项', (await w.textContent('#confirm')).includes('只放行'));
  { const st0 = await state(), p0 = st0.cfg.projects[0];
    const r1 = await w.evaluate(() => window.pet.plugin.call('studio', 'setConfig', { dispatcher: { harness: 'codex' } }));
    const r2 = await w.evaluate(p => window.pet.plugin.call('studio', 'saveProject', { ...p, path: p.path + '-other' }), p0);
    const r3 = await w.evaluate(p => window.pet.plugin.call('studio', 'saveProject', { ...p, name: p.name }), p0);
    const st1 = await state();
    check('正在干活的项目：调度者、团队分工、文件夹改不了，别的照常能存', r1 && r1.ok === false && r2 && r2.ok === false && r3 && !!r3.cfg && st0.locked === true && st1.cfg.projects[0].path === p0.path && JSON.stringify(st1.dispatcher) === JSON.stringify(st0.dispatcher), { r1: r1 && r1.text, r2: r2 && r2.text, locked: st0.locked }); }
  { const rm = await w.evaluate(() => window.pet.plugin.call('studio', 'removeProject', { id: 'px' })); check('正在干活的项目删不掉', rm && rm.ok === false && /先点「停下」/.test(rm.text) && (await state()).cfg.projects.length === 1); }
  await w.screenshot({ path: path.join(OUT, 'studio-confirm.png') });
  // 点一个 AI 看它的实时进度
  check('看板：等你确认的任务卡和那一列都标着状态', s.crew.find(m => m.id === 'p1').state === 'waiting' && await w.locator('#tasks [data-col=p1] .col-head .dot.wait').count() === 1 && /等你确认/.test(await w.textContent('#tasks [data-col=p1] .tcard')) && /做完了/.test(await w.textContent('#tasks [data-col=main] .tcard')));
  await w.click('#tasks [data-ai=p1]'); await sleep(400);
  check('点 AI 的名字，右边滑出它的实时进度：说的话、用的工具、分给它的任务', await w.isVisible('#drawer') && /大肥鱼/.test(await w.textContent('#dwName')) && await w.locator('#liveBox .ln.k-say').count() >= 1 && /读 README\.md/.test(await w.textContent('#liveBox .ln.k-tool')) && await w.locator('#dwTasks .tcard').count() === 1);
  await w.click('#dwTasks .tcard summary'); await sleep(200);
  check('点任务卡展开，看得到任务说明', await w.isVisible('#dwTasks .tcard .body') && /任务说明/.test(await w.textContent('#dwTasks .tcard .body')));
  await w.screenshot({ path: path.join(OUT, 'studio-drawer.png') });
  await w.keyboard.press('Escape'); await sleep(250);
  check('按 Esc 关上抽屉', await w.isHidden('#drawer'));
  await w.click('#allow');
  s = await waitPhase(['done', 'error']);
  check('同意后做完，调度者写了报告', s.run.phase === 'done' && s.run.report.includes('总结'));
  check('文件真的改了（指挥者合并了大肥鱼的分支）', fs.existsSync(path.join(PROJ, 'hello.txt')) && s.run.report.includes('各人的分支') && (s.run.merges || []).some(m => m.name === '大肥鱼' && m.merged));
  check('只出文字的小克，产出存在它自己的子文件夹里，不合并进项目', fs.readdirSync(path.join(PROJ, '.studio', '小克', '工作室产出')).some(f => f.startsWith('t1-')) && !fs.existsSync(path.join(PROJ, '工作室产出')));
  check('同意后只放行了被拦下的那一项，没有改成全自动', s.run.tasks[1].output.includes('只放行了 npm test'));
  check('蜂群模式默认不开：这一轮是原来的排队方式，没有公屏', s.run.collab === 'sequential' && !(s.run.board || []).length && await w.isHidden('#boardCard'));
  // 还原：这一轮新建的文件删掉，开工前就有、还没提交的改动留着，分支上没有多出提交
  const rs = await w.evaluate(() => window.pet.plugin.call('studio', 'restore'));
  check('还原到开工前：新文件没了，你没提交的改动还在', rs && rs.ok && !fs.existsSync(path.join(PROJ, 'hello.txt')) && fs.readFileSync(path.join(PROJ, 'dirty.txt'), 'utf8') === '没提交的改动\n' && porcelain() === '?? dirty.txt');
  check('花费按人民币显示', /¥/.test(s.run.costText || ''));
  const g2 = (await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map(x => ({ t: x.getTitle(), b: x.getBounds() }))));
  const sb = g2.find(x => x.t === '工作室').b, pb = g2.filter(x => x.t !== '工作室').map(x => x.b);
  check('旧的工作室模式换成了「干活时走到工位旁」：桌宠走到工作室窗口旁边', pb.every(b => b.x + b.width > sb.x - 260 && b.x < sb.x + sb.width + 260));
  await sleep(500); await w.screenshot({ path: path.join(OUT, 'studio-done.png') });

  // 额度预警：把预警额度设成刚好比已经花的多一点，下一轮调度者拆任务时就会超
  const used = s.budget.used;
  check('记下了这个项目这个月花了多少', used > 0 && /¥/.test(s.budget.usedText));
  w.on('dialog', d => d.accept());
  await openSet('basic');
  check('项目设置 → 基本：填着这个项目现在的设置', await w.inputValue('#pName') === '测试项目' && await w.inputValue('#pPath') === PROJ && await w.inputValue('#pPerm') === 'edit');
  await w.fill('#bAmount', String(+(used * 1.1).toFixed(4))); await w.selectOption('#bCur', 'CNY'); await w.selectOption('#bPeriod', 'month');
  for (const k of ['pet', 'system', 'pause']) await w.setChecked(`#bNotify input[value=${k}]`, k !== 'system');
  await w.screenshot({ path: path.join(OUT, 'studio-budget-edit.png') });
  await w.click('#saveProject'); await sleep(800);
  s = await state();
  check('项目里存了预警设置，团队分工还在，设置浮层关上了', s.cfg.projects[0].budget.amount > 0 && s.cfg.projects[0].budget.notify.join() === 'pet,pause' && !!s.cfg.projects[0].team && await w.isHidden('#sheet'));
  await newTask('再加一个 hello.txt');
  s = await waitPhase(['review', 'error']);
  check('拆任务时花费超过额度，记了预警', s.budget.over && s.run.log.some(l => l.text.startsWith('额度预警')));
  await w.click('#start');
  s = await waitPhase(['waiting', 'error', 'done']);
  check('选了「暂停」：开工前就停下来等你决定', s.run.phase === 'waiting' && s.run.confirm && s.run.confirm.type === 'budget' && s.run.tasks.every(t => t.status === 'todo'));
  check('侧边栏显示已经超过额度', await w.evaluate(() => document.getElementById('budgetLine').className === 'over'));
  await w.screenshot({ path: path.join(OUT, 'studio-budget-alert.png') });
  await w.click('#allow');
  s = await waitPhase(['waiting', 'error', 'done']);
  if (s.run.phase === 'waiting' && s.run.confirm && s.run.confirm.type !== 'budget') { await w.click('#allow'); s = await waitPhase(['waiting', 'error', 'done']); }
  check('点继续后做完，这一轮没再因为额度停', s.run.phase === 'done' && s.run.log.filter(l => l.text.startsWith('额度预警')).length === 1);
  check('排队方式：这一轮没用公屏', s.run.collab === 'sequential' && !(s.run.board || []).length);

  // 蜂群模式（DECISIONS #101，照 Antigravity /swarm）：打开开关；任务书贴公屏；互不依赖的任务同时做；@ 谁谁醒；
  // 改了文件的交给验证员，验证员 @ 写的人返工，返工完交回验证员，通过后调度者收尾
  await openSet('basic'); await w.fill('#bAmount', '0'); await w.click('#saveProject'); await sleep(800);
  // 任务选单：做过的两轮都在，点一条翻回去看，点「新任务」回到写需求
  check('任务选单里有做过的两轮，最新的在上面', await w.locator('#runs .run').count() === 2 && /再加一个 hello\.txt/.test(await w.textContent('#runs .run >> nth=0')) && await w.getAttribute('#runs .run >> nth=0', 'aria-current') === 'true');
  await w.click('#runs .run >> nth=1'); await sleep(600);
  check('点任务选单里的一条，右边换成那一轮', (await state()).run.request === '加一个 hello.txt' && await w.getAttribute('#runs .run >> nth=1', 'aria-current') === 'true' && /^加一个 hello\.txt/.test(await w.textContent('#reqShow')));
  await w.click('#newTask'); await sleep(500);
  check('点「新任务」回到写需求，看板清空', await w.isVisible('#composer') && (await state()).run === null && await w.locator('#tasks .tcard').count() === 0 && await w.locator('#runs .run[aria-current=true]').count() === 0);
  check('工作方式默认是排队，「最多几个任务同时做」只在蜂群时出现', await w.inputValue('#mode') === 'queue' && await w.isHidden('#parallel'));
  // 团队方式（照 Antigravity Teamwork）：先问清楚 → 任务书确认一次 → 分里程碑做 → 每个里程碑把关 → 最后逐条核对验收标准
  await w.selectOption('#mode', 'team'); await sleep(400);
  check('工作方式选「团队」：验证员那个勾变成「当把关人」，按钮变成「让调度者看需求」', (await state()).cfg.mode === 'team' && /当把关人/.test(await w.textContent('#team [data-member=p2]')) && await w.isChecked('#team input[data-id=p2][data-k=verifier]') && (await w.textContent('#plan')) === '让调度者看需求' && await w.isHidden('#parallel'));
  await newTask('做一个导出功能');
  s = await waitPhase(['scoping', 'review', 'error']);
  check('团队：调度者先问你两件事，一题一个输入框', s.run.phase === 'scoping' && await w.isVisible('#scopeCard') && await w.locator('#questions textarea').count() === 2 && /导出要支持哪些格式/.test(await w.textContent('#questions')) && await w.isHidden('#briefCard') && await w.isHidden('#start'));
  await w.fill('#questions textarea[data-q="0"]', 'CSV'); await sleep(1200);
  check('状态一直在推过来，打到一半的回答不会被清掉', await w.inputValue('#questions textarea[data-q="0"]') === 'CSV');
  await w.screenshot({ path: path.join(OUT, 'studio-team-questions.png'), fullPage: true });
  await w.click('#scopeGo');
  s = await waitPhase(['review', 'error']);
  check('团队：答完出任务书（目标、验收标准、里程碑），开工按钮写着「同意任务书，开工」', await w.evaluate(() => document.getElementById('briefCard').nextElementSibling.id === 'tasksCard') && s.run.phase === 'review' && await w.isHidden('#scopeCard') && /格式：CSV/.test(await w.textContent('#brief')) && await w.locator('#milestones .ms').count() === 2 && /有 m1\.txt 而且写了版本号/.test(await w.textContent('#accept')) && (await w.textContent('#start')) === '同意任务书，开工' && await w.isVisible('#reviseRow'));
  await w.fill('#revise', '先不做导入'); await w.click('#reviseBtn');
  await sleep(600); s = await waitPhase(['review', 'error']);
  check('团队：提修改意见，任务书改了', s.run.phase === 'review' && /已按意见修改：先不做导入/.test(await w.textContent('#brief')));
  await w.screenshot({ path: path.join(OUT, 'studio-team-brief.png'), fullPage: true });
  await w.click('#start');
  s = await waitPhase(['done', 'error', 'waiting'], 120);
  check('团队：两个里程碑都通过把关，做完', s.run.phase === 'done' && s.run.milestones.every(m => m.status === 'passed') && s.run.milestones[0].gates.length === 2);
  check('团队：任务表里标着里程碑和探路任务；里程碑一栏写着通过把关、把关了几次', await w.evaluate(() => document.getElementById('tasksCard').nextElementSibling.id === 'briefCard') && /m1 · /.test(await w.textContent('#tasks')) && /探路/.test(await w.textContent('#tasks')) && /通过把关（把关 2 次）/.test(await w.textContent('#milestones .ms[data-ms=m1]')) && await w.isHidden('#reviseRow'));
  check('团队：验收标准逐条打了勾，报告里有验收一段', /✓ 有 m1\.txt 而且写了版本号/.test(await w.textContent('#accept')) && /## 验收/.test(await w.textContent('#report')) && fs.readFileSync(path.join(PROJ, 'm1.txt'), 'utf8').includes('版本号'));
  await w.screenshot({ path: path.join(OUT, 'studio-team-done.png'), fullPage: true });

  // 蜂群
  await w.click('#newTask'); await sleep(500);
  await w.selectOption('#mode', 'swarm'); await sleep(400);
  check('工作方式选「蜂群」，团队里出现「当验证员」', (await state()).cfg.swarm === true && (await state()).cfg.mode === 'swarm' && await w.isVisible('#parallel') && await w.isChecked('#team input[data-id=p2][data-k=verifier]'));
  await newTask('同时做两件事');
  s = await waitPhase(['review', 'error']);
  check('蜂群：拆好了两个互不依赖的任务，没分给验证员', s.run.collab === 'swarm' && s.run.phase === 'review' && s.run.tasks.length === 2 && s.run.tasks.every(t => !t.deps.length && t.assignee !== 'p2'));
  await w.fill('#say', '@大肥鱼 注意格式'); await w.click('#sayBtn'); await sleep(300);
  check('你可以在公屏上 @ 人', ((await state()).run.board || []).some(b => b.from === 'user' && b.to.includes('大肥鱼')));
  await w.click('#start');
  s = await waitPhase(['done', 'error', 'waiting'], 60);
  const SB = s.run.board || [], has = (from, to, txt) => SB.some(b => b.name === from && b.to.includes(to) && b.text.includes(txt));
  check('蜂群：两个任务同时开工', s.run.phase === 'done' && s.run.peak === 2);
  check('蜂群：任务书贴在了公屏上', has('调度者', '小克', '任务书') && has('调度者', '大肥鱼', '任务书'));
  check('蜂群：大肥鱼开工时看到了你 @ 它的话', (s.run.tasks.find(t => t.id === 't2') || {}).output.includes('看到了你在公屏上的提醒'));
  check('蜂群：改了文件的产出交给了验证员早苗', has('大肥鱼', '早苗', '写好了 a.txt'));
  check('蜂群：验证员 @ 大肥鱼返工，大肥鱼修好后交回验证员', has('早苗', '大肥鱼', '少了一行说明') && has('大肥鱼', '早苗', '修好了 a.txt') && fs.readFileSync(path.join(PROJ, 'a.txt'), 'utf8').includes('说明'));
  check('蜂群：验证通过后交给调度者，调度者写了报告', has('早苗', '调度者', '验证通过') && s.run.report.includes('总结（公屏）'));
  check('蜂群：成员列表里有验证员', (s.members || []).some(m => m.name === '早苗' && m.role === '验证员'));
  await w.screenshot({ path: path.join(OUT, 'studio-board.png'), fullPage: true });
  // 指挥者：勾上小克，调度者就显示成小克，小克不再出现在可以接任务的人里
  await openSet('team');
  await w.setChecked('#team input[data-id=main][data-k=lead]', true); await sleep(400);
  const sl = await state();
  check('勾「当指挥者」后，调度者就是小克', sl.team.main.lead === true && (sl.members || [])[0].name === '小克' && !(sl.members || []).slice(1).some(m => m.name === '小克'));
  check('看板上调度者那一列变成小克，小克不再单独占一列', /小克/.test(await w.textContent('#tasks [data-col=dispatcher] .col-head')) && await w.locator('#tasks [data-col=main]').count() === 0);
  await closeSet();
  // 第二个项目：多一个标签，它有自己的任务选单和团队分工；切回来原来的还在
  fs.mkdirSync(path.join(OUT, 'proj2'), { recursive: true });
  await w.click('#newProject'); await sleep(300);
  check('点 ＋ 新建项目：还没建好时不能进团队分工那一页', /新建项目/.test(await w.textContent('#sheetTitle')) && await w.isDisabled('#sheetNav [data-pg=team]') && await w.isHidden('#delProject'));
  await w.fill('#pName', '第二个项目'); await w.fill('#pPath', path.join(OUT, 'proj2')); await w.click('#saveProject'); await sleep(800);
  let s2 = await state();
  check('建好后多了一个标签，自动切过去', await w.locator('#projTabs .ptab').count() === 2 && s2.cfg.active === s2.cfg.projects[1].id && await w.getAttribute('#projTabs .ptab >> nth=1', 'aria-selected') === 'true');
  check('新项目的任务选单是空的，团队分工从默认那份开始（小克不是指挥者）', /还没有任务/.test(await w.textContent('#runs')) && !(s2.team.main || {}).lead && await w.locator('#tasks [data-col=main]').count() === 1 && await w.isVisible('#composer'));
  await w.screenshot({ path: path.join(OUT, 'studio-tabs.png') });
  await w.click('#projTabs .ptab >> nth=0'); await sleep(500);
  s2 = await state();
  check('切回第一个标签：它的任务和团队分工都还在', s2.cfg.active === 'px' && s2.team.main.lead === true && await w.locator('#runs .run').count() === 4 && await w.locator('#tasks [data-col=main]').count() === 0);
  await app.close();
  console.log(failed ? `有 ${failed} 项失败` : '全部通过'); process.exit(failed ? 1 : 0);
})().catch(e => { console.error('出错', e); process.exit(1); });
