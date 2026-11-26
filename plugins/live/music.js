// 直播音乐：开播后放本机曲库里的 BGM（随机或按顺序）；开着爬塔时跟着画面换歌单（战斗、Boss、商店、篝火）。不开放点歌（用户 2026-11-26 定的）。
// 音乐在直播间页面（OBS 浏览器源）里放，她说话时那边自己把音量压低（music-page.js），OBS 不用另加音源。
// 不依赖 Electron，测试里直接 new 出来用（scripts/test-live.js）。
//
// 曲库文件夹：
//   根目录（或「平时」子文件夹）里的曲子 = 平时放的
//   子文件夹「战斗」「Boss」「商店」「篝火」= 爬塔到了那种画面放的（没有就接着放平时的；Boss 没有就用战斗的）
//   别的子文件夹里的也算平时的
//   曲名、作者：先看同一个文件夹里的 曲目.json / music.json（{ "文件名.mp3": { "title": "", "artist": "", "license": "" } }），
//   再看 mp3 里的标签（ID3v2）、m4a 里的标签，都没有就按文件名「作者 - 曲名.mp3」猜（开头的 01、P1- 这种序号去掉）
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const AUDIO = { '.mp3': 'audio/mpeg', '.ogg': 'audio/ogg', '.oga': 'audio/ogg', '.opus': 'audio/ogg', '.m4a': 'audio/mp4', '.aac': 'audio/aac', '.wav': 'audio/wav', '.flac': 'audio/flac', '.webm': 'audio/webm' };
const SCENE_DIRS = { battle: /^(战斗|battle|combat|fight)$/i, boss: /^(boss|首领)$/i, shop: /^(商店|shop|merchant)$/i, rest: /^(篝火|休息|rest|campfire)$/i, normal: /^(平时|normal|default|bgm)$/i };
const SCENE_NAME = { normal: '平时', battle: '战斗', boss: 'Boss', shop: '商店', rest: '篝火' };
const FALLBACK = { boss: ['boss', 'battle', 'normal'], battle: ['battle', 'normal'], shop: ['shop', 'normal'], rest: ['rest', 'normal'], normal: ['normal'] };
const MAX_FILES = 3000;

// 爬塔画面 → 歌单。战斗里弹出来的选牌、弹窗不换（null = 保持现在的）
function sceneOf(type) {
  if (!type) return 'normal';
  if (type === 'boss') return 'boss';
  if (type === 'monster' || type === 'elite') return 'battle';
  if (type === 'hand_select' || type === 'card_select' || type === 'overlay') return null;
  if (type === 'shop' || type === 'fake_merchant') return 'shop';
  if (type === 'rest_site') return 'rest';
  return 'normal';
}

// ---------- 曲名、作者 ----------
function readId3(file) {
  let fd; try { fd = fs.openSync(file, 'r'); } catch { return {}; }
  try {
    const head = Buffer.alloc(10); if (fs.readSync(fd, head, 0, 10, 0) < 10 || head.toString('latin1', 0, 3) !== 'ID3') return {};
    const ver = head[3], size = ((head[6] & 0x7f) << 21) | ((head[7] & 0x7f) << 14) | ((head[8] & 0x7f) << 7) | (head[9] & 0x7f);
    if (ver !== 3 && ver !== 4) return {};
    const body = Buffer.alloc(Math.min(size, 256 * 1024)); fs.readSync(fd, body, 0, body.length, 10);
    const out = {}; let i = 0;
    if (head[5] & 0x40) { const ext = ver === 4 ? ((body[0] & 0x7f) << 21) | ((body[1] & 0x7f) << 14) | ((body[2] & 0x7f) << 7) | (body[3] & 0x7f) : body.readUInt32BE(0) + 4; i = ext; }
    while (i + 10 <= body.length) {
      const id = body.toString('latin1', i, i + 4); if (!/^[A-Z0-9]{4}$/.test(id)) break;
      const n = ver === 4 ? ((body[i + 4] & 0x7f) << 21) | ((body[i + 5] & 0x7f) << 14) | ((body[i + 6] & 0x7f) << 7) | (body[i + 7] & 0x7f) : body.readUInt32BE(i + 4);
      if (n <= 0 || i + 10 + n > body.length) break;
      if (id === 'TIT2' || id === 'TPE1') out[id === 'TIT2' ? 'title' : 'artist'] = id3Text(body.subarray(i + 10, i + 10 + n));
      i += 10 + n;
    }
    return out;
  } catch { return {}; } finally { try { fs.closeSync(fd); } catch {} }
}
function id3Text(b) {
  const enc = b[0], d = b.subarray(1); let s = '';
  if (enc === 0) s = d.toString('latin1');
  else if (enc === 3) s = d.toString('utf8');
  else if (enc === 1) s = d[0] === 0xfe && d[1] === 0xff ? swap16(d.subarray(2)).toString('utf16le') : d.subarray(d[0] === 0xff && d[1] === 0xfe ? 2 : 0).toString('utf16le');
  else if (enc === 2) s = swap16(d).toString('utf16le');
  return s.replace(/\0[\s\S]*$/, '').trim().slice(0, 80);
}
function swap16(b) { const c = Buffer.from(b.subarray(0, b.length - (b.length % 2))); c.swap16(); return c; }

