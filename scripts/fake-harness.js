// 测试用的假 harness，输出格式模仿 Claude Code 的 --output-format json。
// 用法：node fake-harness.js <plan|edit|auto> <提示词>
const fs = require('fs');
const [mode, prompt = ''] = process.argv.slice(2);
const out = (result, extra = {}) => console.log(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result, total_cost_usd: 0.0123, usage: { input_tokens: 1200, output_tokens: 300 }, permission_denials: [], ...extra }));
if (prompt.includes('拆成几个任务') && prompt.includes('请联机成员')) {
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
