// 生活方式插件：桌宠自己走动 + （可选）瞄一眼白名单里的程序。
// 走动全靠规则，不花额度；只有"看应用"会调用模型（先用判断模型看标题值不值得看，再用看图模型看截图）。
const fs = require('fs');
const { writeAtomic } = require('../../src/core/safe');
const path = require('path');
const Pomo = require('./pomodoro');

const LEVELS = { 好动: [25, 60], 一般: [60, 150], 安静: [180, 420], 不动: null };  // 两次行动之间隔几秒（随机）
const BLACKLIST = ['密码', 'password', '银行', 'bank', '支付', '登录', 'login', 'sign in', '无痕', 'incognito', 'inprivate', 'private',
  '邮箱', 'mail', 'outlook', '账单', '钱包', 'wallet', 'secret', '.env', '身份证', '简历', '病历', '私信'];
const DEFAULTS = {
  // 三个独立开关（用户 2026-11-11 取消了「简洁 / 家庭组 / 工作室」三选一的模式）
  menuRoom: false,                                // 右键菜单里显示「打开聊天室」（托盘 / 菜单栏的完整菜单里一直有）
  menuStudio: false,                              // 右键菜单里显示「打开工作室」
  menuTrpg: false,                                // 右键菜单里显示「跑团」
  menuSpire: false,                               // 右键菜单里显示「爬塔」
  menuStardew: false,                             // 右键菜单里显示「星露谷」
  menuLive: false,                                // 右键菜单里显示「主播」
  studioGather: false,                            // 工作室开着时走到工位旁边（聊天室开着时一直会凑过去，决策 87）
  level: '一般', levels: {}, paused: {}, perched: {},        // levels / paused：按桌宠 id 单独设
  style: 'auto',                                  // auto：角色包有行走帧就走，没有就蹦跳；hop / walk 固定
  climb: true, dodge: true, nightQuiet: true, awaySeconds: 120,
  watch: {
    enabled: false, apps: [], blacklist: BLACKLIST, cooldown: 10, perHour: 6, speak: true, exclude: [], allowDisk: false,  // exclude：不让看的角色 id（默认所有角色都能看）
    model: { mode: 'idle', adapter: '', model: '', effort: '' },  // idle 待机模型 / chat 语言模型 / custom 自己选（连接、模型、努力度）
  },
};
const FOOT = 0.03;  // 站在窗口顶上时往下沉一点，脚踩在边框上
const rand = (a, b) => a + Math.random() * (b - a);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const lc = s => String(s || '').toLowerCase();

