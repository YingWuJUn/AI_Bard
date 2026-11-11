// 测试脚本的输出文件夹：只清空自己建的文件夹（里面有 .xiaoke-test 标记），别的文件夹一概不碰。
// 以前是不管三七二十一先整个删掉，传错路径（比如桌面、项目文件夹）就把里面的东西全删了。
const fs = require('fs'), path = require('path'), os = require('os');
const MARK = '.xiaoke-test';
function prepare(dir) {
  const out = path.resolve(dir), repo = path.resolve(__dirname, '..');
  const bad = why => { console.error(`不用这个文件夹放测试结果：${out}\n原因：${why}\n换一个空文件夹，或者不带参数（默认放在系统临时文件夹里）。`); process.exit(2); };
  const inside = (a, b) => a === b || b.startsWith(a + path.sep);   // b 在 a 里面
  if (out === path.parse(out).root) bad('这是磁盘根目录');
  if (inside(out, os.homedir()) || inside(out, repo) || inside(out, process.cwd())) bad('它是你的用户文件夹、项目文件夹或者它们的上级');
  let st = null; try { st = fs.lstatSync(out); } catch {}
  if (st) {
    if (st.isSymbolicLink() || !st.isDirectory()) bad('它不是普通文件夹');
    const has = fs.readdirSync(out);
    if (has.length && !has.includes(MARK)) bad('里面已经有别的东西，而且不是测试脚本建的');
    for (const n of has) fs.rmSync(path.join(out, n), { recursive: true, force: true });
  }
  fs.mkdirSync(out, { recursive: true });
  fs.writeFileSync(path.join(out, MARK), '这个文件夹是小克的奇幻之旅的测试脚本建的，每次跑测试都会清空。\n');
  return out;
}
module.exports = { prepare };
