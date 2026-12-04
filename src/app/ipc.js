// 窗口发来的消息。每个窗口都属于某个桌宠，按发消息的窗口找到是谁。
const { powerMonitor, shell, dialog } = require('electron');
const workshop = require('../core/workshop');
const path = require('path');
const fs = require('fs');
const ctx = require('./ctx');
const adapters = require('../core/adapters');
const exporter = require('../core/export');
const { clearEnvCache } = require('../core/env');
const { cancelMove } = require('./move');
const { openChat, openSettings } = require('./windows');
const { buildMenu } = require('./menu');
const { reloadPack } = require('./pet');
const { settingsPayload } = require('./settings-payload');
const { send } = ctx;
const { toTransparentPng } = require('../core/imagetools');

const P = fn => (e, ...a) => fn(ctx.petOf(e), ...a);
// 都经过 ctx.handle / ctx.on：先检查发消息的窗口（见 ctx.senderInfo），再找到它属于哪个桌宠
const H = (ch, fn) => ctx.handle(ch, P(fn));
const O = (ch, fn) => ctx.on(ch, P(fn));

function registerPetIpc() {
  H('init', pet => ({ character: pet.characters.view(), settings: pet.settings.get(), isMain: pet.isMain, name: pet.name(), hushed: !!(ctx.hush && ctx.hush.size) }));
  O('set-ignore', (pet, v) => pet.win && !pet.win.isDestroyed() && pet.win.setIgnoreMouseEvents(v, { forward: true }));
  O('pet-state', (pet, st) => { pet.rendererState = st; });
  O('drag', (pet, { dx, dy }) => { cancelMove(pet); ctx.plugins.emit('dragged', { pet: pet.id }); const w = pet.win; if (!w || w.isDestroyed()) return; const [x, y] = w.getPosition(); w.setPosition(x + dx, y + dy); });
  O('menu', pet => buildMenu(pet).popup({ window: pet.win }));
  O('open-chat', pet => openChat(pet));
  O('open-settings', (pet, page) => openSettings(pet, page));
  O('bubble-action', (pet, a) => { if (a === 'growth') openSettings(pet, 'growth'); if (a === 'conn') openSettings(pet, ctx.settings.get('providers').length ? 'models' : 'conn'); });
  ctx.handle('idle-time', () => powerMonitor.getSystemIdleTime());
  // 免打扰时不自言自语（不调用模型）
  H('idle-talk', async (pet, c) => {
    if (ctx.isQuiet && ctx.isQuiet()) return null;
    const r = await pet.brain.idleTalk(c);
    if (r && r.say) ctx.plugins.emit('said', { pet: pet.id, text: String(r.say), idle: true });
    return r;
  });
}

function registerChatIpc() {
  H('chat:history', pet => { const c = pet.characters.current, v = pet.characters.view(); return { name: pet.name(), avatar: v.moods[c.states.idle], history: pet.memory.recent(40) }; });
  // 聊天：聊天窗、快速提问框、把东西拖到她身上都走这里。atts 是拖进来 / 粘贴的图片和文件（见 renderer/attach.js）
  const talk = async (pet, fn) => {
    send(pet.win, 'pet:think', true);
    let r; try { r = await fn(); } finally { send(pet.win, 'pet:think', false); }
    if (r.say && r.say.length) pet.say(r.say.join('\n'), r.mood, Math.min(15000, 3000 + r.say.join('').length * 250));
    // 别的窗口（聊天窗 / 快速提问框）也刷新一下聊天记录
    for (const w of [pet.chatWin, pet.isMain ? ctx.quickWin : null]) send(w, 'chat:changed', null);
    return r;
  };
  H('chat:send', async (pet, text, atts) => {
    text = String(text || '').slice(0, 20000);
    ctx.plugins.emit('chat', { text, pet: pet.id });
    return talk(pet, () => pet.brain.chat(text, { attachments: Array.isArray(atts) ? atts : [] }));
  });
  H('chat:regen', pet => talk(pet, () => pet.brain.regenerate()));
  H('chat:undo', pet => { const r = pet.brain.undoLast(); for (const w of [pet.chatWin, pet.isMain ? ctx.quickWin : null]) send(w, 'chat:changed', null); return r; });
  H('chat:confirm', (pet, ok) => { const r = pet.brain.confirm(ok); pet.say(r.say.join('\n'), r.mood); return r; });
}