module.exports = function activate(api) {
  fs.mkdirSync(api.dataDir, { recursive: true });
  const file = path.join(api.dataDir, 'config.json');
  let cfg = JSON.parse(JSON.stringify(DEFAULTS));
  try { const saved = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')); cfg = { ...cfg, ...saved, watch: { ...cfg.watch, ...(saved.watch || {}), model: { ...cfg.watch.model, ...((saved.watch || {}).model || {}) } } }; } catch {}
  // 以前的模式换成对应的开关：家庭组 → 右键有聊天室；工作室 → 右键有聊天室和工作室、干活时走到工位旁
  if ('mode' in cfg) {
    if (cfg.mode === 'family' || cfg.mode === 'studio') cfg.menuRoom = true;
    if (cfg.mode === 'studio') { cfg.menuStudio = true; cfg.studioGather = true; }
    delete cfg.mode;
  }
  const save = () => { try { writeAtomic(file, JSON.stringify(cfg, null, 2)); } catch (e) { api.log('设置没存上', e.message); } };

  const S = new Map();  // 桌宠 id → { timer, perch, holdUntil, lastDrag, dodgeAt, overlap }
  const st = id => { if (!S.has(id)) S.set(id, { perch: null, holdUntil: 0, lastDrag: 0, dodgeAt: 0, overlap: 0 }); return S.get(id); };
  const talking = new Set();  // AI大家族正在聊天的桌宠
  const levelOf = id => cfg.levels[id] || cfg.level;
  const night = () => { const h = new Date().getHours(); return h >= 23 || h < 7; };

  // ---------- 位置 ----------
  const geo = pet => {
    const b = pet.bounds(); if (!b) return null;
    const wa = api.desktop.workAreaAt(b.x + b.width / 2, b.y + b.height / 2);
    return { b, wa, floorY: wa.y + wa.height - b.height, minX: wa.x, maxX: wa.x + wa.width - b.width };
  };
  const styleOf = pet => {
    if (cfg.style !== 'auto') return cfg.style;
    const c = pet.character(); return c && c.anim && c.anim.walk && c.anim.walk.length ? 'walk' : 'hop';
  };
  const perchY = (rect, h) => rect.y - h + Math.round(h * FOOT);
  // 窗口顶上能站的横向范围：右边留出最小化/最大化/关闭按钮，免得挡住
  const perchRange = (rect, w) => [rect.x + 10, Math.max(rect.x + 10, rect.x + rect.width - w - 150)];

  // 记住谁坐在窗口上：程序重启后窗口句柄对不上了，下次启动让她先落回地面，免得悬在半空
  const markPerch = (id, on) => { if (!!cfg.perched[id] === on) return; if (on) cfg.perched[id] = true; else delete cfg.perched[id]; save(); };
  async function toFloor(pet, g = geo(pet)) {
    st(pet.id).perch = null; markPerch(pet.id, false); if (!g) return;
    if (Math.abs(g.b.y - g.floorY) > 4) await pet.moveTo(clamp(g.b.x, g.minX, g.maxX), g.floorY, { style: 'fall' });
  }
  async function wander(pet, g) {
    const s = st(pet.id);
    if (s.perch) {  // 在窗口顶上来回走两步
      const w = api.desktop.windowInfo(s.perch.hwnd); if (!w) return toFloor(pet, g);
      const [lo, hi] = perchRange(w.rect, g.b.width);
      const x = clamp(g.b.x + (Math.random() < 0.5 ? -1 : 1) * rand(40, 240), lo, hi);
      s.perch.offX = x - w.rect.x;
      return pet.moveTo(x, perchY(w.rect, g.b.height), { style: styleOf(pet) });
    }
    if (Math.abs(g.b.y - g.floorY) > 4) return toFloor(pet, g);  // 被放在半空了，先下来
    let dir = Math.random() < 0.5 ? -1 : 1;
    if (g.b.x - g.minX < 120) dir = 1; else if (g.maxX - g.b.x < 120) dir = -1;
    return pet.moveTo(clamp(g.b.x + dir * rand(80, 480), g.minX, g.maxX), g.floorY, { style: styleOf(pet) });
  }
  // 能站上去的窗口：不是我们自己的、没最大化、上面有地方站、比她宽、和她在同一块屏幕上
  function climbable(g) {
    const f = api.desktop.foreground();
    if (!f || f.own || f.minimized || f.maximized || !f.visible || !f.title) return null;
    const r = f.rect;
    if (r.width < g.b.width + 170 || perchY(r, g.b.height) < g.wa.y || r.y > g.floorY) return null;
    const cx = r.x + r.width / 2; if (cx < g.wa.x || cx > g.wa.x + g.wa.width) return null;
    return f;
  }
  async function climb(pet, g, f) {
    const r = f.rect, [lo, hi] = perchRange(r, g.b.width), x = clamp(rand(lo, hi), Math.max(lo, g.minX), Math.min(hi, g.maxX));
    if (Math.abs(g.b.y - g.floorY) <= 4 && Math.abs(x - g.b.x) > 40) { if (!(await pet.moveTo(x, g.floorY, { style: styleOf(pet) }))) return; }
    const now = api.desktop.windowInfo(f.hwnd); if (!now || now.minimized) return;
    if (!(await pet.moveTo(x, perchY(now.rect, g.b.height), { style: 'jump' }))) return;
    st(pet.id).perch = { hwnd: f.hwnd, offX: x - now.rect.x }; markPerch(pet.id, true);
  }

  // ---------- 行为 ----------
  // 现在能不能动；不能动时返回原因（设置页会显示）
  const why = pet => {
    const s = st(pet.id), now = Date.now();
    if (api.quiet && api.quiet()) return '免打扰中';
    if (!pet.alive || !pet.visible) return '不在桌面上';
    if (cfg.paused[pet.id]) return '你让她别乱跑';
    if (!LEVELS[levelOf(pet.id)]) return '活跃程度是「不动」';
    if (pet.chatOpen) return '聊天窗口开着';
    if (pet.busy || talking.has(pet.id)) return '正在说话';
    if (pet.state === 'sleep') return '在睡觉';
    if (['drag', 'think', 'talk'].includes(pet.state)) return '正在忙';
    if (s.gathered) return s.gathered;
    if (now < s.holdUntil) return '叫她过来后待一会儿';
    if (now - s.lastDrag < 90e3) return '刚被你拖过';
    if (cfg.nightQuiet && night()) return '夜里歇着';
    if (api.idleTime() > cfg.awaySeconds) return '你不在电脑前';
    return '';
  };
  const canAct = pet => !pet.moving && !why(pet);
  async function step(pet) {
    const g = geo(pet); if (!g) return;
    const s = st(pet.id), r = Math.random();
    if (s.perch) { if (r < 0.35) await wander(pet, g); else if (r < 0.6) { api.log(pet.name, '跳下窗口'); await toFloor(pet, g); } return; }  // 其余时候坐着
    if (cfg.climb && r < 0.25) { const f = climbable(g); if (f) { api.log(pet.name, '爬上', f.process); return climb(pet, g, f); } }
    if (r < 0.75) await wander(pet, g);  // 剩下 25% 原地歇着
  }
  function schedule(pet) {
    const s = st(pet.id); clearTimeout(s.timer);
    const lv = LEVELS[levelOf(pet.id)] || LEVELS['安静'];
    s.timer = setTimeout(async () => {
      try { const r = pet.moving ? '' : why(pet); if (st(pet.id).why !== r) api.log(pet.name, r ? `不动：${r}` : '可以走动了'); st(pet.id).why = r; if (!r && !pet.moving) await step(pet); } catch (e) { api.log('走动出错', e.message); }
      if (pet.alive) schedule(pet); else S.delete(pet.id);
    }, rand(lv[0], lv[1]) * 1000);
  }
  const ensureAll = () => { for (const p of api.pets.list()) if (p.alive && !(S.get(p.id) || {}).timer) schedule(p); };

  // 站着的窗口挪了就跟着挪，关了/最小化/最大化就掉下来；你打字时她挡着窗口就让开
  setInterval(() => {
    if (![...S.values()].some(s => s.perch)) return;  // 没人坐在窗口上就不用查
    for (const pet of api.pets.list()) {
      const s = S.get(pet.id); if (!s || !s.perch || !pet.alive || pet.moving) continue;
      if (pet.state === 'drag') { s.perch = null; markPerch(pet.id, false); continue; }
      const g = geo(pet), w = api.desktop.windowInfo(s.perch.hwnd);
      if (!g || !w || w.minimized || !w.visible || perchY(w.rect, g.b.height) < g.wa.y - 2) { toFloor(pet, g).catch(() => {}); continue; }
      const x = w.rect.x + s.perch.offX, y = perchY(w.rect, g.b.height);
      if (Math.abs(x - g.b.x) > 1 || Math.abs(y - g.b.y) > 1) pet.moveTo(x, y, { style: 'instant' });
    }
  }, 300);
  setInterval(() => {
    if (!cfg.dodge || api.idleTime() > 2) { for (const s of S.values()) s.overlap = 0; return; }
    const f = api.desktop.foreground(); if (!f || f.own || f.minimized) return;
    for (const pet of api.pets.list()) {
      const s = st(pet.id), b = pet.bounds(); if (!b || !canAct(pet) || Date.now() - s.dodgeAt < 60e3) continue;
      if (s.perch && s.perch.hwnd === f.hwnd) continue;
      const cx = b.x + b.width / 2, cy = b.y + b.height / 2, r = f.rect;
      const inside = cx > r.x && cx < r.x + r.width && cy > r.y && cy < r.y + r.height;
      if (!inside) { s.overlap = 0; continue; }
      if (++s.overlap < 2) continue;  // 连着 4 秒你都在用这个窗口
      s.overlap = 0; s.dodgeAt = Date.now();
      const g = geo(pet), left = r.x - b.width - 10, right = r.x + r.width + 10;
      const opts = [left >= g.minX ? left : null, right <= g.maxX ? right : null].filter(v => v != null);
      if (!opts.length) continue;  // 窗口铺满了屏幕，没地方躲
      const x = opts.sort((a, c) => Math.abs(a - b.x) - Math.abs(c - b.x))[0];
      s.perch = null; markPerch(pet.id, false);
      pet.moveTo(x, g.floorY, { style: styleOf(pet), speed: 180 }).catch(() => {});
    }
  }, 2000);

  api.on('ready', () => {
    ensureAll(); setInterval(ensureAll, 30e3);
    setTimeout(() => { for (const p of api.pets.list()) if (cfg.perched[p.id] && !st(p.id).perch) toFloor(p).catch(() => {}); }, 3000);
  });
  api.on('dragged', ({ pet }) => { const s = st(pet); s.lastDrag = Date.now(); s.perch = null; markPerch(pet, false); });
  // ---------- 模式：家庭组时聊天室开着就凑到窗口旁边 ----------
  const roomWin = { bounds: null };  // 聊天室开着时（任何模式），在桌面上走动的她们站进窗口里的左右两边
  async function gatherAt(bounds, label, { sides = false } = {}) {
    const list = api.pets.list().filter(p => p.alive && p.visible && !cfg.paused[p.id] && LEVELS[levelOf(p.id)]);  // 让她别乱跑、或者活跃程度是「不动」的不过去
    if (!list.length || !bounds) return;
    const wa = api.desktop.workAreaAt(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
    for (const [i, pet] of list.entries()) {
      const b = pet.bounds(); if (!b) continue;
      const s = st(pet.id); s.perch = null; markPerch(pet.id, false); s.gathered = label;
      const floorY = wa.y + wa.height - b.height, minX = wa.x, maxX = wa.x + wa.width - b.width;
      if (sides) {  // 聊天室：站进窗口里面，左右大约 10% / 90% 的地方，脚踩在窗口底边上（决策 87；0.1.4 起从 20%/80% 往外挪，用户 2026-11-10）
        const left = i % 2 === 0, k = Math.floor(i / 2);
        const cx = bounds.x + bounds.width * (left ? 0.1 : 0.9) + (left ? 1 : -1) * k * b.width * 0.7;  // 同一边多个人往中间排
        const x = clamp(Math.round(cx - b.width / 2), Math.max(minX, bounds.x), Math.min(maxX, bounds.x + bounds.width - b.width));
        const y = Math.min(floorY, bounds.y + bounds.height - b.height);
        const onFloor = Math.abs(b.y - floorY) <= 4;
        if (y >= floorY - 4) {  // 窗口底边就是地面：直接走过去
          if (!onFloor) await pet.moveTo(b.x, floorY, { style: 'fall' }).catch(() => {});
          if (Math.abs(b.x - x) > 20) pet.moveTo(x, floorY, { style: styleOf(pet), speed: 220 }).catch(() => {});
        } else if (Math.abs(b.y - y) <= 4) {  // 已经在窗口里了（窗口挪了一下）：横着挪过去
          if (Math.abs(b.x - x) > 2) pet.moveTo(x, y, { style: Math.abs(b.x - x) > 60 ? styleOf(pet) : 'instant', speed: 260 }).catch(() => {});
        } else {  // 先落地走到下面，再跳进窗口里
          (async () => {
            if (!onFloor) await pet.moveTo(b.x, floorY, { style: 'fall' });
            if (Math.abs(b.x - x) > 20 && !(await pet.moveTo(x, floorY, { style: styleOf(pet), speed: 220 }))) return;
            if (st(pet.id).gathered === label) await pet.moveTo(x, y, { style: 'jump' });
          })().catch(() => {});
        }
        continue;
      }
      // 窗口下面有地方：在窗口下面排开；没地方就左右两边站
      let x;
      if (bounds.y + bounds.height <= floorY + 20) {
        const span = Math.max(0, bounds.width - b.width), step = list.length > 1 ? span / (list.length - 1) : span / 2;
        x = bounds.x + (list.length > 1 ? i * step : step);
      } else {
        const left = i % 2 === 0, k = Math.floor(i / 2);
        x = left ? bounds.x - b.width * (0.8 + k * 0.7) : bounds.x + bounds.width - b.width * 0.2 + k * b.width * 0.7;
      }
      x = clamp(Math.round(x), minX, maxX);
      if (Math.abs(b.y - floorY) > 4) await pet.moveTo(b.x, floorY, { style: 'fall' }).catch(() => {});
      if (Math.abs(b.x - x) > 20) pet.moveTo(x, floorY, { style: styleOf(pet), speed: 220 }).catch(() => {});
    }
  }
  // 窗口关了：不再围着它；站在聊天室里（半空）的跳回地面
  function release(label) {
    for (const [id, s] of S.entries()) if (s.gathered === label) {
      s.gathered = null;
      const pet = api.pets.list().find(p => p.id === id); if (pet && pet.alive) toFloor(pet).catch(() => {});
    }
  }
  // 家庭组：聊天室窗口；工作室：工作室窗口（工位）
  const PLACES = { family: { plugin: 'multi-pet', id: 'room', label: '聊天室开着，在旁边听' }, studio: { plugin: 'studio', id: 'main', label: '在工作室的工位旁边' } };
  const studioWin = { bounds: null };
  const winOf = mode => (mode === 'family' ? roomWin : mode === 'studio' ? studioWin : null);
  api.on('window', ({ plugin, id, event, bounds }) => {
    const mode = Object.keys(PLACES).find(k => PLACES[k].plugin === plugin && PLACES[k].id === id); if (!mode) return;
    const w = winOf(mode), place = PLACES[mode];
    if (event === 'close') { w.bounds = null; release(place.label); return; }
    if (event === 'minimize') return;   // 最小化：聊天室插件把她们藏起来了，还原时再凑过去（还原发 restore）
    w.bounds = bounds;
    if (mode === 'studio' && !cfg.studioGather) return;  // 聊天室开着就走到两边（决策 87）；工作室要打开「干活时走到工位旁」
    clearTimeout(w.t); w.t = setTimeout(() => gatherAt(w.bounds, place.label, { sides: mode === 'family' }).catch(e => api.log('凑过去失败', e.message)), event === 'moved' ? 800 : 300);
  });

  api.on('peer-talk', ({ state, pets }) => { for (const id of pets || []) state === 'start' ? talking.add(id) : talking.delete(id); });

  // 右键菜单
  api.addMenuItem({ label: '过来', click: async pet => {
    const c = api.desktop.cursor(), wa = api.desktop.workAreaAt(c.x, c.y), b = pet.bounds(); if (!b) return;
    const s = st(pet.id); s.perch = null; markPerch(pet.id, false); s.holdUntil = Date.now() + 3 * 60e3;
    const floorY = wa.y + wa.height - b.height, x = clamp(c.x - b.width / 2, wa.x, wa.x + wa.width - b.width);
    if (Math.abs(b.y - floorY) > 4) await pet.moveTo(b.x, floorY, { style: 'fall' });
    pet.say('来啦', undefined, 2000);
    await pet.moveTo(x, floorY, { style: styleOf(pet), speed: 200 });
  } });
  api.addMenuItem({ label: '别乱跑 / 可以走动了', place: 'action', click: pet => {
    const stop = !cfg.paused[pet.id];
    if (stop) cfg.paused[pet.id] = true; else delete cfg.paused[pet.id];
    save(); api.refreshSettings();
    if (stop) pet.stop();
    pet.say(stop ? '好，我就待在这儿' : '那我去溜达一下', undefined, 2500);
  } });

  // ---------- 看应用 ----------
  const seen = new Map();  // 最近用过的程序名（只记名字，给设置页挑白名单用）
  const looks = [], observations = [], looked = new Set();
  let cand = null, lastJudge = 0, watching = false, lastError = '', lastSkip = '';
  const W = () => cfg.watch;
  const blocked = title => W().blacklist.some(k => k && lc(title).includes(lc(k)));
  // 现在还允许看这个窗口吗：自动观察要开关开着；白名单、黑名单随时生效（等模型的时候用户可能刚改了设置）
  const allowed = (f, force) => (force || W().enabled) && W().apps.some(a => lc(a) === lc(f.process)) && !blocked(f.title);
  // 谁来看：所有角色都能看（除了你排除的），轮流来，挑最久没看过的那个；free 为 true 时只挑现在有空的
  const lastLook = new Map();
  const watcher = ({ free = false } = {}) => {
    const ex = new Set(W().exclude || []);
    const ok = api.pets.list().filter(p => p.alive && !ex.has(p.id) && (!free || (p.visible && !p.busy && !p.chatOpen && p.state !== 'sleep')));
    return ok.sort((a, b) => (lastLook.get(a.id) || 0) - (lastLook.get(b.id) || 0))[0] || null;
  };
  const useOf = pet => {
    const m = W().model;
    if (m.mode === 'chat') return pet.models.cfg('chat');
    if (m.mode === 'custom' && m.adapter) return { adapter: m.adapter, model: m.model, effort: m.effort || '' };
    return undefined;  // 待机模型（没设时用语言模型）
  };

  async function look(f, pet, { force = false } = {}) {
    watching = true; lastError = '';
    try {
      if (!force && pet.models.canJudge()) {
        lastJudge = Date.now();
        const recent = observations.slice(0, 3).map(o => `${o.app}：${o.observation}`).join(' / ') || '无';
        const j = await pet.models.judge(`用户正在用「${f.process}」，窗口标题「${f.title}」。桌宠最近瞄过的：${recent}`, {
          look: { type: 'noul', instructions: '桌宠值得凑过去瞄一眼这个窗口并做出反应吗？有趣的视频、游戏、新鲜内容值得；普通工作、严肃内容、和最近看过的差不多的内容不值得。' },
        });
        if (!(j.look >= 0.5)) { lastSkip = `「${f.process}」：判断不值得看（${Math.round((j.look || 0) * 100)}%）`; return { ok: false, text: lastSkip }; }
      }
      const again = api.desktop.foreground();  // 截图前再确认一次还是那个窗口
      if (!again || again.hwnd !== f.hwnd || again.title !== f.title || blocked(again.title)) return { ok: false, text: '窗口已经换了' };
      if (!allowed(f, force)) return { ok: false, text: '看应用关掉了，或者这个程序不在白名单里了，没看' };
      if (W().speak) pet.say('（瞄一眼）', undefined, 1500);  // 截图前让她先出个声，不偷偷看
      const image = await api.desktop.capture(f.hwnd, 1024);
      if (!image) return { ok: false, text: '截不到这个窗口' };
      if (!allowed(f, force)) return { ok: false, text: '截图的时候设置改了，截图丢掉，没发给模型' };
      // 截图期间窗口可能换了内容（同一个窗口，标题变成了银行登录之类）：截到的是哪个标题，就按哪个标题再查一遍（issue #13）
      const now = api.desktop.foreground(), shot = image.name != null ? String(image.name) : null;
      if ((shot != null && (shot !== f.title || blocked(shot))) || !now || now.hwnd !== f.hwnd || now.title !== f.title || blocked(now.title)) return { ok: false, text: '截图的时候窗口标题变了，截图丢掉，没发给模型' };
      const r = await pet.observe({ app: f.process, title: f.title, image, use: useOf(pet), allowDisk: !!W().allowDisk });
      looks.push(Date.now());
      if (!r) return { ok: false, text: '没有可用的看图模型' };
      observations.unshift({ t: Date.now(), pet: pet.name, app: f.process, observation: r.observation, say: r.say, remembered: r.remembered });
      observations.length = Math.min(observations.length, 10);
      if (r.say && W().speak) pet.say(r.say, r.mood, Math.min(10000, 2500 + r.say.length * 220));
      api.refreshSettings();
      return { ok: true, text: r.observation };
    } catch (e) { lastError = e.message; api.log('看应用失败', e.message); return { ok: false, text: e.message }; }
    finally { watching = false; }
  }

  setInterval(() => {
    const f = api.desktop.foreground(); if (!f || f.own || !f.process) return;
    seen.set(lc(f.process), { process: f.process, t: Date.now() });
    if (seen.size > 40) seen.delete([...seen.entries()].sort((a, b) => a[1].t - b[1].t)[0][0]);
    const w = W(); if (!w.enabled || watching || (api.quiet && api.quiet())) return;   // 免打扰时不看
    if (!w.apps.some(a => lc(a) === lc(f.process)) || f.minimized || !f.title || blocked(f.title)) { cand = null; return; }
    const key = `${f.hwnd}|${f.title}`;
    if (!cand || cand.key !== key) { cand = { key, since: Date.now() }; return; }
    const now = Date.now();
    if (now - cand.since < 15e3 || looked.has(key)) return;  // 标题停稳 15 秒，同一个标题只看一次
    if (now - lastJudge < 60e3 || api.idleTime() > 60) return;
    while (looks.length && now - looks[0] > 3600e3) looks.shift();
    if (looks.length >= w.perHour || (looks.length && now - looks.at(-1) < w.cooldown * 60e3)) return;
    const pet = watcher({ free: true }); if (!pet) return;
    lastLook.set(pet.id, now);
    looked.add(key); if (looked.size > 300) looked.clear();
    // 日志里只记结果，不记看到了什么（那是屏幕上的内容）
    look(f, pet).then(r => api.log('看应用', r.ok === false ? '没看：' + r.text : r.text ? `看完了（${String(r.text).length} 个字）` : '看完了，没什么要说的'));
  }, 5000);

  // ---------- 番茄钟（pomodoro.js 管计时，这里管说话、状态牌和菜单） ----------
  cfg.pomodoro = Pomo.normalize(cfg.pomodoro);
  let pomoPet = 'main';
  const pomoHandle = () => api.pets.get(pomoPet) || api.pets.get('main');
  // 倒计时挂在她脚边的状态牌上（和爬塔的状态牌是同一个位置）
  const pomoBadge = () => {
    const s = pomo.state(), pet = pomoHandle(); if (!pet) return;
    pet.activity(s.phase === 'idle' ? null : { state: s.paused ? 'wait' : s.phase === 'focus' ? 'act' : 'idle', text: s.name + (s.paused ? '（暂停）' : ''), place: s.clock, tags: s.phase === 'focus' ? [`第 ${s.done + 1} 个`] : [] });
  };
  // 专注的时候她不主动搭话、角色之间也不闲聊（设置里能关）；暂停着、关了这个选项就马上放开。你找她聊天照常
  const pomoHush = () => { if (!api.setHush) return; const s = pomo.state(); api.setHush(s.phase === 'focus' && !s.paused && cfg.pomodoro.hush !== false); };
  const pomo = Pomo.create({ cfg: () => cfg.pomodoro, onPhase: ({ phase, from, done, skipped }) => {
    const pet = pomoHandle(), c = Pomo.normalize(cfg.pomodoro), rest = phase === 'rest' || phase === 'long';
    pomoHush();
    // 别的插件想知道番茄钟换段了（主播插件接了直播间时会跟观众说一句）
    try { api.emit('pomodoro', { phase, from, done, skipped: !!skipped, minutes: phase === 'idle' ? 0 : c[phase], pet: pomoPet }); } catch {}
    if (pet) {
      if (phase === 'focus') pet.say(from === 'idle' ? `开始专注 ${c.focus} 分钟，我先不吵你` : `休息好了，接着专注 ${c.focus} 分钟`, undefined, 5000);
      else if (rest) pet.say(skipped ? `这段专注先跳过，休息 ${c[phase]} 分钟` : from === 'focus' ? `第 ${done} 个番茄做完了，${phase === 'long' ? '这次多歇会儿，' : ''}休息 ${c[phase]} 分钟` : `休息 ${c[phase]} 分钟`, undefined, 8000);
      else pet.say(from === 'focus' ? '番茄钟停了' : '休息好了，番茄钟先停在这儿', undefined, 4000);
    }
    // 人可能没在看桌宠：换段的时候再发一条系统通知
    if (api.notify && from !== 'idle' && phase !== 'idle') api.notify({ title: '番茄钟', body: rest ? `${skipped ? '跳过了这段专注' : '专注结束'}，休息 ${c[phase]} 分钟` : `休息结束，开始专注 ${c.focus} 分钟` });
    pomoBadge(); api.refreshSettings();
  } });
  setInterval(() => { if (pomo.state().phase === 'idle') return; pomo.tick(); pomoBadge(); }, 1000);
  api.addMenuItem({ label: '番茄钟：开始 / 停下', place: 'action', click: pet => { if (pomo.state().phase === 'idle') { pomoPet = pet.id; pomo.start(); } else pomo.stop(); } });
  api.handle('pomodoro', ({ op } = {}) => { if (['start', 'stop', 'skip', 'pause', 'resume'].includes(op)) { pomo[op](); pomoBadge(); pomoHush(); } return pomo.state(); });

  // ---------- 设置页 ----------
  api.addSettingsPage({ id: 'life', title: '生活方式', icon: 'walk', script: 'page.js' });
  api.handle('state', () => ({
    cfg, roomOpen: !!roomWin.bounds, studioOpen: !!studioWin.bounds, levels: Object.keys(LEVELS), defaultBlacklist: BLACKLIST, available: api.desktop.available(),
    pets: api.pets.list().map(p => ({ id: p.id, name: p.name, isMain: p.isMain, perched: !!(S.get(p.id) || {}).perch, why: why(p) })),
    seen: [...seen.values()].sort((a, b) => b.t - a.t).map(s => s.process),
    observations, lastError, lastSkip, looksHour: looks.filter(t => Date.now() - t < 3600e3).length, watching, night: night(),
    pomodoro: pomo.state(),
  }));
  // 右键菜单里显示哪些（菜单项写 toggle: 'room' / 'studio'）
  const menus = () => { if (api.setMenuToggles) api.setMenuToggles({ room: !!cfg.menuRoom, studio: !!cfg.menuStudio, trpg: !!cfg.menuTrpg, spire: !!cfg.menuSpire, stardew: !!cfg.menuStardew, live: !!cfg.menuLive }); };
  menus(); save();
  api.handle('setConfig', patch => {
    patch = { ...(patch || {}) }; delete patch.mode;
    if ('studioGather' in patch) {
      patch.studioGather = !!patch.studioGather;
      if (!patch.studioGather) release(PLACES.studio.label);
      else if (studioWin.bounds) setTimeout(() => gatherAt(studioWin.bounds, PLACES.studio.label).catch(() => {}), 200);
    }
    for (const k of ['menuRoom', 'menuStudio', 'menuTrpg', 'menuSpire', 'menuStardew', 'menuLive']) if (k in patch) patch[k] = !!patch[k];
    for (const [k, v] of Object.entries(patch || {})) {
      if (k === 'pomodoro') cfg.pomodoro = Pomo.normalize({ ...cfg.pomodoro, ...(v || {}) });
      else if (k === 'watch') cfg.watch = { ...cfg.watch, ...v, model: { ...cfg.watch.model, ...(v.model || {}) } };
      else if (k === 'levels' || k === 'paused') { cfg[k] = { ...cfg[k], ...v }; for (const [id, x] of Object.entries(v)) if (x == null || x === false) delete cfg[k][id]; }
      else cfg[k] = v;
    }
    save(); menus(); for (const p of api.pets.list()) schedule(p);
    if ('pomodoro' in patch) pomoHush();
    return cfg;
  });
  // 设置页的"现在看一眼"：3 秒后看当时的窗口（给你时间切过去），不经过判断、不受冷却限制，但白名单和黑名单照样生效
  api.handle('lookNow', async () => {
    await new Promise(r => setTimeout(r, 3000));
    const f = api.desktop.foreground(), pet = watcher();
    if (!pet) return { ok: false, text: '所有角色都被设成不能看了' };
    lastLook.set(pet.id, Date.now());
    if (!f || f.own) return { ok: false, text: '3 秒后的当前窗口是桌宠自己的窗口，没看' };
    if (!W().apps.some(a => lc(a) === lc(f.process))) return { ok: false, text: `「${f.process}」不在白名单里，没看` };
    if (blocked(f.title)) return { ok: false, text: '窗口标题里有黑名单词，没看' };
    return look(f, pet, { force: true });
  });
};

module.exports.DEFAULTS = DEFAULTS;   // 给测试用（scripts/test-decided-defaults.js）
