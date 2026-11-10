// 子进程工具：Windows 上 npm 装的 CLI 是 .cmd 外壳，直接 spawn 会失败；这里统一处理。
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

// 有些 CLI 装在不进 PATH 的固定位置（比如 Windows 上的反重力 agy），这里一并找
const EXTRA_DIRS = { agy: () => process.platform === 'win32' && process.env.LOCALAPPDATA ? [path.join(process.env.LOCALAPPDATA, 'agy', 'bin')] : [] };

function which(cmd) {
  const exts = process.platform === 'win32' ? ['.exe', '.cmd', '.bat', ''] : [''];
  for (const dir of [...(process.env.PATH || '').split(path.delimiter), ...(EXTRA_DIRS[cmd] ? EXTRA_DIRS[cmd]() : [])]) {
    for (const ext of exts) {
      const p = path.join(dir, cmd + ext);
      try { if (fs.statSync(p).isFile()) return p; } catch {}
    }
  }
  return null;
}

// npm 的 .cmd 外壳里能找到真正的 JS 入口，用 Electron 自带的 Node 跑它，避免 cmd.exe 引号问题
function resolveNodeShim(cmdPath) {
  if (!cmdPath || !/\.cmd$/i.test(cmdPath)) return null;
  try {
    const txt = fs.readFileSync(cmdPath, 'utf8');
    const m = txt.match(/"%dp0%\\([^"]+\.(?:m?js|cjs))"/i);
    if (m) return path.join(path.dirname(cmdPath), m[1]);
  } catch {}
  return null;
}

function run(cmd, args, { input, cwd, timeout = 180000, env } = {}) {
  return new Promise((resolve, reject) => {
    let file = which(cmd) || cmd, argv = args;
    const shim = resolveNodeShim(file);
    const opts = { cwd, env: { ...process.env, ...env }, windowsHide: true };
    if (shim) {
      // 优先用系统装的 Node（有些 CLI 要求较新的 Node），没有再用 Electron 自带的
      const sysNode = which('node');
      argv = [shim, ...args];
      if (sysNode) file = sysNode; else { file = process.execPath; opts.env.ELECTRON_RUN_AS_NODE = '1'; }
    }
    else if (/\.(cmd|bat)$/i.test(file)) { opts.shell = true; argv = args.map(a => /[\s"&|<>^]/.test(a) ? `"${a.replace(/"/g, '""')}"` : a); file = `"${file}"`; }
    const child = spawn(file, argv, opts);
    let out = '', err = '';
    // 超时：Windows 上 kill 只杀外壳，用 taskkill /T 把整棵进程树一起结束
    const timer = setTimeout(() => {
      if (process.platform === 'win32' && child.pid) spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true }).on('error', () => {});
      else child.kill('SIGKILL');
      reject(new Error(`${cmd} 超时`));
    }, timeout);
    child.stdout.on('data', d => (out += d));
    child.stderr.on('data', d => (err += d));
    child.on('error', e => { clearTimeout(timer); reject(e); });
    child.on('close', code => { clearTimeout(timer); code === 0 ? resolve({ out, err }) : reject(new Error(`${cmd} 退出码 ${code}: ${(err || out).slice(-400)}`)); });
    if (input != null) child.stdin.end(input, 'utf8'); else child.stdin.end();
  });
}

module.exports = { which, run };
