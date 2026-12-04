// OBS 画面：在本机开一个小网页服务，OBS 里加「浏览器源」填这个地址，就能看到她的立绘、字幕和她正在回的弹幕。
// 只监听 127.0.0.1；地址里带一串随机口令，别的网页猜不到。
//   /o/<口令>/            画面网页（透明背景）
//   /o/<口令>/events      Server-Sent Events：一句话（line）、换表情（mood）、撤掉（clear）
//   /o/<口令>/sprite?m=表情  她的立绘（只给角色包里有的表情）
//   /o/<口令>/audio/<序号>  这句话的语音
//   POST /o/<口令>/ended   画面那边念完了一句
//   POST /o/<口令>/danmaku 弹幕姬这类工具转发弹幕进来（一条或一串 JSON）
//   /o/<口令>/lib/…       Live2D 要用的脚本：pixi、pixi-live2d-display（随程序装好），Cubism Core（你自己下载的，设置里填位置）
//   /o/<口令>/l2d/…       Live2D 模型文件夹里的文件（只给这个文件夹里的）
//   /o/<口令>/room        整个直播间（1920×1080）：背景图、正上方标题和爬塔状态、右边 Live2D 和弹幕、底部状态栏，中间留空给游戏画面
//   /o/<口令>/room-bg     直播间背景图（设置里填的图片；?t=day 白天那张）
//   /o/<口令>/music/<号>  直播音乐：曲库里的这首（支持 Range，能拖进度）；music.js 是直播间放音乐的脚本
//   POST /o/<口令>/music-ended  直播间放完一首（或者放不出来）
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PAGE = path.join(__dirname, 'overlay.html');
const SCRIPT = path.join(__dirname, 'overlay-page.js');
const ROOM = path.join(__dirname, 'room.html');
const ROOM_SCRIPT = path.join(__dirname, 'room-page.js');
const MUSIC_SCRIPT = path.join(__dirname, 'music-page.js');
const MIME = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif', '.json': 'application/json; charset=utf-8', '.moc3': 'application/octet-stream', '.wav': 'audio/wav', '.mp3': 'audio/mpeg', '.js': 'text/javascript; charset=utf-8' };
// Live2D 用的库（MIT，npm 装好的）。Cubism Core 是 Live2D 公司的，不随程序发，由 live2d().core 指过去
// 包的 exports 不让 require.resolve 直接拿 dist 里的文件，所以从 node_modules 拼路径
const NM = path.join(__dirname, '..', '..', 'node_modules');
const LIBS = {
  'pixi.js': () => path.join(NM, 'pixi.js', 'dist', 'browser', 'pixi.min.js'),
  'unsafe-eval.js': () => path.join(NM, '@pixi', 'unsafe-eval', 'dist', 'browser', 'unsafe-eval.min.js'),
  'cubism4.js': () => path.join(NM, 'pixi-live2d-display', 'dist', 'cubism4.min.js'),
};
const inside = (root, p) => { const r = path.relative(root, p); return !!r && !r.startsWith('..') && !path.isAbsolute(r); };

