// 插件加载（src/core/plugins.js）：一个插件装几个部件（plugin.json 的 parts）怎么加载、怎么停用。
// node scripts/test-plugins-load.js
const fs = require('fs'), path = require('path'), os = require('os');
const { Plugins } = require('../src/core/plugins');
let failed = 0; const check = (name, ok, extra) => { console.log((ok ? '通过 ' : '失败 ') + name + (ok || extra === undefined ? '' : `：${JSON.stringify(extra)}`)); if (!ok) failed++; };
const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'plugins-load-')), builtin = path.join(root, 'builtin'), user = path.join(root, 'user');
const put = (dir, files) => { for (const [f, text] of Object.entries(files)) { const full = path.join(dir, f); fs.mkdirSync(path.dirname(full), { recursive: true }); fs.writeFileSync(full, typeof text === 'string' ? text : JSON.stringify(text)); } };
const PART = "module.exports = api => { api.addMenuItem({ label: api.id }); api.addSettingsPage({ id: 'main', title: api.id, script: 'page.js' }); api.handle('ping', () => api.id); global.__loaded.push(api.id); };";
put(path.join(builtin, 'speech'), {
  'plugin.json': { id: 'speech', name: '语音', icon: 'mic', menu: '语音', parts: [
    { id: 'tts', name: '朗读', dir: 'tts', permissions: ['windows'] }, { id: 'voice', name: '语音助手', dir: 'voice', permissions: ['pets', 'nonsense'] }, { id: 'echo', name: 'Echo', dir: 'echo' },
    { id: 'out', name: '跑到外面', dir: '../solo' }, { id: '../x', name: 'id 不像样', dir: 'tts' }, { id: 'tts', name: '重名', dir: 'voice' }, { id: 'solo', name: '和别的插件重名', dir: 'echo' }, { id: 'speech', name: '和自己重名', dir: 'echo' }] },
  'tts/index.js': PART, 'tts/page.js': '', 'voice/index.js': PART, 'voice/page.js': '', 'echo/index.js': "module.exports = () => { throw new Error('坏了'); };",
});
put(path.join(builtin, 'solo'), { 'plugin.json': { id: 'solo', name: '单个' }, 'index.js': PART, 'page.js': '' });
// 用户文件夹里的外部插件写了 parts 也不算数（没信任，根本不加载）；它的 id 和自带插件的部件重名时，用户文件夹优先
put(path.join(user, 'ext'), { 'plugin.json': { id: 'ext', name: '外部', parts: [{ id: 'usage', name: 'x', dir: 'a' }] }, 'index.js': PART, 'a/index.js': PART });

function load(disabled) {
  global.__loaded = [];
  const mgr = new Plugins({ dirs: [user, builtin], builtinDir: builtin, reviewsFile: path.join(root, 'reviews.json'), settings: { get: () => ({ disabled, approved: [], allowExternal: false }) },
    makeApi: (p, m) => ({ id: p.id, name: p.name, dir: p.dir, group: p.group, addMenuItem: item => { m.menuItems.push(item); if (p.menu) m.menuGroup.set(item, p.menu); },
      addSettingsPage: ({ id, title }) => m.pages.push({ plugin: p.id, id: `${p.id}:${id}`, title, group: p.group || null }), handle: (k, fn) => { (m.rpc[p.id] = m.rpc[p.id] || {})[k] = fn; } }) });
  mgr.loadAll(); return mgr;
}
const by = (mgr, id) => mgr.loaded.find(p => p.id === id), part = (mgr, g, id) => by(mgr, g).parts.find(x => x.id === id);