function registerSettingsIpc() {
  const settings = ctx.settings;
  H('settings:get', pet => settingsPayload(pet));
  H('settings:set', (pet, patch) => pet.settings.apply(patch));
  H('settings:undo', pet => pet.settings.undo());
  // 一键套用预设：重新按现在的连接算一遍再写，绘图模型已经选了的不动
  H('settings:preset', (pet, key) => {
    const m = (settingsPayload(pet).presets.find(x => x.key === key) || {}).models; if (!m) return settingsPayload(pet);
    const patch = {}, cur = pet.settings.get('models');
    for (const [r, v] of Object.entries(m)) if (r !== 'image' || !(cur.image && cur.image.adapter)) patch[`models.${r}`] = v;
    if (Object.keys(patch).length) pet.settings.apply(patch);
    return settingsPayload(pet);
  });
  H('settings:test', async (pet, role) => { clearEnvCache(); try { return { ok: true, text: await pet.models.test(role) }; } catch (e) { return { ok: false, text: e.message }; } });
  H('providers:add', (pet, type) => {
    const a = adapters.get(type); if (!a) return settingsPayload(pet);
    const list = settings.get('providers') || [], id = type + '-' + Date.now().toString(36).slice(-4);
    const options = adapters.defaults(a), preset = a.PRESETS && a.PRESETS[options.preset];
    const patch = { providers: [...list, { id, type, name: preset ? preset.label : a.name, options }] };
    // 第一个能聊天/画图的连接：自动用上，新用户加完连接就能说话
    const first = a.modelsFor ? a.modelsFor(options) : (a.models || []), mdl = { adapter: id, model: first[0] || '' };
    const cur = settings.get('models'), has = r => cur[r].adapter && list.some(p => p.id === cur[r].adapter);
    if (a.kinds.includes('llm')) for (const r of ['chat', 'idle']) if (!has(r)) patch[`models.${r}`] = mdl;
    const imgs = a.imageModelsFor ? a.imageModelsFor(options) : a.imageModels || [];
    if (a.kinds.includes('image') && !has('image')) patch['models.image'] = { adapter: id, model: imgs[0] || '' };
    // 判断模型：加了 JEV 这种专门的判断连接，就默认用它（用户 2026-11-14：「判断模型的下拉框应该默认选用判断模型」）；
    // 原来判断模型选的是能聊天的大模型（贵）也换成它，原来已经是专门的判断连接就不动
    const judgeOnly = id2 => { const p = list.find(x => x.id === id2), x = p && adapters.get(p.type); return !!(x && x.kinds.includes('judge') && !x.kinds.includes('llm')); };
    if (a.kinds.includes('judge') && (!has('judge') || (!a.kinds.includes('llm') && !judgeOnly(cur.judge.adapter)))) patch['models.judge'] = mdl;
    settings.apply(patch);
    return settingsPayload(pet);
  });
  H('providers:update', (pet, { id, name, options }) => {
    const list = (settings.get('providers') || []).map(p => p.id === id ? { ...p, ...(name != null ? { name } : {}), options: { ...p.options, ...(options || {}) } } : p);
    settings.apply({ providers: list }); return settingsPayload(pet);
  });
  H('providers:remove', (pet, id) => {
    const patch = { providers: (settings.get('providers') || []).filter(p => p.id !== id) };
    for (const [role, cfg] of Object.entries(settings.get('models'))) if (cfg.adapter === id) patch[`models.${role}`] = { adapter: '', model: '' };
    settings.apply(patch);
    // 档案里用到这个连接的模型改回跟随主角色
    let dirty = false;
    for (const pr of ctx.profiles.list()) for (const [r, c] of Object.entries(pr.models || {})) if (c && c.adapter === id) { delete pr.models[r]; dirty = true; }
    if (dirty) { ctx.profiles.save(); ctx.refreshAllSettings(); }
    return settingsPayload(pet);
  });
  H('providers:test', async (pet, id) => {
    clearEnvCache();
    try {
      const { a, options } = pet.models.resolve(id);
      if (a.judge) { const r = await a.judge({ state: '用户说：早上好', questions: { greet: { type: 'noul', instructions: '这是问候吗？' } }, options }); return { ok: true, text: `能用。"早上好"是问候的概率：${Math.round(Number(r.greet) * 100)}%` }; }
      if (!a.chat) return { ok: true, text: '这个连接只能画图，画图会消耗额度，请从「自动生成」里手动生成一张来测试' };
      const model = (a.modelsFor ? a.modelsFor(options) : a.models)[0];
      return { ok: true, text: await a.chat({ system: '用一句很短的中文打个招呼。', messages: [{ role: 'user', content: '你好' }], model, options, workDir: path.join(ctx.UD(), 'work', 'test') }) };
    } catch (e) { return { ok: false, text: e.message }; }
  });
  // 在设置里填 key：加密存在本机（core/keystore.js）。key 只进不出，页面上只看得到「存过没有」
  H('keys:set', (pet, { name, value } = {}) => { if (!ctx.keys) throw new Error('还没准备好'); ctx.keys.set(String(name || ''), value); clearEnvCache(); return settingsPayload(pet); });
  H('keys:remove', (pet, name) => { if (ctx.keys) ctx.keys.remove(String(name || '')); clearEnvCache(); return settingsPayload(pet); });
  H('providers:models', async (pet, id) => { clearEnvCache(); try { return await pet.models.listModels(id); } catch { return { suggested: [], live: [], failed: true }; } });
  H('settings:approve', (pet, name) => { pet.characters.approvePending(name); reloadPack(pet.characters.current.id); return settingsPayload(pet); });
  H('settings:remove-mood', (pet, { name, pending }) => { pet.characters.removeMood(name, { pending }); reloadPack(pet.characters.current.id); return settingsPayload(pet); });
  H('settings:remove-line', (pet, { category, text }) => { pet.characters.removeLine(category, text); reloadPack(pet.characters.current.id); return settingsPayload(pet); });
  H('settings:gen-mood', async (pet, { name, desc }) => pet.brain.generateMood(name, desc, { manual: true }));
  // 「她的图片」：换图、加图、重画、恢复原图、改状态用哪张。改动都存在 learned 里，角色包本身不动
  const pickImage = async (pet, title) => { const r = await dialog.showOpenDialog(pet.settingsWin, { title, properties: ['openFile'], filters: [{ name: '图片', extensions: ['png', 'jpg', 'jpeg', 'webp'] }] }); return r.canceled ? null : r.filePaths[0]; };
  const useImage = (pet, name, src) => {
    const c = pet.characters.current, slug = Date.now().toString(36), tmp = path.join(c.learnedDir, 'sprites', `${slug}-in${path.extname(src).toLowerCase() || '.png'}`), out = path.join(c.learnedDir, 'sprites', `${slug}.png`);
    fs.copyFileSync(src, tmp);
    try { toTransparentPng(tmp, out); } finally { fs.rmSync(tmp, { force: true }); }
    pet.characters.addMood(name, out); reloadPack(c.id);
  };
  const moodName = n => { n = String(n || '').trim().slice(0, 20); if (!n) throw new Error('先写个名字'); return n; };
  H('settings:mood-replace', async (pet, { name }) => { if (!pet.characters.current.moods[name]) throw new Error('没有这张图'); const f = await pickImage(pet, `选「${name}」用的图`); if (f) useImage(pet, name, f); return settingsPayload(pet); });
  H('settings:mood-add', async (pet, { name }) => { name = moodName(name); if (pet.characters.current.moods[name]) throw new Error(`已经有「${name}」了，要换图就点那张的「换成我的图」`); const f = await pickImage(pet, `选「${name}」的图`); if (f) useImage(pet, name, f); return settingsPayload(pet); });
  H('settings:mood-redraw', async (pet, { name, hint, pending }) => {
    const r = await pet.brain.generateMood(moodName(name), String(hint || '').trim() || name, { manual: true, pending: !!pending });
    if (!r.ok) throw new Error(r.error || '没画成'); reloadPack(pet.characters.current.id); return settingsPayload(pet);
  });
  H('settings:mood-restore', (pet, { name }) => { const m = pet.characters.current.moods[name]; if (m && m.pack && !m.builtin) { pet.characters.removeMood(name); reloadPack(pet.characters.current.id); } return settingsPayload(pet); });
  H('settings:mood-state', (pet, { state, name }) => { pet.characters.setState(String(state), name || null); reloadPack(pet.characters.current.id); return settingsPayload(pet); });
  H('export:scan', (pet, o) => exporter.scan({ characters: pet.characters, models: pet.models, patches: pet.memory.approvedPatches(), strong: !!(o && o.strong) }));
  H('export:run', async (pet, { selected, version }) => {
    const r = await dialog.showOpenDialog(pet.settingsWin, { title: '选择导出到哪个文件夹', properties: ['openDirectory', 'createDirectory'] });
    if (r.canceled || !r.filePaths[0]) return null;
    const out = await exporter.run({ characters: pet.characters, patches: pet.memory.approvedPatches(), outDir: r.filePaths[0], selected, version });
    shell.showItemInFolder(out.zip || out.dir);
    return out;
  });
  // 投稿到工坊：打开投稿页（预填标题和说明）并打开要拖的文件所在文件夹
  H('workshop:submit', (pet, info = {}) => {
    const base = workshop.enabled(ctx.settings); if (!base) return false;
    shell.openExternal(workshop.submitLink(base, info));
    if (info.file) shell.showItemInFolder(String(info.file));
    return true;
  });
  O('open-folder', (pet, which) => {
    const UD = ctx.UD(), map = { plugins: path.join(UD, 'plugins'), characters: path.join(UD, 'characters'), learned: pet.characters.current.learnedDir, data: UD };
    if (!map[which]) return;
    fs.mkdirSync(map[which], { recursive: true }); shell.openPath(map[which]);
  });
}