// live2d()：{ dir: 模型文件夹, core: live2dcubismcore.min.js 的位置 } 或 null（用立绘）
// music：{ file(号) → { file, mime } | null, snapshot() → 现在放什么, ended(play, error) }（music.js 的 makeMusic），不传就没有音乐
function makeOverlay({ moods, live2d = () => null, roomBg = (/* 'night' | 'day' */) => '', music = null, onEnded = () => {}, onDanmaku = () => 0, onClients = () => {}, log = () => {}, token } = {}) {
  token = token || crypto.randomBytes(9).toString('base64url');
  const clients = new Set();
  const audios = new Map();   // 序号 → { mime, data(Buffer) }，只留最近几句
  let server = null, port = 0, last = null, helloInfo = null;
  const room = { game: null, status: null, dm: [] };   // 直播间要的：爬塔状态、她在干嘛、最近几条弹幕（新连上的画面先补一份）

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
    if (req.method === 'POST' && rest === 'music-ended') {
      let b = ''; req.on('data', d => { b += d; if (b.length > 1000) req.destroy(); });
      req.on('end', () => { let j = {}; try { j = JSON.parse(b); } catch {} if (music) music.ended(Number(j.play), String(j.error || '')); res.writeHead(204); res.end(); });
      return;
    }
    if (req.method !== 'GET') { res.writeHead(405); return res.end(); }
    if (rest === 'music.js') { res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8' }); return res.end(fs.readFileSync(MUSIC_SCRIPT)); }
    const mm = rest.match(/^music\/([a-f0-9]{12})$/);
    if (mm) {
      const t = music && music.file(mm[1]);
      let st; try { st = t && fs.statSync(t.file); } catch {}
      if (!st || !st.isFile()) { res.writeHead(404); return res.end(); }
      // <audio> 要能跳到中间（新连上的画面从这首放到的地方接着放）：给 Range
      const r = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
      if (r && (r[1] || r[2])) {
        let a = r[1] ? Number(r[1]) : st.size - Number(r[2]), z = r[1] && r[2] ? Number(r[2]) : st.size - 1;
        a = Math.max(0, a); z = Math.min(st.size - 1, z);
        if (a > z) { res.writeHead(416, { 'Content-Range': `bytes */${st.size}` }); return res.end(); }
        res.writeHead(206, { 'Content-Type': t.mime, 'Accept-Ranges': 'bytes', 'Content-Range': `bytes ${a}-${z}/${st.size}`, 'Content-Length': z - a + 1 });
        return fs.createReadStream(t.file, { start: a, end: z }).pipe(res);
      }
      res.writeHead(200, { 'Content-Type': t.mime, 'Accept-Ranges': 'bytes', 'Content-Length': st.size });
      return fs.createReadStream(t.file).pipe(res);
    }
    if (rest === '') { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); return res.end(fs.readFileSync(PAGE)); }
    if (rest === 'page.js') { res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8' }); return res.end(fs.readFileSync(SCRIPT)); }
    // 直播间：和画面网页在同一层（地址没有结尾的 /），events、l2d/、lib/ 这些相对地址照用
    if (rest === 'room') { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); return res.end(fs.readFileSync(ROOM)); }
    if (rest === 'room.js') { res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8' }); return res.end(fs.readFileSync(ROOM_SCRIPT)); }
    if (rest === 'room-bg') {
      const file = String(roomBg(u.searchParams.get('t') === 'day' ? 'day' : 'night') || '').trim(), ext = path.extname(file).toLowerCase();
      if (!file || !/^\.(png|jpe?g|webp)$/.test(ext) || !fs.existsSync(file)) { res.writeHead(404); return res.end(); }
      res.writeHead(200, { 'Content-Type': MIME[ext] });
      return fs.createReadStream(file).pipe(res);
    }
    if (rest === 'events') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', Connection: 'keep-alive' });
      res.write('retry: 2000\n\n');
      clients.add(res); onClients(clients.size);
      if (helloInfo) send(res, helloInfo);
      if (room.game) send(res, room.game);
      if (room.status) send(res, room.status);
      if (room.dm.length) send(res, { type: 'dms', list: room.dm });
      if (music) { const m = music.snapshot(); if (m) send(res, m); }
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
    if (rest.startsWith('lib/')) {
      const name = rest.slice(4), l = live2d() || {};
      let file = null;
      try { file = name === 'core.js' ? (l.core && /\.js$/i.test(l.core) ? l.core : null) : LIBS[name] ? LIBS[name]() : null; } catch {}
      if (!file || !fs.existsSync(file)) { res.writeHead(404); return res.end(); }
      res.writeHead(200, { 'Content-Type': MIME['.js'] });
      return fs.createReadStream(file).pipe(res);
    }
    if (rest.startsWith('l2d/')) {
      const l = live2d(); if (!l || !l.dir) { res.writeHead(404); return res.end(); }
      let rel; try { rel = decodeURIComponent(rest.slice(4)); } catch { res.writeHead(400); return res.end(); }
      const root = path.resolve(l.dir), file = path.resolve(root, rel);
      if (!inside(root, file) || !fs.existsSync(file) || !fs.statSync(file).isFile()) { res.writeHead(404); return res.end(); }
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
    mood(mood, expr) { broadcast({ type: 'mood', mood, ...(expr !== undefined ? { expr } : {}) }); },
    clear() { last = null; broadcast({ type: 'clear' }); },
    hello(info) { helloInfo = { type: 'hello', ...info }; broadcast(helloInfo); },
    // 直播间用：爬塔画面变了（game）、她在想 / 出手 / 直觉（status）、进来一条弹幕礼物（dm）
    game(g) { room.game = { type: 'game', ...g, at: Date.now() }; broadcast(room.game); },
    status(st) { room.status = { type: 'status', ...st, at: Date.now() }; broadcast(room.status); },
    // 直播音乐：现在放什么（music.js 的 snapshot）
    music(m) { if (m) broadcast(m); },
    dm(d) { const x = { ...d, at: Date.now() }; room.dm.push(x); while (room.dm.length > 12) room.dm.shift(); broadcast({ type: 'dm', ...x }); },
  };
}

module.exports = { makeOverlay };
