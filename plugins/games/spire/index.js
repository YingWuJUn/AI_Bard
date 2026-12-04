// 爬塔插件：连上《杀戮尖塔2》的模组（默认 STS2-Agent，可切回 STS2MCP），让角色玩游戏、当队友、出主意。
// 怎么玩见 game.js；和模组说话见 sts2agent.js / sts2.js；AlphaDefect 直觉见 intuition.js。
const makeGame = require('./game');

module.exports = function activate(api) {
  const game = makeGame(api);

  api.addMenuItem({ label: '爬塔', place: 'quick', order: 4, toggle: 'spire', click: () => game.open() });   // 完整菜单里一直有；「生活方式」页打开「右键显示爬塔」才在右键菜单里
  api.handle('open', () => { game.open(); return true; });
  api.handle('state', () => game.view());
  api.handle('start', () => game.start());
  api.handle('stop', () => game.stop());
  api.handle('ask', () => game.askNow());
  api.handle('follow', () => game.follow());
  api.handle('dismiss', () => game.dismiss());
  api.handle('say', ({ text } = {}) => game.say(text));
  api.handle('cfg', patch => game.setCfg(patch || {}));
  api.handle('test', () => game.test());
  api.handle('testIntuition', () => game.testIntuition());
  api.handle('notes', () => game.notes());
  api.handle('editNotes', patch => game.editNotes(patch));
  api.handle('undoNotes', () => game.undoNotes());
  api.handle('resetNotes', () => game.resetNotes());
  api.handle('enemyNotes', o => game.enemyNotes(o || {}));
  api.handle('removeEnemy', ({ key } = {}) => game.removeEnemy(key));
  api.handle('toolStatus', o => game.toolStatus(o || {}));
  api.handle('toolRemove', ({ name } = {}) => game.toolRemove(name));
  api.handle('research', ({ question } = {}) => game.research(question));
};
