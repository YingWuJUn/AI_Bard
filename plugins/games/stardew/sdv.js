// 和《星露谷物语》里的 Stardew Agent Bridge 模组说话（本仓库 mods/StardewAgentBridge，SMAPI 模组）。
// 模组在游戏里开一个本机接口（默认 http://127.0.0.1:17850/api，只听 127.0.0.1）：
//   GET /health、GET /state（完整状态）、GET /map?r=（文字地图）、GET /events?since=（发生了什么）
//   POST /act（一串动作，模组自己寻路、走过去、按键，一整段做完）、POST /time（run / freeze / auto 停钟）、POST /stop
// 这里只管连接、把状态整理成给模型看的文字（brief），和把模型写的动作清理成模组要的格式（clean）。

const DEFAULT_URL = 'http://127.0.0.1:17850';

function makeClient(base = DEFAULT_URL, timeout = 8000) {
  const url = String(base || DEFAULT_URL).replace(/\/+$/, '').replace(/\/api$/, '');
  async function req(method, path, body, ms = timeout) {
    const r = await fetch(url + '/api' + path, { method, headers: body ? { 'content-type': 'application/json' } : undefined, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(ms) });
    let j = null;
    try { j = await r.json(); } catch { throw new Error(`模组回的不是 JSON（HTTP ${r.status}）`); }
    if (!r.ok && j && j.error) { const e = new Error(j.error); e.status = r.status; e.body = j; throw e; }
    return j;
  }
  return {
    url,
    health: () => req('GET', '/health'),
    state: (r = 20) => req('GET', `/state?r=${r}`),
    map: (r = 10) => req('GET', `/map?r=${r}`),
    events: since => req('GET', `/events?since=${Number(since) || 0}`),
    act: (actions, replace = true) => req('POST', '/act', { actions, replace }),
    time: mode => req('POST', '/time', { mode }),
    stop: () => req('POST', '/stop', {}),
  };
}

// ---- 给模型看的文字 ----
const SEASON = { spring: '春', summer: '夏', fall: '秋', winter: '冬' };
const WEATHER = { sunny: '晴', rain: '雨', storm: '雷雨', snow: '雪', windy: '有风' };
const WEEK = { Mon: '周一', Tue: '周二', Wed: '周三', Thu: '周四', Fri: '周五', Sat: '周六', Sun: '周日' };
const SKILL = { farming: '耕种', mining: '采矿', foraging: '采集', fishing: '钓鱼', combat: '战斗' };
const xy = o => (Array.isArray(o) ? `${o[0]},${o[1]}` : `${o.x},${o.y}`);
const tiles = (list, max = 40) => list.slice(0, max).map(xy).join(' ') + (list.length > max ? ` …共 ${list.length} 格` : '');
const SPOT = {'calendar': '日历', 'help_wanted': '任务板', 'mailbox': '信箱', 'elevator': '电梯', 'ladder': '梯子', 'shaft': '竖井', 'exit_up': '上楼出口', 'minecart': '矿车', 'bundle': '社区中心的金色卷轴（收集包）', 'museum': '博物馆柜台（捐东西、领奖励）', 'backpack': '皮埃尔柜台上的背包（买更大的背包）'};
const group = (list, key) => { const m = new Map(); for (const x of list) { const k = key(x); if (!m.has(k)) m.set(k, []); m.get(k).push(x); } return m; };

function clock(t) { return t && t.text ? t.text : ''; }

function dayLine(s) {
  const t = s.time || {};
  return `第 ${t.year} 年 ${SEASON[t.season] || t.season} ${t.day} 日 ${WEEK[t.weekday] || t.weekday} ${clock(t)}，${WEATHER[t.weather] || t.weather}`;
}

function inventoryText(inv) {
  return (inv || []).map(i => {
    const bits = [];
    if (i.tool) bits.push(i.tool === 'WateringCan' ? `水 ${i.water}/${i.waterMax}` : i.level ? `${i.level} 级` : '');
    if (Array.isArray(i.attached)) bits.push(`装着：${i.attached.join('、')}`);
    if (i.stack > 1) bits.push(`×${i.stack}`);
    if (i.quality) bits.push(['', '银星', '金星', '', '铱星'][i.quality] || '');
    if (i.edible) bits.push(`吃了+${i.energy}体力`);
    if (i.seed) bits.push('种子');
    return `[${i.slot}] ${i.name}${bits.filter(Boolean).length ? '（' + bits.filter(Boolean).join('，') + '）' : ''}`;
  }).join('；');
}

