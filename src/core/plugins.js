// 插件：放在 <用户数据>/plugins/<名字>/，里面有 plugin.json 和入口 JS。
// 插件跑在主进程里，权限和程序本身一样大，只装你信任的插件。
const fs = require('fs');
const path = require('path');

class Plugins {
  constructor({ dirs, settings, makeApi, builtinDir }) { this.dirs = dirs; this.builtinDir = builtinDir; this.settings = settings; this.makeApi = makeApi; this.loaded = []; this.menuItems = []; this.handlers = {}; }
  scan() {
    const out = [], seen = new Set();
    for (const d of this.dirs) {
      try {
        for (const name of fs.readdirSync(d)) {
          const dir = path.join(d, name), manifest = path.join(dir, 'plugin.json');
          if (!fs.existsSync(manifest)) continue;
          try {
            const m = JSON.parse(fs.readFileSync(manifest, 'utf8').replace(/^\uFEFF/, '')), id = m.id || name;
            if (seen.has(id)) { console.error('插件 id 重复，跳过', dir); continue; }  // 同名插件只加载第一个（用户文件夹优先）
            seen.add(id); out.push({ ...m, id, dir, builtin: d === this.builtinDir });
          } catch {}
        }
      } catch {}
    }
    return out;
  }
  loadAll() {
    const { disabled = [], approved = [] } = this.settings.get('plugins');
    for (const p of this.scan()) {
      // 自己装的插件要在设置里勾选同意一次才会运行（插件和程序本身权限一样大）
      p.enabled = !disabled.includes(p.id) && (p.builtin || approved.includes(p.id));
      if (!p.builtin && !approved.includes(p.id)) p.status = '新插件：确认信任后勾选，重启生效';
      else if (p.enabled) {
        try { const mod = require(path.join(p.dir, p.main || 'index.js')); (mod.activate || mod)(this.makeApi(p, this)); p.status = '已加载'; }
        catch (e) { p.status = '加载失败：' + e.message; console.error(e); }
      } else if (!p.status) p.status = '已停用';
      this.loaded.push(p);
    }
  }
  on(ev, fn) { (this.handlers[ev] = this.handlers[ev] || []).push(fn); }
  emit(ev, data) { for (const fn of this.handlers[ev] || []) { try { fn(data); } catch (e) { console.error('插件事件出错', ev, e); } } }
}
module.exports = { Plugins };
