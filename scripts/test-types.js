// 类型检查：tsc 按 tsconfig.json 查 src/core 里的模块（只查不编译，不到 1 秒）。
// 查的是模块之间传的参数对不对得上（形状写在 src/core/types.d.ts）：传错了名字、少了选项、把可能是 Promise 的东西当成别的用。
// node scripts/test-types.js
const path = require('path'), { spawnSync } = require('child_process');
const ROOT = path.join(__dirname, '..');
let tsc;
try { tsc = path.join(path.dirname(require.resolve('typescript/package.json', { paths: [ROOT] })), 'bin', 'tsc'); }
catch { console.log('失败 没装 typescript：先运行 npm install（它在 devDependencies 里）'); process.exit(1); }
const r = spawnSync(process.execPath, [tsc, '-p', path.join(ROOT, 'tsconfig.json')], { cwd: ROOT, encoding: 'utf8' });
const out = (r.stdout || '') + (r.stderr || '');
if (r.status === 0) { console.log('通过 src/core 类型检查'); process.exit(0); }
console.log('失败 类型检查没过（改了参数的形状就同时改 src/core/types.d.ts 或函数上的 JSDoc）：');
console.log(out.trim().split('\n').slice(0, 40).join('\n'));
process.exit(1);
