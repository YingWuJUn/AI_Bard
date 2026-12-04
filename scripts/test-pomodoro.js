// 番茄钟的计时逻辑（plugins/lifestyle/pomodoro.js）
const P = require('../plugins/lifestyle/pomodoro');
let fail = 0;
const check = (name, ok, extra) => { console.log((ok ? '通过 ' : '失败 ') + name + (ok || extra === undefined ? '' : '：' + extra)); if (!ok) fail++; };
let t = 0; const log = [];
let cfg = { focus: 25, rest: 5, long: 15, rounds: 2, auto: true };
const p = P.create({ cfg: () => cfg, now: () => t, onPhase: e => log.push(`${e.from}>${e.phase}`) });
const min = n => { t += n * 60e3; return p.tick(); };

check('一开始是停着的', p.state().phase === 'idle' && p.tick() === false);
check('开始：进入专注，倒计时 25:00', p.start() && p.state().phase === 'focus' && p.state().clock === '25:00');
check('专注中再点开始不重来', p.start() === false);
check('没到点不换', min(24) === false && p.state().clock === '01:00');
check('到点：第 1 个做完，进入休息 5 分钟', min(1) === true && p.state().phase === 'rest' && p.state().done === 1 && p.state().clock === '05:00');
check('休息完自动接着专注', min(5) === true && p.state().phase === 'focus');
check('做完 rounds 个：长休息', min(25) === true && p.state().phase === 'long' && p.state().clock === '15:00' && p.state().done === 2);
check('长休息完又是专注', min(15) === true && p.state().phase === 'focus');
// 暂停
min(10); p.pause();
check('暂停：时间不走', min(60) === false && p.state().paused && p.state().clock === '15:00');
p.resume();
check('继续：从剩下的时间接着走', p.state().clock === '15:00' && min(15) === true && p.state().phase === 'rest');
// 跳过
check('跳过休息：直接专注', p.skip() && p.state().phase === 'focus');
const before = p.state().done;
check('跳过专注：不算做完一个', p.skip() && p.state().done === before && p.state().phase !== 'focus');
check('停下：回到没开始，倒计时清掉', p.stop() && p.state().phase === 'idle' && p.state().left === 0 && p.stop() === false);
// 一个都没做完就跳过专注：进的是短休息，不是长休息
p.start(); check('第一个专注就跳过：进短休息', p.skip() && p.state().phase === 'rest', p.state().phase); p.stop();
// 做完 rounds 个、长休息过后跳过下一段专注：进短休息，不再来一次长休息，也不算做完
{ let t2 = new Date(2026, 11, 4, 9, 0).getTime(); const ev = [];
  const q = P.create({ cfg: () => ({ focus: 25, rest: 5, long: 15, rounds: 2, auto: true }), now: () => t2, onPhase: e => ev.push(e) });
  const go = n => { t2 += n * 60e3; return q.tick(); };
  q.start(); go(25); go(5); go(25);
  check('连着做完 2 个：长休息', q.state().phase === 'long' && q.state().done === 2);
  go(15); q.skip();
  const last = ev[ev.length - 1];
  check('长休息后跳过专注：短休息，标着是跳过的，个数不变', q.state().phase === 'rest' && last.skipped === true && last.done === 2, JSON.stringify(last));
  go(5); go(25);
  check('跳过的不算进「连着做完几个」', q.state().phase === 'rest' && q.state().done === 3, q.state().phase);
  // 跨过半夜：今天做完的个数从头算，长休息还按连着做完几个来
  t2 = new Date(2026, 11, 4, 23, 50).getTime(); q.stop(); q.start(); go(25);
  check('过了半夜做完的算第二天的第 1 个', q.state().done === 1 && ev[ev.length - 1].done === 1 && q.state().total === 4, JSON.stringify(q.state()));
  go(5); go(25);
  check('长休息按连着做完的个数算，不受换日影响', q.state().phase === 'long' && q.state().done === 2, q.state().phase);
}
// 不自动接着做
cfg = { focus: 10, rest: 2, long: 15, rounds: 4, auto: false };
p.start(); min(10);
check('不自动：专注完照样进休息', p.state().phase === 'rest' && p.state().clock === '02:00');
check('不自动：休息完停下等人点', min(2) === true && p.state().phase === 'idle');
// 设置中途改了：下一段按新的算
cfg = { focus: 1, rest: 1, long: 1, rounds: 1, auto: true };
p.start(); check('改了设置：新的一段按新时长', p.state().clock === '01:00');
p.stop();
check('换段都通知到了', log.includes('idle>focus') && log.includes('focus>rest') && log.includes('focus>long') && log.includes('rest>focus') && log.includes('rest>idle') && log.includes('focus>idle'), log.join(' '));
const n = P.normalize({ focus: 'abc', rest: 0, long: 9999, rounds: -3, auto: 0, hush: undefined });
check('乱填的设置收回到合理范围', n.focus === 25 && n.rest === 1 && n.long === 120 && n.rounds === 1 && n.auto === true && n.hush === true, JSON.stringify(n));
check('倒计时写法', P.clock(0) === '00:00' && P.clock(59001) === '01:00' && P.clock(61e3) === '01:01' && P.clock(100 * 60e3) === '100:00');
console.log(fail ? `\n${fail} 项失败` : '\n全部通过'); process.exit(fail ? 1 : 0);
