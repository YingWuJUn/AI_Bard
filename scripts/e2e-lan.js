// 端到端测试：同一台电脑上开两个桌宠（两份用户数据）。一个在设置页里开联机房间，另一个用地址和房间码加入，
// 两边的角色在同一个聊天室里聊（假模型），加入方那边的人插话，最后房主把它请出去。
// 需要 playwright-core：npm i --no-save playwright-core && node scripts/e2e-lan.js [输出文件夹]
const { _electron: electron } = require('playwright-core');
const fs = require('fs'), path = require('path'), os = require('os');
const APP = path.join(__dirname, '..'), OUT = path.resolve(process.argv[2] || path.join(os.tmpdir(), 'xiaoke-lan'));
const FAKE = path.join(__dirname, 'fake-llm.js'), FAKE_H = path.join(__dirname, 'fake-harness.js'), PROJ = path.join(OUT, 'proj');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const until = async (fn, ms = 20000) => { const t = Date.now(); while (Date.now() - t < ms) { try { if (await fn()) return true; } catch {} await sleep(300); } return false; };
require('./out-dir').prepare(OUT); fs.mkdirSync(OUT, { recursive: true });
let failed = 0; const check = (name, ok) => { console.log((ok ? '通过 ' : '失败 ') + name); if (!ok) failed++; };

// 假的「只出文字」模型：一个本机的小服务，学 Ollama 的 /api/chat，把提示词交给 fake-llm.js 回话。
// 联机工作室只让语言模型是只出文字的角色接活（API 连接、Ollama 这类），命令行工具的不接
const fakeApi = require('http').createServer((req, res) => {
  let body = ''; req.on('data', d => (body += d)); req.on('end', () => {
    let prompt = ''; try { prompt = JSON.parse(body).messages.map(m => m.content).join('\n\n'); } catch {}
    const r = require('child_process').spawnSync(process.execPath, [FAKE], { input: prompt, encoding: 'utf8' });
    res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ message: { content: (r.stdout || '').trim() || '写好了' }, prompt_eval_count: 1, eval_count: 1 }));
  });
});