function registerMemoryIpc() {
  H('memory:clear', pet => { pet.memory.clear(); return settingsPayload(pet); });
  H('memory:core-add', (pet, { section, text }) => { pet.memory.addCore(section, text, { by: 'user' }); return settingsPayload(pet); });
  H('memory:core-edit', (pet, { id, text, section }) => { pet.memory.updateCore(id, text, { by: 'user', section }); return settingsPayload(pet); });
  H('memory:core-remove', (pet, id) => { pet.memory.removeCore(id, { by: 'user' }); return settingsPayload(pet); });
  H('memory:undo', (pet, id) => { pet.memory.undoChange(id); return settingsPayload(pet); });
  H('memory:entry-remove', (pet, e) => { pet.memory.removeEntry({ t: Number(e && e.t), content: String((e && e.content) ?? '') }); send(pet.chatWin, 'chat:changed', null); return settingsPayload(pet); });
  H('memory:compressed-set', (pet, text) => { pet.memory.setCompressed(text); return settingsPayload(pet); });
  // 插件记忆：整页删掉，或者删一栏里的一条
  H('memory:plugin-remove', (pet, id) => { pet.memory.removePluginNote(String(id || '')); return settingsPayload(pet); });
  H('memory:plugin-item-remove', (pet, { id, section, text } = {}) => {
    const n = pet.memory.pluginNote(String(id || '')), sec = n && n.sections.find(s => s.title === section);
    if (sec) pet.memory.setPluginNote(n.id, { sections: [{ title: sec.title, items: sec.items.filter(x => x !== text) }] });
    return settingsPayload(pet);
  });
  H('memory:review', async pet => { try { const b = await pet.reflector.run({ manual: true }); return { ok: true, brief: b }; } catch (e) { return { ok: false, text: e.message }; } });
  // 按日期看：还没审视的日记和归档都算（同一天两边都有就合在一起按时间排）；不带日期返回有记录的日期
  const uniq = list => { const seen = new Set(); return list.filter(m => { const k = `${m.t}|${m.role}|${m.content}`; if (seen.has(k)) return false; seen.add(k); return true; }); };
  H('memory:archive', (pet, { day, q } = {}) => q ? pet.memory.searchArchive(q) : day ? uniq([...pet.memory.readDiary(day), ...pet.memory.readArchive(day)]).sort((a, b) => (a.t || 0) - (b.t || 0))
    : [...new Set([...pet.memory.diaryDays(), ...pet.memory.archiveDays()])].sort().reverse());
  H('growth:decide', (pet, { id, status, to }) => { pet.memory.decide(id, status, to); return settingsPayload(pet); });
  H('growth:restore', pet => { pet.memory.restoreOriginal(); return settingsPayload(pet); });
}

