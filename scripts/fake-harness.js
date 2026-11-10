// 测试用的假 harness，输出格式模仿 Claude Code 的 --output-format json。
// 用法：node fake-harness.js <plan|edit|auto> <提示词>
const fs = require('fs');
const [mode, prompt = ''] = process.argv.slice(2);
const out = (result, extra = {}) => console.log(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result, total_cost_usd: 0.0123, usage: { input_tokens: 1200, output_tokens: 300 }, permission_denials: [], ...extra }));
if (prompt.includes('拆成几个任务')) {
  const names = [...prompt.matchAll(/^- ([^：]+)：工作角色/gm)].map(m => m[1]);
  out('看过项目了，计划如下。\n' + JSON.stringify({ tasks: [
    { id: 't1', assignee: names[0] || '调度者', title: '写一段需求说明', detail: '用三句话说明要做的东西', deps: [] },
    { id: 't2', assignee: names[1] || '调度者', title: '加 hello.txt 并运行测试', detail: '在项目根目录新建 hello.txt，写一句问候，然后运行测试', deps: ['t1'] },
  ], notes: '两个人分工，先写说明再动手' }));
} else if (prompt.includes('这一轮任务都做完了')) {
  out(JSON.stringify({ done: true, report: '## 总结\n- 小克写了需求说明\n- 大肥鱼新建了 hello.txt\n- 测试在你同意后运行了\n\n没有遗留问题。' }));
} else if (prompt.includes('hello.txt')) {
  if (mode === 'plan') return out('只读模式，没改文件');
  fs.writeFileSync('hello.txt', '你好，来自工作室\n');
  // 用户同意后，工作室会加上 --allowedTools Bash(npm test) 只放行这一项
  if (mode === 'edit' && process.argv.includes('--allowedTools') && process.argv.includes('Bash(npm test)')) return out('新建了 hello.txt，测试通过（只放行了 npm test）。');
  if (mode === 'edit') return out('新建了 hello.txt。想运行测试，但需要权限。', { permission_denials: [{ tool_name: 'Bash', tool_input: { command: 'npm test' } }] });
  out('新建了 hello.txt，测试通过。');
} else out('做完了');