async function launch(name, who, profiles) {
  const dir = path.join(OUT, name); fs.mkdirSync(dir, { recursive: true });
  const prov = { id: 'fake', type: 'command', name: '假模型', options: { command: process.execPath, args: `"${FAKE}"`, promptVia: 'stdin' } };
  const api = { id: 'api', type: 'ollama', name: '假 API 模型', options: { host: `http://127.0.0.1:${fakeApi.address().port}` } };
  fs.writeFileSync(dir + '/settings.json', JSON.stringify({ providers: [prov, api], models: { idle: { adapter: 'fake', model: '' }, chat: { adapter: 'fake', model: '' }, judge: { adapter: '', model: '' }, image: { adapter: '', model: '' } }, moderation: { politics: false, r18: false } }));
  if (profiles) fs.writeFileSync(dir + '/profiles.json', JSON.stringify(profiles));
  fs.writeFileSync(dir + '/lan.json', JSON.stringify({ id: name + '0001', name: who }));
  fs.mkdirSync(dir + '/plugin-data/lifestyle', { recursive: true }); fs.writeFileSync(dir + '/plugin-data/lifestyle/config.json', JSON.stringify({ nightQuiet: false, awaySeconds: 99999 }));
  fs.mkdirSync(dir + '/plugin-data/multi-pet', { recursive: true }); fs.writeFileSync(dir + '/plugin-data/multi-pet/room.json', JSON.stringify({ perMinute: 60, maxTurns: 500, minTurns: 400, scanMin: 1, scanMax: 2 }));   // 句数给足：话题要一直开到「请出去」那一步，中途自己收尾了就没有「离开了」可记
  // 工作室：调度者用假的 harness，项目只出方案（不动文件）
  const hargs = m => `"${FAKE_H}" ${m} {prompt}`;
  fs.mkdirSync(PROJ, { recursive: true }); fs.mkdirSync(dir + '/plugin-data/studio', { recursive: true });
  fs.writeFileSync(dir + '/plugin-data/studio/config.json', JSON.stringify({ dispatcher: { harness: 'claude', model: '' }, overrides: { claude: { command: process.execPath, args: { plan: hargs('plan'), edit: hargs('edit'), auto: hargs('auto') } } }, projects: [{ id: 'px', name: '测试项目', type: 'local', path: PROJ, permission: 'plan' }], active: 'px' }));
  const app = await electron.launch({ executablePath: require('electron'), args: [APP, ...(process.platform === 'linux' ? ['--no-sandbox'] : [])], env: { ...process.env, XIAOKE_PET_DATA: dir }, cwd: APP });
  const log = path.join(OUT, name + '.log');
  app.process().stdout.on('data', d => fs.appendFileSync(log, d)); app.process().stderr.on('data', d => fs.appendFileSync(log, d));
  let win = await app.firstWindow(); await sleep(3500);
  for (const w of app.windows()) { if (!w.url().includes('index.html')) continue; const sc = await w.evaluate(() => window.pet.settings.get().then(d => d.scope)).catch(() => null); if (sc && sc.isMain) win = w; }
  const call = (m, a) => win.evaluate(([m, a]) => window.pet.plugin.call('multi-pet', m, a), [m, a]);
  const page0 = async id => { await win.evaluate(id => window.pet.openSettings(id), id); await sleep(2500); const sw = app.windows().find(w => /settings\.html/.test(w.url())); await sw.waitForLoadState(); await sleep(800); return sw; };
  const page = async () => { await win.evaluate(() => window.pet.openSettings('multi-pet:pets')); await sleep(2500); const sw = app.windows().find(w => /settings\.html/.test(w.url())); await sw.waitForLoadState(); await sleep(800); return sw; };
  const room = async () => { await call('room.open'); await sleep(2500); return app.windows().find(w => w.url().includes('room.html')); };
  const studio = async () => { await win.evaluate(() => window.pet.plugin.call('studio', 'open')); await sleep(2500); return app.windows().find(w => w.url().includes('studio.html')); };
  return { app, win, dir, call, page, page0, room, studio };
}

