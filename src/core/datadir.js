// 数据文件夹放在哪（决策 #94）：设置、记忆、角色包、插件数据、程序缓存都在这一个文件夹里。
// 默认是系统给的位置（Windows %APPDATA%\xiaoke-pet，Mac ~/Library/Application Support/xiaoke-pet）。
// 换位置：在默认位置留一个 location.json 记着新位置；要搬的话写上 moveFrom，下次启动时（还没打开任何数据文件之前）
// 先完整复制过去、核对数量和大小，都对了才删掉旧的。复制出错就留在原地，什么都不删。
// 不依赖 Electron，方便在 Node 里单测。
const fs = require('fs');
const path = require('path');

const POINTER = 'location.json';
// 这些是 Chromium 自己的缓存，搬不搬都行；判断「文件夹是不是空的」时也不算
const CACHE = new Set(['Cache', 'Code Cache', 'GPUCache', 'DawnCache', 'DawnGraphiteCache', 'DawnWebGPUCache', 'GrShaderCache', 'ShaderCache', 'Crashpad', 'blob_storage', 'Shared Dictionary', 'SharedStorage', 'SharedStorage-wal', 'Network', 'Session Storage', 'Local Storage', 'IndexedDB', 'WebStorage', 'Service Worker', 'Dictionaries', 'Local State', 'Preferences', 'Trust Tokens', 'Trust Tokens-journal', 'TransportSecurity', 'Network Persistent State', 'Cookies', 'Cookies-journal', 'databases', 'VideoDecodeStats', 'lockfile', 'SingletonLock', 'SingletonCookie', 'SingletonSocket', 'DIPS', 'DIPS-wal', 'Partitions', 'DevToolsActivePort', 'Extension State', 'GPUPersistentCache', 'declarative_performance_observer.db', 'declarative_performance_observer.db-journal']);
const isData = dir => fs.existsSync(path.join(dir, 'settings.json'));

const readPointer = def => { try { const j = JSON.parse(fs.readFileSync(path.join(def, POINTER), 'utf8')); return j && typeof j === 'object' ? j : {}; } catch { return {}; } };
function writePointer(def, data) {
  fs.mkdirSync(def, { recursive: true });
  const f = path.join(def, POINTER), tmp = f + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify({ ...data, at: new Date().toISOString() }, null, 2)); fs.renameSync(tmp, f);
}
const same = (a, b) => { const x = path.resolve(a), y = path.resolve(b); return process.platform === 'win32' || process.platform === 'darwin' ? x.toLowerCase() === y.toLowerCase() : x === y; };
const inside = (child, parent) => { const r = path.relative(path.resolve(parent), path.resolve(child)); return !!r && !r.startsWith('..') && !path.isAbsolute(r); };
// 文件夹里除了缓存和 location.json 之外有没有东西
function meaningful(dir) { try { return fs.readdirSync(dir).filter(n => n !== POINTER && !CACHE.has(n) && !n.startsWith('.')); } catch { return []; } }

// 选了一个文件夹之后：会怎么做。返回 { mode: 'use' | 'move', dir, note } 或抛错
function plan(target, current) {
  if (!target || !path.isAbsolute(target)) throw new Error('要选一个完整的文件夹路径');
  target = path.resolve(target);
  if (same(target, current)) throw new Error('数据已经在这个文件夹里了');
  if (inside(target, current)) throw new Error('不能放进现在的数据文件夹里面');
  if (inside(current, target) && isData(target)) throw new Error('这个文件夹包着现在的数据文件夹，选别的吧');
  if (isData(target)) return { mode: 'use', dir: target, note: '这个文件夹里已经有一份小克的数据（比如以前搬过去的、重装前留下的）。会直接改用那一份，现在这份不动也不搬。' };
  if (!meaningful(target).length) return { mode: 'move', dir: target, note: '会把现在的数据搬到这个文件夹，搬完再删掉原来的。' };
  const sub = path.join(target, 'xiaoke-pet');
  if (isData(sub)) return { mode: 'use', dir: sub, note: `里面的 xiaoke-pet 文件夹已经有一份小克的数据，会直接改用那一份，现在这份不动也不搬。` };
  if (meaningful(sub).length) throw new Error('这个文件夹里已经有别的东西，换一个空文件夹吧');
  return { mode: 'move', dir: sub, note: `这个文件夹里已经有别的东西，所以会在里面建一个 xiaoke-pet 文件夹放数据。搬完再删掉原来的。` };
}

// 记下要换的位置（下次启动生效）。mode 'move' 时下次启动先搬
function choose(def, current, { mode, dir }) {
  if (mode !== 'use' && mode !== 'move') throw new Error('不知道要怎么换');
  writePointer(def, same(dir, def) ? { dir: null, ...(mode === 'move' ? { moveFrom: current } : {}) } : { dir: path.resolve(dir), ...(mode === 'move' ? { moveFrom: current } : {}) });
}