// m4a / mp4 的标签（iTunes 风格）：moov > udta > meta > ilst > ©nam / ©ART > data。只读盒子头，跳过音频数据
function readMp4Tags(file) {
  let fd; try { fd = fs.openSync(file, 'r'); } catch { return {}; }
  try {
    const size = fs.fstatSync(fd).size, h = Buffer.alloc(16);
    const box = pos => {   // → { type, start(内容开始), end } 或 null
      if (pos + 8 > size || fs.readSync(fd, h, 0, 16, pos) < 8) return null;
      let len = h.readUInt32BE(0), head = 8;
      if (len === 1) { len = Number(h.readBigUInt64BE(8)); head = 16; } else if (len === 0) len = size - pos;
      if (len < head) return null;
      return { type: h.toString('latin1', 4, 8), start: pos + head, end: Math.min(size, pos + len) };
    };
    const find = (from, to, type) => { for (let p = from, n = 0; p < to && n < 500; n++) { const b = box(p); if (!b) return null; if (b.type === type) return b; p = b.end; } return null; };
    const moov = find(0, size, 'moov'); if (!moov) return {};
    const udta = find(moov.start, moov.end, 'udta'); if (!udta) return {};
    const meta = find(udta.start, udta.end, 'meta'); if (!meta) return {};
    const ilst = find(meta.start + 4, meta.end, 'ilst'); if (!ilst || ilst.end - ilst.start > 4 * 1024 * 1024) return {};
    const out = {};
    for (const [k, t] of [['title', '©nam'], ['artist', '©ART']]) {
      const it = find(ilst.start, ilst.end, t); if (!it) continue;
      const d = find(it.start, it.end, 'data'); if (!d || d.end - d.start < 8 || d.end - d.start > 4096) continue;
      const b = Buffer.alloc(d.end - d.start); fs.readSync(fd, b, 0, b.length, d.start);
      const v = b.subarray(8).toString('utf8').replace(/\0+$/, '').trim(); if (v) out[k] = v.slice(0, 80);
    }
    return out;
  } catch { return {}; } finally { try { fs.closeSync(fd); } catch {} }
}

function readSidecar(dir) {
  for (const n of ['曲目.json', 'music.json']) {
    try { const j = JSON.parse(fs.readFileSync(path.join(dir, n), 'utf8').replace(/^﻿/, '')); if (j && typeof j === 'object') return Array.isArray(j) ? Object.fromEntries(j.filter(x => x && x.file).map(x => [x.file, x])) : j; } catch {}
  }
  return {};
}
function fromName(file) {
  // 去掉开头的序号：「01 」「1. 」，B 站分 P 下载的「P1-」
  const base = path.basename(file, path.extname(file)).replace(/^[Pp]?\d{1,3}[\s._-]+/, '').replace(/\s+/g, ' ').trim();
  const m = base.match(/^(.+?)\s+[-–—]\s+(.+)$/);
  return m ? { artist: m[1].trim(), title: m[2].trim() } : { title: base };
}

