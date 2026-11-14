// 用户自己的设定文件夹：人设和配音参数放在桌宠外面（比如一个私人仓库），不进角色包、不进开源仓库。
// 文件夹里放一个 desk-pet.json：
//   { "live": { "persona": ["persona/core.md", "persona/tiers/live.md"], "voice": { ... } } }
// persona 里的文件按顺序拼起来，直播时代替角色包里的人设；voice 留给配音用（原样交出去）。
// 路径都相对这个文件夹，跑到文件夹外面的不读。文件改了下次说话就用新的（看修改时间）。
const fs = require('fs');
const path = require('path');

const MANIFEST = 'desk-pet.json';
const MAX_FILE = 64 * 1024, MAX_TOTAL = 160 * 1024;

const inside = (root, p) => { const r = path.relative(root, p); return r && !r.startsWith('..') && !path.isAbsolute(r); };
const mtime = p => { try { return fs.statSync(p).mtimeMs; } catch { return -1; } };

// prev：上次的结果（文件都没改就直接还给你）
function readPack(dir, prev) {
  const root = path.resolve(String(dir || ''));
  const empty = error => ({ dir: root, text: '', files: [], voice: null, error, stamp: '' });
  const man = path.join(root, MANIFEST);
  if (!fs.existsSync(man)) return empty(`文件夹里没有 ${MANIFEST}`);
  let j;
  try { j = JSON.parse(fs.readFileSync(man, 'utf8')); } catch (e) { return empty(`${MANIFEST} 读不懂：${e.message}`); }
  const live = (j && j.live) || {};
  const list = (Array.isArray(live.persona) ? live.persona : []).map(String).filter(Boolean);
  const abs = list.map(f => path.resolve(root, f));
  const stamp = [mtime(man), ...abs.map(mtime)].join(',');
  if (prev && prev.dir === root && prev.stamp === stamp) return prev;
  const parts = [], files = [], bad = [];
  let total = 0;
  abs.forEach((p, i) => {
    if (!inside(root, p)) return bad.push(`${list[i]}（在文件夹外面）`);
    let t; try { t = fs.readFileSync(p, 'utf8'); } catch { return bad.push(`${list[i]}（读不到）`); }
    t = t.replace(/^﻿/, '').trim();
    if (t.length > MAX_FILE || total + t.length > MAX_TOTAL) return bad.push(`${list[i]}（太长）`);
    total += t.length; parts.push(t); files.push(list[i]);
  });
  const voice = live.voice && typeof live.voice === 'object' ? { ...live.voice } : null;
  // 配音参考音这类路径也限制在文件夹里，换成绝对路径交出去
  if (voice) for (const k of ['ref_audio']) if (voice[k]) { const p = path.resolve(root, String(voice[k])); voice[k] = inside(root, p) ? p : ''; }
  const error = !list.length ? `${MANIFEST} 里没写 live.persona` : bad.length ? `没读上：${bad.join('、')}` : '';
  return { dir: root, text: parts.join('\n\n'), files, voice, error, stamp };
}

module.exports = { readPack, MANIFEST };