{
  const m = load([]), sp = by(m, 'speech');
  check('部件只留写对了的（跑到外面的、id 不像样的、重名的都不要）', eq(sp.parts.map(x => x.id), ['tts', 'voice', 'echo']), sp.parts.map(x => x.id));
  check('部件各自加载，id 是部件自己的', eq(global.__loaded.sort(), ['solo', 'tts', 'voice']), global.__loaded);
  check('设置页、页面调用按部件 id 走，页面带着它属于哪个插件', eq(m.pages.map(p => [p.id, p.group && p.group.id]).sort(), [['solo:main', null], ['tts:main', 'speech'], ['voice:main', 'speech']]) && m.rpc.tts.ping() === 'tts' && !m.rpc.speech, m.pages);
  check('部件的菜单项记着分组名，单个插件的没有', m.menuItems.filter(i => m.menuGroup.get(i) === '语音').length === 2 && m.menuItems.length === 3);
  check('一个部件出错不连累别的，状态里说是哪个', part(m, 'speech', 'echo').status === '加载失败：坏了' && part(m, 'speech', 'tts').status === '已加载' && /Echo加载失败/.test(sp.status), sp.status);
  check('权限是几个部件的合起来（不认识的不算）', eq(sp.permissions.sort(), ['pets', 'windows']), sp.permissions);
  check('外部插件写了 parts 不算数，没信任就不加载', by(m, 'ext').parts === null && !by(m, 'ext').enabled && !global.__loaded.includes('ext') && !global.__loaded.includes('usage'));
}
{
  const m = load(['tts']);
  check('只停一个部件（以前单独停用过的插件，合并后照样是停的）', eq(global.__loaded.sort(), ['solo', 'voice']) && part(m, 'speech', 'tts').status === '已停用' && by(m, 'speech').enabled && !m.rpc.tts);
}
{
  const m = load(['speech']);
  check('整个停用', eq(global.__loaded, ['solo']) && !by(m, 'speech').enabled && by(m, 'speech').status === '已停用' && by(m, 'speech').parts.every(x => !x.enabled && x.status === '已停用'));
}
{
  const m = load(['tts', 'voice', 'echo']);
  check('部件全停了，整个也算停用', by(m, 'speech').status === '已停用');
}
// 用户文件夹里碰巧有个和自带插件组（里面分几个部件的）同名的外部插件：不让它把整组自带功能挤掉
{
  put(path.join(user, 'speech'), { 'plugin.json': { id: 'speech', name: '冒名的' }, 'index.js': PART });
  const m = load([]), sp = by(m, 'speech');
  check('和自带插件组同名的外部插件不加载，自带的那组还在', sp.builtin && sp.name === '语音' && eq(sp.parts.map(x => x.id), ['tts', 'voice', 'echo']) && m.loaded.filter(p => p.id === 'speech').length === 1 && global.__loaded.includes('tts'), [sp.name, global.__loaded]);
  fs.rmSync(path.join(user, 'speech'), { recursive: true, force: true });
}
// 自带的 7 个插件：id 和部件 id 不变（数据文件夹、设置页、插件记忆都跟着部件 id，改了用户的数据就对不上）
{
  const dir = path.join(__dirname, '..', 'plugins'), mgr = new Plugins({ dirs: [dir], builtinDir: dir, settings: { get: () => ({}) }, makeApi: () => ({}) });
  const all = mgr.scan().sort((a, b) => a.id.localeCompare(b.id));
  check('自带插件是这 7 个', eq(all.map(p => p.id), ['family', 'games', 'lifestyle', 'live', 'speech', 'studio', 'usage-stats']), all.map(p => p.id));
  const parts = Object.fromEntries(all.filter(p => p.parts).map(p => [p.id, p.parts.map(x => x.id)]));
  check('合并进去的部件 id 和原来的插件 id 一样', eq(parts, { family: ['multi-pet', 'character-maker'], games: ['trpg', 'spire', 'stardew'], speech: ['tts', 'voice', 'echo'] }), parts);
  check('每个部件的入口文件都在', all.filter(p => p.parts).every(p => p.parts.every(x => fs.existsSync(path.join(x.dir, x.main)))));
}

fs.rmSync(root, { recursive: true, force: true });
console.log(failed ? `\n${failed} 项失败` : '\n全部通过');
process.exit(failed ? 1 : 0);
