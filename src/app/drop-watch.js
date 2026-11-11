// 把文件拖到她身上：桌宠窗口平时是点穿的（透明的地方不挡鼠标），系统的拖放会直接穿过去，
// 拖的时候鼠标按着，网页那边也收不到鼠标移动，没法自己解除点穿。
// 所以主进程看着：鼠标左键按着、光标进了某只桌宠的窗口，就通知那个窗口先接住鼠标；
// 网页那边收到 dragover 才知道真是在拖东西，一会儿没等到就恢复点穿（见 renderer/pet.js）。
const { screen } = require('electron');
const ctx = require('./ctx');
const desktop = require('../core/desktop');

function setupDropWatch() {
  if (!desktop.mouseDown || desktop.mouseDown() === null) return false;   // 这个系统上读不到鼠标按键：只能先把鼠标移到她身上再拖
  let armed = null;
  setInterval(() => {
    if (ctx.isQuiet && ctx.isQuiet()) return;
    let down = false; try { down = desktop.mouseDown(); } catch {}
    if (!down) { armed = null; return; }
    const pt = screen.getCursorScreenPoint();
    for (const p of ctx.pets.values()) {
      const w = p.win; if (!w || w.isDestroyed() || !w.isVisible()) continue;
      const b = w.getBounds();
      if (pt.x >= b.x && pt.x < b.x + b.width && pt.y >= b.y && pt.y < b.y + b.height) {
        if (armed !== p.id) { armed = p.id; ctx.send(w, 'pet:drag-near', null); }
        return;
      }
    }
    armed = null;
  }, 150);
  return true;
}
module.exports = { setupDropWatch };
