// 设置里的「工作室」页：打开工作室、各个 harness 的命令和参数
window.registerSettingsPage('studio:studio', async ({ h, btn, field, info, call, redraw }) => {
  const S = await call('state'), O = S.cfg.overrides;
  const set = async patch => { await call('setConfig', patch); redraw(); };
  const rows = Object.entries(S.harnesses).map(([id, x]) => {
    const o = O[id] || {}, a = o.args || {};
    const arg = (k, label) => field(label, h('input', { value: a[k] || '', placeholder: '留空用默认', style: 'width:100%', 'aria-label': `${x.name} ${label}`, onchange: e => set({ overrides: { [id]: { args: { [k]: e.target.value.trim() } } } }) }));
    return h('details', { class: 'item' },
      h('summary', {}, h('b', {}, x.name), ' ', h('span', { class: x.found ? 'badge user' : 'badge' }, x.found ? '找到了' : '没找到'), x.verified ? null : h('span', { class: 'muted' }, ' 参数还没在真机上验证过'), info(`项目规则写在项目文件夹的 ${x.memory} 里，它自己会读。参数里 {prompt} 换成任务说明，{model} 换成模型名。`)),   // ui-note: warn
      h('div', { style: 'display:grid;gap:6px;margin-top:8px' },
        field('命令', h('input', { value: o.command || '', placeholder: '留空用默认；装在别处就填完整路径', style: 'width:100%', 'aria-label': `${x.name} 命令`, onchange: e => set({ overrides: { [id]: { command: e.target.value.trim() } } }) })),
        arg('plan', '只出方案时的参数'), arg('edit', '可以改文件时的参数'), arg('auto', '全自动时的参数'),
        arg('cloud', '云端参数（可选）')));
  });
  return [h('h1', {}, '工作室'), h('p', { class: 'lead' }, '选一个 harness 当调度者，它把你的需求拆成任务、分给各个角色，大家在你指定的项目里协同干活。记忆和工具都用这些工具自己的，工作室里默认不带她的人设和记忆。'),
    h('div', { class: 'list' }, h('div', { class: 'item controls' }, btn('primary', '打开工作室', () => call('open'), 'desk'), info('团队分工、项目、需求都在工作室窗口里设置。右键她 →「打开工作室」也能打开。'))),
    h('h2', {}, '联机', info('开联机房间、加入别人的房间在「AI大家族」页。开着房间时，别的电脑带来的角色会出现在工作室的团队里，只出文字，用它们自己电脑上的模型。')),
    h('div', { class: 'list' }, h('div', { class: 'item' }, h('label', { class: 'check' }, h('input', { type: 'checkbox', id: 'studioServe', checked: !!S.cfg.serve, onchange: e => set({ serve: e.target.checked }) }), '在别人的房间里时，接房主工作室派来的活', info('默认不接。打开后，房主的工作室可以给你带进房间的角色派只出文字的任务：任务说明由房主那边发来，用这台电脑上她聊天的模型写完发回去，花的是你的额度。这边的记忆、文件、设置都不会发过去；一个角色一次只做一件，一小时最多 40 件。只在信得过房主时打开。')))),
    h('h2', {}, '各个 harness', info('一般不用改。工具装在别的位置，或者参数和默认的不一样时才需要填。云端参数填了，项目里勾「用云端」时调度者就用它。')),
    h('div', { class: 'list' }, ...rows)];
});
