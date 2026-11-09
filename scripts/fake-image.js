#!/usr/bin/env node
// 测试用的假绘图命令：fake-image.js --prompt 描述 --out 输出.png [--ref 参考图] [--checker]（背景画成假的透明格子）
// 画一张白底上的彩色圆（颜色按描述算），模仿绘图模型出的白底立绘。设了 FAKE_IMAGE_LOG 时把每次的参数追加进去，方便测试检查。
const fs = require('fs'), zlib = require('zlib');
const a = process.argv.slice(2), arg = k => { const i = a.indexOf(k); return i >= 0 ? a[i + 1] : null; };
const prompt = arg('--prompt') || '', out = arg('--out'), ref = arg('--ref'), checker = a.includes('--checker');
if (!out) { console.error('没给 --out'); process.exit(2); }
let h = 0; for (const c of prompt) h = (h * 31 + c.codePointAt(0)) >>> 0;
const W = 120, H = 160, col = [h & 255, (h >> 8) & 255, (h >> 16) & 160];
const raw = Buffer.alloc((W * 3 + 1) * H);
for (let y = 0; y < H; y++) {
  raw[y * (W * 3 + 1)] = 0;
  for (let x = 0; x < W; x++) {
    const inside = (x - 60) ** 2 / 45 ** 2 + (y - 85) ** 2 / 65 ** 2 < 1, o = y * (W * 3 + 1) + 1 + x * 3;
    const bg = checker && ((x >> 3) + (y >> 3)) % 2 ? 204 : 255;
    raw[o] = inside ? col[0] : bg; raw[o + 1] = inside ? col[1] : bg; raw[o + 2] = inside ? col[2] : bg;
  }
}
const crcT = []; for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; crcT[n] = c >>> 0; }
const crc = b => { let c = 0xffffffff; for (const x of b) c = crcT[(c ^ x) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
const chunk = (t, d) => { const len = Buffer.alloc(4); len.writeUInt32BE(d.length); const td = Buffer.concat([Buffer.from(t), d]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([len, td, c]); };
const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(W, 0); ihdr.writeUInt32BE(H, 4); ihdr[8] = 8; ihdr[9] = 2;
fs.writeFileSync(out, Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]));
if (process.env.FAKE_IMAGE_LOG) fs.appendFileSync(process.env.FAKE_IMAGE_LOG, JSON.stringify({ prompt, ref, out }) + '\n');
