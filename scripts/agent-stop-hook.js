// Claude Code 的 Stop 钩子（.claude/settings.json）：智能体说「做完了」之前，自动跑一遍 npm run check。
// 实测（2026-12-05）AGENTS.md 里写「改完跑 npm run check」，智能体大约一半时候会跳过；写成钩子就不靠它记得。
// 没改文件就不跑；没过就把报错交回给它，让它修好或者撤回并说明冲突。第二次停下时放行，免得卡死。
const { spawnSync, execFileSync } = require('child_process');
const path = require('path');
const ROOT = path.join(__dirname, '..');
let input = {};
try { input = JSON.parse(require('fs').readFileSync(0, 'utf8') || '{}'); } catch {}
if (input.stop_hook_active) process.exit(0);
let changed = '';
try { changed = execFileSync('git', ['status', '--porcelain'], { cwd: ROOT, encoding: 'utf8' }).trim(); } catch { process.exit(0); }
if (!changed) process.exit(0);
const r = spawnSync(process.execPath, [path.join(__dirname, 'run-tests.js'), '--fast'], { cwd: ROOT, encoding: 'utf8' });
if (r.status === 0) process.exit(0);
const fails = [];
for (const f of ['check-repo-rules.js', 'check-docs.js', 'check-ui-notes.js', 'test-decided-defaults.js']) {
  const x = spawnSync(process.execPath, [path.join(__dirname, f)], { cwd: ROOT, encoding: 'utf8' });
  if (x.status !== 0) fails.push(`$ node scripts/${f}\n${(x.stdout || '').trim().split('\n').slice(-25).join('\n')}`);
}
process.stderr.write(`npm run check 没过。这些检查守的是用户拍板过的决定：\n\n${fails.join('\n\n')}\n\n` +
  '能修就修好再停。要是任务本身和这条规则冲突，就撤回违反规则的改动，在回复里说清楚冲突的是哪条、为什么，等用户拍板；不要为了通过去改检查本身。\n');
process.exit(2);
