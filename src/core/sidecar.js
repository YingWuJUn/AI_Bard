// 常驻的小进程（语音助手、Echo、本机朗读都是 Python 脚本）：一行一条 JSON 的协议，三处共用这一份。
// 管这些容易各写各的、各漏一处的细节：输出按 UTF-8 流解码（汉字切在两块里不乱码）、进程退了还往里写不变成主进程的未捕获异常、
// 一直不换行的输出不让它把内存吃光、错误输出只留最后 2000 字（出错时给用户看）、处理消息时抛的错不弄崩主进程。
const { spawn } = require('child_process');
const proc = require('./proc');

// file、args：要跑的程序和参数。env：另加的环境变量（Python 的 UTF-8 输出、不缓冲已经加上了）。
// onMessage(对象)：每一行解析出来的 JSON 对象（解析不了的行、不是对象的跳过）。onOverflow()：一行超过 maxLine 字还没换行。
// 返回 { child, send(对象) → 写进去了没有, errTail() → 最近的错误输出 }。spawn 当场失败会抛错（比如参数不对），找不到程序是 child 的 'error' 事件
/**
 * @param {string} file
 * @param {string[]} args
 * @param {{ env?: Record<string, string>, maxLine?: number, onMessage?: (m: any) => void, onOverflow?: () => void }} [opts]
 * @returns {{ child: import('child_process').ChildProcessWithoutNullStreams, send: (m: any) => boolean, errTail: () => string }}
 */
function startLineProcess(file, args, { env, maxLine = 8 * 1024 * 1024, onMessage, onOverflow } = {}) {
  // Mac / Linux 上自己一个进程组：结束时（proc.killTree、退出程序时的 killAll）连它启动的进程一起结束，不留孤儿
  const child = proc.track(spawn(file, args, { windowsHide: true, detached: process.platform !== 'win32', env: { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUNBUFFERED: '1', ...env } }));
  let buf = '', err = '', skip = false;
  child.stdin.on('error', () => {});
  child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8');
  child.stdout.on('data', d => {
    // 超长的那一行还没完：一直丢到它换行为止，后半截不能当成新的一行来解析
    if (skip) { const i = d.indexOf('\n'); if (i < 0) return; d = d.slice(i + 1); skip = false; }
    buf += d;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
      if (!line) continue;
      if (line.length > maxLine) { if (onOverflow) onOverflow(); continue; }
      let m = null; try { m = JSON.parse(line); } catch {}
      if (m && typeof m === 'object' && onMessage) { try { onMessage(m); } catch (e) { console.error('处理子进程消息出错', e); } }
    }
    if (buf.length > maxLine) { buf = ''; skip = true; if (onOverflow) onOverflow(); }
  });
  child.stderr.on('data', d => { err = (err + d).slice(-2000); });
  return {
    child,
    send: m => { try { if (child.stdin.writable) { child.stdin.write(JSON.stringify(m) + '\n'); return true; } } catch {} return false; },
    errTail: () => err,
  };
}

module.exports = { startLineProcess };
