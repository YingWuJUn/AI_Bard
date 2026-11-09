// 工坊接口（决策 #82）：先只留接口，工坊本身以后再做。
// 设置里 workshop.submitUrl 是投稿页地址（打算用公开 GitHub 仓库的 Issue 投稿表单，比如
// https://github.com/<用户>/<仓库>/issues/new?template=submit.yml）。没填就不显示任何投稿按钮。
// 投稿 = 打开投稿页并预先填好标题和说明，再打开角色包所在的文件夹，用户把 zip 拖进表单提交。软件不存任何账号密码。
const KINDS = { character: '角色包', plugin: '插件' };

function enabled(settings) { const u = String((settings.get('workshop') || {}).submitUrl || '').trim(); return /^https:\/\//i.test(u) ? u : ''; }

// 拼投稿页链接：在原地址后面加 title 和 body 参数（GitHub 的新建 Issue 页认这两个参数）
function submitLink(base, { kind = 'character', id = '', name = '', description = '', version = '' } = {}) {
  const u = new URL(base), k = KINDS[kind] || kind;
  u.searchParams.set('title', `[${k}] ${name || id}`);
  u.searchParams.set('body', [`类型：${k}`, `id：${id}`, version ? `版本：${version}` : '', description ? `介绍：${description}` : '', '', `（把${k}的 zip 拖到这里。记得包里带 LICENSE.md 写清授权，二次创作要写明原作。）`].filter(x => x !== '').join('\n'));
  return u.href;
}

module.exports = { KINDS, enabled, submitLink };