function registerPluginIpc() {
  // 勾选/取消插件。外部插件勾选 = 信任：必须审过、文件没改；高风险要带 confirmHigh
  ctx.handle('plugin:toggle', (_e, { id, enabled, confirmHigh } = {}) => {
    const settings = ctx.settings, d = new Set(settings.get('plugins').disabled), ok = new Set(settings.get('plugins').approved || []);
    const p = ctx.plugins.loaded.find(x => x.id === id);
    if (enabled && p && !p.builtin) {
      if (!settings.get('plugins').allowExternal) return { ok: false, error: '要先打开上面的「允许运行外部插件」' };
      const r = ctx.plugins.trust(id, { confirmHigh }); if (!r.ok) return r; ok.add(id);
    }
    enabled ? d.delete(id) : d.add(id);
    settings.apply({ 'plugins.disabled': [...d], 'plugins.approved': [...ok] }); return { ok: true, text: '重启后生效' };
  });
  // 让 AI 审查一个外部插件（用主角色的语言模型和判断模型）
  ctx.handle('plugin:review', async (e, arg) => {
    const { id, strong } = arg && typeof arg === 'object' ? arg : { id: arg };
    try { await ctx.plugins.review(id, ctx.main().models, { strong: !!strong }); return { ok: true, data: settingsPayload(ctx.petOf(e)) }; }
    catch (err) { return { ok: false, error: err.message }; }
  });
  // 插件设置页调用插件自己的方法
  // 插件自己开的窗口只能调它自己那个插件（e.winInfo 是 ctx.senderInfo 查到的窗口登记）
  ctx.handle('plugin:call', async (e, { plugin, method, args } = {}) => {
    const info = e.winInfo;
    if (typeof plugin !== 'string' || typeof method !== 'string') throw new Error('调用格式不对');
    if (info.kind === 'plugin' && info.plugin !== plugin) throw new Error(`插件 ${info.plugin} 的窗口不能调用别的插件`);
    const own = (o, k) => !!o && Object.prototype.hasOwnProperty.call(o, k);
    const fn = own(ctx.plugins.rpc, plugin) && own(ctx.plugins.rpc[plugin], method) ? ctx.plugins.rpc[plugin][method] : null;
    if (!fn) throw new Error(`插件 ${plugin} 没有 ${method}`);
    return await fn(args);
  });
}

function registerIpc() { registerPetIpc(); registerChatIpc(); registerSettingsIpc(); registerMemoryIpc(); registerPluginIpc(); }

module.exports = { registerIpc };
