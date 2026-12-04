// 主播模式解说用：她现在手头在干什么。别的插件发出来的事件（工作室、番茄钟、星露谷）进到这里，
// 收成两样东西：「现在的情况」一段话（写进给她的提示里），和值得说一句的新动静（交给导播，她用模型说一句）。
// 爬塔、跑团有自己的联动（games.js）。不依赖 Electron，测试见 scripts/test-live-activity.js。
const clip = (s, n = 60) => { s = String(s ?? '').replace(/\s+/g, ' ').trim(); return [...s].length > n ? [...s].slice(0, n).join('') + '…' : s; };

// nameOf(id)：角色 id → 名字（别的角色在工作室里干什么也写进「现在的情况」）
function makeActivity({ now = () => Date.now(), nameOf = id => id } = {}) {
  const tasks = new Map();   // 工作室：角色 id → 正在做的任务标题
  let planning = false, pomo = null, stardew = null;
  return {
    // 工作室的 studio-work：{ state: 'start' | 'stop', pets: [id], title? }。带标题的是某个角色开工 / 交活，不带的是调度者在拆任务。
    // 返回和 me 有关的一句新动静，没有就返回 ''
    studio(d, me) {
      if (!d || !Array.isArray(d.pets)) return '';
      let said = '';
      if (d.state === 'start' && d.title) {
        planning = false;
        for (const id of d.pets) { tasks.set(id, clip(d.title)); if (id === me) said = `你在工作室里接了个任务「${clip(d.title)}」，刚开工`; }
      } else if (d.state === 'start') planning = true;
      else if (d.state === 'stop') {
        for (const id of d.pets) { const t = tasks.get(id); if (t == null) continue; tasks.delete(id); if (id === me) said = `工作室里你手头的任务「${t}」交了`; }
        if (!d.pets.some(id => tasks.has(id))) planning = false;
      }
      return said;
    },
    // 番茄钟换段：{ phase: 'focus' | 'rest' | 'long' | 'idle', from, done, minutes, skipped }
    pomodoro(d) {
      if (!d || !d.phase) return '';
      const was = pomo;
      pomo = d.phase === 'idle' ? null : { phase: d.phase, minutes: Number(d.minutes) || 0, done: Number(d.done) || 0, t: now() };
      if (d.phase === 'focus') return `番茄钟开始了一段 ${pomo.minutes} 分钟的专注，你陪着电脑前的人一起专注`;
      if ((d.phase === 'rest' || d.phase === 'long') && d.skipped) return `番茄钟这段专注跳过了，休息 ${pomo.minutes} 分钟`;
      if (d.phase === 'rest' || d.phase === 'long') return `番茄钟的专注结束了（今天第 ${pomo.done} 个），${d.phase === 'long' ? '长' : ''}休息 ${pomo.minutes} 分钟`;
      return was ? '番茄钟停了' : '';
    },
    // 星露谷的 stardew:status：{ pet, running, ind }（ind 是她脚边那块状态牌：在干什么、游戏里几号、在哪）
    stardew(d, me) {
      if (!d || (d.pet && me && d.pet !== me)) return '';
      const was = !!stardew, ind = d.ind || {};
      stardew = d.running ? { text: clip(ind.text || '', 20), place: clip(ind.place || '', 30), sub: clip(ind.sub || '', 40), t: now() } : null;
      return !was && stardew ? '你开始玩星露谷了' : was && !stardew ? '星露谷先玩到这儿' : '';
    },
    // 手头有没有正在做的事（有的话，没新动静时她也隔一阵说说做到哪了）
    // on：{ studio, pomodoro, stardew }，哪一样设成 false 就不提它
    busy(me, on = {}) { return (on.studio !== false && tasks.has(me)) || (on.stardew !== false && !!stardew); },
    // 「现在的情况」：没有事就返回 ''
    context(me, on = {}) {
      const out = [];
      if (on.studio !== false) {
        if (tasks.has(me)) out.push(`你正在工作室里做任务「${tasks.get(me)}」`);
        const others = [...tasks].filter(([id]) => id !== me).map(([id, t]) => `${nameOf(id)}在做「${t}」`);
        if (others.length) out.push(`工作室里${others.slice(0, 4).join('，')}`);
        if (planning && !tasks.size) out.push('工作室在准备开工，调度者在看需求、拆任务');
      }
      if (on.stardew !== false && stardew) out.push(`你正在玩星露谷${stardew.place ? `，游戏里是${stardew.place}` : ''}${stardew.sub ? `（${stardew.sub}）` : ''}${stardew.text ? `，现在：${stardew.text}` : ''}`);
      if (on.pomodoro !== false && pomo) out.push(pomo.phase === 'focus' ? `番茄钟在专注（${pomo.minutes} 分钟一段，已经做完 ${pomo.done} 个）` : `番茄钟在${pomo.phase === 'long' ? '长' : ''}休息`);
      return out.join('；');
    },
    reset() { tasks.clear(); planning = false; pomo = null; stardew = null; },
  };
}
module.exports = { makeActivity };
