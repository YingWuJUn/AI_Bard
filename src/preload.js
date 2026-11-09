const { contextBridge, ipcRenderer } = require('electron');
const inv = (ch, ...a) => ipcRenderer.invoke(ch, ...a);
contextBridge.exposeInMainWorld('pet', {
  init: () => inv('init'),
  setIgnore: v => ipcRenderer.send('set-ignore', v),
  drag: (dx, dy) => ipcRenderer.send('drag', { dx, dy }),
  menu: () => ipcRenderer.send('menu'),
  openChat: () => ipcRenderer.send('open-chat'),
  openSettings: page => ipcRenderer.send('open-settings', page),
  bubbleAction: a => ipcRenderer.send('bubble-action', a),
  openFolder: w => ipcRenderer.send('open-folder', w),
  idleTime: () => inv('idle-time'),
  reportState: s => ipcRenderer.send('pet-state', s),
  idleTalk: ctx => inv('idle-talk', ctx),
  chat: { history: () => inv('chat:history'), send: t => inv('chat:send', t), confirm: ok => inv('chat:confirm', ok) },
  settings: {
    get: () => inv('settings:get'), set: p => inv('settings:set', p), undo: () => inv('settings:undo'), test: r => inv('settings:test', r),
    approve: n => inv('settings:approve', n), removeMood: (name, pending) => inv('settings:remove-mood', { name, pending }),
    removeLine: (category, text) => inv('settings:remove-line', { category, text }), genMood: (name, desc) => inv('settings:gen-mood', { name, desc }),
    addProvider: t => inv('providers:add', t), updateProvider: (id, d) => inv('providers:update', { id, ...d }), removeProvider: id => inv('providers:remove', id), listModels: id => ipcRenderer.invoke('providers:models', id),
    testProvider: id => inv('providers:test', id),
    clearMemory: () => inv('memory:clear'), togglePlugin: (id, enabled, confirmHigh) => inv('plugin:toggle', { id, enabled, confirmHigh }), reviewPlugin: id => inv('plugin:review', id),
    memory: {
      add: (section, text) => inv('memory:core-add', { section, text }), edit: (id, text, section) => inv('memory:core-edit', { id, text, section }),
      remove: id => inv('memory:core-remove', id), undo: id => inv('memory:undo', id), review: () => inv('memory:review'),
      archive: (day, q) => inv('memory:archive', { day, q }),
    },
    growth: { decide: (id, status, to) => inv('growth:decide', { id, status, to }), restore: () => inv('growth:restore') },
    exportScan: () => inv('export:scan'), exportRun: (selected, version) => inv('export:run', { selected, version }), workshopSubmit: info => inv('workshop:submit', info),
  },
  welcome: { state: () => inv('welcome:state'), detect: () => inv('welcome:detect'), pick: id => inv('welcome:pick', id), done: () => inv('welcome:done'), open: () => ipcRenderer.send('welcome:open') },
  plugin: { call: (plugin, method, args) => inv('plugin:call', { plugin, method, args }) },
  on: (ch, fn) => ipcRenderer.on(ch, (_e, d) => fn(d)),
});
