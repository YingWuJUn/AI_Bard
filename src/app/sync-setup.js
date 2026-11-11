// 局域网同步接到程序上：哪些设置跟着同步、对方改了以后怎么刷新、设置页「同步」的接口。
const path = require('path');
const { pathToFileURL } = require('url');
const ctx = require('./ctx');
const { Sync } = require('../core/sync');
const { closePet } = require('./windows');
const { safeId } = require('../core/safe');
const { patchOk, clean } = require('../core/settings');
const { portableProviders, mergeProviders, isObj, safeKey } = require('../core/sync-view');
const { send } = ctx;

// 这几项只属于这台电脑（屏幕不一样、信任哪个外部插件是这台电脑自己的事），不同步
const LOCAL_KEYS = ['x', 'y', 'scale', 'alwaysOnTop', 'providers', 'hotkeys', 'dnd'];  // 快捷键和免打扰：Mac 和 Windows 的键不一样，各设各的
const PROFILE_LOCAL = ['x', 'y', 'scale'];
function reloadPet(pet) { pet.characters.load(pet.characters.current.id); pet.memory.load(pet.characters.current.id); send(pet.win, 'character', pet.characters.view()); }

function setupSync() {
  const { settings, profiles, plugins } = ctx;
  const sync = ctx.sync = new Sync({ dir: ctx.UD(), virtual: {
    '@settings': {
      read: () => { const d = JSON.parse(JSON.stringify(settings.data)); for (const k of LOCAL_KEYS) delete d[k]; if (d.plugins) { delete d.plugins.approved; delete d.plugins.allowExternal; } return d; },
      write: obj => {
        const patch = {};
        for (const [k, v] of Object.entries(isObj(obj) ? obj : {})) if (!LOCAL_KEYS.includes(k) && k !== 'plugins') patch[k] = v;
        if (obj && obj.plugins && Array.isArray(obj.plugins.disabled)) patch['plugins.disabled'] = obj.plugins.disabled.filter(x => typeof x === 'string');
        settings.apply(patch, { record: false });
      },
    },
    '@providers': {
      read: () => portableProviders(settings.data.providers),
      write: arr => { const next = mergeProviders(settings.data.providers, arr); if (next) settings.apply({ providers: next }, { record: false }); },
    },
    '@profiles': {
      read: () => profiles.list().map(p => { const c = { ...p }; for (const k of PROFILE_LOCAL) delete c[k]; return c; }),
      write: arr => {
        if (!Array.isArray(arr)) return;
        const mine = new Map(profiles.list().map(p => [p.id, p]));
        // 只收认识的几项，id 要是安全的名字（会拼进记忆文件夹的路径），模型设置按全局设置的规矩检查
        profiles.items = arr.filter(p => isObj(p) && safeId(p.id)).map(p => {
          const old = mine.get(p.id) || {}, models = {};
          for (const [r, m] of Object.entries(isObj(p.models) ? p.models : {})) if (safeKey(r) && r in settings.data.models && patchOk(settings.data, 'models.' + r, m)) models[r] = clean(m);
          const c = { id: p.id, name: String(p.name || '').slice(0, 80) || '新角色', character: safeId(p.character) ? p.character : old.character, models, created: Number(p.created) || old.created || Date.now() };
          for (const k of PROFILE_LOCAL) c[k] = old[k] ?? null;
          return c;
        });
        profiles.save();
        // 对方删掉的档案，这边也关掉；还在的刷新一下
        for (const pet of [...ctx.pets.values()]) {
          if (pet.isMain) continue;
          if (!profiles.get(pet.id)) closePet(pet);
          else { pet.characters.load(pet.settings.get().character); pet.memory.load(pet.characters.current.id); send(pet.win, 'character', pet.characters.view()); send(pet.win, 'settings', pet.settings.get()); }
        }
      },
    },
  } });
  sync.on('changed', paths => {
    if (!paths.some(p => !p.startsWith('@'))) return ctx.refreshAllSettings();
    // 记忆、角色包、学会的表情变了：每个桌宠重新读一遍
    for (const pet of ctx.pets.values()) { try { reloadPet(pet); } catch (e) { console.error('[sync] 重新加载失败', e.message); } }
    ctx.refreshAllSettings();
  });
  sync.on('status', ctx.refreshAllSettings);
  sync.on('host-changed', () => ctx.refreshAllSettings());
  sync.on('paired', ({ name }) => ctx.main() && ctx.main().say(`和「${name}」上的我连上了，以后会自动同步记忆`, undefined, 6000));
  sync.start();
  plugins.pages.push({ plugin: 'core-sync', id: 'core-sync:main', title: '同步', icon: 'sync', url: pathToFileURL(path.join(ctx.SRC, 'renderer', 'sync-page.js')).href });
  const wrap = fn => async a => { try { return await fn(a || {}); } catch (e) { return { error: e.message }; } };
  plugins.rpc['core-sync'] = {
    state: wrap(() => sync.status()),
    enable: wrap(({ on }) => { sync.setEnabled(on); return sync.status(); }),
    setName: wrap(({ name }) => { sync.setName(name); return sync.status(); }),
    code: wrap(() => sync.newCode()),
    pair: wrap(async ({ host, port, code, prefer }) => sync.pair(String(host || '').trim(), Number(port) || undefined, code, prefer)),
    unpair: wrap(({ id }) => { sync.unpair(id); return sync.status(); }),
    syncNow: wrap(({ id }) => sync.syncNow(id)),
    handover: wrap(({ id }) => sync.handover(id)),
    // 主机坏了、不在了：这台不再跟着它，自己当主机（发配对码，让其他电脑重新配过来）。两边的数据都留着
    takeover: wrap(() => { const h = sync.hostPeer(); if (sync.role() !== 'member' || !h) throw new Error('这台不是跟着别的主机同步的'); sync.unpair(h.id); return sync.newCode(); }),
    openConflicts: wrap(() => { const d = path.join(ctx.UD(), 'sync-conflicts'); require('fs').mkdirSync(d, { recursive: true }); require('electron').shell.openPath(d); return true; }),
  };
}

module.exports = { setupSync };
