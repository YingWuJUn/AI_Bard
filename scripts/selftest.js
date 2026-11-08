// 自检：不开窗口，用临时数据目录跑一遍聊天、判断、主动搭话、聊天改设置。
// 用法：node_modules\electron\dist\electron.exe scripts\selftest.js
const { app } = require('electron');
const path = require('path'); const os = require('os'); const fs = require('fs');
const { Settings } = require('../src/core/settings');
const { ModelHub } = require('../src/core/models');
const { Characters } = require('../src/core/character');
const { Memory } = require('../src/core/memory');
const { Brain } = require('../src/core/brain');

app.whenReady().then(async () => {
  const UD = fs.mkdtempSync(path.join(os.tmpdir(), 'xiaoke-selftest-'));
  const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
  const settings = new Settings(UD).load();
  // 连接和模型沿用正式设置（没有就全空，用来测"没设模型"的情况）
  try { const real = JSON.parse(fs.readFileSync(path.join(app.getPath('appData'), 'xiaoke-pet', 'settings.json'), 'utf8')); settings.apply({ providers: real.providers || [], models: real.models }, { record: false }); } catch {}
  settings.apply({ 'autoGen.images': process.argv.includes('--gen') });
  log('连接', (settings.get('providers') || []).map(p => `${p.id}(${p.type})`).join(' '), '模型', JSON.stringify(settings.get('models')));
  const models = new ModelHub(settings, path.join(UD, 'work'));
  const characters = new Characters(path.join(__dirname, '..', 'characters'), path.join(UD, 'characters'), path.join(UD, 'learned'));
  characters.load('xiaoke');
  const memory = new Memory(path.join(UD, 'memory')).load('xiaoke');
  const brain = new Brain({ settings, models, characters, memory, dataDir: UD });
  brain.on('generating', n => log('开始画', n)); brain.on('generated', d => log('画好了', JSON.stringify(d))); brain.on('generate-failed', d => log('画图失败', d.error));
  const t = async (name, fn) => { const s = Date.now(); try { const r = await fn(); log(`OK ${name} (${((Date.now() - s) / 1000).toFixed(1)}s)`, JSON.stringify(r)); } catch (e) { log(`FAIL ${name}`, e.message); } };
  for (const p of settings.get('providers') || []) {
    const { a, options } = models.resolve(p.id);
    if (a.judge) await t('连接 ' + p.id, () => a.judge({ state: '用户说：早上好', questions: { greet: { type: 'noul', instructions: '这是问候吗？' }, kind: { type: 'choice', instructions: '这句话属于哪类？', options: ['问候', '提问', '抱怨'] } }, options }));
    await t('模型列表 ' + p.id, async () => { const r = await models.listModels(p.id); return { suggested: r.suggested, live: r.live.length }; });
  }
  await t('judge', () => models.judge('用户说：早上好', { greet: { type: 'noul', instructions: '这是问候吗？' } }));
  await t('chat 1', () => brain.chat('今天加班到现在，好累'));
  await t('chat 2', () => brain.chat('叫我鹦鹉就行'));
  await t('chat 设置', () => brain.chat('把你自己调大一点，然后把整点报时关掉'));
  log('设置后', settings.get('scale'), settings.get('hourlyChime'));
  await t('chat 换模型', () => brain.chat('把聊天模型换成 Claude 的 sonnet'));
  log('待确认', JSON.stringify(brain.pendingConfirm));
  await t('idleTalk', () => brain.idleTalk({ sysIdle: 10, minutesSinceTalk: 30 }));
  log('重点记忆', memory.coreText());
  if (process.argv.includes('--review')) {
    const { Reflector } = require('../src/core/reflect');
    const r = new Reflector({ settings, models, memory, brain });
    await t('审视自身', () => r.run({ manual: true }));
    log('审视后重点记忆', memory.coreText()); log('压缩记忆', memory.data.compressed); log('性格申请', JSON.stringify(memory.data.patches));
  }
  if (process.argv.includes('--gen')) await t('画差分', () => brain.generateMood('吃西瓜', 'happily eating a slice of watermelon, holding it with both hands, lute on her back'));
  log('数据目录', UD);
  app.quit();
});
