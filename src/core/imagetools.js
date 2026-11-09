// 去白底：从图片四边开始找相连的接近白色的像素，变成透明，边缘做柔化。然后裁掉空白、缩到 700 高。
// 不依赖额外的库。效果一般时可以装插件换成更好的抠图。
const { nativeImage } = require('electron');

function removeWhiteBackground(srcPath, outPath, { maxH = 700, threshold = 236 } = {}) {
  let img = nativeImage.createFromPath(srcPath);
  if (img.isEmpty()) throw new Error('图片读不出来');
  const { width: W, height: H } = img.getSize();
  const buf = Buffer.from(img.toBitmap()); // BGRA
  const lum = i => Math.min(buf[i], buf[i + 1], buf[i + 2]);
  const sat = i => Math.max(buf[i], buf[i + 1], buf[i + 2]) - Math.min(buf[i], buf[i + 1], buf[i + 2]);
  // 模型画了假的透明格子（白 + 浅灰交替）时：四周一圈几乎全是浅色的无彩色，就把门槛降到格子里较暗的那种灰
  const edge = []; for (let x = 0; x < W; x++) edge.push(x, (H - 1) * W + x); for (let y = 0; y < H; y++) edge.push(y * W, y * W + W - 1);
  const light = edge.filter(p => { const i = p * 4; return buf[i + 3] >= 10 && sat(i) < 18 && lum(i) >= 180; });
  if (light.length > edge.length * 0.9) { const darkest = Math.min(...light.map(p => lum(p * 4))); if (darkest < threshold) threshold = Math.max(180, darkest - 4); }
  const isBg = p => { const i = p * 4; return buf[i + 3] < 10 || (lum(i) >= threshold && sat(i) < 18); };
  const bg = new Uint8Array(W * H), stack = [];
  for (let x = 0; x < W; x++) stack.push(x, (H - 1) * W + x);
  for (let y = 0; y < H; y++) stack.push(y * W, y * W + W - 1);
  while (stack.length) {
    const p = stack.pop(); if (bg[p] || !isBg(p)) continue; bg[p] = 1;
    const x = p % W, y = (p / W) | 0;
    if (x > 0) stack.push(p - 1); if (x < W - 1) stack.push(p + 1);
    if (y > 0) stack.push(p - W); if (y < H - 1) stack.push(p + W);
  }
  let minX = W, minY = H, maxX = 0, maxY = 0;
  for (let p = 0; p < W * H; p++) {
    const i = p * 4;
    if (bg[p]) { buf[i + 3] = 0; continue; }
    const x = p % W, y = (p / W) | 0;
    // 贴着背景的浅色像素做半透明，边缘不发白
    const nearBg = (x > 0 && bg[p - 1]) || (x < W - 1 && bg[p + 1]) || (y > 0 && bg[p - W]) || (y < H - 1 && bg[p + W]);
    if (nearBg) { const l = lum(i); if (l > 200) buf[i + 3] = Math.round(buf[i + 3] * Math.max(0, (255 - l) / 55)); }
    if (buf[i + 3] > 20) { if (x < minX) minX = x; if (x > maxX) maxX = x; if (y < minY) minY = y; if (y > maxY) maxY = y; }
  }
  img = nativeImage.createFromBitmap(buf, { width: W, height: H });
  if (maxX > minX && maxY > minY) img = img.crop({ x: minX, y: minY, width: maxX - minX + 1, height: maxY - minY + 1 });
  const s = img.getSize(); if (s.height > maxH) img = img.resize({ height: maxH, quality: 'best' });
  require('fs').writeFileSync(outPath, img.toPNG());
  return outPath;
}

function hasTransparency(p) {
  const img = nativeImage.createFromPath(p); const b = img.toBitmap();
  for (let i = 3; i < b.length; i += 4 * 97) if (b[i] < 250) return true;
  return false;
}
// 背景一定要透明（决策 89）：画立绘、表情的提示词都带上这一句
const TRANSPARENT_BG = 'full body, centered. TRANSPARENT BACKGROUND IS REQUIRED: output a PNG with a real alpha channel where everything outside the character is fully transparent. Do not draw any background, scenery, floor, shadow, frame, text, or a fake checkerboard pattern. If true transparency is impossible, use a flat pure white #FFFFFF background instead';
// 一张图（模型画的或用户给的）→ 透明背景的 PNG：本来就透明的直接复制，白底的去掉白底
function toTransparentPng(src, out) {
  if (hasTransparency(src)) { if (src !== out) require('fs').copyFileSync(src, out); }
  else removeWhiteBackground(src, out);
  return out;
}
module.exports = { removeWhiteBackground, hasTransparency, toTransparentPng, TRANSPARENT_BG };
