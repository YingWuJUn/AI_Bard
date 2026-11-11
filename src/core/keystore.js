// 在设置里填的 API key：用系统自带的加密存在本机（Windows 用 DPAPI，Mac 用钥匙串里的密钥），
// 文件是 <数据文件夹>/keys.json，里面只有加密后的内容。不同步、不导出，换电脑要重新填。
// 按「变量名」存：连接里写的 Key 变量名是 ANTHROPIC_API_KEY，这里存的就是 ANTHROPIC_API_KEY 的值，
// 读 key 的地方（core/env.js 的 getEnv）先看这里，没有再去环境变量里找。
const fs = require('fs');
const path = require('path');
const { writeAtomic } = require('./safe');

const NAME_RE = /^[A-Za-z_][A-Za-z0-9_]{0,99}$/;

class KeyStore {
  // crypto：Electron 的 safeStorage（测试时可以换成假的）
  constructor(dir, crypto) {
    this.file = path.join(dir, 'keys.json'); this.crypto = crypto; this.cache = new Map();
    try { const raw = JSON.parse(fs.readFileSync(this.file, 'utf8')); this.data = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}; } catch { this.data = {}; }
    for (const k of Object.keys(this.data)) if (!NAME_RE.test(k) || typeof this.data[k] !== 'string') delete this.data[k];
  }
  // 能不能加密保存：Linux 没有钥匙环时 Electron 只能明文存，这种情况不收
  available() {
    try {
      if (!this.crypto || !this.crypto.isEncryptionAvailable()) return false;
      if (process.platform === 'linux' && this.crypto.getSelectedStorageBackend && this.crypto.getSelectedStorageBackend() === 'basic_text') return false;
      return true;
    } catch { return false; }
  }
  names() { return Object.keys(this.data); }
  has(name) { return typeof name === 'string' && Object.prototype.hasOwnProperty.call(this.data, name); }
  get(name) {
    if (!this.has(name)) return undefined;
    if (this.cache.has(name)) return this.cache.get(name);
    try { const v = this.crypto.decryptString(Buffer.from(this.data[name], 'base64')); this.cache.set(name, v); return v; }
    catch (e) { console.error('[key] 解不开', name, '（可能是换了系统账号或重装了系统）'); return undefined; }
  }
  set(name, value) {
    if (!NAME_RE.test(String(name || ''))) throw new Error('变量名只能用英文字母、数字和下划线');
    const v = String(value || '').trim();
    if (!v) throw new Error('key 是空的');
    if (v.length > 4096 || /[\r\n]/.test(v)) throw new Error('这看起来不像一个 key');
    if (!this.available()) throw new Error('这台电脑上没法加密保存（Linux 要先装好系统钥匙环）。还是用环境变量吧');
    this.data[name] = this.crypto.encryptString(v).toString('base64'); this.cache.set(name, v); this.save();
  }
  remove(name) { if (!this.has(name)) return false; delete this.data[name]; this.cache.delete(name); this.save(); return true; }
  save() { writeAtomic(this.file, JSON.stringify(this.data, null, 2)); }
}

module.exports = { KeyStore, NAME_RE };
