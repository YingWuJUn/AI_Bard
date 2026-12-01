// 星露谷插件：让桌面上的角色自己玩《星露谷物语》（要装 SMAPI 和 mods/StardewAgentBridge 模组）。
const makeGame = require('./game');

module.exports = function activate(api) {
  const game = makeGame(api);
  api.addMenuItem({ label: '星露谷', place: 'quick', order: 5, toggle: 'stardew', click: () => game.open() });   // 完整菜单里一直有；「生活方式」页打开「右键显示星露谷」才在右键菜单里
  api.handle('open', () => { game.open(); return true; });
  api.handle('state', () => game.view());
  api.handle('start', () => game.start());
  api.handle('stop', () => game.stop());
  api.handle('say', ({ text } = {}) => game.say(text));
  api.handle('cfg', patch => game.setCfg(patch || {}));
  api.handle('test', () => game.test());
  api.handle('editNotes', ({ lessons } = {}) => game.editNotes(lessons));
};
