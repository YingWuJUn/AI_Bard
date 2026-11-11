// 跑团插件：开跑团窗口、导入模组、改调查员卡。一局怎么跑见 table.js，骰子和规则见 coc7.js，模组转换见 importer.js。
const makeTable = require('./table');

module.exports = function activate(api) {
  const table = makeTable(api);

  api.addMenuItem({ label: '跑团', place: 'quick', order: 3, toggle: 'trpg', click: () => table.open() });   // 托盘 / 菜单栏的完整菜单里一直有；「生活方式」页打开「右键显示跑团」才在右键菜单里（简洁右键菜单）
  api.handle('open', () => { table.open(); return true; });
  api.handle('state', () => table.view());
  api.handle('new', opts => { const r = table.newGame(opts || {}); return r.ok ? table.view() : r; });
  api.handle('say', ({ text } = {}) => { const r = table.userSay(text); return r.ok ? table.view() : r; });
  api.handle('skip', () => table.skip());
  api.handle('roll', ({ index } = {}) => table.rollPending(Number(index)));
  api.handle('act', ({ kind } = {}) => { try { return table.userAction(kind === 'luck' ? 'luck' : 'push'); } catch (e) { return { ok: false, text: e.message }; } });
  api.handle('sheet', patch => { try { return table.editSheet(patch || {}); } catch (e) { return { ok: false, text: e.message }; } });
  api.handle('pause', ({ on } = {}) => table.pause(on));
  api.handle('end', () => table.end());
  api.handle('load', ({ id } = {}) => table.load(id));
  api.handle('resume', ({ id } = {}) => table.resume(id));
  api.handle('cfg', patch => table.setCfg(patch || {}));
  api.handle('ready', () => table.ready());
  api.handle('redo', () => { try { return table.redo(); } catch (e) { return { ok: false, text: e.message }; } });
  // 导出记录：存成 Markdown，用系统默认的程序打开
  api.handle('export', ({ id } = {}) => { try { const f = table.exportMd(id); api.openPath(f); return { ok: true, file: f }; } catch (e) { return { ok: false, text: e.message }; } });

  // 模组：选一个 .zip（或 Word / PDF / txt / md / 网页），转成 Markdown 存进同步文件夹，以后开团直接选
  api.handle('pickModule', async () => {
    const f = await api.pickFile({ title: '选一个模组（.zip，或者 Word / PDF / 文本 / Markdown / 网页）', filters: [{ name: '模组', extensions: ['zip', 'docx', 'pdf', 'txt', 'md', 'markdown', 'html', 'htm'] }] });
    if (!f) return null;
    try { return { ok: true, module: await table.importModule(f) }; } catch (e) { return { ok: false, text: e.message }; }
  });
  api.handle('importModule', async ({ path: f } = {}) => { try { return { ok: true, module: await table.importModule(String(f)) }; } catch (e) { return { ok: false, text: e.message }; } });
  api.handle('modules', () => table.modules());
  api.handle('removeModule', ({ id } = {}) => table.removeModule(id));
  // 打开转好的 Markdown 看看（用系统默认的程序）
  api.handle('openModule', ({ id } = {}) => { const d = table.moduleDir(id); api.openPath(require('path').join(d, 'module.md')); return true; });
};
