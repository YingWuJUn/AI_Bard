// 主播模式的回归测试：她手头在干什么（plugins/live/activity.js），和导播在「不接直播间」时怎么解说（director.js 的 desk）。
// 不开 Electron、不花模型钱。node scripts/test-live-activity.js
const { makeActivity } = require('../plugins/live/activity');
const { makeDirector } = require('../plugins/live/director');
let failed = 0; const check = (name, ok) => { console.log((ok ? '通过 ' : '失败 ') + name); if (!ok) failed++; };

(async () => {
  // ---------- 手头的事 ----------
  const names = { main: '小克', p1: '大肥鱼' };
  const A = makeActivity({ nameOf: id => names[id] || id });
  check('一开始手头没有事', A.context('main') === '' && !A.busy('main'));
  check('调度者在拆任务：只进「现在的情况」，不单独说', A.studio({ state: 'start', pets: ['main', 'p1'] }, 'main') === '' && A.context('main').includes('准备开工') && !A.busy('main'));
  A.studio({ state: 'stop', pets: ['main', 'p1'] }, 'main');
  check('拆完任务：不再写准备开工', A.context('main') === '');
  const t1 = A.studio({ state: 'start', pets: ['main'], title: '写一段发布说明' }, 'main');
  check('她自己接了任务：说一句，「现在的情况」里写着任务名', t1.includes('写一段发布说明') && t1.includes('开工') && A.context('main').includes('你正在工作室里做任务「写一段发布说明」') && A.busy('main'));
  check('别的角色开工：不替它说，只写进「现在的情况」', A.studio({ state: 'start', pets: ['p1'], title: '改登录页' }, 'main') === '' && A.context('main').includes('大肥鱼在做「改登录页」'));
  check('她交了任务：说一句', A.studio({ state: 'stop', pets: ['main'] }, 'main').includes('「写一段发布说明」交了') && !A.busy('main') && !A.context('main').includes('你正在工作室'));
  check('没在做任务的角色收到 stop：不说话', A.studio({ state: 'stop', pets: ['main'] }, 'main') === '');
  A.studio({ state: 'stop', pets: ['p1'] }, 'main');
  check('关掉「工作室」：手头的事里不提它', (A.studio({ state: 'start', pets: ['main'], title: '任务甲' }, 'main'), A.context('main', { studio: false }) === '' && !A.busy('main', { studio: false })));
  A.reset();
  check('番茄钟：开始专注、休息、停下各说一句', A.pomodoro({ phase: 'focus', from: 'idle', done: 0, minutes: 25 }).includes('25 分钟的专注') && A.context('main').includes('番茄钟在专注')
    && A.pomodoro({ phase: 'rest', from: 'focus', done: 1, minutes: 5 }).includes('第 1 个') && A.pomodoro({ phase: 'idle', from: 'rest', done: 0 }) === '番茄钟停了' && A.context('main') === '');
  check('番茄钟本来就没开：停下不说话', A.pomodoro({ phase: 'idle', from: 'idle' }) === '');
  check('星露谷：开始玩说一句，状态牌上的内容进「现在的情况」', A.stardew({ pet: 'main', running: true, ind: { text: '思考中', place: '春季 3 日', sub: '农场 · 💰 500' } }, 'main') === '你开始玩星露谷了' && /你正在玩星露谷，游戏里是春季 3 日（农场 · 💰 500），现在：思考中/.test(A.context('main')) && A.busy('main'));
  check('星露谷：状态变了不重复说，别的角色的不算，停下说一句', A.stardew({ pet: 'main', running: true, ind: { text: '浇水' } }, 'main') === '' && A.stardew({ pet: 'p1', running: false }, 'main') === '' && A.stardew({ pet: 'main', running: false }, 'main') === '星露谷先玩到这儿' && !A.busy('main'));
  check('太长的任务名截短', (A.studio({ state: 'start', pets: ['main'], title: '很'.repeat(200) }, 'main'), A.context('main').length < 120));

  // ---------- 导播：不接直播间，只在桌面上解说 ----------
  let clock = 1e12; const now = () => clock;
  const said = [], asked = [];
  const pet = { id: 'main', name: '小克', actAs: async o => { asked.push(o); return { say: '在写发布说明呢', mood: '微笑' }; } };
  let doing = '', working = false, hold = false, desk = true;
  const d = makeDirector({ pet: () => pet, now, show: async l => { said.push(l); }, tick: false, context: () => doing, desk: () => desk, working: () => working, hold: () => hold }, { warmup: true, minGap: 0, narrateEvery: 60, coldSeconds: 10 });
  d.start();
  check('开始时写明是边做事边说', d.log.some(l => l.kind === 'sys' && l.text.includes('边做事边说')));
  await d.step();
  check('开场白：提示里写着主播模式、没有接直播间，不提弹幕和 B 站', said.at(-1).kind === 'open' && asked.at(-1).task.includes('主播模式') && asked.at(-1).task.includes('没有接直播间') && !/弹幕|B 站|观众/.test(asked.at(-1).task) && !asked.at(-1).content.includes('观众消息'));
  clock += 300e3; await d.step();
  check('手头没事：不找话题，安静待着', said.length === 1);
  doing = '你正在工作室里做任务「写一段发布说明」'; working = true;
  await d.step();
  check('手头有事、又有一阵没说话：说说做到哪了，提示里带着手头的事', said.length === 2 && said.at(-1).kind === 'topic' && asked.at(-1).task.includes('你现在手头的事：你正在工作室里做任务「写一段发布说明」') && asked.at(-1).task.includes('边做边聊') && asked.at(-1).content.startsWith('你最近说的'));
  clock += 30e3; await d.step();
  check('没到间隔不说', said.length === 2);
  check('新动静：马上排进去', d.ingest({ kind: 'event', text: '工作室里你手头的任务「写一段发布说明」交了', game: 'activity' }) && d.view().queue[0].kindName === '手头的事');
  hold = true; await d.step();
  check('上一句的声音还在生成：先不想下一句', said.length === 2 && asked.length === 2);
  hold = false; await d.step();
  check('声音生成好了再说：提示里写着手头的事有了新动静', said.length === 3 && said.at(-1).kind === 'event' && asked.at(-1).task.includes('你手头的事刚有了新动静') && asked.at(-1).content.includes('刚发生的：工作室里你手头的任务') && !asked.at(-1).content.includes('游戏里刚发生的'));
  d.setCfg({ narrateEvery: 0 }); clock += 600e3; await d.step();
  check('间隔填 0：只在有新动静时说', said.length === 3);
  d.stop();

  // 接了直播间：手头有事时冷场，跟观众说做到哪了；新动静的提示是说给观众的
  desk = false; said.length = 0; asked.length = 0;
  const s = makeDirector({ pet: () => pet, now, show: async l => { said.push(l); }, tick: false, context: () => doing, desk: () => desk, working: () => working }, { warmup: false, minGap: 0, coldSeconds: 10 });
  s.start(); clock += 20e3; await s.step();
  check('接了直播间、手头有事时冷场：跟观众说说做到哪了', said.at(-1).kind === 'topic' && asked.at(-1).task.includes('B 站直播') && asked.at(-1).task.includes('你手头正做着事') && asked.at(-1).task.includes('直播间里现在的情况：你正在工作室里做任务'));
  clock += 30e3; s.ingest({ kind: 'event', text: '番茄钟的专注结束了', game: 'activity' }); await s.step();
  check('接了直播间：新动静跟观众说一句', said.at(-1).kind === 'event' && asked.at(-1).task.includes('你手头的事刚有了新动静') && asked.at(-1).task.includes('观众'));
  working = false; clock += 20e3; await s.step();
  check('接了直播间、手头没事：照旧冷场找话题', said.at(-1).kind === 'topic' && asked.at(-1).task.includes('没人说话'));
  s.stop();

  console.log(failed ? `\n${failed} 项失败` : '\n全部通过');
  process.exit(failed ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
