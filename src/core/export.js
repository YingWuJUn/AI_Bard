// 一键导出角色包（不含任何记忆）：人设、当前性格（或初始版）、记忆规则、立绘（含她画的）、台词（含她攒的）。
// 导出前用判断模型挑出可能带着用户称呼或生活细节的台词和表情名，默认不勾选。
const fs = require('fs');
const path = require('path');
const { safeId, safeJoin, redact } = require('./safe');

const readJSON = (p, d) => { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return d; } };

// 列出可导出的"她自己攒的"内容，并标出疑似含个人信息的。patches：已批准的性格变化（也可能写着你的事，一条条让用户挑）
// personal：true 含个人信息 / false 没有 / null 没检查成（没接模型、模型出错）。没检查成的界面上默认不勾选
async function scan({ characters, models, patches = [] }) {
  const c = characters.current;
  const lines = Object.entries(c.learnedLines || {}).flatMap(([cat, arr]) => (arr || []).map(text => ({ kind: 'line', cat, text })));
  const moods = Object.entries(readJSON(path.join(c.learnedDir, 'moods.json'), {})).filter(([, f]) => typeof f === 'string' && safeJoin(c.learnedDir, f)).map(([name, file]) => ({ kind: 'mood', name, file, text: name }));
  const pats = patches.map(p => ({ kind: 'patch', pid: p.id, text: `${p.from ? p.from + ' → ' : ''}${p.to}` }));
  const items = [...lines, ...moods, ...pats];
  let flags = {}, error = null;
  if (items.length && !(models.isSet('judge') || models.isSet('chat'))) error = '还没接模型，没法检查里面有没有个人信息';
  else if (items.length) {
    for (let i = 0; i < items.length; i += 50) {
      const q = Object.fromEntries(items.slice(i, i + 50).map((x, j) => [`i${i + j}`, { type: 'noul', instructions: `这段文字"${x.text}"里有没有某个具体用户的称呼、名字或者生活细节（作息、工作、住处、身边的人等）？` }]));
      try { Object.assign(flags, await models.judge('检查要公开分享的桌宠台词里是否带着个人信息', q)); } catch (e) { error = '检查个人信息时模型出错了'; console.error('导出检查失败', redact(e.message)); }
    }
  }
  const num = v => { const n = Number(v); return v == null || !Number.isFinite(n) ? null : n; };
  const out = items.map((x, i) => ({ ...x, id: `${x.kind}:${x.kind === 'line' ? x.cat + ':' + x.text : x.kind === 'patch' ? x.pid : x.name}`, personal: num(flags[`i${i}`]) == null ? null : num(flags[`i${i}`]) >= 0.5 }));
  return { items: out, error };
}

// 角色包里要带走的文件：只带 character.json 里提到的（人设、性格、记忆规则、台词、立绘、参考图、行走帧）和许可、说明。
// 文件夹里别的东西（草稿、笔记、备份）不带
function packFiles(dir, meta) {
  const want = new Set(['LICENSE.md', 'LICENSE', 'README.md']);
  for (const k of ['identity', 'persona', 'personality', 'memoryRules', 'lines', 'reference']) if (typeof meta[k] === 'string') want.add(meta[k]);
  if (!meta.identity && !meta.persona) want.add('persona.md');
  if (!meta.memoryRules) want.add('memory-rules.md');
  if (!meta.lines) want.add('lines.json');
  for (const f of Object.values(meta.moods || {})) if (typeof f === 'string') want.add(f);
  for (const f of (meta.anim && Array.isArray(meta.anim.walk) ? meta.anim.walk : [])) if (typeof f === 'string') want.add(f);
  const out = [];
  for (const rel of want) {
    const src = safeJoin(dir, rel); if (!src) continue;
    let st; try { st = fs.lstatSync(src); } catch { continue; }
    if (st.isFile()) out.push(path.relative(dir, src));
  }
  return out;
}

