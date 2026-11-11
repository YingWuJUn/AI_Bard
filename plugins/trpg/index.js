// 跑团插件：开跑团窗口、导入模组。一局怎么跑见 table.js，骰子和规则见 coc7.js。
const fs = require('fs');
const path = require('path');
const makeTable = require('./table');

module.exports = function activate(api) {
  const table = makeTable(api);
  let staged = null;   // 选好还没开团的模组：{ name, text }

  api.addMenuItem({ label: '跑团', place: 'quick', order: 3, click: () => table.open() });
  api.handle('open', () => { table.open(); return true; });
  api.handle('state', () => ({ ...table.view(), staged: staged && { name: staged.name, size: staged.text.length } }));
  api.handle('new', opts => {
    const o = { ...(opts || {}) };
    if (o.useModule && staged) { o.source = staged.text; o.sourceName = staged.name; }
    const r = table.newGame(o);
    if (r.ok && o.useModule) staged = null;
    return r.ok ? table.view() : r;
  });
  api.handle('say', ({ text } = {}) => { const r = table.userSay(text); return r.ok ? table.view() : r; });
  api.handle('skip', () => table.skip());
  api.handle('roll', ({ index } = {}) => table.rollPending(Number(index)));
  api.handle('pause', ({ on } = {}) => table.pause(on));
  api.handle('end', () => table.end());
  api.handle('load', ({ id } = {}) => table.load(id));
  api.handle('resume', ({ id } = {}) => table.resume(id));
  api.handle('cfg', patch => table.setCfg(patch || {}));
  // 选一份模组（.txt / .md），开新的一局时交给 KP
  api.handle('pickModule', async () => {
    const f = await api.pickFile({ title: '选一份模组（文本或 Markdown）', filters: [{ name: '模组', extensions: ['txt', 'md', 'markdown'] }] });
    if (!f) return null;
    const st = fs.statSync(f); if (st.size > 2e6) return { error: '文件太大了（超过 2MB），挑重要的部分另存一份吧' };
    staged = { name: path.basename(f), text: fs.readFileSync(f, 'utf8') };
    return { name: staged.name, size: staged.text.length };
  });
  api.handle('dropModule', () => { staged = null; return true; });
};
