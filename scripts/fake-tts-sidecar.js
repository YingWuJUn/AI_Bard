#!/usr/bin/env node
// 假的语音模型进程（测试用），协议和 plugins/speech/tts/sidecar/cosyvoice_server.py 一样：
// 每句回一段静音，长度按字数算；FAKE_TTS_DELAY 是每句「合成」花的毫秒数；收到的请求记进 FAKE_TTS_LOG。
const fs = require('fs');
const out = o => process.stdout.write(JSON.stringify(o) + '\n');
const delay = Number(process.env.FAKE_TTS_DELAY) || 30, log = process.env.FAKE_TTS_LOG;
const seen = [];
const note = x => { seen.push(x); if (log) fs.writeFileSync(log, JSON.stringify({ argv: process.argv.slice(2), seen })); };
if (log) fs.writeFileSync(log, JSON.stringify({ argv: process.argv.slice(2), seen }));
out({ ev: 'loading', what: 'model' });
// FAKE_TTS_HANG：一直不说准备好了（加载卡住）；FAKE_TTS_FLOOD：往外写一大堆不换行的东西
if (process.env.FAKE_TTS_FLOOD) process.stdout.write('x'.repeat(9 * 1024 * 1024));
if (!process.env.FAKE_TTS_HANG) setTimeout(() => out({ ev: 'ready', rate: 24000, model: 'Fake', device: 'cpu', load_s: 0.1 }), 60);
let buf = '', chain = Promise.resolve();
process.stdin.on('data', d => {
  buf += d; let i;
  while ((i = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1); if (!line) continue;
    const req = JSON.parse(line);
    if (req.cmd === 'quit') process.exit(0);
    if (req.cmd !== 'speak') continue;
    chain = chain.then(() => new Promise(r => setTimeout(() => {   // 和真的一样：一句一句来
      note({ ...req, at: Date.now() });
      if (/出错/.test(req.text)) out({ ev: 'error', id: req.id, msg: 'RuntimeError: 假的出错' });
      else { out({ ev: 'chunk', id: req.id, pcm: Buffer.alloc(2400 * req.text.length).toString('base64'), rate: 24000 }); out({ ev: 'done', id: req.id, seconds: req.text.length / 10, took: delay / 1000, first: delay / 1000 }); }
      r();
    }, delay)));
  }
});
process.stdin.on('end', () => process.exit(0));
