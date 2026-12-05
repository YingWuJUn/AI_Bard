// 仓库规则：以前只写在 DECISIONS.md / 交接文档里、靠人和 AI 记住的「不要做」，改成机器检查。
// node scripts/check-repo-rules.js [--list]
//
// 每条规则带着「为什么」，出错时一起打出来：理由只在真的碰到这条规则时才进上下文，平时不占地方。
// 「原决策 #N」是原来 DECISIONS.md 的编号，完整原文：git show ce6490a:DECISIONS.md
// 要改规则本身（比如用户改主意了），改这里，并在 DECISIONS.md 记一句。
const fs = require('fs'), path = require('path'), { execFileSync } = require('child_process');
const ROOT = path.join(__dirname, '..');
const FROZEN = require('./fixtures/frozen-ids.json');

function tracked() {
  try { return execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], { cwd: ROOT, encoding: 'utf8' }).split('\0').filter(f => f && fs.existsSync(path.join(ROOT, f))); }
  catch {   // 不是 git 仓库（比如解压的发布包）：自己走一遍
    const out = [];
    const walk = d => { for (const e of fs.readdirSync(path.join(ROOT, d), { withFileTypes: true })) { const p = d ? `${d}/${e.name}` : e.name; if (e.isDirectory()) { if (!/^(\.git|node_modules|dist|e2e-out)$/.test(e.name)) walk(p); } else out.push(p); } };
    walk(''); return out;
  }
}
const TEXT = /\.(js|mjs|cjs|json|md|html|css|py|cs|csproj|bat|command|yml|yaml|txt|ps1|sh)$/i;
const read = f => { try { return fs.readFileSync(path.join(ROOT, f), 'utf8'); } catch { return ''; } };
const lineOf = (s, i) => s.slice(0, i).split('\n').length;
const grep = (re, files) => { const hits = []; for (const f of files) { const s = read(f); for (const m of s.matchAll(re)) hits.push({ file: f, line: lineOf(s, m.index), text: m[0] }); } return hits; };

