// 端到端测试：同一台电脑上开两个桌宠（两份用户数据）。一个在设置页里开联机房间，另一个用地址和房间码加入，
// 两边的角色在同一个聊天室里聊（假模型），加入方那边的人插话，最后房主把它请出去。
// 需要 playwright-core：npm i --no-save playwright-core && node scripts/e2e-lan.js [输出文件夹]
const { _electron: electron } = require('playwright-core');
const fs = require('fs'), path = require('path'), os = require('os');
const APP = path.join(__dirname, '..'), OUT = path.resolve(process.argv[2] || path.join(os.tmpdir(), 'xiaoke-lan'));
const FAKE = path.join(__dirname, 'fake-llm.js');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const until = async (fn, ms = 20000) => { const t = Date.now(); while (Date.now() - t < ms) { try { if (await fn()) return true; } catch {} await sleep(300); } return false; };
require('./out-dir').prepare(OUT); fs.mkdirSync(OUT, { recursive: true });
let failed = 0; const check = (name, ok) => { console.log((ok ? '通过 ' : '失败 ') + name); if (!ok) failed++; };

async function launch(name, who, profiles) {
  const dir = path.join(OUT, name); fs.mkdirSync(dir, { recursive: true });
  const prov = { id: 'fake', type: 'command', name: '假模型', options: { command: process.execPath, args: `"${FAKE}"`, promptVia: 'stdin' } };
  fs.writeFileSync(dir + '/settings.json', JSON.stringify({ providers: [prov], models: { idle: { adapter: 'fake', model: '' }, chat: { adapter: 'fake', model: '' }, judge: { adapter: '', model: '' }, image: { adapter: '', model: '' } }, moderation: { politics: false, r18: false } }));
  if (profiles) fs.writeFileSync(dir + '/profiles.json', JSON.stringify(profiles));
  fs.writeFileSync(dir + '/lan.json', JSON.stringify({ id: name + '0001', name: who }));
  fs.mkdirSync(dir + '/plugin-data/lifestyle', { recursive: true }); fs.writeFileSync(dir + '/plugin-data/lifestyle/config.json', JSON.stringify({ nightQuiet: false, awaySeconds: 99999 }));
  fs.mkdirSync(dir + '/plugin-data/multi-pet', { recursive: true }); fs.writeFileSync(dir + '/plugin-data/multi-pet/room.json', JSON.stringify({ perMinute: 60, maxTurns: 40, minTurns: 30, scanMin: 1, scanMax: 2 }));
  const app = await electron.launch({ executablePath: require('electron'), args: [APP, ...(process.platform === 'linux' ? ['--no-sandbox'] : [])], env: { ...process.env, XIAOKE_PET_DATA: dir }, cwd: APP });
  const log = path.join(OUT, name + '.log');
  app.process().stdout.on('data', d => fs.appendFileSync(log, d)); app.process().stderr.on('data', d => fs.appendFileSync(log, d));
  let win = await app.firstWindow(); await sleep(3500);
  for (const w of app.windows()) { if (!w.url().includes('index.html')) continue; const sc = await w.evaluate(() => window.pet.settings.get().then(d => d.scope)).catch(() => null); if (sc && sc.isMain) win = w; }
  const call = (m, a) => win.evaluate(([m, a]) => window.pet.plugin.call('multi-pet', m, a), [m, a]);
  const page = async () => { await win.evaluate(() => window.pet.openSettings('multi-pet:pets')); await sleep(2500); const sw = app.windows().find(w => /settings\.html/.test(w.url())); await sw.waitForLoadState(); await sleep(800); return sw; };
  const room = async () => { await call('room.open'); await sleep(2500); return app.windows().find(w => w.url().includes('room.html')); };
  return { app, win, dir, call, page, room };
}

