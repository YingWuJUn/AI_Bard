#!/usr/bin/env node
// 假的语音进程（测试用）：不碰麦克风，按收到的命令吐出唤醒、指令、转写事件。
const emit = o => process.stdout.write(JSON.stringify(o) + '\n');
const now = () => Date.now() / 1000;
emit({ ev: 'ready', mic: 'fake-mic' });
let buf = '';
process.stdin.on('data', d => {
  buf += d; let i;
  while ((i = buf.indexOf('\n')) >= 0) {
    const m = JSON.parse(buf.slice(0, i)); buf = buf.slice(i + 1);
    if (m.cmd === 'quit') process.exit(0);
    if (m.cmd === 'set' && m.record) emit({ ev: 'transcript', text: '今天天气不错，我们出去走走吧。', start: now(), end: now() + 2, command: false });
    if (m.cmd === 'listen') { emit({ ev: 'wake', manual: true }); emit({ ev: 'command', text: process.env.FAKE_COMMAND || '帮我查一下今天几号' }); }
    if (m.cmd === 'probe') emit({ ev: 'probe', text: '测试一下', peak: 0.5 });
  }
});
process.stdin.on('end', () => process.exit(0));
