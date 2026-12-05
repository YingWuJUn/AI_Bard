// 测试用的假 harness，输出格式模仿 Claude Code 的 --output-format stream-json：先出两行过程（一句话、用了一个工具），最后一行是结果。
// 用法：node fake-harness.js <plan|edit|auto> <提示词>
const fs = require('fs');
const [mode, prompt = ''] = process.argv.slice(2);
// 过程：工作室的「实时进度」读的就是这种行
console.log(JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: '我先看一下项目' }, { type: 'tool_use', name: 'Read', input: { file_path: 'README.md' } }] } }));
const out = (result, extra = {}) => console.log(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result, total_cost_usd: 0.0123, usage: { input_tokens: 1200, output_tokens: 300 }, permission_denials: [], ...extra }));
// ---------- 团队方式 ----------
const mine = (prompt.match(/你的任务：([^\n]*)/) || [])[1] || '';   // 干活的人拿到的任务标题
const teamNames = () => [...prompt.matchAll(/^- ([^：\n]+)：工作角色/gm)].map(m => m[1]);
const msNow = (prompt.match(/现在在做里程碑 (m\d+)/) || [])[1] || '';
if (prompt.includes('列出动工前必须向用户问清楚的问题')) {
  out(JSON.stringify({ questions: prompt.includes('不用问') ? [] : ['导出要支持哪些格式？', '要不要兼容旧数据？'] }));
} else if (prompt.includes('现在写任务书给用户确认')) {
  const ans = (prompt.match(/答：([^\n]*)/) || [])[1] || '', fb = (prompt.match(/用户看完后的修改意见：\n([^\n]*)/) || [])[1] || '';
  out('任务书如下。\n' + JSON.stringify({ brief: `## 目标\n做出导出功能。${ans ? `格式：${ans}。` : ''}${fb ? `\n（已按意见修改：${fb}）` : ''}\n## 不做\n导入。`, accept: ['有 m1.txt 而且写了版本号', '有一段发布说明'],
    milestones: [{ title: '写出 m1.txt', goal: '项目里有 m1.txt', accept: 'm1.txt 里有版本号' }, { title: '写发布说明', goal: '一段发布说明', accept: '说清楚改了什么' }], notes: '分两步做' }));
} else if (prompt.includes('只针对这些问题安排返工任务')) {
  out(JSON.stringify({ tasks: [{ assignee: teamNames()[1], title: '返工：给 m1.txt 补版本号', detail: '把版本号补上', files: ['m1.txt'] }] }));
} else if (prompt.includes('给这个里程碑安排任务')) {
  const n = teamNames();
  // 调度者写得不像样：里面混着空的；自己给任务起的编号还和把关任务的编号一样
  if (prompt.includes('撞号')) return out(JSON.stringify({ tasks: msNow === 'm1' ? [null, {}, { id: 'g1-1', assignee: n[1], title: '动手：新建 m1.txt', detail: '新建 m1.txt', files: ['m1.txt'] }] : [{ assignee: n[0], title: '写一段发布说明', detail: '一句话说明改了什么', files: [] }] }));
  if (prompt.includes('探路要权限')) return out(JSON.stringify({ tasks: msNow === 'm1' ? [{ assignee: n[1], title: '探路：想顺手改点东西', detail: '看一遍项目结构', explore: true, files: [] }, { assignee: n[1], title: '动手：新建 m1.txt', detail: '新建 m1.txt', files: ['m1.txt'] }, { assignee: n[1], title: '返工：给 m1.txt 补版本号', detail: '把版本号补上', files: ['m1.txt'] }] : [{ assignee: n[0], title: '写一段发布说明', detail: '一句话说明改了什么', files: [] }] }));
  out(JSON.stringify({ tasks: msNow === 'm1'
    ? [{ assignee: n[1], title: '探路：看看项目里有什么', detail: '看一遍项目结构', explore: true, files: [] }, { assignee: n[1], title: '动手：新建 m1.txt', detail: '新建 m1.txt', files: ['m1.txt'] }]
    : [{ assignee: n[0], title: '写一段发布说明', detail: '一句话说明改了什么', files: [] }] }));
} else if (prompt.includes('逐条核对验收标准')) {
  const crit = [...(prompt.split('验收标准：\n')[1] || '').split('\n\n')[0].matchAll(/^\d+\. (.+)$/gm)].map(m => m[1]);
  // 验收写得不规范：通过没通过写成了字符串，还漏了一条
  if (prompt.includes('验收写字符串')) return out(JSON.stringify({ criteria: [{ text: crit[0], pass: 'false', evidence: '没找到' }], report: '## 总结（团队）\n- 做完了' }));
  out(JSON.stringify({ criteria: crit.map((text, i) => ({ text, pass: !(i === 0 && prompt.includes('一直不过')), evidence: i === 0 ? 'm1.txt' : '发布说明在任务产出里' })), report: '## 总结（团队）\n- 分两个里程碑做完了' }));
} else if (prompt.includes('你是这个里程碑的把关人') && prompt.includes('把关不说话')) {
  out('我看了一下，大概没问题吧。');   // 没按格式给结论
} else if (prompt.includes('你是这个里程碑的把关人') && prompt.includes('把关自相矛盾')) {
  out(JSON.stringify({ pass: true, issues: [{ who: '大肥鱼', what: 'm1.txt 其实没写版本号', where: 'm1.txt' }], notes: '通过' }));   // 说通过，又列了要改的
} else if (prompt.includes('你是这个里程碑的把关人') && prompt.includes('把关出错')) {
  console.error('把关用的工具坏了'); process.exit(3);
} else if (prompt.includes('你是这个里程碑的把关人')) {
  // 把关人要在自己的文件夹里看得到大家的改动
  if (/把关：写出 m1\.txt/.test(mine)) {
    const body = fs.existsSync('m1.txt') ? fs.readFileSync('m1.txt', 'utf8') : null;
    const ok = body !== null && body.includes('版本号') && !prompt.includes('一直不过');
    out('检查完了。\n' + JSON.stringify(ok ? { pass: true, issues: [], notes: 'm1.txt 有版本号，测试也过了' } : { pass: false, issues: [{ who: '大肥鱼', what: body === null ? '我这里看不到 m1.txt' : 'm1.txt 没写版本号', where: 'm1.txt' }], notes: '还差一点' }));
  } else out(JSON.stringify({ pass: true, issues: [], notes: '说明写清楚了' }));
} else if (mine.startsWith('探路：想顺手改点东西')) {
  // 探路的时候想改文件：被拦下了（真的 Claude Code 在只读档位会这样报）
  out(mode === 'plan' ? '探路完成（只读），本来想顺手改 README' : '探路的时候不是只读模式：' + mode, { permission_denials: [{ tool_name: 'Write', tool_input: { file_path: 'README.md' } }] });
} else if (mine.startsWith('探路：')) {
  out(mode === 'plan' ? '探路完成（只读）：项目里只有 README' : '探路的时候不是只读模式：' + mode);
} else if (mine.startsWith('动手：新建 m1.txt')) {
  if (mode === 'plan') return out('只读模式，没改文件');
  fs.writeFileSync('m1.txt', 'm1\n'); out('新建了 m1.txt');
} else if (mine.startsWith('返工：给 m1.txt 补版本号')) {
  if (mode === 'plan') return out('只读模式，没改文件');
  fs.appendFileSync('m1.txt', '版本号 1.0\n'); out('补上了版本号');
} else if (prompt.includes('拆成几个任务') && prompt.includes('请联机成员')) {
  // 联机：把活分给在别的电脑上的成员（没有就自己做）
  const remote = [...prompt.matchAll(/^- ([^：]+)：工作角色[^\n]*在别的电脑上/gm)].map(m => m[1]);
  out(JSON.stringify({ tasks: [{ id: 't1', assignee: remote[0] || '调度者', title: '写一段说明', detail: '用三句话说明这个项目', deps: [] }], notes: '交给联机成员' }));
} else if (prompt.includes('拆成几个任务') && !prompt.includes('同时做两件事')) {
  const names = [...prompt.matchAll(/^- ([^：]+)：工作角色/gm)].map(m => m[1]);
  out('看过项目了，计划如下。\n' + JSON.stringify({ tasks: [
    { id: 't1', assignee: names[0] || '调度者', title: '写一段需求说明', detail: '用三句话说明要做的东西', deps: [] },
    { id: 't2', assignee: names[1] || '调度者', title: '加 hello.txt 并运行测试', detail: '在项目根目录新建 hello.txt，写一句问候，然后运行测试', deps: ['t1'] },
  ], notes: '两个人分工，先写说明再动手' }));
} else if (prompt.includes('拆成几个任务') && prompt.includes('同时做两件事')) {
  // 公屏方式：两个互不依赖的任务，会同时开工
  const names = [...prompt.matchAll(/^- ([^：]+)：工作角色/gm)].map(m => m[1]);
  out(JSON.stringify({ tasks: [
    { id: 't1', assignee: names[0], title: '写一段文案', detail: '一句话', deps: [], files: [] },
    { id: 't2', assignee: names[1], title: '慢任务：写 a.txt', detail: '新建 a.txt', deps: [], files: ['a.txt'] },
  ], notes: '两件事同时做' }));
} else if (prompt.includes('哪些分支可以合并')) {
  // 指挥者：分支全都合并
  const names = [...prompt.matchAll(/^- ([^（\n]+)（分支 /gm)].map(m => m[1]);
  out(JSON.stringify({ merge: names, skip: {} }));
} else if (prompt.includes('公屏上新的帖子')) {
  // 蜂群模式的调度者：大家都没动静了就收尾，不然什么都不用做
  if (prompt.includes('现在没有人在做事')) out(JSON.stringify({ done: true, report: '## 总结（公屏）\n- 大家在公屏上 @ 着协作，验证员检查过改动\n\n没有遗留问题。' }));
  else out(JSON.stringify({ posts: [], tasks: [] }));
} else if (prompt.includes('你是验证员')) {
  // 验证员：第一次挑个毛病 @ 写的人，返工之后通过
  // 验证员要在自己的文件夹里看得到被检查的代码（Carbon #11）
  if (!fs.existsSync('a.txt')) return out('我的文件夹里看不到 a.txt，没法验证');
  out(fs.readFileSync('a.txt', 'utf8').includes('说明') ? '看过改动、跑过测试，验证通过。' : '看了 a.txt 的改动。\n@大肥鱼 a.txt 少了一行说明，补上');
} else if (prompt.includes('少了一行说明')) {
  if (mode === 'plan') return out('只读模式，没改文件');
  fs.writeFileSync('a.txt', 'a\n说明\n');
  out('修好了 a.txt，补上了说明');
} else if (prompt.includes('慢任务')) {
  if (mode === 'plan') return out('只读模式，没改文件');
  fs.writeFileSync('a.txt', 'a\n');
  setTimeout(() => out('写好了 a.txt' + (prompt.includes('注意格式') ? '（看到了你在公屏上的提醒）' : '')), 1500);
} else if (prompt.includes('这一轮任务都做完了')) {
  out(JSON.stringify({ done: true, report: '## 总结\n- 小克写了需求说明\n- 大肥鱼新建了 hello.txt\n- 测试在你同意后运行了\n\n没有遗留问题。' }));
} else if (prompt.includes('hello.txt')) {
  if (mode === 'plan') return out('只读模式，没改文件');
  fs.writeFileSync('hello.txt', '你好，来自工作室\n');
  const relay = prompt.includes('转给你：说明写好了') ? '（收到了调度者转来的说明）' : '';
  // 用户同意后，工作室会加上 --allowedTools Bash(npm test) 只放行这一项
  if (mode === 'edit' && process.argv.includes('--allowedTools') && process.argv.includes('Bash(npm test)')) return out('新建了 hello.txt，测试通过（只放行了 npm test）。' + relay);
  if (mode === 'edit') return out('新建了 hello.txt。想运行测试，但需要权限。', { permission_denials: [{ tool_name: 'Bash', tool_input: { command: 'npm test' } }] });
  out('新建了 hello.txt，测试通过。');
} else out('做完了');
