// 设置里的「工作室」页：打开工作室、各个 harness 的命令和参数
window.registerSettingsPage('studio:studio', async ({ h, btn, field, info, call, redraw }) => {
  const S = await call('state'), O = S.cfg.overrides;
  const set = async patch => { await call('setConfig', patch); redraw(); };
  const rows = Object.entries(S.harnesses).map(([id, x]) => {
    const o = O[id] || {}, a = o.args || {};
    const arg = (k, label) => field(label, h('input', { value: a[k] || '', placeholder: '留空用默认', style: 'width:100%', 'aria-label': `${x.name} ${label}`, onchange: e => set({ overrides: { [id]: { args: { [k]: e.target.value.trim() } } } }) }));
    return h('details', { class: 'item' },
      h('summary', {}, h('b', {}, x.name), ' ', h('span', { class: x.found ? 'badge user' : 'badge' }, x.found ? '找到了' : '没找到'), x.verified ? null : h('span', { class: 'muted' }, ' 参数还没在真机上验证过')),
      h('div', { style: 'display:grid;gap:6px;margin-top:8px' },
        field('命令', h('input', { value: o.command || '', placeholder: '留空用默认；装在别处就填完整路径', style: 'width:100%', 'aria-label': `${x.name} 命令`, onchange: e => set({ overrides: { [id]: { command: e.target.value.trim() } } }) })),
        arg('plan', '只出方案时的参数'), arg('edit', '可以改文件时的参数'), arg('auto', '全自动时的参数'),
        arg('cloud', '云端参数（可选）'),
        h('div', { class: 'help' }, `项目规则写在项目文件夹的 ${x.memory} 里，它自己会读。参数里 {prompt} 换成任务说明，{model} 换成模型名。`)));
  });
  return [h('h1', {}, '工作室'), h('p', { class: 'lead' }, '选一个 harness 当调度者，它把你的需求拆成任务、分给各个角色，大家在你指定的项目里协同干活。记忆和工具都用这些工具自己的，工作室里默认不带她的人设和记忆。'),
    h('div', { class: 'list' }, h('div', { class: 'item' }, h('div', { class: 'help', style: 'margin:0 0 8px' }, '团队分工、项目、需求都在工作室窗口里设置。右键她 →「打开工作室」也能打开。'),
      btn('primary', '打开工作室', () => call('open'), 'desk'))),
    h('h2', {}, '各个 harness', info('一般不用改。工具装在别的位置，或者参数和默认的不一样时才需要填。云端参数填了，项目里勾「用云端」时调度者就用它。')),
    h('div', { class: 'list' }, ...rows)];
});
