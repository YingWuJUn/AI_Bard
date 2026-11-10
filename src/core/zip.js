// 读写 zip（角色包导入导出用）。只用 Node 自带的 zlib，不加依赖，Windows / Mac 一样。
// 读：只支持普通 zip（不加密、不分卷、不是 zip64），压缩方式只认「不压缩」和 deflate；每个文件和总大小都有上限，防解压炸弹。
// 文件名不在这里检查，调用的人自己按用途检查（见 packs.js）。
const zlib = require('zlib');

const CRC_TABLE = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
function crc32(buf) { let c = 0xffffffff; for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }

const LIMITS = { entries: 2000, file: 50 * 1024 * 1024, total: 300 * 1024 * 1024 };

// 读出 zip 里的文件：[{ name, data: Buffer }]，目录项跳过。limits 可以改小
function read(buf, limits = {}) {
  const L = { ...LIMITS, ...limits };
  if (!Buffer.isBuffer(buf) || buf.length < 22) throw new Error('不是 zip 文件');
  // 找「中央目录结束」记录（在文件末尾，后面最多跟 64K 的注释）
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 65535); i--) if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error('不是 zip 文件（或者文件不完整）');
  const count = buf.readUInt16LE(eocd + 10), cdSize = buf.readUInt32LE(eocd + 12), cdOff = buf.readUInt32LE(eocd + 16);
  if (count === 0xffff || cdOff === 0xffffffff) throw new Error('这个 zip 太大（zip64），不支持');
  if (count > L.entries) throw new Error(`zip 里的文件太多（${count} 个，最多 ${L.entries}）`);
  if (cdOff + cdSize > buf.length) throw new Error('zip 文件不完整');
  const out = []; let total = 0, p = cdOff;
  for (let i = 0; i < count; i++) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== 0x02014b50) throw new Error('zip 目录读不出来');
    const flags = buf.readUInt16LE(p + 8), crc = buf.readUInt32LE(p + 16), method = buf.readUInt16LE(p + 10), csize = buf.readUInt32LE(p + 20), size = buf.readUInt32LE(p + 24);
    const nlen = buf.readUInt16LE(p + 28), elen = buf.readUInt16LE(p + 30), clen = buf.readUInt16LE(p + 32), loff = buf.readUInt32LE(p + 42);
    const name = buf.slice(p + 46, p + 46 + nlen).toString('utf8');
    p += 46 + nlen + elen + clen;
    if (name.endsWith('/') || name.endsWith('\\')) continue;
    if (flags & 1) throw new Error(`「${name}」加了密码，不支持`);
    if (size > L.file) throw new Error(`「${name}」太大了（超过 ${Math.round(L.file / 1048576)}MB）`);
    total += size; if (total > L.total) throw new Error(`zip 解压后太大了（超过 ${Math.round(L.total / 1048576)}MB）`);
    if (loff + 30 > buf.length || buf.readUInt32LE(loff) !== 0x04034b50) throw new Error(`「${name}」读不出来`);
    const start = loff + 30 + buf.readUInt16LE(loff + 26) + buf.readUInt16LE(loff + 28);
    if (start + csize > buf.length) throw new Error('zip 文件不完整');
    const raw = buf.slice(start, start + csize);
    let data;
    if (method === 0) data = Buffer.from(raw);
    else if (method === 8) { try { data = zlib.inflateRawSync(raw, { maxOutputLength: Math.max(1, size) }); } catch { throw new Error(`「${name}」解压失败`); } }
    else throw new Error(`「${name}」的压缩方式不支持`);
    if (data.length !== size) throw new Error(`「${name}」大小不对，zip 可能损坏了`);
    if (crc32(data) !== crc) throw new Error(`「${name}」校验不对，zip 可能损坏了`);
    out.push({ name, data });
  }
  return out;
}

// files: [{ name, data }] → zip Buffer。文件名用 UTF-8（标志位 11），中文名在 Windows 资源管理器和 Mac 上都能正常显示
function write(files) {
  const d = new Date(), time = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1), date = ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
  const locals = [], centrals = []; let off = 0;
  for (const f of files) {
    const name = Buffer.from(String(f.name).replace(/\\/g, '/'), 'utf8'), data = Buffer.isBuffer(f.data) ? f.data : Buffer.from(f.data);
    const comp = zlib.deflateRawSync(data), useComp = comp.length < data.length, body = useComp ? comp : data, crc = crc32(data);
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(0x0800, 6); lh.writeUInt16LE(useComp ? 8 : 0, 8);
    lh.writeUInt16LE(time, 10); lh.writeUInt16LE(date, 12); lh.writeUInt32LE(crc, 14); lh.writeUInt32LE(body.length, 18); lh.writeUInt32LE(data.length, 22); lh.writeUInt16LE(name.length, 26);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(0x0800, 8); ch.writeUInt16LE(useComp ? 8 : 0, 10);
    ch.writeUInt16LE(time, 12); ch.writeUInt16LE(date, 14); ch.writeUInt32LE(crc, 16); ch.writeUInt32LE(body.length, 20); ch.writeUInt32LE(data.length, 24); ch.writeUInt16LE(name.length, 28); ch.writeUInt32LE(off, 42);
    locals.push(lh, name, body); centrals.push(ch, name);
    off += 30 + name.length + body.length;
  }
  const cd = Buffer.concat(centrals), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10); end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(off, 16);
  return Buffer.concat([...locals, cd, end]);
}

module.exports = { read, write, crc32, LIMITS };
