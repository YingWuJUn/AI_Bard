// 假的 Stardew Agent Bridge 模组接口（测试星露谷插件用，不要真游戏）。
// 一块小农场：两格要浇水的防风草、一格能收的、信箱里一封信、地上两块木头；动作做 300 毫秒，做完改状态、记一条结果。
const http = require('http');

const ACTIONS = ['move_to', 'go_to', 'face', 'use_tool', 'interact', 'talk', 'gift', 'animal', 'select', 'eat', 'ship', 'sleep', 'wait', 'fish', 'swing', 'craft', 'cook', 'equip', 'swap', 'trash',
  'dialogue_next', 'dialogue_answer', 'menu_click', 'menu_text', 'menu_close', 'buy', 'sell', 'chest_take', 'chest_put', 'open_menu', 'skip_event', 'load_save', 'new_game',
  'harvest', 'water', 'refill', 'clear', 'forage', 'pickup', 'mail', 'visit', 'attack', 'ladder', 'elevator'];

function start({ title = false } = {}) {
  const w = {
    ready: !title, totalDays: 0, time: 600, money: 500, tile: [64, 15], mail: 1, ground: [{ name: '木头', count: 2, tiles: [[70, 21]] }], timeMode: 'run', events: [], acts: [], recent: [], busy: null, queue: [], nextId: 1, nextEv: 1, menu: null,
    soil: [{ x: 60, y: 15, crop: '防风草', phase: 2, phases: 4, ready: false, needsWater: true, watered: false, daysLeft: 2 }, { x: 61, y: 15, crop: '防风草', phase: 2, phases: 4, ready: false, needsWater: true, watered: false, daysLeft: 2 }, { x: 62, y: 15, crop: '防风草', phase: 4, phases: 4, ready: true, needsWater: false, watered: true }],
    saves: title ? [{ save: 'Xiaoke_123456', farmer: 'Xiaoke', modified: '2026-12-01 20:00' }] : [],
  };
  const ev = (kind, text) => { w.events.push({ id: w.nextEv++, kind, text }); };
  const state = () => {
    if (!w.ready) return { ok: true, ready: false, screen: 'title', saves: w.saves, menu: { type: 'TitleMenu', buttons: [{ i: 0, field: 'buttons[0]', name: 'New' }, { i: 1, field: 'buttons[1]', name: 'Load' }] }, action: view(), events: w.nextEv - 1 };
    return {
      ok: true, ready: true, screen: w.menu ? 'menu' : 'world', timeMode: w.timeMode, frozen: w.timeMode === 'freeze' || (w.timeMode === 'auto' && !w.busy), action: view(), events: w.nextEv - 1,
      time: { time: w.time, text: `${Math.floor(w.time / 100)}:${String(w.time % 100).padStart(2, '0')}`, day: 1 + w.totalDays, season: 'spring', year: 1, weekday: ['Mon', 'Tue', 'Wed'][w.totalDays % 3], totalDays: w.totalDays, weather: 'sunny' },
      player: { name: '小克', farm: '吟游', location: 'Farm', tile: w.tile, facing: 2, stamina: 270, maxStamina: 270, health: 100, maxHealth: 100, money: w.money, activeSlot: 0, active: '斧头', canMove: true, skills: { farming: 0, mining: 0, foraging: 0, fishing: 0, combat: 0 }, mail: w.mail, exhausted: false, quests: [] },
      inventory: [{ slot: 0, name: '斧头', tool: 'Axe', level: 0 }, { slot: 1, name: '锄头', tool: 'Hoe', level: 0 }, { slot: 2, name: '水壶', tool: 'WateringCan', level: 0, water: 40, waterMax: 40 }, { slot: 3, name: '防风草种子', stack: 15, seed: true, category: '种子' }],
      location: { name: 'Farm', display: '农场', outdoors: true, farm: true, size: [80, 65], radius: 20, exits: [{ to: 'BusStop', kind: 'warp', tile: [80, 15] }, { to: 'FarmHouse', kind: 'door', tile: [64, 14] }], soil: w.soil, objects: [{ x: 70, y: 20, name: '树枝', id: '(O)294' }], features: [{ x: 58, y: 10, type: 'Tree', stage: 5 }], npcs: [], animals: [], buildings: [{ type: 'Shipping Bin', x: 71, y: 14, w: 2, h: 1 }], debris: w.ground.length, ground: w.ground, spots: [{ name: 'mailbox', tiles: [[68, 16]] }] },
      menu: w.menu, event: null, hud: [],
    };
  };
  const view = () => ({ busy: !!w.busy || w.queue.length > 0, current: w.busy ? { id: w.busy.id, action: w.busy.action, desc: w.busy.desc } : null, queued: w.queue.map(q => q.desc), recent: w.recent.slice(-8), lastId: w.nextId - 1 });
  const finish = (t, status, message) => {
    w.recent.push({ id: t.id, action: t.action, desc: t.desc, status, message });
    ev('action', `${t.desc}：${status === 'done' ? '完成' : '没做成'}（${message}）`);
  };
  const apply = t => {
    const a = t.body;
    if (a.action === 'use_tool' && /水壶|watering/i.test(a.item || '')) {
      let n = 0; for (const [x, y] of a.tiles || [[a.x, a.y]]) { const d = w.soil.find(s => s.x === x && s.y === y); if (d) { d.watered = true; d.needsWater = false; n++; } }
      return ['done', `做了 ${n} 格`];
    }
    if (a.action === 'water') { const dry = w.soil.filter(s => s.needsWater); for (const d of dry) { d.watered = true; d.needsWater = false; } return dry.length ? ['done', `做了 ${dry.length} 格`] : ['failed', '没有要浇水的']; }
    if (a.action === 'harvest') { const ready = w.soil.filter(s => s.ready); if (!ready.length) return ['failed', '没有能收的']; w.soil = w.soil.filter(s => !s.ready).concat(ready.map(d => ({ x: d.x, y: d.y, watered: false }))); ev('item', `得到 防风草×${ready.length}`); return ['done', `做了 ${ready.length} 格`]; }
    if (a.action === 'pickup') { const n = w.ground.length; w.ground = []; return ['done', n ? `捡完了（走了 ${n} 处）` : '地上没有能捡的东西']; }
    if (a.action === 'mail') { if (!w.mail) return ['failed', '信箱是空的']; w.mail = 0; w.menu = { type: 'LetterViewerMenu', text: '欢迎来到鹈鹕镇' }; return ['done', '打开了：LetterViewerMenu']; }
    if (a.action === 'interact') { const d = w.soil.find(s => s.x === a.x && s.y === a.y && s.ready); if (d) { w.soil = w.soil.filter(s => s !== d).concat([{ x: d.x, y: d.y, watered: false }]); ev('item', '得到 防风草×1'); return ['done', '做了 1 格']; } return ['failed', '一格都没做成']; }
    if (a.action === 'sleep') { w.totalDays++; w.time = 600; for (const s of w.soil) { s.watered = false; if (s.crop) s.needsWater = true; } ev('day', `新的一天：spring ${w.totalDays + 1} 日`); return ['done', '睡下了']; }
    if (a.action === 'load_save') { w.ready = true; ev('save', '读档完成'); return ['done', '读档：' + a.save]; }
    if (a.action === 'move_to') { w.tile = [a.x, a.y]; return ['done', '到了']; }
    return ['done', ''];
  };
  setInterval(() => {
    if (w.busy && Date.now() - w.busy.t0 > 300) { const [st, msg] = apply(w.busy); finish(w.busy, st, msg); w.busy = null; w.time += 10; }
    if (!w.busy && w.queue.length) { w.busy = w.queue.shift(); w.busy.t0 = Date.now(); }
  }, 50).unref();

  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', c => { body += c; });
    req.on('end', () => {
      const u = new URL(req.url, 'http://x'); const send = (code, j) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(j)); };
      const b = body ? JSON.parse(body) : {};
      if (req.headers.origin) return send(403, { ok: false, error: 'browser requests are not allowed' });
      if (u.pathname === '/api/health') return send(200, { ok: true, mod: '0.1.0', game: '1.6.15', smapi: '4.1.10', ready: w.ready, timeMode: w.timeMode });
      if (u.pathname === '/api/state') return send(200, state());
      if (u.pathname === '/api/map') return send(200, { ok: true, location: 'Farm', x0: 54, y0: 5, x1: 74, y1: 25, rows: ['...@...', '..==C..'], legend: { '@': '你' } });
      if (u.pathname === '/api/events') { const since = Number(u.searchParams.get('since')) || 0; return send(200, { ok: true, last: w.nextEv - 1, events: w.events.filter(e => e.id > since) }); }
      if (u.pathname === '/api/time') { w.timeMode = b.mode; (w.modes = w.modes || []).push(b.mode); return send(200, { ok: true, timeMode: w.timeMode }); }
      if (u.pathname === '/api/stop') { w.queue = []; w.busy = null; return send(200, { ok: true }); }
      if (u.pathname === '/api/act') {
        const list = b.actions || [b];
        for (let i = 0; i < list.length; i++) if (!ACTIONS.includes(list[i].action)) return send(400, { ok: false, error: `第 ${i + 1} 个动作：不认识的动作 ${list[i].action}` });
        if (b.replace !== false) w.queue = [];
        const ids = list.map(a => { const t = { id: w.nextId++, action: a.action, desc: `${a.action}${a.tiles ? ` ${a.tiles.length} 格` : ''}`, body: a }; w.queue.push(t); w.acts.push(a); return t.id; });
        return send(200, { ok: true, ids, queued: list.map(a => a.action) });
      }
      send(404, { ok: false, error: 'no route' });
    });
  });
  return new Promise(r => server.listen(0, '127.0.0.1', () => r({ url: `http://127.0.0.1:${server.address().port}`, world: w, close: () => server.close() })));
}

module.exports = { start };