function soilText(soil) {
  if (!soil || !soil.length) return '';
  const crops = soil.filter(d => d.crop), empty = soil.filter(d => !d.crop);
  const lines = [];
  for (const [name, list] of group(crops, d => d.crop)) {
    const ready = list.filter(d => d.ready), dry = list.filter(d => d.needsWater), dead = list.filter(d => d.dead);
    const left = list.filter(d => !d.ready && !d.dead).map(d => d.daysLeft).filter(n => Number.isFinite(n));
    lines.push(`${name} ${list.length} 株` + (ready.length ? `；能收 ${ready.length}：${tiles(ready)}` : '') + (dry.length ? `；要浇水 ${dry.length}：${tiles(dry)}` : '') +
      (dead.length ? `；枯死 ${dead.length}：${tiles(dead, 10)}` : '') + (left.length ? `；还要 ${Math.min(...left)}~${Math.max(...left)} 天熟` : ''));
  }
  if (empty.length) lines.push(`空的耕地 ${empty.length} 格（能播种）：${tiles(empty, 30)}`);
  return lines.join('\n');
}

function nearbyText(loc) {
  const out = [];
  const objs = loc.objects || [];
  const ready = objs.filter(o => o.ready), forage = objs.filter(o => o.forage);
  if (forage.length) out.push(`能捡的：${forage.map(o => `${o.name}(${xy(o)})`).join('、')}`);
  if (ready.length) out.push(`做好了能收：${ready.map(o => `${o.name}里的${o.holding}(${xy(o)})`).join('、')}`);
  const rest = objs.filter(o => !o.forage && !o.ready);
  for (const [name, list] of group(rest, o => o.name)) out.push(`${name}${list.length > 1 ? `×${list.length}` : ''}：${tiles(list, 12)}${list[0].holding ? `（在做 ${list[0].holding}，还要 ${list[0].minutesLeft} 分钟）` : ''}${list[0].chest != null ? `（箱子，${list[0].chest} 格有东西）` : ''}`);
  const feats = loc.features || [];
  for (const [type, list] of group(feats, f => f.type)) {
    const name = { Tree: '树', FruitTree: '果树', Grass: '草', Bush: '灌木', Stump: '大树桩（要铜斧）', 'Hollow Log': '空心原木（要钢斧）', Boulder: '大石头（要钢镐）', Meteorite: '陨石（要金镐）', 'Mine Rock': '大矿石' }[type] || type;
    out.push(`${name}×${list.length}：${tiles(list, 12)}${type === 'Bush' && list.some(b => b.berries) ? '（有果子）' : ''}`);
  }
  return out.join('\n');
}

function peopleText(loc) {
  const ppl = (loc.npcs || []).filter(n => !n.monster && !n.pet && !n.horse);
  const own = (loc.npcs || []).filter(n => n.pet || n.horse);
  const mons = (loc.npcs || []).filter(n => n.monster);
  const out = [];
  if (ppl.length) out.push('人：' + ppl.map(n => `${n.display || n.name}(${xy(n)}${n.hearts != null ? `，${n.hearts} 心${n.talkedToday ? '，今天聊过' : ''}${n.giftsToday ? '，今天送过' : ''}` : ''}${n.birthday ? '，今天生日！' : ''})`).join('、'));
  if (own.length) out.push('你的' + own.map(n => `${n.horse ? '马' : '宠物'} ${n.display || n.name}(${xy(n)}${n.pet ? '，挡路时走过去顶一下它就会让开' : ''})`).join('、'));
  if (mons.length) out.push('怪物（attack 去打）：' + mons.map(n => `${n.display || n.name}(${xy(n)}，血 ${n.hp}/${n.maxHp})`).join('、'));
  const an = loc.animals || [];
  if (an.length) out.push('动物：' + an.map(a => `${a.name}(${a.type}，${xy(a)}${a.petToday ? '' : '，今天没摸'}${a.produce ? `，有${a.produce}` : ''})`).join('、'));
  return out.join('\n');
}

