// 一个桌宠：自己的设置、模型、角色包、记忆、大脑、审视，加上它的窗口。
const path = require('path');
const ctx = require('./ctx');
const { ModelHub } = require('../core/models');
const { Characters } = require('../core/character');
const { Memory } = require('../core/memory');
const { Brain } = require('../core/brain');
const { Reflector } = require('../core/reflect');
const { ScopedSettings } = require('../core/profiles');
const { createPetWindow, setScale } = require('./windows');
const { send } = ctx;

function createPetInstance(id) {
  const UD = ctx.UD(), isMain = id === 'main';
  const st = isMain ? ctx.settings : new ScopedSettings(ctx.settings, ctx.profiles, id);
  const pet = { id, isMain, settings: st };
  pet.profile = () => (isMain ? null : ctx.profiles.get(id));
  pet.models = new ModelHub(st, isMain ? path.join(UD, 'work') : path.join(UD, 'work', 'pets', id));
  // 用量：插件监听 usage 事件就能统计（每个桌宠、每个连接、每个模型）
  pet.models.on('usage', u => ctx.plugins.emit('usage', { ...u, pet: id, petName: pet.name() }));
  // Claude API 额度用完、换成了 Claude Code 订阅：插件（比如爬塔的记录）可以监听 model-fallback 告诉用户
  pet.models.on('fallback', f => { console.log(`[models] ${f.from} 额度用完，换成 ${f.to}`); ctx.plugins.emit('model-fallback', { ...f, pet: id, petName: pet.name() }); });
  pet.characters = new Characters(path.join(ctx.ROOT, 'characters'), path.join(UD, 'characters'), path.join(UD, 'learned'));
  pet.characters.load(st.get('character'));
  pet.memory = new Memory(isMain ? path.join(UD, 'memory') : path.join(UD, 'memory', 'profiles', id)).load(pet.characters.current.id);
  pet.name = () => (!isMain && pet.profile() && pet.profile().name) || pet.characters.current.name;
  pet.brain = new Brain({ settings: st, models: pet.models, characters: pet.characters, memory: pet.memory, dataDir: UD, displayName: isMain ? null : () => pet.profile() && pet.profile().name });
  pet.reflector = new Reflector({ settings: st, models: pet.models, memory: pet.memory, brain: pet.brain });
  // 说一句话（气泡）。插件会收到 'said' 事件（朗读插件用它把气泡读出来）
  pet.say = (text, mood, ms, action) => { send(pet.win, 'pet:show', { text, mood, ms, action }); try { ctx.plugins.emit('said', { pet: id, text: String(text || ''), system: !!action }); } catch {} };
  pet.refreshSettings = () => send(pet.settingsWin, 'settings:changed', null);

  const { brain, reflector, memory, characters } = pet;
  brain.on('chatted', () => reflector.maybeRun());
  reflector.on('start', pet.refreshSettings);
  reflector.on('done', b => { pet.refreshSettings(); if (b.requests) pet.say('我最近好像变了一点，想跟你商量一下', undefined, 15000, 'growth'); });
  reflector.on('failed', pet.refreshSettings);
  brain.on('generating', name => pet.say(`我去给自己画一张「${name}」的表情`, undefined, 4000));
  brain.on('generated', ({ name, pending }) => {
    for (const p of ctx.pets.values()) if (p.characters.current.id === characters.current.id) { if (p !== pet) p.characters.load(p.characters.current.id); send(p.win, 'character', p.characters.view()); }
    pet.say(pending ? `「${name}」画好了，在设置里等你审核` : `「${name}」画好了`, pending ? undefined : name, 5000);
    pet.refreshSettings();
  });
  brain.on('generate-failed', ({ name }) => pet.say(`「${name}」没画成，下次再试`, undefined, 4000));
  brain.on('reply', d => ctx.plugins.emit('reply', { ...d, pet: id }));
  brain.on('mood', d => send(pet.win, 'pet:mood', d));   // 回话之后才挑好的表情 { mood, text }：气泡里还是那段话就换上
  brain.on('forgot', d => ctx.plugins.emit('forget', { ...d, pet: id }));
  st.on('change', (s, changes) => {
    const paths = changes.map(c => c.path);
    if (!pet.win || pet.win.isDestroyed()) return;
    if (paths.every(p => p === 'x' || p === 'y')) return;  // 只是挪了位置，不用通知窗口
    if (paths.includes('scale')) setScale(pet, s.scale);
    if (paths.includes('alwaysOnTop')) pet.win.setAlwaysOnTop(s.alwaysOnTop, 'screen-saver');
    if (paths.includes('character')) { characters.load(s.character); memory.load(characters.current.id); send(pet.win, 'character', characters.view()); }
    send(pet.win, 'settings', s);
    pet.refreshSettings();
    if (pet.chatWin && !pet.chatWin.isDestroyed()) pet.chatWin.setTitle(`和${pet.name()}聊天`);
  });
  pet.daily = () => { try { memory.purgeArchive(st.get('memory').archiveDays); reflector.maybeRun(); } catch (e) { console.error(e); } };
  ctx.pets.set(id, pet);
  createPetWindow(pet);
  return pet;
}

// 她画的表情、攒的台词按角色包存，同一个包的桌宠共用，改了要一起刷新
function reloadPack(charId) { for (const p of ctx.pets.values()) if (p.characters.current.id === charId) { p.characters.load(charId); send(p.win, 'character', p.characters.view()); } }

module.exports = { createPetInstance, reloadPack };
