// 插件记忆：插件写进她自己的记忆文件夹，聊天时带 brief，提到插件时整页带上；遗忘会一起清掉
const assert = require('assert'), fs = require('fs'), os = require('os'), path = require('path');
const { Memory } = require('../src/core/memory');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'plugmem-'));
const m = new Memory(root).load('xiaoke');

assert.deepStrictEqual(m.pluginNotes(), []);
assert.strictEqual(m.pluginText('随便聊聊'), '');

m.setPluginNote('spire', { title: '爬塔', brief: '玩过 3 局', keywords: ['杀戮尖塔'], sections: [{ title: '心得', items: ['构筑：多拿过牌', '战斗：先打小怪', ''] }] });
assert.ok(fs.existsSync(path.join(root, 'xiaoke', 'plugins', 'spire.json')), '存在她自己的记忆文件夹里');
let n = m.pluginNote('spire');
assert.deepStrictEqual(n.sections[0].items, ['构筑：多拿过牌', '战斗：先打小怪'], '空条目丢掉');

// 按栏目替换，别的栏目不动；空 items 删掉那一栏
m.setPluginNote('spire', { sections: [{ title: '最近几局', items: ['第 1 幕第 5 层倒下'] }] });
assert.strictEqual(m.pluginNote('spire').sections.length, 2);
m.setPluginNote('spire', { sections: [{ title: '最近几局', items: [] }] });
assert.deepStrictEqual(m.pluginNote('spire').sections.map(s => s.title), ['心得']);

// log：新的在最前，只留 max 条
for (let i = 1; i <= 5; i++) m.logPluginNote('live', '直播日记', `第 ${i} 场`, { max: 3, title: '直播' });
n = m.pluginNote('live');
assert.strictEqual(n.title, '直播');
assert.deepStrictEqual(n.sections[0].items, ['第 5 场', '第 4 场', '第 3 场']);

// 聊天时：每个插件带 brief（没写就带第一栏最新一条）；提到关键词时整页带上
let t = m.pluginText('今天天气不错');
assert.ok(t.includes('玩过 3 局') && !t.includes('先打小怪'), t);
assert.ok(t.includes('第 5 场') && !t.includes('第 4 场'), t);
t = m.pluginText('你玩杀戮尖塔玩得怎么样');
assert.ok(t.includes('先打小怪'), '提到关键词整页带上');
t = m.pluginText('爬塔最近如何');
assert.ok(t.includes('先打小怪'), '提到标题也算');
assert.ok(m.pluginText('爬塔', { cap: 20 }).length <= 25, '有总长度上限');

// 坏 id、超长内容
assert.strictEqual(m.setPluginNote('../x', { brief: 'a' }), null);
assert.strictEqual(m.pluginNote('../state'), null);
m.setPluginNote('big', { sections: [{ title: 'x', items: Array.from({ length: 200 }, (_, i) => 'y'.repeat(2000) + i) }] });
n = m.pluginNote('big');
assert.ok(n.sections[0].items.length <= 80 && n.sections[0].items[0].length <= 600);
m.removePluginNote('big');
assert.strictEqual(m.pluginNote('big'), null);

// 遗忘：插件记忆里带关键词的条目一起删
const out = m.forget([], ['小怪']);
assert.strictEqual(out.plugins, 1);
assert.deepStrictEqual(m.pluginNote('spire').sections[0].items, ['构筑：多拿过牌']);

// 换角色：各管各的
m.load('dafeiyu');
assert.deepStrictEqual(m.pluginNotes(), []);
m.load('xiaoke');
assert.strictEqual(m.pluginNotes().length, 2);

// 清空全部记忆：插件记忆也没了
m.clear();
assert.deepStrictEqual(m.pluginNotes(), []);

fs.rmSync(root, { recursive: true, force: true });
console.log('test-plugin-memory ok');
