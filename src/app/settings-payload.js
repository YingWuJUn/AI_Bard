// 设置窗口要显示的全部内容：设置、连接类型、已加的连接、角色包、插件、记忆、成长。
const path = require('path');
const fs = require('fs');
const { pathToFileURL } = require('url');
const ctx = require('./ctx');
const adapters = require('../core/adapters');
const { getEnv, clearEnvCache } = require('../core/env');
const { est } = require('../core/memory');
const { PERMS } = require('../core/plugin-review');
const { plans } = require('../core/presets');
const modelCatalog = require('../core/model-catalog');

const avail = (a, o) => { try { return !!a.available(o); } catch { return false; } };

function settingsPayload(pet) {
  clearEnvCache();
  const { characters, memory, brain, reflector } = pet, st = pet.settings, settings = ctx.settings, plugins = ctx.plugins;
  const c = characters.current, rel = f => pathToFileURL(path.join(c.learnedDir, f)).href;
  const readJ = f => { try { return JSON.parse(fs.readFileSync(path.join(c.learnedDir, f), 'utf8')); } catch { return {}; } };
  const types = [...adapters.registry.values()].map(a => ({
    id: a.id, name: a.name, group: a.group || '其他', description: a.description || '', setup: a.setup || [],
    kinds: a.kinds, vision: !!a.vision, visionViaFile: !!a.visionViaFile, models: a.models, fields: a.fields || [], cli: /命令行/.test(a.group || ''), available: avail(a, adapters.defaults(a)),
  })).sort((x, y) => adapters.groupRank(x.group) - adapters.groupRank(y.group));
  const rankOf = p => { const a = adapters.get(p.type); return a ? adapters.groupRank(a.group) : 99; };
  const providers = [...(settings.get('providers') || [])].sort((x, y) => rankOf(x) - rankOf(y)).map(p => {
    const a = adapters.get(p.type), o = a ? { ...adapters.defaults(a), ...p.options } : {};
    return { ...p, typeName: a ? a.name : p.type + '（类型已不存在）', kinds: a ? a.kinds : [], vision: !!(a && a.vision), visionViaFile: !!(a && a.visionViaFile), models: a ? (a.modelsFor ? a.modelsFor(o) : a.models) : [], efforts: a ? (a.effortsFor ? a.effortsFor(o) : a.efforts) || [] : [], imageModels: a ? (a.imageModelsFor ? a.imageModelsFor(o) : a.imageModels || []) : [],
      available: a ? avail(a, o) : false,
      // 设置里直接填的 key：只告诉界面「这个变量名存过没有」，不把 key 发给页面
      keys: a ? (a.fields || []).filter(f => f.env && o[f.key]).map(f => ({ field: f.key, name: o[f.key], stored: !!(ctx.keys && ctx.keys.has(o[f.key])) })) : [],
      envMissing: a ? (a.fields || []).filter(f => f.env && o[f.key] && !getEnv(o[f.key], o.keyScope)).map(f => o[f.key]) : [] };
  });
  return {
    settings: st.get(), types, providers, presets: plans(providers),
    modelCatalog: modelCatalog.catalog(), modelTags: modelCatalog.tags(providers.flatMap(p => [...(p.models || []), ...(p.imageModels || [])])), keysAvailable: !!(ctx.keys && ctx.keys.available()),
    scope: { petId: pet.id, isMain: pet.isMain, name: pet.name(), mainName: ctx.main().name(), mainModels: settings.get('models'), follows: pet.isMain ? {} : Object.fromEntries(Object.keys(settings.get('models')).map(r => [r, !st.overridden(r)])) },
    characters: characters.list().map(({ id, name }) => ({ id, name })),
    current: { name: pet.name(), avatar: characters.view().moods[c.states.idle] },
    plugins: plugins.loaded.map(({ id, name, version, description, enabled, status, builtin, permissions, review }) => ({ id, name, version, description, enabled, status, builtin, permissions, review: review && { state: review.state, report: review.report || null } })),
    permNames: PERMS,
    pluginPages: pet.isMain ? plugins.pages.map(({ plugin, id, title, icon, url }) => ({ plugin, id, title, icon, url })) : [],
    learnedMoods: Object.entries(readJ('moods.json')).map(([name, f]) => ({ name, url: rel(f) })),
    // 「她的图片」：所有表情。kind：pack 角色包原图 / changed 换过的原图 / own 后来加的
    moodGallery: (() => { const v = characters.view(); return Object.entries(c.moods).map(([name, m]) => ({ name, url: v.moods[name], kind: m.builtin ? 'pack' : m.pack ? 'changed' : 'own', states: Object.entries(c.states).filter(([k, n]) => k !== 'idleVariants' && n === name).map(([k]) => k) })); })(),
    // 同一个角色包的图改动存在 learned/<角色包id>/，用同一个包的其他 AI 会一起变
    sharedPack: [...ctx.pets.values()].filter(p => p !== pet && p.characters.current.id === c.id).map(p => p.name()),
    moodStates: Object.fromEntries(Object.entries(c.states).filter(([k]) => k !== 'idleVariants')),
    pendingMoods: Object.entries(readJ('pending.json')).map(([name, f]) => ({ name, url: rel(f) })),
    learnedLines: c.learnedLines,
    imagesToday: brain.imagesToday().n,
    memoryInfo: {
      core: memory.data.core, coreTokens: memory.coreTokens(), compressed: memory.data.compressed, compressedTokens: est(memory.data.compressed),
      recent: memory.data.recent.slice(-40).map(({ role, content, t }) => ({ role, content, t })), diaryDays: memory.diaryDays().reverse(),
      plugins: memory.pluginNotes(), diaryTokens: memory.diaryTokens, lastReview: memory.data.lastReview, reviewing: reflector.running, archiveDays: memory.archiveDays().length,
    },
    growth: { patches: memory.data.patches, changes: memory.data.changes.slice(0, 100), reviews: memory.data.reviews.slice(0, 20), personality: c.personalityText },
    page: pet.settingsPage,
    quiet: ctx.quietState ? ctx.quietState() : null, mac: process.platform === 'darwin',
  };
}

module.exports = { settingsPayload };
