// 走动：把桌宠窗口平滑地移到 (x, y)（窗口左上角，DIP）。
// style: hop 蹦跳着走 / walk 用行走帧 / jump 抛物线跳上跳下 / fall 掉下去 / instant 直接挪（跟着脚下的窗口）
const { send } = require('./ctx');

function movePet(pet, x, y, { style = 'hop', speed = 110, arc } = {}) {
  cancelMove(pet);
  const win = pet.win; if (!win || win.isDestroyed()) return Promise.resolve(false);
  if (style === 'instant') { win.setPosition(Math.round(x), Math.round(y)); return Promise.resolve(true); }
  const [x0, y0] = win.getPosition(), dx = Math.round(x) - x0, dy = Math.round(y) - y0, dist = Math.hypot(dx, dy);
  if (dist < 2) return Promise.resolve(true);
  const ms = style === 'jump' || style === 'fall' ? Math.min(900, 380 + dist * 0.9) : Math.max(300, dist / speed * 1000);
  const h = arc ?? (style === 'jump' ? Math.min(120, 40 + Math.abs(dy) * 0.25) : 0);
  pet.moving = true;
  send(win, 'pet:move', { state: 'start', style: style === 'fall' ? 'jump' : style, dir: dx < 0 ? 'left' : 'right' });
  return new Promise(resolve => {
    const t0 = Date.now();
    pet.moveTimer = setInterval(() => {
      if (!win || win.isDestroyed()) { cancelMove(pet); return resolve(false); }
      const t = Math.min(1, (Date.now() - t0) / ms);
      const e = style === 'fall' ? t * t : t;  // 掉落加速，其余匀速
      win.setPosition(Math.round(x0 + dx * e), Math.round(y0 + dy * e - h * 4 * t * (1 - t)));
      if (t >= 1) { finishMove(pet); resolve(true); }
    }, 16);
    pet.moveResolve = resolve;
  });
}
function finishMove(pet) {
  clearInterval(pet.moveTimer); pet.moveTimer = null; pet.moving = false; pet.moveResolve = null;
  if (pet.win && !pet.win.isDestroyed()) { send(pet.win, 'pet:move', { state: 'stop' }); const [x, y] = pet.win.getPosition(); pet.settings.apply({ x, y }, { record: false }); }
}
function cancelMove(pet) { if (!pet.moveTimer) return; const r = pet.moveResolve; finishMove(pet); r && r(false); }

module.exports = { movePet, cancelMove };
