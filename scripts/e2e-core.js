// 端到端测试：本体的基本通路（拆分 main.js 后防止改坏）：设置、连接、大小、聊天窗、记忆、设置窗口。
// 需要 playwright-core：npm i --no-save playwright-core && node scripts/e2e-core.js [输出文件夹]
const { _electron: electron } = require('playwright-core');
const fs = require('fs'), path = require('path'), os = require('os');
const APP = path.join(__dirname, '..'), OUT = path.resolve(process.argv[2] || path.join(os.tmpdir(), 'xiaoke-e2e-core'));
const sleep = ms => new Promise(r => setTimeout(r, ms));
require('./out-dir').prepare(OUT); fs.mkdirSync(OUT, { recursive: true });
let failed = 0; const check = (name, ok) => { console.log((ok ? '通过 ' : '失败 ') + name); if (!ok) failed++; };

(async () => {
  const dir = path.join(OUT, 'data');
  const app = await electron.launch({ executablePath: require('electron'), args: [APP, ...(process.platform === 'linux' ? ['--no-sandbox'] : [])], env: { ...process.env, XIAOKE_PET_DATA: dir }, cwd: APP });
  const log = path.join(OUT, 'app.log'), errors = [];
  app.process().stdout.on('data', d => fs.appendFileSync(log, d)); app.process().stderr.on('data', d => { fs.appendFileSync(log, d); if (/TypeError|ReferenceError|is not a function|Cannot read/.test(String(d))) errors.push(String(d)); });
  try {
    const win = await app.firstWindow(); await sleep(2500);
    const P = (fn, arg) => win.evaluate(fn, arg);
    const init = await P(() => window.pet.init());
    check('桌宠窗口拿到角色和设置', init && init.character && init.settings && init.isMain);
    // 回话之后才挑好的表情带着那段话的全文：气泡里已经换成别的话就不换（PR #65 审查）
    {
      const pw = app.windows().find(w => /index\.html/.test(w.url()));   // 第一个窗口不一定是桌宠（第一次打开时是欢迎页）
      const C = (await pw.evaluate(() => window.pet.init())).character, talk = C.states.talk, other = Object.keys(C.moods).find(k => C.moods[k] !== C.moods[talk]);
      const toPet = (ch, d) => app.evaluate(({ BrowserWindow }, a) => { for (const w of BrowserWindow.getAllWindows()) if (/index\.html/.test(w.webContents.getURL())) w.webContents.send(a.ch, a.d); }, { ch, d });
      const sprite = () => pw.evaluate(() => document.getElementById('sprite').getAttribute('src'));
      await toPet('pet:show', { text: '第一段话', mood: talk, ms: 8000 }); await sleep(300);
      const before = await sprite();
      await toPet('pet:mood', { mood: other, text: '别的话' }); await sleep(300);
      check('晚到的表情：气泡里不是那段话就不换', await sprite() === before && before === C.moods[talk]);
      await toPet('pet:mood', { mood: other, text: '第一段话' }); await sleep(300);
      check('晚到的表情：还是那段话就换上', await sprite() === C.moods[other]);
    }
    let s = await P(() => window.pet.settings.get());
    check('设置页数据：连接类型、角色包、插件都有', s.types.length > 5 && s.characters.length >= 1 && s.plugins.length >= 4);
    check('同步页已注册', s.pluginPages.some(p => p.plugin === 'core-sync'));
    s = await P(() => window.pet.settings.addProvider('ollama'));
    check('加连接后自动用到语言/待机模型', s.providers.length === 1 && s.settings.models.chat.adapter === s.providers[0].id);
    s = await P(id => window.pet.settings.removeProvider(id), s.providers[0].id);
    check('删连接后模型退回空', s.providers.length === 0 && !s.settings.models.chat.adapter);
    const b0 = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().filter(w => /index\.html/.test(w.webContents.getURL())).map(w => w.getBounds()));
    await P(() => window.pet.settings.set({ scale: 1.35 })); await sleep(400);
    const b1 = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().filter(w => /index\.html/.test(w.webContents.getURL())).map(w => w.getBounds()));
    check('改大小后窗口变大', Math.max(...b1.map(b => b.width)) > Math.max(...b0.map(b => b.width)));
    s = await P(() => window.pet.settings.memory.add('about', '测试：喜欢橘子'));
    const item = s.memoryInfo.core.find(c => /橘子/.test(c.text));
    check('手动加重点记忆', !!item);
    s = await P(id => window.pet.settings.memory.remove(id), item && item.id);
    check('删掉重点记忆', !s.memoryInfo.core.some(c => /橘子/.test(c.text)));
    // 右键菜单只放常用的，完整菜单在托盘 / 菜单栏图标里（用户 2026-11-10）
    await app.evaluate(({ Menu, Tray }) => {
      const labels = m => m.items.filter(i => i.type !== 'separator').map(i => i.label);
      Menu.prototype.popup = function () { global.__quick = labels(this); const a = this.items.find(i => i.label === '动作'); global.__act = a && a.submenu ? labels(a.submenu) : null; };
      Tray.prototype.popUpContextMenu = function (m) { global.__full = labels(m); const sub = l => { const a = m.items.find(i => i.label === l); return a && a.submenu ? labels(a.submenu) : null; }; global.__games = sub('游戏'); global.__speech = sub('语音'); };
    });
    await P(() => window.pet.menu()); await sleep(400);
    const menus = await app.evaluate(() => { const ctx = process.mainModule.require(Object.keys(process.mainModule.constructor._cache).find(k => /[\\/]src[\\/]app[\\/]ctx\.js$/.test(k))); ctx.tray.emit('right-click'); return { quick: global.__quick, full: global.__full, act: global.__act, games: global.__games, speech: global.__speech }; });
    check('右键菜单只有常用的几项（简洁模式不显示聊天室、工作室）', JSON.stringify(menus.quick) === JSON.stringify(['聊天…', '让大家聊几句', '动作', '做新角色（角色工坊）', '大小', '总在最前', '设置…']) || (console.log(menus.quick), false));
    check('「动作」子菜单有说句话、睡觉、别乱跑、番茄钟、回到屏幕中间、藏起来、免打扰、快速提问、退出程序', JSON.stringify(menus.act) === JSON.stringify(['说句话', '睡觉 / 醒来', '别乱跑 / 可以走动了', '番茄钟：开始 / 停下', '回到屏幕中间', '藏起来', '免打扰（全部藏起来、暂停后台）', '快速提问…', '退出程序']) || (console.log(menus.act), false));
    check('完整菜单在托盘 / 菜单栏图标里', ['说句话', '过来', '开机自启', '退出', '打开聊天室'].every(l => (menus.full || []).includes(l)) || (console.log(menus.full), false));
    // 一个插件里的几项收成一个子菜单（「游戏」里三个游戏、「语音」里语音助手和 Echo），外面不再一项一项摆
    check('完整菜单里三个游戏收在「游戏」里', JSON.stringify(menus.games) === JSON.stringify(['跑团', '爬塔', '星露谷']) && !menus.full.includes('爬塔') || (console.log(menus.games, menus.full), false));
    check('完整菜单里语音的几项收在「语音」里', JSON.stringify(menus.speech) === JSON.stringify(['对她说一句（语音）', '语音助手：关麦', '让 Echo 停下']) || (console.log(menus.speech), false));
    // 程序名改成 AI Bard：Fantastic Journey，数据文件夹默认还是 xiaoke-pet（用户 2026-11-11）
    const nm = await app.evaluate(({ app }) => { const ctx = process.mainModule.require(Object.keys(process.mainModule.constructor._cache).find(k => /[\\/]src[\\/]app[\\/]ctx\.js$/.test(k))); return { name: app.getName(), def: ctx.dataLoc.default }; });
    check('程序名是 AI Bard：Fantastic Journey，默认数据文件夹还是 xiaoke-pet', nm.name === 'AI Bard：Fantastic Journey' && /[\\/]xiaoke-pet$/.test(nm.def) || (console.log(nm), false));
    const h = await P(() => window.pet.chat.history());
    check('聊天记录接口', h && Array.isArray(h.history));
    await P(() => window.pet.openChat()); await sleep(1500);
    await P(() => window.pet.openSettings('models')); await sleep(2000);
    const titles = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map(w => w.getTitle()));
    check('聊天窗打开', titles.some(t => /聊天/.test(t)));
    check('设置窗打开', titles.some(t => /设置/.test(t)));
    const sw = app.windows().find(w => /settings\.html/.test(w.url()));
    if (sw) { await sw.waitForLoadState(); await sleep(800); await sw.screenshot({ path: path.join(OUT, 'settings.png') }); check('设置窗渲染出侧栏', await sw.evaluate(() => document.querySelectorAll('nav *, aside *').length > 3)); }
    // 一键套用预设（用户 2026-11-11）：加个 Claude API 连接，模型页出现三种预设，点「均衡」后聊天 Opus、待机和判断 Haiku
    if (sw) {
      const pv = await P(() => window.pet.settings.addProvider('claude-api'));
      await sw.reload(); await sw.waitForLoadState(); await sleep(1000);
      check('模型页有三种预设', await sw.evaluate(() => document.querySelectorAll('.preset').length) === 3);
      await sw.screenshot({ path: path.join(OUT, 'settings-presets.png') });
      await sw.evaluate(() => [...document.querySelectorAll('.preset')].find(b => /均衡/.test(b.textContent)).click()); await sleep(800);
      const m = (await P(() => window.pet.settings.get())).settings.models;
      check('套用「均衡」', m.chat.model === 'claude-opus-5-6' && m.idle.model === 'claude-haiku-5-5' && m.judge.model === 'claude-haiku-5-5' || (console.log(m), false));
      // 导出前先问用不用主力模型复核（判断模型不是语言模型时）；取消就不导出
      await sw.evaluate(() => { [...document.querySelectorAll('nav button')].find(b => /角色与成长/.test(b.textContent)).click(); }); await sleep(600);
      await sw.evaluate(() => { [...document.querySelectorAll('button')].find(b => /导出角色包/.test(b.textContent)).click(); }); await sleep(500);
      await sw.screenshot({ path: path.join(OUT, 'settings-ask-strong.png') });
      const ask = await sw.evaluate(() => { const d = document.querySelector('dialog[open]'); return d ? d.textContent : ''; });
      check('导出前问用不用主力模型复核', /用主力模型复核吗/.test(ask) && /claude-opus-5-6/.test(ask) && /claude-haiku-5-5/.test(ask) || (console.log(ask), false));
      await sw.evaluate(() => [...document.querySelectorAll('dialog[open] button')].find(b => b.textContent.trim() === '取消').click()); await sleep(400);
      check('取消后不导出', await sw.evaluate(() => !document.querySelector('dialog[open]')));
      // 插件记忆（用户 2026-11-25：直播、爬塔这些插件的记忆放进角色的记忆子页面，桌宠读得到）
      const pm = await app.evaluate(() => {
        const ctx = process.mainModule.require(Object.keys(process.mainModule.constructor._cache).find(k => /[\\/]src[\\/]app[\\/]ctx\.js$/.test(k)));
        const pet = ctx.pets.get('main');
        pet.memory.setPluginNote('spire', { title: '爬塔', brief: '《杀戮尖塔2》玩过 2 局', keywords: ['杀戮尖塔'], sections: [{ title: '心得', items: ['构筑：前期多拿攻击牌'] }] });
        pet.memory.logPluginNote('live', '直播日记', '第一次开播，聊了猫', { title: '直播' });
        return { plain: pet.brain.systemPrompt('你好'), focus: pet.brain.systemPrompt('杀戮尖塔玩得怎么样') };
      });
      check('聊天时带上插件记忆的摘要，提到爬塔时带整页', /你在插件里的经历/.test(pm.plain) && /玩过 2 局/.test(pm.plain) && /聊了猫/.test(pm.plain) && !/前期多拿攻击牌/.test(pm.plain) && /前期多拿攻击牌/.test(pm.focus) || (console.log(pm.plain.slice(-600)), false));
      await sw.reload(); await sleep(1200);
      await sw.evaluate(() => { [...document.querySelectorAll('nav button')].find(b => /角色与成长/.test(b.textContent)).click(); }); await sleep(600);
      await sw.evaluate(() => { const h = [...document.querySelectorAll('h2')].find(x => /插件记忆/.test(x.textContent)); h.scrollIntoView(); for (const d of h.nextElementSibling.querySelectorAll('details')) d.open = true; }); await sleep(300);
      await sw.screenshot({ path: path.join(OUT, 'settings-plugin-memory.png') });
      check('「角色与成长」里有插件记忆，能看到爬塔心得和直播日记', await sw.evaluate(() => { const h = [...document.querySelectorAll('h2')].find(x => /插件记忆/.test(x.textContent)); const t = h ? h.nextElementSibling.textContent : ''; return /爬塔/.test(t) && /前期多拿攻击牌/.test(t) && /聊了猫/.test(t); }));
      await sw.evaluate(() => { [...document.querySelectorAll('nav button')].find(b => /模型/.test(b.textContent)).click(); }); await sleep(400);
      await P(id => window.pet.settings.removeProvider(id), pv.providers[0].id);
      await sw.reload(); await sw.waitForLoadState(); await sleep(600);
    }
    // 表情与台词：看所有表情、换图、恢复原图、加图、改状态用哪张（改动只进 learned，角色包不动）
    if (sw) {
      await P(() => window.pet.openSettings('look')); await sleep(1200);
      const IMG = path.join(OUT, 'mine.png'); require('child_process').execFileSync(process.execPath, [path.join(__dirname, 'fake-image.js'), '--prompt', 'mine', '--out', IMG]);
      await app.evaluate(({ dialog }, f) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [f] }); }, IMG);
      const SS = (fn, a) => sw.evaluate(fn, a);
      let g = await SS(() => window.pet.settings.get());
      const cards = await sw.locator('#lookGallery figure').count();
      check('「表情与台词」列出所有表情', g.moodGallery.length > 3 && cards === g.moodGallery.length && g.moodGallery.every(m => m.kind === 'pack'));
      await sw.screenshot({ path: path.join(OUT, 'settings-look.png') });
      const idle = g.moodStates.idle;
      g = await SS(n => window.pet.settings.mood.replace(n), idle);
      const changed = g.moodGallery.find(m => m.name === idle);
      check('换成我的图：存在 learned 里，原包不动', changed.kind === 'changed' && /learned/.test(changed.url) && fs.existsSync(path.join(APP, 'characters', 'xiaoke', 'character.json')));
      const petView = await P(() => window.pet.init()); 
      check('桌宠马上用上新图', /learned/.test(petView.character.moods[idle]));
      g = await SS(n => window.pet.settings.mood.state('happy', n), idle);
      check('改「开心时」用哪张', g.moodStates.happy === idle);
      g = await SS(n => window.pet.settings.mood.restore(n), idle);
      check('恢复原图', g.moodGallery.find(m => m.name === idle).kind === 'pack');
      g = await SS(() => window.pet.settings.mood.add('吃西瓜'));
      check('加一张自己的图', (g.moodGallery.find(m => m.name === '吃西瓜') || {}).kind === 'own');
      let err = ''; try { await SS(() => window.pet.settings.mood.add('吃西瓜')); } catch (e) { err = e.message; }
      check('同名的不能再加', /已经有/.test(err));
      err = ''; try { await SS(n => window.pet.settings.mood.redraw(n), idle); } catch (e) { err = e.message; }
      check('没设绘图模型时重画会说清楚', /绘图模型/.test(err));
      // 她自己加的表情也能重画、换图（原来在「自动生成」页，现在和别的表情在一起）
      await P(() => window.pet.openSettings('gen')); await sleep(1200);
      const card = sw.locator('figure.shot[data-name="吃西瓜"]');
      check('后来加的表情也有重画和换图', await card.locator('button.redraw').count() === 1 && await card.locator('button', { hasText: '换成我的图' }).count() === 1 && await card.locator('input').count() === 1);
      await card.locator('button.redraw').click(); await sleep(800);
      check('没设绘图模型时点重画会说清楚', /绘图模型/.test(await sw.evaluate(() => document.body.innerText)));
      await sw.screenshot({ path: path.join(OUT, 'settings-gen.png') });
      g = await SS(() => window.pet.settings.removeMood('吃西瓜', false));
      check('删掉加的图', !g.moodGallery.some(m => m.name === '吃西瓜'));
    }
  } catch (e) { console.log('出错', e); failed++; }
  check('主进程没有报脚本错误', errors.length === 0 || (console.log(errors.join('\n')), false));
  await app.close().catch(() => {});
  console.log(failed ? `${failed} 项失败` : '全部通过');
  process.exit(failed ? 1 : 0);
})();
