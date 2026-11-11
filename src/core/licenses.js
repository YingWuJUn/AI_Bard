// 角色包常用的开源（公开分享）协议。角色工坊存包时可以直接选，会写进 character.json 的 license 和包里的 LICENSE.md。
// 改编别人的包时，按原包的协议限制能选哪些（相同方式共享 → 只能用同一个；非商业 → 也要非商业）。
const CC = 'https://creativecommons.org/licenses';
const LICENSES = {
  'CC-BY-NC-SA-4.0': { name: 'CC BY-NC-SA 4.0', short: '署名 · 非商用 · 相同方式共享', url: `${CC}/by-nc-sa/4.0/deed.zh-hans`, nc: true, sa: true, open: true,
    points: ['可以转载、修改、做二次创作', '要署名（写明作者和出处）', '不能用于商业用途', '改编后的作品要用同样的协议发布'] },
  'CC-BY-NC-4.0': { name: 'CC BY-NC 4.0', short: '署名 · 非商用', url: `${CC}/by-nc/4.0/deed.zh-hans`, nc: true, open: true,
    points: ['可以转载、修改、做二次创作', '要署名（写明作者和出处）', '不能用于商业用途'] },
  'CC-BY-SA-4.0': { name: 'CC BY-SA 4.0', short: '署名 · 相同方式共享', url: `${CC}/by-sa/4.0/deed.zh-hans`, sa: true, open: true,
    points: ['可以转载、修改、做二次创作，商用也可以', '要署名（写明作者和出处）', '改编后的作品要用同样的协议发布'] },
  'CC-BY-4.0': { name: 'CC BY 4.0', short: '署名', url: `${CC}/by/4.0/deed.zh-hans`, open: true,
    points: ['可以转载、修改、做二次创作，商用也可以', '要署名（写明作者和出处）'] },
  'CC0-1.0': { name: 'CC0 1.0', short: '放弃权利（公有领域）', url: 'https://creativecommons.org/publicdomain/zero/1.0/deed.zh-hans', open: true,
    points: ['随便用，不用署名，商用也可以'] },
  personal: { name: '仅个人使用', short: '不公开分发', personal: true,
    points: ['只给自己用', '不允许转载、公开分发或者再改编后发布'] },
};
const DEFAULT = 'CC-BY-NC-SA-4.0';

// 从 character.json 的 license 字段或者 LICENSE.md 的文字里认出协议，认不出返回 null
function detect(meta, text = '') {
  const v = meta && typeof meta.license === 'string' ? meta.license.trim() : '';
  if (LICENSES[v]) return v;
  const s = `${v}\n${text}`.toUpperCase().replace(/[\s_]+/g, ' ');
  if (/CC0|PUBLIC ?DOMAIN|公有领域/.test(s)) return 'CC0-1.0';
  if (/BY-NC-SA/.test(s)) return 'CC-BY-NC-SA-4.0';
  if (/BY-NC(?!-)/.test(s)) return 'CC-BY-NC-4.0';
  if (/BY-SA/.test(s)) return 'CC-BY-SA-4.0';
  if (/CC BY(?![-\w])|CC-BY-4/.test(s)) return 'CC-BY-4.0';
  if (/仅供个人|仅个人|个人使用|ALL RIGHTS RESERVED|保留所有权利/.test(s)) return 'personal';
  return null;
}

// 改编 base 协议的包时能选哪些：{ allowed: [...], note }
function allowedFor(base) {
  const all = Object.keys(LICENSES);
  const L = base && LICENSES[base];
  if (!base) return { allowed: all, note: '' };
  if (L && L.personal) return { allowed: ['personal'], note: '原角色包只许个人使用，改出来的也只能自己用。' };
  if (!L) return { allowed: all, note: '原角色包没写明协议：自己用没问题，公开分享前先问问原作者。' };
  if (L.sa) return { allowed: [base], note: `原角色包是 ${L.name}（相同方式共享），改编后要用同一个协议。` };
  if (L.nc) return { allowed: all.filter(k => LICENSES[k].nc || LICENSES[k].personal), note: `原角色包是 ${L.name}（非商用），改编后也不能商用。` };
  return { allowed: all, note: `原角色包是 ${L.name}，记得署名原作者。` };
}

// 生成 LICENSE.md。basedOn：{ name, author, license } 改编自哪个包
function licenseText({ id, name, author, custom, basedOn }) {
  const who = String(author || '').trim() || '（未署名）';
  const L = LICENSES[id];
  const lines = [`# ${name}角色包许可`, ''];
  if (basedOn) {
    const B = LICENSES[basedOn.license];
    lines.push(`本角色包改编自「${basedOn.name}」${basedOn.author ? `（作者 ${basedOn.author}${B ? `，${B.name}` : ''}）` : B ? `（${B.name}）` : ''}。${basedOn.credits ? `原作署名：${basedOn.credits}。` : ''}原作部分的权利归原作者。`, '');
  }
  if (id === 'custom' || !L) lines.push(`作者：${who}`, '', String(custom || '').trim() || '（作者还没写授权说明）');
  else if (L.personal) lines.push(`角色包里的人设、台词和立绘由作者 ${who} 提供，仅供个人使用：`, '', ...L.points.map(p => `- ${p}`));
  else lines.push(`角色包里的人设、台词和立绘由作者 ${who} 提供，按 [${L.name}](${L.url}) 授权：`, '', ...L.points.map(p => `- ${p}`));
  lines.push('', '用 AI 画的图和写的文字，请同时遵守生成它们的模型服务的使用条款。', '');
  return lines.join('\n');
}

const label = id => (LICENSES[id] ? `${LICENSES[id].name}${LICENSES[id].short ? `（${LICENSES[id].short}）` : ''}` : id === 'custom' ? '自己写' : '没写明');

module.exports = { LICENSES, DEFAULT, detect, allowedFor, licenseText, label };