(async () => {
  await new Promise(r => fakeApi.listen(0, '127.0.0.1', r));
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

    // ---------- 联机 · 工作室：别的电脑的角色当只出文字的成员 ----------
    const hw = await H.studio(), gw = await G.studio();
    const rrow = '#team .member.remote';
    check('房主的工作室团队里有阿明带来的小克，标着是谁的电脑、那边还没打开接活', await until(() => hw.evaluate(sel => { const r = document.querySelector(sel); return !!r && /小克（阿明）/.test(r.textContent) && /阿明 的电脑 · 那边还没打开接活/.test(r.textContent) && r.querySelector('input[data-k=role]').disabled && !r.querySelector('input[data-k=off]'); }, rrow)));
    check('加入方的工作室里有「联机」一栏：在谁的房间里，接活默认没开', await gw.evaluate(() => !document.getElementById('lanCard').hidden && /你在房主电脑的房间里/.test(document.getElementById('lanLine').textContent) && !document.getElementById('serve').checked) && await hw.evaluate(() => document.getElementById('lanCard').hidden));
    await gw.check('#serve');
    check('加入方的语言模型是命令行工具（能读这台电脑上的文件）：打开了接活也不接，两边都写着为什么', await until(() => hw.evaluate(sel => /那边的语言模型是命令行工具，不接活/.test(document.querySelector(sel).textContent) && document.querySelector(sel).querySelector('input[data-k=role]').disabled, rrow))
      && await until(() => gw.evaluate(() => !document.getElementById('lanSkip').hidden && /小克不会接活：语言模型是命令行工具/.test(document.getElementById('lanSkip').textContent))));
    await gw.screenshot({ path: OUT + '/lan-studio-guest-cli.png', fullPage: true });
    await G.win.evaluate(() => window.pet.settings.set({ 'models.chat': { adapter: 'api', model: 'fake' } }));
    check('加入方把语言模型换成只出文字的连接：房主那边这一行变成能用，可以改工作角色、勾掉不让它参加', await until(() => hw.evaluate(sel => { const r = document.querySelector(sel); return /只出文字，用那边的模型/.test(r.textContent) && !r.querySelector('input[data-k=role]').disabled && r.querySelector('input[data-k=off]').checked; }, rrow), 45000) && await gw.evaluate(() => document.getElementById('lanSkip').hidden));
    // 团队分工在「项目设置 → 团队分工」这一页里
    await hw.click('#openSettings'); await sleep(300); await hw.click('#sheetNav [data-pg=team]'); await sleep(200);
    await hw.fill(`${rrow} input[data-k=role]`, '文案'); await hw.locator(`${rrow} input[data-k=role]`).blur(); await sleep(400);
    await hw.screenshot({ path: OUT + '/lan-studio-team.png' });
    await hw.keyboard.press('Escape'); await sleep(250);
    await hw.fill('#req', '请联机成员写一段说明'); await hw.click('#plan');
    const hstate = () => hw.evaluate(() => window.pet.plugin.call('studio', 'state'));
    check('调度者把任务分给了联机成员', await until(async () => { const r = (await hstate()).run; return r && r.phase === 'review' && r.tasks.some(t => t.assignee.startsWith('r:')); }, 30000));
    await hw.click('#start');
    check('联机成员用自己电脑上的模型写完交回来，这一轮做完', await until(async () => (await hstate()).run.phase === 'done', 60000));
    const hrun = (await hstate()).run, rt = hrun.tasks.find(t => t.assignee.startsWith('r:'));
    check('任务表里写着是谁做的，产出标明了是别的电脑上写的', rt.status === 'done' && rt.who === '小克（阿明）' && /^【联机成员 小克（阿明） 在别的电脑上写的/.test(rt.output) && await hw.evaluate(() => /小克（阿明）/.test(document.getElementById('tasks').textContent)));
    check('加入方的「联机」一栏记下了刚帮过的任务', await until(() => gw.evaluate(() => /小克：.+ · 交了/.test(document.getElementById('served').textContent))));
    await hw.screenshot({ path: OUT + '/lan-studio-host.png', fullPage: true }); await gw.screenshot({ path: OUT + '/lan-studio-guest.png', fullPage: true });
    const gset = await G.page0('studio:studio');
    check('设置 → 工作室里也有这个开关，和工作室窗口里的是同一个', await gset.evaluate(() => document.getElementById('studioServe').checked));

    // ---------- 请出去 ----------
    await hs.evaluate(() => document.querySelectorAll('[data-member]')[1].querySelector('button').click());
    check('房主点「请出去」：加入方回到没联机，聊天室不再显示别人的话题', await until(async () => (await G.call('lan.state')).role === null && await gr.evaluate(() => document.getElementById('lan').hidden)));
    check('房主的话题里记了一句她离开了，参加者里没有她了', await until(async () => { const v = await H.call('room.state'); return v.topic.participants.every(x => !x.startsWith('r:')) && v.topic.messages.some(m => m.system && /离开了聊天室/.test(m.text)); }));
    // 设置页刚重画（请出去之后）：等按钮出来再点
    await until(() => hs.evaluate(() => { const b = [...document.querySelectorAll('button')].find(x => x.textContent === '关闭房间'); if (b) b.click(); return !!b; }));
    check('关闭房间', await until(async () => (await H.call('lan.state')).role === null));
  } catch (e) { console.log('出错', e); failed++; }
  await H.app.close().catch(() => {}); await G.app.close().catch(() => {});
  console.log(failed ? `${failed} 项失败` : '全部通过');
  process.exit(failed ? 1 : 0);
})();
