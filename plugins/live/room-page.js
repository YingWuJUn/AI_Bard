// 直播间（room.html）：标题、爬塔状态、弹幕栏、直觉、游戏框的位置。Live2D、字幕、语音还是 page.js（overlay-page.js）在管，
// 它收到的每条事件也转给这里的 window.onRoom。
(() => {
  const $ = id => document.getElementById(id);
  const q = new URLSearchParams(location.search);
  const root = document.documentElement.style;
  if (q.get('preview')) document.body.classList.add('preview');

  // 游戏框：默认 1280×720 放在背景图的木板中间；?gx ?gy ?gw 可以改（高按 16:9）
  const num = (k, d, lo, hi) => { const v = Number(q.get(k)); return Number.isFinite(v) && q.get(k) !== null ? Math.min(hi, Math.max(lo, v)) : d; };
  const gw = num('gw', 1280, 320, 1920), gx = num('gx', 88, 0, 1920 - 100), gy = num('gy', 205, 0, 1080 - 100);
  root.setProperty('--gx', gx + 'px'); root.setProperty('--gy', gy + 'px'); root.setProperty('--gw', gw + 'px'); root.setProperty('--gh', Math.round(gw * 9 / 16) + 'px');
  // 背景挖掉游戏框那一块（evenodd：外面一圈留着，框里透明，OBS 里下面的游戏采集透上来）
  function cut() {
    const h = Math.round(gw * 9 / 16), x2 = gx + gw, y2 = gy + h;
    const clip = `polygon(evenodd, 0 0, 1920px 0, 1920px 1080px, 0 1080px, 0 0, ${gx}px ${gy}px, ${x2}px ${gy}px, ${x2}px ${y2}px, ${gx}px ${y2}px, ${gx}px ${gy}px)`;
    $('bg').style.clipPath = clip; $('bg2').style.clipPath = clip;
  }
  cut();
  // 窗口不是 1920×1080（在浏览器里预览）就整体缩放
  const fit = () => { const s = Math.min(innerWidth / 1920, innerHeight / 1080); $('room').style.transform = Math.abs(s - 1) < 0.001 ? '' : `scale(${s})`; };
  addEventListener('resize', fit); fit();

  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  const SCREEN = {
    menu: '菜单', monster: '战斗', elite: '精英战', boss: 'Boss 战', hand_select: '战斗中选牌', rewards: '战利品', card_reward: '挑卡牌',
    map: '看地图', event: '事件', rest_site: '篝火', shop: '商店', fake_merchant: '商店', treasure: '宝箱', card_select: '选牌',
    bundle_select: '挑卡包', relic_select: '挑遗物', crystal_sphere: '水晶球', game_over: '结算', overlay: '弹窗',
  };
  const LIGHT = { think: '思考中', act: '出手中', wait: '等画面', error: '刚才没做成', idle: '看着' };
  let game = null, status = null;

  function light(st, text) {
    const s = el('span', 'light ' + (st || 'idle')); s.append(el('i'), el('span', '', text || LIGHT[st] || '在酒馆里')); return s;
  }
  function renderRun() {
    const r1 = $('r1'), r2 = $('r2'), r3 = $('r3'); r1.textContent = ''; r2.textContent = ''; r3.textContent = '';
    const g = game && game.game, ind = status && status.ind;
    if (!game || (!game.running && !(g && g.floor))) { r1.append(el('span', 'dim', '还没开爬塔，在酒馆里聊天')); renderIdle(); return; }
    // 状态灯（思考中 / 出手中…）单独放第三行，前两行留给角色、层数和血量这些
    const lamp = () => r3.append(light(ind ? ind.state : 'wait', ind ? ind.text : ''));
    if (!g || !g.floor) { r1.append(el('span', '', '《杀戮尖塔 2》' + (g && g.type === 'game_over' ? '这局结束了' : '在菜单里'))); lamp(); renderIdle(); return; }
    // 第一行：角色、第几幕第几层、进阶、现在的画面
    const where = el('span'); where.append(el('b', '', g.character || '爬塔'), document.createTextNode(`　第 ${g.act || '?'} 幕 · `), el('b', '', String(g.floor)), document.createTextNode(' 层'));
    r1.append(where);
    if (g.ascension) r1.append(el('span', 'dim', '进阶 ' + g.ascension));
    if (g.type) r1.append(el('span', 'dim', SCREEN[g.type] || g.type));
    // 第二行：血条、金币、能量（战斗中）、药水、遗物数（敌人游戏画面里看得到，这里不写）
    if (g.maxHp) {
      const hp = el('span', 'hp' + (g.hp / g.maxHp <= 0.3 ? ' low' : '')), bar = el('span', 'bar'), fill = el('span');
      fill.style.width = Math.max(0, Math.min(100, g.hp / g.maxHp * 100)).toFixed(1) + '%'; bar.append(fill);
      hp.append('❤', bar, el('b', '', `${g.hp}/${g.maxHp}`)); if (g.block) hp.append(el('span', '', '🛡' + g.block)); r2.append(hp);
    }
    if (g.gold != null) r2.append(el('span', '', '💰 ' + g.gold));
    if (g.energy != null && g.enemies) r2.append(el('span', '', `⚡ ${g.energy}/${g.maxEnergy || 3}`));
    if (g.potions) r2.append(el('span', '', '🧪 ' + g.potions.length));
    if (g.relics) r2.append(el('span', '', '🏺 遗物 ' + g.relics.length));
    lamp();
    renderIdle();
  }
  // 她没在说话时，底部那条写她在干嘛
  function renderIdle() {
    const ind = status && status.ind, g = game && game.game;
    $('idleLight').replaceWith(Object.assign(light(ind ? ind.state : 'idle', ind ? ind.text : '在酒馆里'), { id: 'idleLight' }));
    $('idleText').textContent = !ind ? '弹幕可以和她聊天哦' : g && g.floor ? `${SCREEN[g.type] || ''}${ind.tags && ind.tags.length ? ' · ' + ind.tags.join('、') : ''}` : '';
  }
  function renderGut() {
    const list = (status && status.gut) || [];
    $('gutBox').hidden = !list.length || q.get('gut') !== '1';   // 直觉默认不上直播画面，?gut=1 才显示
    const box = $('guts'); box.textContent = '';
    for (const x of list.slice(0, 3)) {
      const row = el('div', 'g'), bar = el('span', 'p'), fill = el('span');
      fill.style.width = Math.max(2, Math.min(100, x.p)) + '%'; bar.append(fill);
      row.append(el('span', 't', x.label), bar, el('span', 'n', x.p + '%')); box.append(row);
    }
  }
  // 弹幕栏：最新的在下面，最多留 10 条
  let dmCount = 0;
  function addDm(d, animate = true) {
    const box = $('dms');
    const row = el('div', 'dm ' + (d.kind || 'dm'));
    if (!animate) row.style.animation = 'none';
    row.dataset.name = d.name || ''; row.dataset.text = d.text || '';
    if (d.kind === 'gift') row.append(el('b', '', d.name), document.createTextNode(`送了 ${d.gift || '礼物'} ×${d.num || 1}`));
    else if (d.kind === 'guard') row.append(el('b', '', d.name), document.createTextNode(`上舰了！${d.gift || ''}`));
    else if (d.kind === 'sc') row.append(el('b', '', `SC ¥${d.yuan || ''} ${d.name}`), document.createTextNode(d.text || ''));
    else row.append(el('b', '', d.name), document.createTextNode(d.text || ''));
    box.append(row);
    while (box.children.length > 10) box.firstChild.remove();
    dmCount++; $('dmCount').textContent = dmCount ? `${dmCount} 条` : '';
  }
  // 她回了哪条：打个勾
  function markReplied(r) {
    if (!r || !r.name) return;
    for (const row of [...$('dms').children].reverse()) if (row.dataset.name === r.name && (!r.text || row.dataset.text === r.text)) { row.classList.add('hit'); break; }
  }

  // 白天 / 夜晚：两张都填了才换（#bg 夜晚，#bg2 白天淡入淡出），按这台电脑的时间，?time=day / night 固定一种
  let sky = { night: false, day: false, nightAt: 18 * 60, dayAt: 6 * 60 };
  const mins = (t, d) => { const m = /^(\d{1,2}):(\d{2})$/.exec(String(t || '')); return m ? (Number(m[1]) % 24) * 60 + Number(m[2]) % 60 : d; };
  function isDay() {
    const f = q.get('time'); if (f === 'day' || f === 'night') return f === 'day';
    const n = new Date(), t = n.getHours() * 60 + n.getMinutes(), { dayAt, nightAt } = sky;
    return dayAt < nightAt ? t >= dayAt && t < nightAt : !(t >= nightAt && t < dayAt);
  }
  function tick() { const day = sky.night && sky.day && isDay(); $('bg2').style.opacity = day ? 1 : 0; document.body.classList.toggle('day', !!day); }
  setInterval(tick, 30e3);

  window.onRoom = d => {
    if (d.type === 'hello') {
      const r = d.room || {};
      $('tTitle').textContent = r.title || '吟游诗人小克的酒馆';
      $('tSub').textContent = r.sub || '';
      const pose = ['bust', 'stage'].includes(q.get('pose')) ? q.get('pose') : r.pose === 'stage' ? 'stage' : 'bust';
      if (document.body.dataset.pose !== pose) { document.body.dataset.pose = pose; setTimeout(() => dispatchEvent(new Event('resize'))); }   // page.js 听 resize 重新摆 Live2D
      sky = { night: !!r.bg, day: !!r.bgDay, nightAt: mins(r.night, 18 * 60), dayAt: mins(r.day, 6 * 60) };
      $('bg').style.backgroundImage = r.bg || r.bgDay ? 'url("room-bg")' : '';
      $('bg2').style.backgroundImage = r.bg && r.bgDay ? 'url("room-bg?t=day")' : '';
      tick();
    } else if (d.type === 'game') { game = d; renderRun(); }
    else if (d.type === 'status') { status = d; renderRun(); renderGut(); }
    else if (d.type === 'dm') addDm(d);
    else if (d.type === 'dms') { $('dms').textContent = ''; dmCount = 0; for (const x of d.list || []) addDm(x, false); }
    else if (d.type === 'line') markReplied(d.reply);
  };
  renderRun(); renderGut();
})();
