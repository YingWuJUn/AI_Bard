// 番茄钟（用户 2026-12-04）：专注一段、休息一段，轮着来；每做完几轮来一次长休息。
// 这里只有计时的逻辑，不碰界面：时间从外面传进来（now()），到点了通过 onPhase 告诉外面。
const DEFAULTS = { focus: 25, rest: 5, long: 15, rounds: 4, auto: true, hush: true };
const NAMES = { focus: '专注', rest: '休息', long: '长休息' };
const mins = (v, d, lo, hi) => { const n = Number(v); return Number.isFinite(n) ? Math.max(lo, Math.min(hi, Math.round(n))) : d; };
function normalize(c) {
  const o = { ...DEFAULTS, ...(c && typeof c === 'object' ? c : {}) };
  return { focus: mins(o.focus, 25, 1, 180), rest: mins(o.rest, 5, 1, 60), long: mins(o.long, 15, 1, 120), rounds: mins(o.rounds, 4, 1, 12), auto: o.auto !== false, hush: o.hush !== false };
}
const clock = ms => { const s = Math.max(0, Math.ceil(ms / 1000)); return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`; };

// cfg()：现在的设置（随时可能改）；onPhase({ phase, from, done })：换到哪一段了（phase 为 'idle' 是停了），done 是今天第几个做完的番茄
function create({ cfg, now = Date.now, onPhase = () => {} }) {
  let phase = 'idle', endsAt = 0, left = 0, paused = false, done = 0, total = 0;
  const lenOf = p => normalize(cfg())[p] * 60e3;
  const enter = (p, from) => { phase = p; paused = false; endsAt = p === 'idle' ? 0 : now() + lenOf(p); left = 0; onPhase({ phase: p, from, done }); };
  // 做完一段以后该是哪一段：专注完休息（每 rounds 个专注来一次长休息），休息完接着专注
  const after = p => (p === 'focus' ? (done > 0 && done % normalize(cfg()).rounds === 0 ? 'long' : 'rest') : 'focus');
  return {
    start() { if (phase !== 'idle') return false; enter('focus', 'idle'); return true; },
    stop() { if (phase === 'idle') return false; const from = phase; done = 0; enter('idle', from); return true; },
    // 跳过这一段（专注跳过不算做完一个番茄）
    skip() { if (phase === 'idle') return false; enter(after(phase), phase); return true; },
    pause() { if (phase === 'idle' || paused) return false; left = Math.max(0, endsAt - now()); paused = true; return true; },
    resume() { if (!paused) return false; endsAt = now() + left; paused = false; return true; },
    // 每秒叫一次：到点了就换下一段（auto 关着时做完一段就停下，等用户再点开始）
    tick() {
      if (phase === 'idle' || paused || now() < endsAt) return false;
      const from = phase;
      if (from === 'focus') { done++; total++; }
      if (!normalize(cfg()).auto && from !== 'focus') { enter('idle', from); return true; }
      enter(after(from), from); return true;
    },
    state() { const rest = phase === 'idle' ? 0 : paused ? left : Math.max(0, endsAt - now()); return { phase, paused, left: rest, clock: clock(rest), done, total, name: NAMES[phase] || '' }; },
  };
}
module.exports = { create, normalize, clock, DEFAULTS, NAMES };