(async () => {
  const H = await launch('H', '房主电脑', [{ id: 'p1', name: '大肥鱼', character: 'dafeiyu', models: {}, scale: null, x: null, y: null, created: Date.now() }]);
  const G = await launch('G', '阿明');
  try {
    // ---------- 房主：在设置页里开房间 ----------
    const hs = await H.page();
    check('设置「AI大家族」页有「联机」，没开房间时有开房间和加入两处', await hs.evaluate(() => [...document.querySelectorAll('h2')].some(x => x.textContent.startsWith('联机')) && !!document.getElementById('lanOpen') && !!document.getElementById('lanJoin')));
    await hs.screenshot({ path: OUT + '/lan-off.png', fullPage: true });
    await hs.click('#lanOpen');
    check('点「开一个房间」：显示 6 位房间码和让别人填的地址', await until(() => hs.evaluate(() => /^\d{6}$/.test((document.getElementById('lanCode') || {}).textContent || '') && !!document.getElementById('lanAddr'))));
    const st = await H.call('lan.state');
    check('房主的状态：端口开了、名单里只有自己和带的两个角色', st.role === 'host' && st.port > 0 && st.members.length === 1 && st.members[0].pets.map(p => p.name).join() === '小克,大肥鱼');

    // ---------- 加入方：填地址和房间码 ----------
    const gs = await G.page();
    await gs.fill('input[aria-label="房主的地址"]', '127.0.0.1:' + st.port);
    await gs.fill('input[aria-label="房间码"]', st.code === '000000' ? '111111' : '000000');
    await gs.click('#lanJoin');
    check('房间码不对：页面上直接说', await until(() => gs.evaluate(() => /房间码不对/.test(document.getElementById('lanMsg').textContent))));
    await gs.fill('input[aria-label="房间码"]', st.code);
    await gs.click('#lanJoin');
    check('房间码对了：页面变成「在房主电脑的房间里」，列出房间里的人', await until(() => gs.evaluate(() => /在房主电脑的房间里/.test(document.body.innerText) && document.querySelectorAll('[data-member]').length === 2)));
    await gs.screenshot({ path: OUT + '/lan-guest.png', fullPage: true });
    check('房主的页面跟着刷新：多了阿明和他带来的小克，有「请出去」', await until(() => hs.evaluate(() => { const rows = [...document.querySelectorAll('[data-member]')]; return rows.length === 2 && /阿明/.test(rows[1].textContent) && /带来：小克/.test(rows[1].textContent) && !!rows[1].querySelector('button'); })));
    await hs.screenshot({ path: OUT + '/lan-host.png', fullPage: true });

    // ---------- 一起聊 ----------
    const hr = await H.room(), gr = await G.room();
    check('两边的聊天室窗口都标着联机', await hr.evaluate(() => /联机 · 2 台电脑/.test(document.getElementById('lan').textContent)) && await gr.evaluate(() => /在房主电脑的房间里/.test(document.getElementById('lan').textContent)));
    check('加入方的窗口里出题、暂停、收尾是灰的（话题归房主管）', await gr.evaluate(() => ['ask', 'pause', 'end', 'next'].every(id => document.getElementById(id).disabled)));
    await hr.fill('#input', '聊聊今天吃什么'); await hr.press('#input', 'Enter');
    check('房主开了话题，加入方的窗口里看得到，房主的话显示成他的名字', await until(() => gr.evaluate(() => document.getElementById('title').textContent.includes('聊聊今天吃什么') && [...document.querySelectorAll('.msg.guest .who')].some(x => x.textContent === '房主电脑'))));
    check('阿明带来的小克（重名，带主人的名字）在房主的聊天室里说话了', await until(() => hr.evaluate(() => [...document.querySelectorAll('.msg[data-who^="r:"] .who')].some(x => x.textContent === '小克（阿明）')), 40000));
    check('别的电脑带来的角色有头像（传过来的小图）', await hr.evaluate(() => { const av = document.querySelector('.msg[data-who^="r:"] .av'); return !!av && /data:image\/png/.test(av.style.backgroundImage); }));
    check('加入方那边也看得到房主这边的角色说话', await until(() => gr.evaluate(() => [...document.querySelectorAll('.msg .who')].some(x => x.textContent === '大肥鱼' || x.textContent === '小克'))));
    await gr.fill('#input', '我是阿明，大家好'); await gr.press('#input', 'Enter');
    check('加入方的人说的话：自己这边显示成「你」，房主那边显示他的名字', await until(() => gr.evaluate(() => [...document.querySelectorAll('.msg.user .bubble')].some(x => x.textContent === '我是阿明，大家好')))
      && await until(() => hr.evaluate(() => [...document.querySelectorAll('.msg.guest')].some(x => x.querySelector('.who').textContent === '阿明' && x.querySelector('.bubble').textContent === '我是阿明，大家好'))));
    await hr.mouse.move(500, 20); await gr.mouse.move(500, 20); await sleep(700);
    await hr.screenshot({ path: OUT + '/lan-room-host.png' }); await gr.screenshot({ path: OUT + '/lan-room-guest.png' });
    const diary = d => { const f = path.join(d, 'memory'); let all = ''; const walk = x => { for (const n of fs.readdirSync(x)) { const p = path.join(x, n); if (fs.statSync(p).isDirectory()) walk(p); else if (/\.jsonl$/.test(n)) all += fs.readFileSync(p, 'utf8'); } }; try { walk(f); } catch {} return all; };
    check('各记各的日记：加入方的角色把这场聊天记在自己电脑上', await until(() => /聊聊今天吃什么/.test(diary(G.dir)) && /聊聊今天吃什么/.test(diary(H.dir))));

    // ---------- 请出去 ----------
    await hs.evaluate(() => document.querySelectorAll('[data-member]')[1].querySelector('button').click());
    check('房主点「请出去」：加入方回到没联机，聊天室不再显示别人的话题', await until(async () => (await G.call('lan.state')).role === null && await gr.evaluate(() => document.getElementById('lan').hidden)));
    check('房主的话题里记了一句她离开了，参加者里没有她了', await until(async () => { const v = await H.call('room.state'); return v.topic.participants.every(x => !x.startsWith('r:')) && v.topic.messages.some(m => m.system && /离开了聊天室/.test(m.text)); }));
    await hs.evaluate(() => [...document.querySelectorAll('button')].find(b => b.textContent === '关闭房间').click());
    check('关闭房间', await until(async () => (await H.call('lan.state')).role === null));
  } catch (e) { console.log('出错', e); failed++; }
  await H.app.close().catch(() => {}); await G.app.close().catch(() => {});
  console.log(failed ? `${failed} 项失败` : '全部通过');
  process.exit(failed ? 1 : 0);
})();