// 导出到 outDir/<id>-<日期>/（已经有同名的就加 -2、-3，不覆盖以前导出的），再打成同名的 zip
async function run({ characters, patches, outDir, selected = [], version = 'current' }) {
  const c = characters.current, meta = readJSON(path.join(c.dir, 'character.json'), {});
  if (!safeId(c.id)) throw new Error('角色包 id 不对，不能导出');
  meta.id = c.id;
  const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  let dest = path.join(outDir, `${c.id}-${stamp}`);
  for (let n = 2; fs.existsSync(dest) || fs.existsSync(dest + '.zip'); n++) dest = path.join(outDir, `${c.id}-${stamp}-${n}`);
  fs.mkdirSync(dest, { recursive: true });
  for (const rel of packFiles(c.dir, meta)) { const to = path.join(dest, rel); fs.mkdirSync(path.dirname(to), { recursive: true }); fs.copyFileSync(path.join(c.dir, rel), to); }
  const pick = new Set(selected);
  const inDest = rel => (typeof rel === 'string' ? safeJoin(dest, rel) : null);

  // 性格：当前版 = 初始性格 + 已批准的变化里用户勾选的那些
  const chosen = version === 'current' ? (patches || []).filter(p => pick.has(`patch:${p.id}`)) : [];
  const pf = meta.personality ? inDest(meta.personality) : null;
  if (pf && fs.existsSync(pf)) {
    // 导入过的包再导出：先去掉上次附上的那段，免得越叠越多
    const base = fs.readFileSync(pf, 'utf8').replace(/\n*## 相处中的性格变化[\s\S]*$/, '').trimEnd();
    fs.writeFileSync(pf, base + (chosen.length ? '\n\n## 相处中的性格变化（和上面冲突时以这里为准）\n' + chosen.map(p => `- 原来：${p.from || '（新增）'} → 现在：${p.to}`).join('\n') : '') + '\n');
  }
  // 她攒的台词
  const lf = inDest(meta.lines || 'lines.json');
  if (lf) {
    const lines = readJSON(lf, {});
    for (const [cat, arr] of Object.entries(c.learnedLines || {})) for (const t of arr || []) if (pick.has(`line:${cat}:${t}`)) lines[cat] = [...new Set([...(lines[cat] || []), t])];
    fs.writeFileSync(lf, JSON.stringify(lines, null, 2));
  }
  // 她画的表情
  const learnedMoods = readJSON(path.join(c.learnedDir, 'moods.json'), {});
  meta.moods = meta.moods || {};
  for (const [name, rel] of Object.entries(learnedMoods)) {
    if (!pick.has(`mood:${name}`)) continue;
    const src = typeof rel === 'string' ? safeJoin(c.learnedDir, rel) : null; if (!src || !fs.existsSync(src)) continue;
    const to = path.join('sprites', 'learned', path.basename(src));
    fs.mkdirSync(path.join(dest, 'sprites', 'learned'), { recursive: true });
    fs.copyFileSync(src, path.join(dest, to));
    meta.moods[name] = to.replace(/\\/g, '/');
  }
  const [a, b, p] = String(meta.version || '1.0.0').split('.').map(Number);
  meta.version = `${a || 1}.${b || 0}.${(p || 0) + 1}`;
  fs.writeFileSync(path.join(dest, 'character.json'), JSON.stringify(meta, null, 2));

  // 再打一个 zip（Windows / Mac 都打，AI大家族的角色包管理里可以直接拖进去导入）
  let zipFile = dest + '.zip';
  try {
    const files = [];
    (function walk(d, rel) { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const r = rel ? `${rel}/${e.name}` : e.name; if (e.isDirectory()) walk(path.join(d, e.name), r); else if (e.isFile()) files.push({ name: r, data: fs.readFileSync(path.join(d, e.name)) }); } })(dest, '');
    fs.writeFileSync(zipFile, require('./zip').write(files));
  } catch (e) { console.error('打 zip 失败', redact(e.message)); zipFile = null; }
  return { dir: dest, zip: zipFile };
}
module.exports = { scan, run, packFiles };
