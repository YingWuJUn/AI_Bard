#!/usr/bin/env node
// 假的 claude -p（测试用）：读 stdin 的提示词，按 --output-format json 回一个结果，并把参数写进 FAKE_CLAUDE_LOG。
let input = '';
process.stdin.on('data', d => { input += d; });
process.stdin.on('end', () => {
  if (process.env.FAKE_CLAUDE_LOG) require('fs').writeFileSync(process.env.FAKE_CLAUDE_LOG, JSON.stringify({ args: process.argv.slice(2), input, cwd: process.cwd() }));
  process.stdout.write(JSON.stringify({ type: 'result', is_error: false, result: '今天是 12 月 3 日，星期四。', session_id: 'sess-1', total_cost_usd: 0.012, duration_ms: 3200 }) + '\n');
});
