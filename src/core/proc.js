// 子进程工具：Windows 上 npm 装的 CLI 是 .cmd 外壳，直接 spawn 会失败；这里统一处理。
const { spawn, spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

// 有些 CLI 装在不进 PATH 的固定位置（比如 Windows 上的反重力 agy），这里一并找
const EXTRA_DIRS = { agy: () => process.platform === 'win32' && process.env.LOCALAPPDATA ? [path.join(process.env.LOCALAPPDATA, 'agy', 'bin')] : [] };

function runnable(p) {
  try {
    if (!fs.statSync(p).isFile()) return false;
    if (process.platform === 'win32') return /\.(exe|cmd|bat|com)$/i.test(p);
    fs.accessSync(p, fs.constants.X_OK); return true;
  } catch { return false; }
}
function which(cmd) {
  const exts = process.platform === 'win32' ? ['.exe', '.cmd', '.bat', ''] : [''];
  // 填的是完整路径：直接看这个文件在不在（以前拼到 PATH 的每个文件夹后面去找，永远找不到，连接就一直显示「没装」）
  // 得是能运行的：Windows 上看扩展名（.exe / .cmd / .bat / .com），别的系统看有没有执行权限。随手填一个普通文件（比如 README.md）不算装了
  if (cmd && path.isAbsolute(cmd)) { for (const ext of ['', ...exts.filter(Boolean)]) { if (runnable(cmd + ext)) return cmd + ext; } return null; }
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

// ---- Windows 批处理（.cmd / .bat）----
// 批处理只能经 cmd.exe 启动，而 cmd.exe 会把参数里的 %变量% 换成真实的值、把 & | > 当成命令符号。
// 提示词是别人写的（用户、项目文件、模型），不能让它被这样解释：自己拼命令行，把每个特殊字符都用 ^ 转义
// （和 cross-spawn 的做法一样）。批处理把参数转给真正的程序时 cmd 会再解析一次，所以转义两层。
const CMD_META = /([()\][%!^"`<>&|;, *?])/g;
function escapeCmdArg(arg) {
  // cmd 的命令行里换行就是命令结束，转义不了：换成空格（提示词变成一行，意思不变）
  let a = String(arg).replace(/\r?\n|\r/g, ' ');
  a = a.replace(/(?=(\\+?)?)\1"/g, '$1$1\\"').replace(/(?=(\\+?)?)\1$/, '$1$1');   // 给最终程序看的引号规则
  a = `"${a}"`;
  return a.replace(CMD_META, '^$1').replace(CMD_META, '^$1');
}
// 怎么启动 file：返回 { file, args, options }。普通程序原样；npm 的 .cmd 外壳直接用 Node 跑里面的 JS；别的批处理走上面的转义
function launchSpec(file, args) {
  const shim = resolveNodeShim(file);
  if (shim) {
    // 优先用系统装的 Node（有些 CLI 要求较新的 Node），没有再用 Electron 自带的
    const sysNode = which('node');
    return sysNode ? { file: sysNode, args: [shim, ...args], options: {} } : { file: process.execPath, args: [shim, ...args], options: {}, env: { ELECTRON_RUN_AS_NODE: '1' } };
  }
  if (/\.(cmd|bat)$/i.test(file)) {
    const line = [String(file).replace(CMD_META, '^$1'), ...args.map(escapeCmdArg)].join(' ');
    return { file: process.env.comspec || 'cmd.exe', args: ['/d', '/s', '/c', `"${line}"`], options: { windowsVerbatimArguments: true } };
  }
  return { file, args, options: {} };
}

// 结束一个子进程连同它启动的进程：Windows 用 taskkill /T；Mac / Linux 子进程自己一个进程组，整组一起杀
function killTree(child) {
  if (!child || !child.pid) return;
  try {
    if (process.platform === 'win32') spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true }).on('error', () => {});
    else { try { process.kill(-child.pid, 'SIGKILL'); } catch { child.kill('SIGKILL'); } }
  } catch {}
}

// 还在跑的子进程：程序退出时一起结束，不留下没人管的孤儿进程（命令行 AI、harness 这些）
const live = new Set();
function track(child) {
  if (!child) return child;
  live.add(child);
  const drop = () => live.delete(child);
  child.on('close', drop); child.on('exit', drop); child.on('error', drop);
  return child;
}
function killAll() {
  for (const child of [...live]) {
    try {
      // 退出时要等 taskkill 做完（异步的话程序先退了，它可能来不及跑）
      if (process.platform === 'win32' && child.pid) spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, timeout: 3000 });
      else killTree(child);
    } catch {}
    live.delete(child);
  }
}
const running = () => live.size;

const MAX_OUT = 32 * 1024 * 1024;   // 输出最多留这么多，再多说明它在刷屏，直接停掉

// 跑一个命令，等它结束。timeout：最长跑多久；signal：中途喊停；maxOut：输出上限
// stallMs：这么久一点输出都没有就当它卡住了（比如在等登录确认、更新提示），停掉。0 = 不查
/**
 * @param {string} cmd
 * @param {string[]} args
 * @param {{ input?: string | null, cwd?: string, timeout?: number, env?: Record<string, string>, signal?: AbortSignal, maxOut?: number, stallMs?: number }} [opts]
 * @returns {Promise<{ out: string, err: string }>}
 */
function run(cmd, args, { input, cwd, timeout = 180000, env, signal, maxOut = MAX_OUT, stallMs = 0 } = {}) {
  return new Promise((resolve, reject) => {
    if (signal && signal.aborted) return reject(new Error('已停止'));
    const spec = launchSpec(which(cmd) || cmd, args);
    const opts = { cwd, env: { ...process.env, ...env, ...(spec.env || {}) }, windowsHide: true, detached: process.platform !== 'win32', ...spec.options };
    // 命令行太长起不来时，原始报错（spawn E2BIG / ENAMETOOLONG）看不懂：换成人话
    const tooLong = e => (/^(E2BIG|ENAMETOOLONG)$/.test(e && e.code) ? Object.assign(new Error(`${cmd} 起不来：要传的内容太长，命令行放不下。少带一点文件，或者换成 API 连接`), { code: e.code }) : e);
    let child; try { child = track(spawn(spec.file, spec.args, opts)); } catch (e) { return reject(tooLong(e)); }
    let out = '', err = '', done = false, stall = null;
    const finish = (fn, v) => { if (done) return; done = true; clearTimeout(timer); clearTimeout(stall); if (signal) signal.removeEventListener('abort', onAbort); fn(v); };
    const stop = why => { killTree(child); finish(reject, new Error(why)); };
    const timer = setTimeout(() => stop(`${cmd} 超时`), timeout);
    const poke = () => { if (!stallMs || done) return; clearTimeout(stall); stall = setTimeout(() => stop(`${cmd} 已经 ${Math.round(stallMs / 1000)} 秒没有任何输出，可能在等你登录或确认什么，已经停掉。在终端里单独运行一次 ${cmd} 看看`), stallMs); };
    poke();
    const onAbort = () => stop('已停止');
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
    const grow = (which, d) => { poke(); if (which === 'out') out += d; else err += d; if (out.length + err.length > maxOut) stop(`${cmd} 的输出太多（超过 ${Math.round(maxOut / 1048576)}MB），已经停掉`); };
    // 按流解码：一个汉字的几个字节分两次到也不会变成乱码（按块 toString 会把切开的字变成 �）
    child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8');
    child.stdout.on('data', d => grow('out', d));
    child.stderr.on('data', d => grow('err', d));
    child.on('error', e => finish(reject, tooLong(e)));
    child.on('close', code => (code === 0 ? finish(resolve, { out, err }) : finish(reject, new Error(`${cmd} 退出码 ${code}: ${(err || out).slice(-400)}`))));
    child.stdin.on('error', () => {});
    if (input != null) child.stdin.end(input, 'utf8'); else child.stdin.end();
  });
}

// 这条命令能不能起来：命令行有长度上限，超了程序根本起不来（ENAMETOOLONG / E2BIG），拖一个长文件进来聊天就会这样。
// Windows 整条命令行最多 32767 个字，经 cmd.exe 启动的批处理只有 8191；Linux 单个参数最多 128 KB，Mac 全部参数加环境变量约 1 MB
function fits(cmd, args) {
  if (process.platform === 'win32') {
    const s = launchSpec(which(cmd) || cmd, args);
    if (s.options.windowsVerbatimArguments) return `"${s.file}" ${s.args.join(' ')}`.length < 8000;
    // Node 给每个参数加引号，引号和反斜杠可能要转义：按最坏的情况算
    return [s.file, ...s.args].reduce((n, a) => n + String(a).length + (String(a).match(/["\\]/g) || []).length + 3, 0) < 32000;
  }
  const sizes = args.map(a => Buffer.byteLength(String(a)) + 1);
  return sizes.every(n => n < 128 * 1024) && sizes.reduce((a, b) => a + b, 0) < 512 * 1024;
}

// 打包后的程序在 app.asar 里，外面的程序（Python 等）读不到里面的文件：要交给外部程序的脚本在 package.json 的 asarUnpack 里解包，路径换到 app.asar.unpacked
const unpacked = p => String(p).replace(/app\.asar([\\/])/, 'app.asar.unpacked$1');
module.exports = { which, run, fits, launchSpec, killTree, escapeCmdArg, track, killAll, running, unpacked };
