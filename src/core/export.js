// 一键导出角色包（不含任何记忆）：人设、当前性格（或初始版）、记忆规则、立绘（含她画的）、台词（含她攒的）。
// 导出前用判断模型挑出可能带着用户称呼或生活细节的台词和表情名，默认不勾选。
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');

const readJSON = (p, d) => { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return d; } };

// 列出可导出的"她自己攒的"内容，并标出疑似含个人信息的
async function scan({ characters, models }) {
  const c = characters.current;
  const lines = Object.entries(c.learnedLines || {}).flatMap(([cat, arr]) => (arr || []).map(text => ({ kind: 'line', cat, text })));
  const moods = Object.entries(readJSON(path.join(c.learnedDir, 'moods.json'), {})).map(([name, file]) => ({ kind: 'mood', name, file, text: name }));
  const items = [...lines, ...moods];
  let flags = {};
  if (items.length && (models.isSet('judge') || models.isSet('chat'))) {
    for (let i = 0; i < items.length; i += 50) {
      const q = Object.fromEntries(items.slice(i, i + 50).map((x, j) => [`i${i + j}`, { type: 'noul', instructions: `这段文字"${x.text}"里有没有某个具体用户的称呼、名字或者生活细节（作息、工作、住处、身边的人等）？` }]));
      try { Object.assign(flags, await models.judge('检查要公开分享的桌宠台词里是否带着个人信息', q)); } catch (e) { console.error('导出检查失败', e.message); }
    }
  }
  return items.map((x, i) => ({ ...x, id: `${x.kind}:${x.kind === 'line' ? x.cat + ':' + x.text : x.name}`, personal: flags[`i${i}`] == null ? null : flags[`i${i}`] >= 0.5 }));
}

// 导出到 outDir/<id>-<日期>/，Windows 上再打成 zip
async function run({ characters, patches, outDir, selected = [], version = 'current' }) {
  const c = characters.current, meta = readJSON(path.join(c.dir, 'character.json'), {});
  const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const dest = path.join(outDir, `${c.id}-${stamp}`);
  fs.rmSync(dest, { recursive: true, force: true });
  fs.cpSync(c.dir, dest, { recursive: true });
  const pick = new Set(selected);

  // 性格：当前版 = 初始性格 + 已批准的变化
  if (version === 'current' && patches.length && meta.personality) {
    const f = path.join(dest, meta.personality);
    // 导入过的包再导出：先去掉上次附上的那段，免得越叠越多
    fs.writeFileSync(f, fs.readFileSync(f, 'utf8').replace(/\n*## 相处中的性格变化[\s\S]*$/, '').trimEnd() + '\n\n## 相处中的性格变化（和上面冲突时以这里为准）\n' + patches.map(p => `- 原来：${p.from || '（新增）'} → 现在：${p.to}`).join('\n') + '\n');
  }
  // 她攒的台词
  const lines = readJSON(path.join(dest, meta.lines || 'lines.json'), {});
  for (const [cat, arr] of Object.entries(c.learnedLines || {})) for (const t of arr || []) if (pick.has(`line:${cat}:${t}`)) lines[cat] = [...new Set([...(lines[cat] || []), t])];
  fs.writeFileSync(path.join(dest, meta.lines || 'lines.json'), JSON.stringify(lines, null, 2));
  // 她画的表情
  const learnedMoods = readJSON(path.join(c.learnedDir, 'moods.json'), {});
  meta.moods = meta.moods || {};
  for (const [name, rel] of Object.entries(learnedMoods)) {
    if (!pick.has(`mood:${name}`)) continue;
    const to = path.join('sprites', 'learned', path.basename(rel));
    fs.mkdirSync(path.join(dest, 'sprites', 'learned'), { recursive: true });
    fs.copyFileSync(path.join(c.learnedDir, rel), path.join(dest, to));
    meta.moods[name] = to.replace(/\\/g, '/');
  }
  const [a, b, p] = String(meta.version || '1.0.0').split('.').map(Number);
  meta.version = `${a || 1}.${b || 0}.${(p || 0) + 1}`;
  fs.writeFileSync(path.join(dest, 'character.json'), JSON.stringify(meta, null, 2));

  let zip = null;
  if (process.platform === 'win32') {
    zip = dest + '.zip';
    await new Promise(res => execFile('powershell', ['-NoProfile', '-Command', `Compress-Archive -Path '${dest.replace(/'/g, "''")}\\*' -DestinationPath '${zip.replace(/'/g, "''")}' -Force`], { windowsHide: true }, err => { if (err) zip = null; res(); }));
  }
  return { dir: dest, zip };
}
module.exports = { scan, run };
