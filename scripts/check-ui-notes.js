// 界面上不留大段说明：解释性的文字一律收进「!」悬浮提示（用户 2026-11-25、2026-12-04）。
// 这个脚本扫一遍界面源码，找出直接写在界面上的说明文字。node scripts/check-ui-notes.js [--list]
//
// 可以直接显示的只有三类，写的时候在同一行末尾加注释标明：
//   // ui-note: status   状态（现在怎么样、进度、结果）
//   // ui-note: warn     出错、风险提醒（不看就会出问题的）
//   // ui-note: empty    空状态的引导（还没有内容时告诉人下一步点哪）
// HTML 里用属性 data-note="status|warn|empty"。
// 这是按行找的粗筛，不是完整的解析：没带 help / hint / muted / note / sub 这些样式的普通文字它认不出来，写界面时自己留意。
const fs = require('fs'), path = require('path');
const ROOT = path.join(__dirname, '..');
const NOTE = /\b(help|hint|muted|note|sub)\b/;   // p.lead 和带 data-merge 的，设置窗会自动并进标题旁的「!」（settings.js draw()），不算
const OK = /ui-note:\s*(status|warn|empty)|data-note="(status|warn|empty)"/;
const OPEN = /<(?:p|div|span|small)\b[^>]*class="[^"]*\b(?:help|hint|muted|note|sub)\b[^"]*"[^>]*>\s*$/;   // 一行只写了开头的标签，文字在下一行
const MIN = 8;   // 写死的汉字少于这么多的不算说明（单位、「还没有」这类）

function files() {
  const out = [];
  const walk = d => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) { if (!/node_modules|vendor|sidecar|intuition|assets/.test(e.name)) walk(p); } else if (/\.(js|html)$/.test(e.name)) out.push(p); } };
  walk(path.join(ROOT, 'src', 'renderer'));
  for (const d of fs.readdirSync(path.join(ROOT, 'plugins'))) walk(path.join(ROOT, 'plugins', d));
  // 只看画界面的文件：html、设置页（page.js）、窗口脚本（*-ui.js）、src/renderer 下的
  return out.filter(p => /\.html$/.test(p) || /src[\\/]renderer/.test(p) || /(page|-ui|ui)\.js$/.test(p));
}

// 一行里找「带说明样式的元素 + 紧跟着的字面文字」
function scanLine(line, isHtml) {
  const found = [];
  // h('p', { class: 'help' ... }, '文字' 或 `文字`
  // （文字包在 h('strong', …) / h('b', …) 这类里面的也算）
  for (const m of line.matchAll(/h\('(?:p|div|span|small)',\s*\{([^{}]*)\},\s*(?:h\('(?:strong|b|em|span)',\s*\{[^{}]*\},\s*)?(['`])((?:\\.|(?!\2).)*)\2/g)) {
    const cls = /class:\s*'([^']*)'/.exec(m[1]);
    if (!cls || !NOTE.test(cls[1]) || /aria-live|role:\s*'status'|data-merge/.test(m[1])) continue;
    found.push(m[3]);
  }
  // <div class="hint">文字</div>（带 id 的也算：脚本往里填的状态开头是空的，写死了一段说明的照样要收进「!」）
  for (const m of line.matchAll(/<(?:p|div|span|small)\b([^>]*)>([^<]+)</g)) {
    const cls = /class="([^"]*)"/.exec(m[1]);
    if (!cls || !NOTE.test(cls[1]) || /aria-live|role="status"/.test(m[1])) continue;
    found.push(m[2]);
  }
  // 标签文字里的长括号说明：「当指挥者（就是调度者本人，用上面选的工具；也能接任务）」
  const bare = line.replace(/data-tip="[^"]*"/g, '').replace(/placeholder(?:="[^"]*"|:\s*'[^']*')/g, '').replace(/info\((['`])(?:\\.|(?!\1).)*\1\)/g, '').replace(/\/\/.*$/, '');
  if (/<label|h\('label'|<option|<summary|<span class="lab"/.test(bare)) for (const m of bare.matchAll(/（([^（）]{12,})）/g)) found.push('（' + m[1] + '）');
  // 写在界面文字里的「（0 = 不删）」这种小字说明，哪里都算
  for (const m of bare.matchAll(/（\s*\d+\s*=[^（）]*）/g)) found.push(m[0] + '        ');
  // HTML 里任何一段文字带的长括号说明
  if (isHtml) for (const t of bare.matchAll(/>([^<>]+)</g)) for (const m of t[1].matchAll(/（([^（）]{12,})）/g)) found.push('（' + m[1] + '）');
  // check(值, '标签', '提示', …)：只看短的那段（标签），长的是提示
  else if (/\bcheck\(/.test(bare)) for (const s of bare.matchAll(/(['`])((?:\\.|(?!\1).){1,45})\1/g)) for (const m of s[2].matchAll(/（([^（）]{12,})）/g)) found.push('（' + m[1] + '）');
  // 只数写死的汉字：「第 ${n} 幕 · 第 ${f} 层」这种主要是数据的不算
  return found.filter(t => /^（\s*\d+\s*=/.test(t) || (t.replace(/\$\{[^}]*\}/g, '').match(/[\u4e00-\u9fff]/g) || []).length >= MIN);
}

function scan() {
  const hits = [];
  for (const f of files()) {
    const lines = fs.readFileSync(f, 'utf8').split('\n');
    const html = /\.html$/.test(f);
    lines.forEach((line, i) => {
      // HTML 里标签和文字分两行写的：<p class="help">（换行）说明文字。把下一行的文字接上来一起看
      if (html && OPEN.test(line) && !OK.test(line) && lines[i + 1] !== undefined && !OK.test(lines[i + 1]) && !/^\s*</.test(lines[i + 1])) line = line.replace(/\s*$/, '') + lines[i + 1].trim();
      if (OK.test(line) || /^\s*\/\//.test(line)) return;
      for (const text of new Set(scanLine(line, /\.html$/.test(f)))) hits.push({ file: path.relative(ROOT, f).replace(/\\/g, '/'), line: i + 1, text });
    });
  }
  return hits;
}

if (require.main === module) {
  const hits = scan();
  if (process.argv.includes('--list') || hits.length) for (const h of hits) console.log(`${h.file}:${h.line}  ${h.text.slice(0, 80)}`);
  console.log(hits.length ? `\n${hits.length} 处说明直接写在界面上：收进「!」（info(...) / data-tip），或者按文件开头的说明标成 status / warn / empty` : '全部通过');
  process.exit(hits.length ? 1 : 0);
}
module.exports = { scan, scanLine };