function listFiles(root) {
  const out = [];
  (function walk(d, rel) {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (!rel && (e.name === POINTER || CACHE.has(e.name))) continue;
      const r = rel ? path.join(rel, e.name) : e.name, full = path.join(d, e.name);
      if (e.isDirectory()) walk(full, r); else if (e.isFile()) out.push({ rel: r, size: fs.statSync(full).size });
    }
  })(root, '');
  return out;
}
const pause = ms => { try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); } catch {} };

// 搬家：复制 → 核对 → 删旧的（缓存不搬，直接删）。复制或核对不对就抛错，旧的原样留着。
// 目标那边只动这次自己新建的东西：已经有同名的文件（哪怕是个断掉的链接）就停下，不覆盖；
// 回滚时只删这次复制过去的文件和这次建的文件夹（里面被别的程序放了东西的文件夹也留着）
function move(from, to) {
  const files = listFiles(from), made = [], dirs = [];
  // 一层一层建，记下哪些是这次建的。目标里面已经有的那几层不能是链接（不然会复制到目标外面去）
  const mkdir = d => {
    const todo = [];
    for (let p = d; ; p = path.dirname(p)) {
      let st = null; try { st = fs.lstatSync(p); } catch {}
      if (st) { if (inside(p, to) && !st.isDirectory()) throw new Error(`目标里的 ${path.relative(to, p)} 不是普通文件夹`); break; }
      todo.unshift(p);
      if (path.dirname(p) === p) break;
    }
    for (const p of todo) { fs.mkdirSync(p); dirs.push(p); }
  };
  try {
    mkdir(to);
    for (const f of files) {
      const src = path.join(from, f.rel), dst = path.join(to, f.rel);
      mkdir(path.dirname(dst));
      // 上一个进程刚退出，Windows 上文件可能还被占着一会儿：重试几次。COPYFILE_EXCL：那边已经有就失败，不覆盖
      for (let i = 0; ; i++) {
        try { fs.copyFileSync(src, dst, fs.constants.COPYFILE_EXCL); made.push(dst); break; }
        catch (e) {
          if (e.code === 'EEXIST') throw new Error(`目标里已经有 ${f.rel}`);
          if (i >= 10) throw e;
          pause(500);
        }
      }
    }
    for (const f of files) {
      let st; try { st = fs.statSync(path.join(to, f.rel)); } catch { throw new Error(`复制后找不到 ${f.rel}`); }
      if (st.size !== f.size) throw new Error(`复制后 ${f.rel} 大小不对`);
    }
  } catch (e) {
    // 没搬成：把这次复制过去的半份删掉。
    // 不删的话那边已经有 settings.json，以后再选这个文件夹会被当成「已经有一份数据」直接改用，丢掉没复制完的部分
    for (const f of made.reverse()) try { fs.rmSync(f, { force: true }); } catch {}
    for (const d of dirs.reverse()) try { fs.rmdirSync(d); } catch {}   // 只删空的：不空说明别人往里放了东西
    throw e;
  }
  // 都对了：删旧的（默认位置里的 location.json 要留着）
  for (const n of fs.readdirSync(from)) if (n !== POINTER) try { fs.rmSync(path.join(from, n), { recursive: true, force: true }); } catch {}
  return files.length;
}

// 启动时调用（app ready 之前）：返回这次用哪个文件夹，以及要告诉用户的事
function startup(def) {
  const p = readPointer(def);
  let dir = p.dir && path.isAbsolute(p.dir) ? p.dir : def;
  const notes = [];
  if (p.moveFrom && fs.existsSync(p.moveFrom) && !same(p.moveFrom, dir)) {
    try { const n = move(p.moveFrom, dir); notes.push({ ok: true, text: `数据搬好了（${n} 个文件），现在放在 ${dir}` }); }
    catch (e) {
      // 搬不过去：回到原来的位置，原来的数据一点没删
      notes.push({ ok: false, text: `数据没搬成（${e.message}），这次还用原来的位置 ${p.moveFrom}` });
      dir = p.moveFrom;
    }
    try { writePointer(def, same(dir, def) ? { dir: null } : { dir }); } catch {}
  }
  let missing = false;
  if (!same(dir, def)) { try { fs.mkdirSync(dir, { recursive: true }); fs.accessSync(dir, fs.constants.W_OK); } catch { missing = true; } }
  return { dir, custom: !same(dir, def), missing, notes };
}

module.exports = { POINTER, plan, choose, startup, move, readPointer, writePointer, isData };