function menuText(m) {
  if (!m) return '';
  const lines = [`打开的界面：${m.type}`];
  if (m.speaker || m.text) lines.push(`${m.speaker ? m.speaker + '：' : ''}${m.text || ''}`);
  if (m.responses && m.responses.length) lines.push('选项：' + m.responses.map(r => `[${r.index}] ${r.text}`).join('  '));
  if (m.stock) lines.push('商店（你有 ' + m.money + 'g）：' + m.stock.slice(0, 60).map(s => `[${s.index}] ${s.name} ${s.trade ? `${s.tradeCount}个${s.trade}` : s.price + 'g'}${s.stock != null ? `（剩 ${s.stock}）` : ''}${s.recipe ? '（配方）' : ''}`).join('；'));
  if (m.sellable && m.sellable.length) lines.push('能卖给这家店的：' + m.sellable.map(s => `[背包${s.slot}] ${s.name}×${s.stack} 每个${s.price}g`).join('；'));
  if (m.items) lines.push(`${m.shippingBin ? '出货箱' : '箱子'}里：` + (m.items.length ? m.items.map(i => `[${i.slot}] ${i.name}×${i.stack}`).join('；') : '空的'));
  if (m.chooseProfession) lines.push(`升级选职业：左边「${m.left}」，右边「${m.right}」（menu_click 点 leftProfession 或 rightProfession）`);
  if (m.textFields) lines.push('输入框：' + m.textFields.join('、'));
  if (m.fishing) lines.push('钓鱼小游戏（模组在控制鱼竿，等它结束）');
  if (m.board === 'help_wanted') lines.push(m.quest ? `任务板：${m.quest.title}——${m.quest.text}${m.quest.accepted ? '（已经接了）' : '（menu_click acceptQuestButton 接任务）'}` : '任务板：今天没有任务');
  if (m.board === 'calendar') lines.push(`日历（今天 ${m.today} 日）：` + ((m.days || []).map(d => `${d.day} 日 ${d.events.join('、')}`).join('；') || '这个月没什么事'));
  if (m.acceptQuest) lines.push('信里有任务（menu_click acceptQuestButton 接下）');
  if (m.donatable) lines.push(`博物馆捐赠（已经捐了 ${m.donated} 件）：背包里能捐的 ${m.donatable.join('、') || '没有'}。${m.hint || ''}`);
  if (m.bundles) lines.push(`社区中心${m.room || ''}的收集包${m.open ? `（正打开「${m.open}」）` : ''}：` + m.bundles.map(b => `[${b.index}] ${b.name}${b.done ? '（完成）' : `（要放 ${b.slots} 样）：` + b.needs.map(n => `${n.item}×${n.qty}${n.quality ? `（品质≥${['', '银星', '金星', '', '铱星'][n.quality] || n.quality}）` : ''}${n.given ? '✓' : ''}`).join('、')}`).join('；') + `。${m.hint || ''}`);
  if (m.geodes) lines.push(`砸晶球（${m.cracking ? '正在砸' : '空着'}）：背包里 ${m.geodes.join('、') || '没有晶球'}。menu_click geodeSpot 砸一颗（target 也可以写晶球名），每颗 25g，砸完等 3 秒再砸下一颗`);
  if (m.blueprints) lines.push(`${m.carpenter || '罗宾'}的建造图纸（你有 ${m.money}g）${m.onFarm ? '——现在在摆放画面，先 menu_click cancelButton 回图纸' : ''}：` + m.blueprints.map(b => `[${b.index}] ${b.name} ${b.size} ${b.cost}g${b.materials.length ? ' + ' + b.materials.join('、') : ''}，${b.days} 天${b.upgrade != null ? '（升级，暂不支持）' : ''}`).join('；') + `。${m.hint || ''}`);
  if (m.levels) lines.push('电梯能去：' + m.levels.join('、') + ' 层（elevator qty=层数）');
  if (m.buttons && m.buttons.length && !m.responses) lines.push('按钮：' + m.buttons.slice(0, 30).map(b => `[${b.i}] ${b.field}${b.name && b.name !== b.field ? ` ${b.name}` : ''}${b.label ? ` 「${b.label}」` : ''}${b.hover ? ` (${b.hover})` : ''}`).join('  '));
  return lines.join('\n');
}

