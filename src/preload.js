const { contextBridge, ipcRenderer } = require('electron');
const inv = (ch, ...a) => ipcRenderer.invoke(ch, ...a);
// 窗口是哪一种（主进程开窗口时写在启动参数里）。插件开的窗口只拿到「调用自己插件」和「收消息」两样，
// 设置、连接、记忆这些接口不给。真正的把关在主进程（src/app/ctx.js 的 senderInfo），这里只是少给一层
const kind = (process.argv.find(a => a.startsWith('--xk-window=')) || '').slice('--xk-window='.length) || 'core';
// 程序自带的界面部件（选模型控件、「!」悬浮提示）：装在用户文件夹里的插件不知道程序装在哪，没法用相对路径引，
// 用 await window.pet.loadUi('model-pick') 载入。只能载入下面列出的这几个文件
const uiBase = (process.argv.find(a => a.startsWith('--xk-ui=')) || '').slice('--xk-ui='.length);
const UI = { 'model-pick': 'model-pick.js', icons: 'icons.js' }, uiLoading = {};
const loadUi = name => uiLoading[name] || (uiLoading[name] = new Promise((resolve, reject) => {
  const f = Object.prototype.hasOwnProperty.call(UI, name) ? UI[name] : '';
  if (!f || !uiBase) return reject(new Error('没有这个界面部件：' + name));
  const s = document.createElement('script');
  s.src = uiBase + f; s.onload = () => resolve(true); s.onerror = () => { delete uiLoading[name]; reject(new Error('界面部件没载入成功：' + name)); };
  document.head.appendChild(s);
}));
const shared = {
  plugin: { call: (plugin, method, args) => inv('plugin:call', { plugin, method, args }) },
  on: (ch, fn) => ipcRenderer.on(ch, (_e, d) => fn(d)),
  loadUi,
};
if (kind !== 'core') contextBridge.exposeInMainWorld('pet', shared);
else contextBridge.exposeInMainWorld('pet', {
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
  quick: { resize: h => ipcRenderer.send('quick:resize', h), busy: v => ipcRenderer.send('quick:busy', v), close: () => ipcRenderer.send('quick:close') },
  dropOnPet: (text, atts) => inv('chat:send', text, atts),
  chat: { history: () => inv('chat:history'), send: (t, atts) => inv('chat:send', t, atts), confirm: ok => inv('chat:confirm', ok), regen: () => inv('chat:regen'), undo: () => inv('chat:undo') },
  settings: {
    get: () => inv('settings:get'), set: p => inv('settings:set', p), undo: () => inv('settings:undo'), preset: k => inv('settings:preset', k), test: r => inv('settings:test', r),
    approve: n => inv('settings:approve', n), removeMood: (name, pending) => inv('settings:remove-mood', { name, pending }),
    removeLine: (category, text) => inv('settings:remove-line', { category, text }), genMood: (name, desc) => inv('settings:gen-mood', { name, desc }),
    mood: { replace: name => inv('settings:mood-replace', { name }), add: name => inv('settings:mood-add', { name }), redraw: (name, hint, pending) => inv('settings:mood-redraw', { name, hint, pending }), restore: name => inv('settings:mood-restore', { name }), state: (state, name) => inv('settings:mood-state', { state, name }) },
    addProvider: t => inv('providers:add', t), updateProvider: (id, d) => inv('providers:update', { id, ...d }), removeProvider: id => inv('providers:remove', id), listModels: id => ipcRenderer.invoke('providers:models', id),
    testProvider: id => inv('providers:test', id), setKey: (name, value) => inv('keys:set', { name, value }), removeKey: name => inv('keys:remove', name),
    clearMemory: () => inv('memory:clear'), togglePlugin: (id, enabled, confirmHigh) => inv('plugin:toggle', { id, enabled, confirmHigh }), reviewPlugin: (id, strong) => inv('plugin:review', { id, strong }),
    memory: {
      add: (section, text) => inv('memory:core-add', { section, text }), edit: (id, text, section) => inv('memory:core-edit', { id, text, section }),
      remove: id => inv('memory:core-remove', id), undo: id => inv('memory:undo', id), review: () => inv('memory:review'),
      archive: (day, q) => inv('memory:archive', { day, q }), removeEntry: (t, content) => inv('memory:entry-remove', { t, content }), setCompressed: text => inv('memory:compressed-set', text),
      removePlugin: id => inv('memory:plugin-remove', id), removePluginItem: (id, section, text) => inv('memory:plugin-item-remove', { id, section, text }),
    },
    growth: { decide: (id, status, to) => inv('growth:decide', { id, status, to }), restore: () => inv('growth:restore') },
    exportScan: strong => inv('export:scan', { strong }), exportRun: (selected, version) => inv('export:run', { selected, version }), workshopSubmit: info => inv('workshop:submit', info),
  },
  dataDir: { state: () => inv('datadir:state'), pick: which => inv('datadir:pick', which), apply: p => inv('datadir:apply', p) },
  welcome: { state: () => inv('welcome:state'), detect: () => inv('welcome:detect'), pick: id => inv('welcome:pick', id), done: () => inv('welcome:done'), open: () => ipcRenderer.send('welcome:open') },
  ...shared,
});