// 读一遍曲库：{ tracks: [{ id, file, title, artist, license, scene }], error }
function scan(root) {
  root = String(root || '').trim();
  if (!root) return { tracks: [], error: '' };
  let st; try { st = fs.statSync(root); } catch { return { tracks: [], error: '找不到曲库文件夹' }; }
  if (!st.isDirectory()) return { tracks: [], error: '曲库要填文件夹' };
  const tracks = [];
  const walk = (dir, scene, depth) => {
    let names; try { names = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    names.sort((a, b) => a.name.localeCompare(b.name, 'zh'));
    const side = readSidecar(dir);
    for (const e of names) {
      if (tracks.length >= MAX_FILES) return;
      const p = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (depth >= 3 || e.name.startsWith('.')) continue;
        const s = depth === 0 ? Object.keys(SCENE_DIRS).find(k => SCENE_DIRS[k].test(e.name)) || 'normal' : scene;
        walk(p, s, depth + 1); continue;
      }
      const ext = path.extname(e.name).toLowerCase();
      if (!AUDIO[ext] || e.name.startsWith('.')) continue;
      const meta = { ...fromName(p), ...(ext === '.mp3' ? strip(readId3(p)) : ext === '.m4a' || ext === '.aac' ? strip(readMp4Tags(p)) : {}), ...strip(side[e.name] || {}) };
      tracks.push({ id: crypto.createHash('sha1').update(p).digest('hex').slice(0, 12), file: p, mime: AUDIO[ext], scene, title: String(meta.title || e.name).slice(0, 80), artist: String(meta.artist || '').slice(0, 60), license: String(meta.license || '').slice(0, 80) });
    }
  };
  walk(root, 'normal', 0);
  return { tracks, error: tracks.length ? '' : '曲库文件夹里没有音乐文件（mp3 / ogg / m4a / wav / flac）' };
}
const strip = o => Object.fromEntries(Object.entries(o || {}).filter(([k, v]) => ['title', 'artist', 'license'].includes(k) && v != null && String(v).trim()).map(([k, v]) => [k, String(v).trim()]));

const DEFAULTS = {
  on: true,            // 开播就放（曲库没填就什么都不放）
  dir: '',             // 曲库文件夹
  volume: 35,          // 音量（%）
  duck: 25,            // 她说话时压到原来的百分之几
  fade: 2,             // 换歌淡入淡出几秒
  scene: true,         // 跟着爬塔换歌单
  order: 'shuffle',    // shuffle 随机（最近放过的躲开）/ list 按文件名顺序
};