// 整理成给她看的局面（游戏原文可能是英文或中文，看游戏语言）
function brief(s, map) {
  if (!s) return '';
  if (!s.ready) {
    const saves = (s.saves || []).map(x => `${x.save}（${x.modified}）`).join('、');
    return `现在在标题画面。${saves ? `存档：${saves}。` : '还没有存档。'}\n${menuText(s.menu)}`;
  }
  const p = s.player || {}, loc = s.location || {}, a = s.action || {};
  const out = [];
  out.push(`${dayLine(s)}。${s.frozen ? '（钟停着，你想的时候时间不走）' : ''}`);
  out.push(`你在 ${loc.display}（${loc.name}）(${xy(p.tile)})，面朝${['上', '右', '下', '左'][p.facing] || ''}。体力 ${p.stamina}/${p.maxStamina}${p.exhausted ? '（累垮了，干活慢，早点睡）' : ''}，血 ${p.health}/${p.maxHealth}，钱 ${p.money}g。手上：${p.active || '空'}。`);
  if (p.skills) out.push('技能：' + Object.entries(p.skills).map(([k, v]) => `${SKILL[k] || k} ${v}`).join('，') + (p.mail ? `；信箱里有 ${p.mail} 封信` : ''));
  out.push(`背包：${inventoryText(s.inventory)}`);
  if (p.quests && p.quests.length) out.push('任务：' + p.quests.map(q => `${q.title}${q.objective ? '（' + q.objective + '）' : ''}${q.daysLeft > 0 ? `剩 ${q.daysLeft} 天` : ''}`).join('；'));
  if (loc.exits && loc.exits.length) out.push('出口：' + loc.exits.map(e => `${e.to}(${xy(e.tile)})`).join('、'));
  const soil = soilText(loc.soil); if (soil) out.push('耕地：\n' + soil);
  const near = nearbyText(loc); if (near) out.push(`附近（${loc.radius} 格内）：\n` + near);
  const ppl = peopleText(loc); if (ppl) out.push(ppl);
  if (loc.spots && loc.spots.length) out.push('能 visit 的地方：' + loc.spots.map(sp => sp.rooms ? `bundle（社区中心的金色卷轴；开着的房间：${sp.rooms.join('、')}，visit 房间名 去那间房的卷轴）` : `${SPOT[sp.name] ? `${sp.name}（${SPOT[sp.name]}）` : sp.name}(${(sp.tiles || []).slice(0, 2).map(xy).join(' ')})`).join('、'));
  if (loc.mine) out.push(loc.mine.level ? `矿井第 ${loc.mine.level} 层（最深到过 ${loc.mine.lowestReached} 层），怪 ${loc.mine.monsters} 只，石头还剩 ${loc.mine.stonesLeft}${loc.mine.mustKillAll ? '，要把怪打完才出梯子' : ''}` : `矿洞入口（最深到过 ${loc.mine.lowestReached} 层）`);
  if (loc.ground && loc.ground.length) out.push('地上掉的东西（pickup 去捡）：' + loc.ground.map(g => `${g.name}${g.count > 1 ? '×' + g.count : ''}(${(g.tiles || []).slice(0, 3).map(xy).join(' ')})`).join('、'));
  if (loc.buildings && loc.buildings.length) out.push('建筑：' + loc.buildings.map(b => `${b.type}(${b.x},${b.y}${b.door ? `，门 ${xy(b.door)}` : ''})`).join('、'));
  if (s.squidFest) out.push(`鱿鱼节第 ${s.squidFest.day} 天：今天钓到 ${s.squidFest.caught} 条鱿鱼（只数鱿鱼）${s.squidFest.booth ? `；奖励在海滩威利的摊位领：去 Beach 对 (${s.squidFest.booth.join(',')}) interact，看奖励档、领奖，每天的档分开算` : ''}`);
  if (s.event) out.push(s.event.festival ? '在过节：村民都在这张节日地图上，talk 找人聊天或参加活动（找镇长刘易斯开始比赛），有的人摆摊卖东西（talk 他打开）；想走就「去」别的地方，会问要不要离开节日' : `在看剧情${s.event.skippable ? '，能跳过（skip_event）' : ''}`);
  const menu = menuText(s.menu); if (menu) out.push(menu);
  if (s.hud && s.hud.length) out.push('屏幕提示：' + s.hud.join('；'));
  if (a.busy && a.current) out.push(`正在做：${a.current.desc}`);
  if (map && map.rows) out.push(`地图（${map.x0},${map.y0} 到 ${map.x1},${map.y1}，第一行 y=${map.y0}，每行第一个字 x=${map.x0}；@ 是你）：\n${map.rows.join('\n')}\n图例：${Object.entries(map.legend || {}).map(([k, v]) => `${k} ${v}`).join('，')}`);
  return out.join('\n');
}

// 一个画面的指纹：时间不算（钟在走），只看位置、界面和手上的事
function fingerprint(s) {
  if (!s) return '';
  if (!s.ready) return 'title|' + JSON.stringify(s.menu && [s.menu.type, s.menu.buttons && s.menu.buttons.length]);
  const m = s.menu;
  return [s.screen, s.player && s.player.location, s.player && xy(s.player.tile), m && m.type, m && (m.text || ''), m && m.responses && m.responses.length, s.action && s.action.busy].join('|');
}

