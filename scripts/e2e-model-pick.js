// 端到端测试：统一的选模型控件（src/renderer/model-pick.js）在设置「模型」页和各插件里能选连接、模型、努力度，存下来的值对。
// 需要 playwright-core：node scripts/e2e-model-pick.js [输出文件夹]
const { _electron: electron } = require('playwright-core');
const fs = require('fs'), path = require('path'), os = require('os');
const APP = path.join(__dirname, '..'), OUT = path.resolve(process.argv[2] || path.join(os.tmpdir(), 'xiaoke-e2e-model-pick'));
const sleep = ms => new Promise(r => setTimeout(r, ms));
require('./out-dir').prepare(OUT);
const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);
let failed = 0; const check = (name, ok, extra) => { console.log((ok ? '通过 ' : '失败 ') + name + (ok || extra === undefined ? '' : ' → ' + JSON.stringify(extra))); if (!ok) failed++; };

(async () => {
  const dir = path.join(OUT, 'data');
  const app = await electron.launch({ executablePath: require('electron'), args: [APP, ...(process.platform === 'linux' ? ['--no-sandbox'] : [])], env: { ...process.env, XIAOKE_PET_DATA: dir }, cwd: APP });
  const errors = [];
  app.process().stderr.on('data', d => { if (/TypeError|ReferenceError|is not a function|Cannot read/.test(String(d))) errors.push(String(d)); });
  try {
    const win = await app.firstWindow(); await sleep(2500);
    const P = (fn, arg) => win.evaluate(fn, arg);
    await P(() => window.pet.settings.addProvider('claude-api'));
    let s = await P(() => window.pet.settings.addProvider('cli-agy'));
    const claude = s.providers.find(p => p.type === 'claude-api'), agy = s.providers.find(p => p.type === 'cli-agy');
    check('连接数据带着努力度：Claude API 有五档，反重力的写在模型名里', claude.efforts.length === 5 && agy.effortInName === true && agy.efforts.length === 0, { c: claude.efforts, a: agy.effortInName });

    const waitWin = app.waitForEvent('window');
    await P(() => window.pet.openSettings('models'));
    const set = await waitWin; await set.waitForSelector('.role .mp'); await sleep(300);
    const rows = await set.evaluate(() => [...document.querySelectorAll('.role')].map(r => ({ name: r.querySelector('.name').firstChild.textContent, sels: [...r.querySelectorAll('.mp select')].map(x => x.className), effortDisabled: (r.querySelector('.mp-effort') || {}).disabled })));
    check('四个角色都是同一个控件；绘图没有努力度', rows.length === 4 && rows.slice(0, 3).every(r => r.sels.join() === 'mp-conn,mp-model,mp-effort') && rows[3].sels.join() === 'mp-conn,mp-model', rows);
    await set.screenshot({ path: path.join(OUT, 'models-1.png') });

    // 语言模型：换成 Claude API → 自动选第一个模型；再选努力度 high
    const pick = async (row, cls, value) => { await set.evaluate(([row, cls, value]) => { const el = document.querySelectorAll('.role')[row].querySelector('.' + cls); el.value = value; el.dispatchEvent(new Event('change')); }, [row, cls, value]); await sleep(500); await set.waitForSelector('.role .mp'); };
    await pick(0, 'mp-conn', claude.id);
    s = await P(() => window.pet.settings.get());
    check('换连接后自动选上第一个常用模型，努力度清空', s.settings.models.chat.adapter === claude.id && s.settings.models.chat.model === claude.models[0] && !s.settings.models.chat.effort, s.settings.models.chat);
    await pick(0, 'mp-effort', 'high');
    s = await P(() => window.pet.settings.get());
    check('选努力度后存成 effort: high', s.settings.models.chat.effort === 'high' && s.settings.models.chat.model === claude.models[0], s.settings.models.chat);

    // 待机模型：反重力。模型框里是不带后缀的名字，努力度框里是这个模型有的几档；存的是拼好的完整名字
    await pick(1, 'mp-conn', agy.id);
    let ui = await set.evaluate(() => { const r = document.querySelectorAll('.role')[1]; return { models: [...r.querySelectorAll('.mp-model optgroup option')].map(o => o.value), model: r.querySelector('select.mp-model').value, efforts: [...r.querySelectorAll('.mp-effort option')].map(o => o.value), effort: r.querySelector('.mp-effort').value }; });
    s = await P(() => window.pet.settings.get());
    check('反重力：模型名不带努力度后缀、不重复', ui.models.includes('gemini-4-carbon') && !ui.models.some(m => /-(low|medium|high)$/.test(m)) && new Set(ui.models).size === ui.models.length, ui);
    check('反重力：努力度框列出这个模型有的几档，默认中', ui.efforts.join() === 'low,medium,high' && ui.effort === 'medium' && s.settings.models.idle.model === 'gemini-4-carbon-medium' && !s.settings.models.idle.effort, { ui, saved: s.settings.models.idle });
    await pick(1, 'mp-effort', 'high');
    s = await P(() => window.pet.settings.get());
    check('反重力：选高 → 模型名存成 gemini-4-carbon-high', s.settings.models.idle.model === 'gemini-4-carbon-high' && !s.settings.models.idle.effort, s.settings.models.idle);
    await pick(1, 'mp-model', 'gemini-4-argon');
    s = await P(() => window.pet.settings.get());
    check('反重力：换到只有一档的模型，努力度跟着换成它有的那档', s.settings.models.idle.model === 'gemini-4-argon-medium', s.settings.models.idle);

    // 自己填模型名
    await set.evaluate(() => { const el = document.querySelectorAll('.role')[0].querySelector('select.mp-model'); el.value = '__custom__'; el.dispatchEvent(new Event('change')); });
    const shown = await set.evaluate(() => { const r = document.querySelectorAll('.role')[0]; return { sel: r.querySelector('select.mp-model').hidden, inp: r.querySelector('input.mp-custom').hidden }; });
    check('选「自己填…」后换成输入框', shown.sel === true && shown.inp === false, shown);
    await set.evaluate(() => { const el = document.querySelectorAll('.role')[0].querySelector('input.mp-custom'); el.value = 'claude-test-9'; el.dispatchEvent(new Event('change')); });
    await sleep(500); await set.waitForSelector('.role .mp');
    s = await P(() => window.pet.settings.get());
    check('自己填的模型名存下来，努力度保留', s.settings.models.chat.model === 'claude-test-9' && s.settings.models.chat.effort === 'high', s.settings.models.chat);
    const cur = await set.evaluate(() => document.querySelectorAll('.role')[0].querySelector('select.mp-model').value);
    check('重画后下拉框里选中的还是自己填的那个', cur === 'claude-test-9', cur);

    // 选回「未选择」
    await pick(0, 'mp-conn', '');
    s = await P(() => window.pet.settings.get());
    check('选回未选择：连接、模型、努力度都清空', !s.settings.models.chat.adapter && !s.settings.models.chat.model && !s.settings.models.chat.effort, s.settings.models.chat);
    await set.screenshot({ path: path.join(OUT, 'models-2.png') });

    // ---------- 插件里也是同一个控件 ----------
    // 设置窗里的插件页：生活方式（看图的模型）、语音助手（办事的 Claude Code、摘要的模型）
    const page = async id => { await P(id => window.pet.openSettings(id), id); await sleep(1800); };
    const boxes = () => set.evaluate(() => [...document.querySelectorAll('.mp')].map(m => ({ label: (m.querySelector('.mp-model') || m.querySelector('.mp-conn')).getAttribute('aria-label'), sels: [...m.querySelectorAll('select')].map(x => x.className).join() })));
    const setPick = async (label, cls, value) => { await set.evaluate(([label, cls, value]) => { const el = [...document.querySelectorAll('.mp')].map(m => m.querySelector('select.' + cls)).find(e => e && e.getAttribute('aria-label').startsWith(label)); el.value = value; el.dispatchEvent(new Event('change')); }, [label, cls, value]); await sleep(900); };
    await page('lifestyle:life');
    let b = await boxes();
    check('生活方式「看图」用的是同一个控件', b.some(x => x.label.startsWith('看图') && x.sels === 'mp-conn,mp-model,mp-effort'), b);
    await setPick('看图', 'mp-conn', claude.id); await setPick('看图', 'mp-effort', 'low');
    let lc = await P(() => window.pet.plugin.call('lifestyle', 'state'));
    const wm = (lc.cfg || lc).watch.model;
    check('生活方式：单独选的连接、模型、努力度都存下来', wm.mode === 'custom' && wm.adapter === claude.id && wm.model === claude.models[0] && wm.effort === 'low', wm);
    await page('voice:main');
    b = await boxes();
    check('语音助手：办事的 Claude Code 只选模型和努力度，摘要是完整的控件', b.some(x => x.label.startsWith('Claude Code 办事') && x.sels === 'mp-model,mp-effort') && b.some(x => x.label.startsWith('摘要') && x.sels === 'mp-conn,mp-model,mp-effort'), b);
    await setPick('Claude Code 办事', 'mp-model', 'opus'); await setPick('Claude Code 办事', 'mp-effort', 'high');
    await setPick('摘要', 'mp-conn', agy.id);
    let vc = (await P(() => window.pet.plugin.call('voice', 'state'))).cfg;
    check('语音助手：Claude Code 的模型和努力度存下来', vc.claude.model === 'opus' && vc.claude.effort === 'high', vc.claude);
    check('语音助手：摘要单独选了反重力（努力度拼在模型名里）', vc.summary.use && vc.summary.use.adapter === agy.id && vc.summary.use.model === 'gemini-4-carbon-medium', vc.summary);
    await setPick('摘要', 'mp-conn', 'idle');
    vc = (await P(() => window.pet.plugin.call('voice', 'state'))).cfg;
    check('语音助手：摘要选回「跟她的待机模型」', vc.summary.role === 'idle' && !vc.summary.use, vc.summary);
    await set.screenshot({ path: path.join(OUT, 'voice.png'), fullPage: true });

    // 插件自己的窗口：爬塔、星露谷、直播、工作室
    const open = async (id, file) => { await P(id => window.pet.plugin.call(id, 'open'), id); await sleep(2500); return app.windows().find(w => w.url().includes(file)); };
    const unfold = w => w.evaluate(() => document.querySelectorAll('#optSheet details').forEach(d => { d.open = true; }));
    const picksIn = w => w.evaluate(() => [...document.querySelectorAll('.mp')].map(m => [...m.children].filter(x => !x.hidden).map(x => x.className.split(' ')[0]).join()));
    const sp = await open('spire', 'spire.html'); await sp.click('#optBtn'); await sleep(400); await unfold(sp);
    check('爬塔：出手和找思路是同一个控件；跟她的模型时只剩连接和努力度', eq(await picksIn(sp), ['mp-conn,mp-effort', 'mp-conn']), await picksIn(sp));
    await sp.selectOption('#playPick .mp-conn', agy.id); await sp.selectOption('#playPick select.mp-model', 'gemini-4-neon'); await sp.selectOption('#playPick .mp-effort', 'high');
    await sp.selectOption('#searchPick .mp-conn', 'off');
    await sp.screenshot({ path: path.join(OUT, 'spire.png') });
    await sp.keyboard.press('Escape'); await sleep(600);
    let sc = (await P(() => window.pet.plugin.call('spire', 'state'))).cfg;
    check('爬塔：单独选的模型存成 play，努力度存成 effort', sc.play.adapter === agy.id && sc.play.model === 'gemini-4-neon-high' && sc.effort === 'high' && sc.search.adapter === 'off', { play: sc.play, effort: sc.effort, search: sc.search });
    await sp.click('#optBtn'); await sleep(400); await unfold(sp);
    check('爬塔：再打开设置，选的还在', await sp.inputValue('#playPick .mp-conn') === agy.id && await sp.inputValue('#playPick select.mp-model') === 'gemini-4-neon' && await sp.inputValue('#playPick .mp-effort') === 'high');
    await sp.selectOption('#playPick .mp-conn', 'idle'); await sp.selectOption('#playPick .mp-effort', 'low'); await sp.keyboard.press('Escape'); await sleep(600);
    sc = (await P(() => window.pet.plugin.call('spire', 'state'))).cfg;
    check('爬塔：选回「跟她的待机模型」+ 低', sc.model === 'idle' && !sc.play.adapter && sc.effort === 'low', { model: sc.model, play: sc.play, effort: sc.effort });

    const sd = await open('stardew', 'stardew.html'); await sd.click('#optBtn'); await sleep(400); await unfold(sd);
    check('星露谷：出手和请教是同一个控件', eq(await picksIn(sd), ['mp-conn,mp-effort', 'mp-conn']), await picksIn(sd));
    await sd.selectOption('#playPick .mp-conn', claude.id); await sd.selectOption('#playPick .mp-effort', 'low');
    await sd.selectOption('#consultPick .mp-conn', agy.id);
    await sd.screenshot({ path: path.join(OUT, 'stardew.png') });
    await sd.keyboard.press('Escape'); await sleep(600);
    const dc = (await P(() => window.pet.plugin.call('stardew', 'state'))).cfg;
    check('星露谷：存成 play + effort，请教存成 consult', dc.play.adapter === claude.id && dc.play.model === claude.models[0] && dc.effort === 'low' && dc.consult.adapter === agy.id && dc.consult.model === 'gemini-4-carbon-medium', { play: dc.play, effort: dc.effort, consult: dc.consult });

    const lv = await open('live', 'console.html');
    await lv.click('#optBtn'); await sleep(400);
    check('直播：回弹幕的模型是同一个控件', (await picksIn(lv)).length === 1 && await lv.locator('#mPick .mp-conn').count() === 1, await picksIn(lv));

    const stu = await open('studio', 'studio.html');
    const sps = await picksIn(stu);
    check('工作室：调度者和每个成员都是同一个控件', sps.length >= 2 && sps[0] === 'mp-conn,mp-model,mp-effort', sps);
    check('没有报错', errors.length === 0, errors.slice(0, 2));
  } catch (e) { check('脚本跑完', false, e.message); }
  await app.close().catch(() => {});
  console.log(failed ? `${failed} 项失败` : '全部通过');
  process.exit(failed ? 1 : 0);
})();
