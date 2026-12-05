// 一条命令跑完：npm test（全部单测 + 检查）、npm run check（只跑几秒就完的静态检查，改完代码先跑这个）。
// 新加的 scripts/test-*.js、scripts/check-*.js 自动算进来，不用再往哪里登记。
// check-models.js 不在里面：它按日期提醒，放进来会让测试随时间变红，发版前用 npm run release-check。
const fs = require('fs'), path = require('path'), { spawnSync } = require('child_process');
const DIR = __dirname;
const fast = process.argv.includes('--fast');
const all = fs.readdirSync(DIR).filter(f => /^(test|check)-.*\.js$/.test(f) && f !== 'check-models.js').sort();
const FAST = new Set(['check-repo-rules.js', 'check-docs.js', 'check-ui-notes.js', 'test-decided-defaults.js']);
const list = fast ? all.filter(f => FAST.has(f)) : all;
const failed = [];
for (const f of list) {
  const t = Date.now(), r = spawnSync(process.execPath, [path.join(DIR, f)], { encoding: 'utf8', timeout: 15 * 60e3 });
  const ok = r.status === 0;
  console.log(`${ok ? '通过' : '失败'}  ${f}  ${((Date.now() - t) / 1000).toFixed(1)}s`);
  if (!ok) { failed.push(f); process.stdout.write((r.stdout || '').split('\n').filter(l => /失败|✗|Error|错/.test(l)).slice(0, 15).map(l => '      ' + l).join('\n') + '\n' + (r.stderr || '').slice(-1500)); }
}
console.log(failed.length ? `\n${failed.length} 个没过：${failed.join('、')}（单独跑：node scripts/<文件名>）` : `\n${list.length} 个全部通过`);
process.exit(failed.length ? 1 : 0);