// ---- 动作 ----
const ACTIONS = ['move_to', 'go_to', 'face', 'use_tool', 'interact', 'talk', 'gift', 'animal', 'select', 'eat', 'ship', 'sleep', 'wait', 'fish', 'swing', 'craft', 'cook', 'equip', 'swap', 'trash',
  'dialogue_next', 'dialogue_answer', 'menu_click', 'menu_text', 'menu_close', 'buy', 'sell', 'chest_take', 'chest_put', 'donate', 'open_menu', 'skip_event', 'load_save', 'new_game',
  'harvest', 'water', 'refill', 'clear', 'forage', 'pickup', 'mail', 'visit', 'attack', 'ladder', 'elevator'];

// 模型按固定格式写（每个字段都要写，用不上的写 -1 或空），这里去掉用不上的，变成模组要的样子
function clean(step) {
  if (!step || typeof step !== 'object') return null;
  const out = { action: String(step.action || '').trim() };
  if (!ACTIONS.includes(out.action)) return null;
  for (const k of ['x', 'y', 'index', 'qty', 'slot', 'minutes']) { const v = Number(step[k]); if (Number.isFinite(v) && v >= 0 && step[k] !== '' && step[k] != null) out[k] = Math.round(v); }
  if (out.qty === 0) delete out.qty;
  for (const k of ['location', 'item', 'npc', 'name', 'target', 'dir', 'text', 'field', 'tab', 'recipe', 'save', 'farm', 'favorite']) { const v = step[k]; if (typeof v === 'string' && v.trim()) out[k] = v.trim(); }
  if (Array.isArray(step.tiles)) {
    const t = step.tiles.filter(p => Array.isArray(p) && p.length >= 2 && p.every(n => Number.isFinite(Number(n)))).map(p => [Math.round(p[0]), Math.round(p[1])]);
    if (t.length) out.tiles = t.slice(0, 200);
  }
  // area [x0,y0,x1,y1]: a rectangle of tiles (water / hoe / clear / harvest a whole field)
  if (Array.isArray(step.area) && step.area.length === 4 && step.area.every(n => Number.isFinite(Number(n)) && Number(n) >= 0)) out.area = step.area.map(n => Math.round(Number(n)));
  // 模型用的是一套通用字段（item / index / qty / target / text），这里换成模组每个动作自己的参数名
  const a = out.action;
  if (['select', 'eat', 'equip', 'trash', 'gift', 'ship', 'sell', 'chest_put'].includes(a) && !out.item && out.index != null) out.slot = out.index;
  if (a === 'swap') { out.from = out.index; out.to = out.qty; delete out.qty; }
  if (a === 'wait' && out.qty != null) out.minutes = out.qty;
  if ((a === 'face' || a === 'swing') && out.target) out.dir = out.target;
  if (a === 'open_menu' && out.target) out.tab = out.target;
  if (a === 'animal' && out.npc) out.name = out.npc;
  if (a === 'load_save' && out.item) out.save = out.item;
  if (a === 'new_game') { if (out.item) out.name = out.item; if (out.target) out.farm = out.target; if (out.text) out.favorite = out.text; }
  if (a === 'ship' && (out.item || out.slot != null)) out.items = [{ ...(out.item ? { item: out.item } : { slot: out.slot }), ...(out.qty ? { qty: out.qty } : {}) }];
  if (a === 'menu_click' && out.target == null && out.index != null) out.target = String(out.index);
  if (['clear', 'forage', 'pickup'].includes(a) && out.qty != null) { out.radius = out.qty; delete out.qty; }
  if (a === 'clear' && /tree|树/i.test(out.target || out.text || '')) out.trees = true;
  if (a === 'visit') { out.spot = out.target || out.npc || out.location || out.item; }
  if (a === 'elevator') { const q = Number(step.qty), i = Number(step.index); const lv = step.qty != null && step.qty !== '' && q >= 0 ? q : step.index != null && step.index !== '' && i >= 0 ? i : null; if (lv != null) out.level = Math.round(lv); delete out.qty; }
  if (a === 'chest_take' && out.item) delete out.index;
  return out;
}

module.exports = { DEFAULT_URL, makeClient, brief, fingerprint, clean, ACTIONS, dayLine, inventoryText, soilText, menuText, SEASON };