// ---------- 规则 ----------
const RULES = [
  {
    id: 'privacy',
    why: '仓库要开源（原决策 #8）：不能有个人信息。作者本机的部署路径、账号、邮箱、key 放私有仓库 xiaoke-bard 或本机。',
    run(files) {
      const t = files.filter(f => TEXT.test(f) && f !== 'package-lock.json' && f !== 'scripts/check-repo-rules.js');
      const pats = [
        /[A-Za-z]:\\Users\\(?!<|%|Public\\|Default\\|用户名|you\\|me\\)[^\\\s"'`<>]+/g,   // C:\Users\某人（<用户名>、%USERNAME% 这种占位不算）
        /\/(?:Users|home)\/(?!<|runner\/|user\/|you\/|me\/|\$)[a-z][\w.-]+\//g,   // /Users/某人/、/home/某人/
        /E:\\AI\\xiaoke\b/gi,                                       // 作者本机的工作目录
        /[\w.+-]+@(?:gmail|qq|163|126|outlook|hotmail|icloud|yahoo)\.com/gi,
        /\b(?:sk-(?:ant-)?[A-Za-z0-9_-]{24,}|AIza[0-9A-Za-z_-]{30,}|gh[pousr]_[A-Za-z0-9]{30,}|xox[abp]-[A-Za-z0-9-]{20,})\b/g,
        /(?:QQ|qq|群号?)\s*[:：号]?\s*\d{6,11}\b/g,
      ];
      return pats.flatMap(re => grep(re, t));
    },
  },
  {
    id: 'no-third-party-binaries',
    why: '模型权重、游戏数据、Live2D 模型和 Cubism Core、AGPL 项目的程序都不进仓库（原决策 #114 #115 #118 #128）：许可证不允许，或者体积太大。让用户自己下载，在 INTUITION.md 这类说明里写装法。音频也不进仓库：直播曲库是商用歌曲，音色参考音是私人的。',
    run(files) {
      const bad = /\.(pt|pth|ckpt|safetensors|onnx|gguf|moc3|dll|exe|so|dylib|pck|wav|mp3|m4a|flac|ogg)$/i;
      return files.filter(f => bad.test(f) || /live2dcubismcore/i.test(f)).map(f => ({ file: f, line: 0, text: path.basename(f) }));
    },
  },
  {
    id: 'spire-does-not-wait-for-live',
    why: '爬塔不等她把话说完（作者 2026-11-27）：游戏照常出手，直播那边自己排队。爬塔里原来的 liveWait 删掉了，也不要再听 live:backlog 去等。跑团相反，会等（plugins/games/trpg/table.js 的 liveWait）。',
    run: files => grep(/\bliveWait\b|live:backlog/g, files.filter(f => f.startsWith('plugins/games/spire/') && /\.js$/.test(f))),
  },
  {
    id: 'live-never-posts',
    why: '开播、关播、发弹幕、发动态永远是人自己做（直播交接文档第 5 节）：主播插件只读弹幕、说给观众听，不调 B 站的发送接口。',
    run: files => grep(/\/msg\/send\b|dynamic_svr|\/x\/dynamic\/feed\/create|api\.vc\.bilibili\.com/g, files.filter(f => f.startsWith('plugins/live/') && /\.(js|cs)$/.test(f))),
  },
  {
    id: 'frozen-ids',
    why: '插件 id、部件 id、数据文件夹名、右键菜单开关和设置页别名定了就不改（原决策 #53 #98 #121 #129 #132）：改了老用户的数据、设置和按钮就对不上。界面上的名字随便改；要新增就往 scripts/fixtures/frozen-ids.json 里加。',
    run() {
      const hits = [], miss = (kind, id, where) => hits.push({ file: where, line: 0, text: `${kind}「${id}」不见了` });
      const plugins = new Set(), parts = new Set();
      for (const d of fs.readdirSync(path.join(ROOT, 'plugins'))) {
        const f = path.join(ROOT, 'plugins', d, 'plugin.json'); if (!fs.existsSync(f)) continue;
        const m = JSON.parse(fs.readFileSync(f, 'utf8')); plugins.add(m.id); for (const p of m.parts || []) parts.add(p.id);
      }
      for (const id of FROZEN.plugins) if (!plugins.has(id)) miss('插件 id', id, 'plugins/*/plugin.json');
      for (const id of FROZEN.parts) if (!parts.has(id)) miss('部件 id', id, 'plugins/*/plugin.json');
      const { DATA_DIR_NAME } = require('../src/core/appname');
      if (DATA_DIR_NAME !== FROZEN.dataDir) miss('数据文件夹名', FROZEN.dataDir, 'src/core/appname.js');
      const life = read('plugins/lifestyle/index.js');
      for (const k of FROZEN.menuToggles) if (!new RegExp(`\\b${k}\\s*:`).test(life)) miss('右键菜单开关', k, 'plugins/lifestyle/index.js');
      const merged = /const MERGED = \{([^}]*)\}/.exec(read('src/renderer/settings.js'));
      for (const k of FROZEN.settingsAliases) if (!merged || !new RegExp(`\\b${k}\\s*:`).test(merged[1])) miss('设置页别名', k, 'src/renderer/settings.js');
      return hits;
    },
  },
];

function check() {
  const files = tracked(), out = [];
  for (const r of RULES) { const hits = r.run(files); if (hits.length) out.push({ rule: r, hits }); }
  return out;
}

if (require.main === module) {
  const bad = check();
  for (const { rule, hits } of bad) {
    console.log(`✗ ${rule.id}：${rule.why}`);
    for (const h of hits.slice(0, 20)) console.log(`    ${h.file}${h.line ? ':' + h.line : ''}  ${String(h.text).slice(0, 80)}`);
    if (hits.length > 20) console.log(`    ……还有 ${hits.length - 20} 处`);
  }
  if (process.argv.includes('--list')) for (const r of RULES) console.log(`- ${r.id}：${r.why}`);
  console.log(bad.length ? `\n${bad.length} 条仓库规则没过` : `仓库规则 ${RULES.length} 条全部通过`);
  process.exit(bad.length ? 1 : 0);
}
module.exports = { RULES, check };
