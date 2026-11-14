// OBS 画面：在本机开一个小网页服务，OBS 里加「浏览器源」填这个地址，就能看到她的立绘、字幕和她正在回的弹幕。
// 只监听 127.0.0.1；地址里带一串随机口令，别的网页猜不到。
//   /o/<口令>/            画面网页（透明背景）
//   /o/<口令>/events      Server-Sent Events：一句话（line）、换表情（mood）、撤掉（clear）
//   /o/<口令>/sprite?m=表情  她的立绘（只给角色包里有的表情）
//   /o/<口令>/audio/<序号>  这句话的语音
//   POST /o/<口令>/ended   画面那边念完了一句
//   POST /o/<口令>/danmaku 弹幕姬这类工具转发弹幕进来（一条或一串 JSON）
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PAGE = path.join(__dirname, 'overlay.html');
const SCRIPT = path.join(__dirname, 'overlay-page.js');
const MIME = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif' };

function makeOverlay({ moods, onEnded = () => {}, onDanmaku = () => 0, onClients = () => {}, log = () => {}, token } = {}) {
  token = token || crypto.randomBytes(9).toString('base64url');
  const clients = new Set();
  const audios = new Map();   // 序号 → { mime, data(Buffer) }，只留最近几句
  let server = null, port = 0, last = null, helloInfo = null;

  const send = (res, obj) => { try { res.write(`data: ${JSON.stringify(obj)}\n\n`); } catch {} };
  const broadcast = obj => { for (const c of clients) send(c, obj); };

  function handle(req, res) {
    const u = new URL(req.url, 'http://127.0.0.1');
    const pre = `/o/${token}/`;
    if (!u.pathname.startsWith(pre) && u.pathname !== `/o/${token}`) { res.writeHead(404); return res.end(); }
    const rest = u.pathname.slice(pre.length);
    res.setHeader('Cache-Control', 'no-store');
    if (req.method === 'POST' && rest === 'ended') {
      let b = ''; req.on('data', d => { b += d; if (b.length > 1000) req.destroy(); });
      req.on('end', () => { let j = {}; try { j = JSON.parse(b); } catch {} onEnded(Number(j.seq), String(j.error || '')); res.writeHead(204); res.end(); });
      return;
    }
    if (req.method === 'POST' && rest === 'danmaku') {
      const chunks = []; let n = 0;
      req.on('data', d => { n += d.length; if (n > 256 * 1024) { res.writeHead(413); res.end(); req.destroy(); } else chunks.push(d); });
      req.on('end', () => {
        let j; try { j = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { res.writeHead(400, { 'Content-Type': 'application/json' }); return res.end('{"ok":false,"error":"不是 JSON"}'); }
        const got = onDanmaku(Array.isArray(j) ? j.slice(0, 200) : [j]);
        res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ ok: true, accepted: got }));
      });
      return;
    }
    if (req.method !== 'GET') { res.writeHead(405); return res.end(); }
    if (rest === '') { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); return res.end(fs.readFileSync(PAGE)); }
    if (rest === 'page.js') { res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8' }); return res.end(fs.readFileSync(SCRIPT)); }
    if (rest === 'events') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', Connection: 'keep-alive' });
      res.write('retry: 2000\n\n');
      clients.add(res); onClients(clients.size);
      if (helloInfo) send(res, helloInfo);
      if (last) send(res, last);
      const ping = setInterval(() => { try { res.write(': ping\n\n'); } catch {} }, 15000);
      req.on('close', () => { clearInterval(ping); clients.delete(res); onClients(clients.size); });
      return;
    }
    if (rest === 'sprite') {
      const m = moods() || {}, file = m[u.searchParams.get('m')] || m[Object.keys(m)[0]];
      if (!file || !fs.existsSync(file)) { res.writeHead(404); return res.end(); }
      res.writeHead(200, { 'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream' });
      return fs.createReadStream(file).pipe(res);
    }
    const am = rest.match(/^audio\/(\d+)$/);
    if (am) {
      const a = audios.get(Number(am[1]));
      if (!a) { res.writeHead(404); return res.end(); }
      res.writeHead(200, { 'Content-Type': a.mime, 'Content-Length': a.data.length });
      return res.end(a.data);
    }
    res.writeHead(404); res.end();
  }

  return {
    token,
    get port() { return port; },
    get clients() { return clients.size; },
    url: () => (port ? `http://127.0.0.1:${port}/o/${token}/` : ''),
    // 端口被占了就往后找一个
    listen(want = 47330) {
      return new Promise((resolve, reject) => {
        let p = want, tries = 0;
        const go = () => {
          const s = http.createServer(handle);
          s.once('error', e => { if (e.code === 'EADDRINUSE' && tries++ < 20) { p++; go(); } else reject(e); });
          s.listen(p, '127.0.0.1', () => { server = s; port = s.address().port; resolve(port); });
        };
        go();
      });
    },
    close() { for (const c of clients) try { c.end(); } catch {} clients.clear(); if (server) server.close(); server = null; port = 0; },
    // line: { seq, text, mood, reply, audio?: { mime, data(base64) } , speak: 'audio' | 'browser' | 'none' }
    line(line) {
      const { audio, ...rest } = line;
      if (audio) { audios.set(line.seq, { mime: audio.mime, data: Buffer.from(audio.data, 'base64') }); while (audios.size > 4) audios.delete(audios.keys().next().value); }
      last = { type: 'line', ...rest, audio: audio ? `audio/${line.seq}` : '', at: Date.now() };
      broadcast(last);
    },
    mood(mood) { broadcast({ type: 'mood', mood }); },
    clear() { last = null; broadcast({ type: 'clear' }); },
    hello(info) { helloInfo = { type: 'hello', ...info }; broadcast(helloInfo); },
  };
}

module.exports = { makeOverlay };