// deps: { cfg() 当前音乐设置, send(obj) 广播给画面, log(text), now(), random() }
function makeMusic(deps) {
  const now = deps.now || (() => Date.now());
  const rnd = deps.random || Math.random;
  const log = deps.log || (() => {});
  const C = () => ({ ...DEFAULTS, ...(deps.cfg() || {}) });
  let lib = { tracks: [], error: '' }, libDir = null;
  let playing = false, paused = false, cur = null, scene = 'normal', sceneT = null, errors = 0, playN = 0;
  const recent = [];           // 最近放过的 id（随机时躲开）

  function library(force) {
    const dir = String(C().dir || '').trim();
    if (force || dir !== libDir) { lib = scan(dir); libDir = dir; if (lib.tracks.length) log(`曲库读上了 ${lib.tracks.length} 首`); }
    return lib;
  }
  const pool = s => { const t = library().tracks; for (const k of FALLBACK[s] || FALLBACK.normal) { const l = t.filter(x => x.scene === k); if (l.length) return { scene: k, list: l }; } return { scene: 'normal', list: t }; };
  const pub = t => (t ? { id: t.id, title: t.title, artist: t.artist, license: t.license, scene: SCENE_NAME[t.scene] || t.scene } : null);
  const mix = () => { const c = C(); return { volume: clamp(c.volume, 0, 100, 35) / 100, duck: clamp(c.duck, 0, 100, 25) / 100, fade: clamp(c.fade, 0, 10, 2) }; };
  // 给画面的「现在放什么」：新连上的画面也用这个，offset 是这首已经放了几秒
  function snapshot() {
    if (!playing || !cur) return { type: 'music', op: 'stop', mix: mix() };
    const off = ((paused ? cur.pausedAt : now()) - cur.startedAt) / 1000;
    return { type: 'music', op: paused ? 'pause' : 'play', play: cur.n, src: `music/${cur.track.id}`, track: pub(cur.track), offset: Math.max(0, Math.round(off * 10) / 10), mix: mix() };
  }
  const send = () => deps.send(snapshot());

  function pickNext() {
    const { list } = pool(scene); if (!list.length) return null;
    if (C().order === 'list') {   // 按顺序：接着这个歌单里上一首后面的
      const i = cur ? list.findIndex(t => t.id === cur.track.id) : -1;
      return list[(i + 1) % list.length];
    }
    const avoid = new Set(recent.slice(-Math.min(list.length - 1, 8)));
    const ok = list.filter(t => !avoid.has(t.id));
    const from = ok.length ? ok : list;
    return from[Math.floor(rnd() * from.length) % from.length];
  }
  function next(reason) {
    if (!playing) return false;
    const track = pickNext();
    if (!track) { cur = null; send(); return false; }
    cur = { n: ++playN, track, startedAt: now(), pausedAt: 0 };
    paused = false;
    recent.push(track.id); if (recent.length > 50) recent.shift();
    log(`放：${track.artist ? track.artist + ' - ' : ''}${track.title}${reason ? '（' + reason + '）' : ''}`);
    send();
    return true;
  }

  return {
    start() {
      if (playing) return true;
      library(true);
      if (!C().on || !lib.tracks.length) return false;
      playing = true; errors = 0; next('开播');
      return true;
    },
    stop() { if (!playing && !cur) return; playing = false; paused = false; cur = null; clearTimeout(sceneT); send(); },
    // 画面放完一首（只认现在这首：好几个画面连着也只换一次）
    ended(n, error) {
      if (!playing || !cur || Number(n) !== cur.n) return false;
      if (error) {
        errors++; log(`《${cur.track.title}》放不出来：${String(error).slice(0, 80)}`);
        if (errors >= 5) { log('连着 5 首放不出来，音乐先停了'); this.stop(); return false; }
      } else errors = 0;
      return next();
    },
    skip() { return next('切歌'); },
    pause(on) { if (!cur || paused === !!on) return; paused = !!on; if (paused) cur.pausedAt = now(); else cur.startedAt += now() - cur.pausedAt; send(); },
    rescan() { library(true); return lib; },
    resend: send,
    snapshot,
    // 爬塔画面变了：停 4 秒没再变才换（打完一场马上进战利品、又进地图，别来回切）
    scene(type, wait = 4000) {
      if (!C().scene) return;
      const s = sceneOf(type); if (s == null) return;
      clearTimeout(sceneT);
      const go = () => {
        if (s === scene) return;
        const was = pool(scene).scene; scene = s;
        if (playing && cur && pool(s).scene !== was) next(`换到${SCENE_NAME[pool(s).scene]}的歌`);
      };
      if (!wait) return go();
      sceneT = setTimeout(go, wait); if (sceneT.unref) sceneT.unref();
    },
    file(id) { const t = library().tracks.find(x => x.id === String(id)); return t ? { file: t.file, mime: t.mime } : null; },
    view() {
      const l = lib, c = C(), counts = {};
      for (const t of l.tracks) counts[t.scene] = (counts[t.scene] || 0) + 1;
      return {
        on: !!c.on, playing, paused, scene: SCENE_NAME[scene] || scene, error: l.error, count: l.tracks.length, read: libDir != null,
        scenes: Object.entries(counts).sort((x, y) => Object.keys(SCENE_NAME).indexOf(x[0]) - Object.keys(SCENE_NAME).indexOf(y[0])).map(([k, n]) => `${SCENE_NAME[k] || k} ${n} 首`).join('、'),
        current: cur ? pub(cur.track) : null,
      };
    },
  };
}
function clamp(v, lo, hi, d) { const n = Number(v); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d; }

module.exports = { makeMusic, scan, sceneOf, readId3, readMp4Tags, DEFAULTS, AUDIO };
