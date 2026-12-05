// 端到端测试（0.1.6）：拖文件给她看、撤回和重新生成、记忆里删一句和改模糊记忆、免打扰（藏起来、不自言自语）、
// 快速提问框、设置里填 key、朗读插件、全局快捷键。用假模型（scripts/fake-llm.js）。
// npm i --no-save playwright-core && node scripts/e2e-features.js [输出文件夹]
const { _electron: electron } = require('playwright-core');
const fs = require('fs'), path = require('path'), os = require('os');
const APP = path.join(__dirname, '..'), OUT = path.resolve(process.argv[2] || path.join(os.tmpdir(), 'xiaoke-e2e-features')), DATA = path.join(OUT, 'data');
const FAKE = path.join(__dirname, 'fake-llm.js');
const sleep = ms => new Promise(r => setTimeout(r, ms));
require('./out-dir').prepare(OUT); fs.mkdirSync(DATA, { recursive: true });
let failed = 0; const check = (name, ok) => { console.log((ok ? '通过 ' : '失败 ') + name); if (!ok) failed++; };
const prov = { id: 'fake', type: 'command', name: '假模型', options: { command: process.execPath, args: `"${FAKE}"`, promptVia: 'stdin' } };
fs.writeFileSync(DATA + '/settings.json', JSON.stringify({ welcomeDone: true, providers: [prov], models: { idle: { adapter: 'fake', model: '' }, chat: { adapter: 'fake', model: '' }, judge: { adapter: '', model: '' }, image: { adapter: '', model: '' } }, proactive: { enabled: false, minMinutes: 8, maxMinutes: 15, useModel: true } }));
fs.mkdirSync(DATA + '/plugin-data/lifestyle', { recursive: true });
fs.writeFileSync(DATA + '/plugin-data/lifestyle/config.json', JSON.stringify({ level: '不动' }));
fs.mkdirSync(DATA + '/plugin-data/multi-pet', { recursive: true });
fs.writeFileSync(DATA + '/plugin-data/multi-pet/config.json', JSON.stringify({ talkEvery: 0, rev: 1 }));

(async () => {
  const app = await electron.launch({ executablePath: require('electron'), args: [APP, ...(process.platform === 'linux' ? ['--no-sandbox'] : [])], env: { ...process.env, XIAOKE_PET_DATA: DATA, E2E_AGG_KEY: 'test-key' }, cwd: APP });
  const errors = [];
  app.process().stdout.on('data', d => fs.appendFileSync(OUT + '/app.log', d));
  app.process().stderr.on('data', d => { fs.appendFileSync(OUT + '/app.log', d); if (/TypeError|ReferenceError|is not a function|Cannot read/.test(String(d))) errors.push(String(d)); });
  // 主进程里的模块（测试才这样拿）
  const M = (file, fn, arg) => app.evaluate(({}, [file, fn, arg]) => { const k = Object.keys(process.mainModule.constructor._cache).find(k => k.replace(/\\/g, '/').endsWith(file)); const m = process.mainModule.require(k); return eval(fn)(m, arg); }, [file, fn.toString(), arg]);
  try {
    const pet = await app.firstWindow(); await sleep(3000);
    const P = (fn, arg) => pet.evaluate(fn, arg);

    // ---- 拖文件 / 附件 ----
    let r = await P(() => window.pet.chat.send('帮我看看这个', [{ kind: 'text', name: 'notes.md', text: '# 购物清单\n- 橘子' }]));
    check('文本文件的内容送到了模型', /看到文件了：notes\.md，第一行是「# 购物清单」/.test((r.say || []).join('')) || (console.log(r), false));
    let h = await P(() => window.pet.chat.history());
    const lastUser = h.history.filter(m => m.role === 'user').at(-1);
    check('记忆里只记发来了什么，不存文件原文', /（发来了：notes\.md）/.test(lastUser.content) && !/橘子/.test(lastUser.content));
    r = await P(() => window.pet.chat.send('', [{ kind: 'image', name: 'a.png', mime: 'image/png', data: 'iVBORw0KGgo=' }]));
    check('连接不能看图时说清楚', /不能看图/.test(r.error || '') || (console.log(r), false));

    // ---- 重新生成、撤回 ----
    await P(() => window.pet.chat.send('第二句话', []));
    const n0 = (await P(() => window.pet.chat.history())).history.length;
    r = await P(() => window.pet.chat.regen());
    h = await P(() => window.pet.chat.history());
    check('重新生成：她换一句，记录条数不变', h.history.length === n0 && h.history.at(-1).role === 'assistant' && h.history.at(-2).content === '第二句话' && (r.say || []).length > 0);
    r = await P(() => window.pet.chat.undo());
    h = await P(() => window.pet.chat.history());
    check('撤回：最后一轮从对话记录里删掉', r.ok && h.history.length === n0 - 2 && !h.history.some(m => m.content === '第二句话'));
    const diaryHas = txt => fs.readdirSync(path.join(DATA, 'memory', 'xiaoke', 'diary')).some(f => fs.readFileSync(path.join(DATA, 'memory', 'xiaoke', 'diary', f), 'utf8').includes(txt));
    check('撤回：日记里也删掉了', !diaryHas('第二句话'));

    // ---- 记忆查看：删一句、改模糊记忆 ----
    let s = await P(() => window.pet.settings.get());
    const target = s.memoryInfo.recent.find(m => m.content === '帮我看看这个\n（发来了：notes.md）');
    s = await P(m => window.pet.settings.memory.removeEntry(m.t, m.content), target);
    check('记忆里删一句：对话记录和日记都删', !s.memoryInfo.recent.some(m => m.t === target.t) && !diaryHas('帮我看看这个'));
    s = await P(() => window.pet.settings.memory.setCompressed('她知道你喜欢橘子'));
    check('手动改模糊记忆', s.memoryInfo.compressed === '她知道你喜欢橘子');
    const days = await P(() => window.pet.settings.memory.archive());
    check('按日期看包括还没审视的日记', Array.isArray(days) && days.length >= 1);

    // ---- 免打扰 ----
    const visible = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().filter(w => /index\.html/.test(w.webContents.getURL())).map(w => w.isVisible()));
    await M('src/app/quiet.js', (m) => m.setQuiet(true, 'manual'));
    await sleep(300);
    check('免打扰：桌宠都藏起来', (await visible()).every(v => !v));
    check('免打扰：不自言自语（不调用模型）', (await P(() => window.pet.idleTalk({ sysIdle: 0, minutesSinceTalk: 999 }))) === null);
    s = await P(() => window.pet.settings.get());
    check('设置页知道现在是免打扰', s.quiet && s.quiet.on && s.quiet.why === 'manual');
    await M('src/app/menu.js', (m) => m.toggleAll());
    await sleep(300);
    check('点托盘图标（显示 / 隐藏全部）退出免打扰', (await visible()).every(v => v) && !(await P(() => window.pet.settings.get())).quiet.on);
    check('全屏判断：盖住整块屏幕才算', await M('src/app/quiet.js', (m) => m.covers({ x: 0, y: 0, width: 1920, height: 1080 }, { x: 0, y: 0, width: 1920, height: 1080 }) && !m.covers({ x: 0, y: 0, width: 1920, height: 1040 }, { x: 0, y: 0, width: 1920, height: 1080 })));
    const hk = s.quiet.hotkeys;
    check('全局快捷键注册过（能用或者说清楚被占用）', hk && ['hide', 'quick'].every(k => hk[k] && (hk[k].ok === true || !!hk[k].error)) || (console.log(hk), false));

    // ---- 快速提问框 ----
    await M('src/app/quick.js', (m) => m.openQuick()); await sleep(1500);
    const q = app.windows().find(w => /quick\.html/.test(w.url()));
    check('快速提问框打开了', !!q);
    if (q) {
      await q.fill('#t', '快速问一句'); await q.press('#t', 'Enter'); await sleep(2500);
      const txt = await q.evaluate(() => document.getElementById('out').textContent);
      check('快速提问：回答显示在框里', txt.length > 0 && !/出错/.test(txt) || (console.log(txt), false));
      await q.screenshot({ path: OUT + '/quick.png' });
      h = await P(() => window.pet.chat.history());
      check('快速提问记进同一段对话', h.history.some(m => m.content === '快速问一句') || (console.log(JSON.stringify(h.history.slice(-4))), false));
      await q.press('#t', 'Escape').catch(() => {}); await sleep(500);   // 窗口在按键时就关了，playwright 会报 Target closed
      check('按 Esc 收起来', !(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().some(w => /quick\.html/.test(w.webContents.getURL())))));
    }

    // ---- 设置里填 key ----
    s = await P(() => window.pet.settings.addProvider('claude-api'));
    const cp = s.providers.find(p => p.type === 'claude-api');
    check('API 连接列出要填的 key', cp && cp.keys.length === 1 && cp.keys[0].name === 'ANTHROPIC_API_KEY' && cp.keys[0].stored === false);
    if (s.keysAvailable) {
      s = await P(() => window.pet.settings.setKey('ANTHROPIC_API_KEY', 'sk-ant-test-123'));
      const cp2 = s.providers.find(p => p.type === 'claude-api');
      check('填了 key：显示已保存、连接能用', cp2.keys[0].stored && cp2.available && !cp2.envMissing.length);
      check('keys.json 里不是明文', !fs.readFileSync(DATA + '/keys.json', 'utf8').includes('sk-ant-test-123'));
      s = await P(() => window.pet.settings.removeKey('ANTHROPIC_API_KEY'));
      check('删掉 key', !s.providers.find(p => p.type === 'claude-api').keys[0].stored);
    } else {
      let err = ''; try { await P(() => window.pet.settings.setKey('ANTHROPIC_API_KEY', 'sk-ant-test-123')); } catch (e) { err = e.message; }
      check('这台电脑没法加密时不收 key，说清楚', /没法加密/.test(err) && !fs.existsSync(DATA + '/keys.json'));
    }
    await P(id => window.pet.settings.removeProvider(id), cp.id);

    // ---- 设置页渲染：连接页的 key、桌面页的快捷键、记忆页、朗读页 ----
    await P(() => window.pet.settings.addProvider('claude-api'));
    await P(() => window.pet.openSettings('conn')); await sleep(2000);
    const sw = app.windows().find(w => /settings\.html/.test(w.url()));
    if (sw) {
      await sw.waitForLoadState(); await sleep(800);
      check('连接页有填 key 的地方', await sw.evaluate(ok => ok ? !!document.querySelector('input[type=password], .status.ok') : /没法加密保存 key/.test(document.body.innerText), s.keysAvailable));
      await sw.screenshot({ path: OUT + '/settings-conn-key.png' });
      const go = async label => { await sw.evaluate(l => [...document.querySelectorAll('nav button')].find(b => b.textContent.includes(l)).click(), label); await sleep(900); };
      await go('桌面');
      check('桌面页有免打扰和快捷键（收起的细节展开后）', await sw.evaluate(() => (document.querySelectorAll('details').forEach(d => { d.open = true; }), true) && /全屏的时候自动免打扰/.test(document.body.innerText) && /快速提问/.test(document.body.innerText)));
      await sw.screenshot({ path: OUT + '/settings-desk.png', fullPage: true });
      // 页面合并（用户 2026-12-05）：连接并进模型，她的图片并进表情与台词，成长并进角色与成长
      check('左边只剩合并后的几页', await sw.evaluate(() => { const t = [...document.querySelectorAll('nav button')].map(b => b.textContent.trim()); return ['模型', '表情与台词', '角色与成长', '桌面', '插件'].every((x, i) => t[i] === x) && !t.some(x => ['连接', '她的图片', '成长', '自动生成', '角色与记忆'].includes(x)); }));
      await go('角色与成长');
      check('记忆页有对话记录和可以改的模糊记忆', await sw.evaluate(() => /对话记录/.test(document.body.innerText) && !/眼前的对话|压缩记忆/.test(document.body.innerText) && !!document.querySelector('textarea[aria-label="模糊记忆"]')));
      await sw.fill('input[aria-label="新记忆"]', '喜欢喝乌龙茶'); await sw.evaluate(() => document.querySelector('input[aria-label="新记忆"]').parentElement.querySelector('button').click()); await sleep(900);
      check('重点记忆只能加和删，没有修改按钮', await sw.evaluate(() => { const li = [...document.querySelectorAll('ul.lines li')].find(x => /乌龙茶/.test(x.textContent)); return !!li && !!li.querySelector('button[aria-label="删除"]') && !li.querySelector('button[aria-label="修改"]') && !document.querySelector('input[aria-label="修改记忆"]') && typeof window.pet.settings.memory.edit === 'undefined'; }));
      check('「成长」在同一页下面', await sw.evaluate(() => { const g = document.querySelector('#sec-growth'), all = [...document.querySelectorAll('h1, h2')].map(x => x.firstChild.textContent); return !!g && g.firstChild.textContent === '成长' && all.indexOf('成长') > all.indexOf('日记') && all.some(x => /性格修改申请/.test(x)) && all.includes('审视简报'); }));
      await sw.evaluate(() => window.pet.openSettings('growth')); await sleep(1200);
      check('旧的「成长」入口打开这一页并滚到那一段', await sw.evaluate(() => { const g = document.querySelector('#sec-growth'), m = document.querySelector('main'); return !!g && ((document.querySelector('h1') || {}).firstChild || {}).textContent === '角色与成长' && m.scrollTop > 200 && g.getBoundingClientRect().top >= m.getBoundingClientRect().top - 2 && g.getBoundingClientRect().bottom <= m.getBoundingClientRect().bottom; }));
      await go('模型');
      check('「连接」在「模型」页下面', await sw.evaluate(() => { const c = document.querySelector('#sec-conn'); return !!c && c.firstChild.textContent === '连接' && [...document.querySelectorAll('button')].some(b => /添加连接/.test(b.textContent)) && document.querySelector('main').scrollTop < 5; }));
      await go('表情与台词');
      check('表情、台词和自动生成的开关在一页', await sw.evaluate(() => { const all = [...document.querySelectorAll('h1, h2')].map(x => x.firstChild.textContent); return all[0] === '表情与台词' && ['自动生成', '表情', '加一张', '什么时候用哪张', '她攒的台词'].every(x => all.includes(x)) && document.querySelectorAll('#lookGallery figure').length > 3 && /表情对不上时自己画新差分/.test(document.body.innerText); }));
      await sw.screenshot({ path: OUT + '/settings-looks.png', fullPage: true });
      await go('角色与成长');
      await sw.screenshot({ path: OUT + '/settings-memory.png', fullPage: true });
      // 朗读、语音助手、Echo 合成了一个「语音」插件：左边只有一项，页面顶上三个标签
      await go('语音');
      check('「语音」页先开朗读，顶上有三个标签', await sw.evaluate(() => /朗读她说的话/.test(document.body.innerText) && JSON.stringify([...document.querySelectorAll('.tabs [role=tab]')].map(b => b.textContent)) === JSON.stringify(['朗读', '语音助手', 'Echo']) && ![...document.querySelectorAll('nav button')].some(b => /朗读|语音助手|Echo/.test(b.textContent))));
      await sw.evaluate(() => [...document.querySelectorAll('.tabs [role=tab]')].find(b => b.textContent === '语音助手').click()); await sleep(900);
      check('点标签换到语音助手，左边还停在「语音」', await sw.evaluate(() => document.querySelector('.tabs [aria-selected=true]').textContent === '语音助手' && document.querySelector('nav [aria-current=page]').textContent === '语音' && /唤醒|喊她/.test(document.body.innerText)));
      await go('桌面'); await go('语音');
      check('再点「语音」回到上次看的那个标签', await sw.evaluate(() => document.querySelector('.tabs [aria-selected=true]').textContent === '语音助手'));
      await sw.evaluate(() => [...document.querySelectorAll('.tabs [role=tab]')].find(b => b.textContent === '朗读').click()); await sleep(900);
      await sw.screenshot({ path: OUT + '/settings-tts.png', fullPage: true });
      check('朗读：默认只排 1 句，有「声音生成好之前不想后面的话」', await sw.evaluate(() => document.querySelector('input[aria-label="最多排几句"]').value === '1' && [...document.querySelectorAll('label.check')].some(l => /声音生成好之前/.test(l.textContent) && l.querySelector('input').checked)));
      // 本机模型（直接调用）：选上以后出现 CosyVoice 文件夹，没填时说清楚
      await sw.evaluate(() => { const e = document.querySelector('select[aria-label="用什么读"]'); e.value = 'local'; e.dispatchEvent(new Event('change', { bubbles: true })); }); await sleep(900);
      check('朗读：选「本机模型（直接调用）」后要填 CosyVoice 文件夹，没填时有提示', await sw.evaluate(() => /CosyVoice 文件夹/.test(document.body.innerText) && /还没填 CosyVoice 文件夹/.test(document.body.innerText) && !!document.querySelector('details.more')) || (console.log(await sw.evaluate(() => document.body.innerText.slice(0, 800))), false));
      await sw.screenshot({ path: OUT + '/settings-tts-local.png', fullPage: true });
      await sw.evaluate(() => { const e = document.querySelector('select[aria-label="用什么读"]'); e.value = 'system'; e.dispatchEvent(new Event('change', { bubbles: true })); }); await sleep(600);
      // 番茄钟在「生活方式」页
      await P(() => window.pet.openSettings('lifestyle:life')); await sleep(1500);
      check('生活方式页有番茄钟：开始专注、专注 25 分钟', await sw.evaluate(() => [...document.querySelectorAll('h2')].some(x => /番茄钟/.test(x.textContent)) && [...document.querySelectorAll('button')].some(b => /开始专注/.test(b.textContent)) && document.querySelector('input[aria-label="专注"]').value === '25'));
      await sw.evaluate(() => [...document.querySelectorAll('button')].find(b => /开始专注/.test(b.textContent)).click()); await sleep(1300);
      check('点开始后页面上显示还剩多久，按钮换成停下 / 暂停 / 跳过', await sw.evaluate(() => /专注.*还剩 2[45]:\d\d/.test(document.body.innerText) && ['停下', '暂停', '跳过这一段'].every(t => [...document.querySelectorAll('button')].some(b => b.textContent.trim() === t))) || (console.log(await sw.evaluate(() => document.body.innerText.slice(0, 600))), false));
      await sw.screenshot({ path: OUT + '/settings-pomodoro.png', fullPage: true });
      await go('同步');
      await sw.screenshot({ path: OUT + '/settings-sync.png', fullPage: true });
    } else check('设置窗打开', false);
    const t = await P(() => window.pet.plugin.call('tts', 'state'));
    check('朗读插件默认关着', t && t.cfg && t.cfg.enabled === false);
    await P(() => window.pet.plugin.call('tts', 'setConfig', { engine: 'http', http: { url: 'ftp://x' } }));
    const tr = await P(() => window.pet.plugin.call('tts', 'test', {}));
    check('朗读：地址不对时说清楚', tr && tr.ok === false && /http/.test(tr.text) || (console.log(tr), false));

    // ---- 番茄钟 ----
    let pm = await P(() => window.pet.plugin.call('lifestyle', 'state'));
    check('番茄钟在跑：专注中，桌宠头上的牌子显示倒计时', pm.pomodoro.phase === 'focus' && /^2[45]:\d\d$/.test(pm.pomodoro.clock) && await P(() => /2[45]:\d\d/.test(document.body.innerText)) || (console.log(pm.pomodoro, await P(() => document.body.innerText)), false));
    await pet.screenshot({ path: OUT + '/pet-pomodoro.png' });
    check('专注时她不主动搭话', await app.evaluate(() => { const ctx = process.mainModule.require(Object.keys(process.mainModule.constructor._cache).find(k => /[\\/]src[\\/]app[\\/]ctx\.js$/.test(k))); return !!(ctx.hush && ctx.hush.size); }));
    pm = await P(() => window.pet.plugin.call('lifestyle', 'pomodoro', { op: 'skip' }));
    check('跳过这一段：进休息（跳过的不算做完），可以搭话了', pm.phase === 'rest' && pm.total === 0 && await app.evaluate(() => { const ctx = process.mainModule.require(Object.keys(process.mainModule.constructor._cache).find(k => /[\\/]src[\\/]app[\\/]ctx\.js$/.test(k))); return !ctx.hush.size; }), pm);
    pm = await P(() => window.pet.plugin.call('lifestyle', 'pomodoro', { op: 'stop' }));
    check('停下', pm.phase === 'idle');
    // ---- 菜单 ----
    await app.evaluate(({ Menu }) => { Menu.prototype.popup = function () { const a = this.items.find(i => i.label === '动作'); global.__act = a.submenu.items.map(i => i.label); }; });
    await P(() => window.pet.menu()); await sleep(300);
    const act = await app.evaluate(() => global.__act);
    check('右键「动作」里有免打扰和快速提问', act.some(l => /免打扰/.test(l)) && act.includes('快速提问…'));
    // 右键菜单显示聊天室 / 工作室：生活方式页的两个独立开关（用户 2026-11-11 取消了模式）
    await app.evaluate(({ Menu }) => { Menu.prototype.popup = function () { global.__top = this.items.map(i => i.label); }; });
    const menuWith = async patch => { await P(p => window.pet.plugin.call('lifestyle', 'setConfig', p), patch); await P(() => window.pet.menu()); await sleep(200); return app.evaluate(() => global.__top); };
    let top = await menuWith({ menuRoom: false, menuStudio: false });
    check('两个开关都关：右键没有聊天室和工作室', !top.includes('打开聊天室') && !top.includes('打开工作室') || (console.log(top), false));
    top = await menuWith({ menuRoom: true });
    check('只开聊天室：右键有聊天室，没有工作室', top.includes('打开聊天室') && !top.includes('打开工作室') || (console.log(top), false));
    top = await menuWith({ menuRoom: false, menuStudio: true });
    check('只开工作室：右键有工作室，没有聊天室', !top.includes('打开聊天室') && top.includes('打开工作室') || (console.log(top), false));
    top = await menuWith({ menuStudio: false, menuTrpg: true });
    check('开「右键显示跑团」：右键有跑团', top.includes('跑团') || (console.log(top), false));
    top = await menuWith({ menuTrpg: false });
    check('默认右键没有跑团（简洁菜单）', !top.includes('跑团') || (console.log(top), false));
    const lc = await P(() => window.pet.plugin.call('lifestyle', 'setConfig', { mode: 'studio', menuStudio: false }));
    check('旧的 mode 不再接受', !('mode' in lc) || (console.log(lc), false));

    // ---- 聚合中转站的模型列表：默认只列各家最新的，「显示旧模型」打开才列旧的（用户 2026-11-11）----
    const srv = require('http').createServer((q, res) => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ data: ['claude-opus-5-5', 'anthropic/claude-opus-4.5', 'gpt-5.5', 'gpt-6.2-sol', 'gemini-2.5-pro', 'meta-llama/llama-4'].map(id => ({ id })) })); });
    await new Promise(r => srv.listen(0, '127.0.0.1', r));
    s = await P(() => window.pet.settings.addProvider('openai-api'));
    const agg = s.providers.filter(p => p.type === 'openai-api').at(-1);
    await P(([id, port]) => window.pet.settings.updateProvider(id, { options: { preset: 'custom', baseUrl: `http://127.0.0.1:${port}/v1`, apiKeyEnv: 'E2E_AGG_KEY' } }), [agg.id, srv.address().port]);
    const lm = await P(id => window.pet.settings.listModels(id), agg.id);
    check('拉到的模型分了新旧', lm.tags && lm.tags['claude-opus-5-5'] === 'latest' && lm.tags['anthropic/claude-opus-4.5'] === 'old' && lm.tags['gpt-5.5'] === 'old' && lm.tags['meta-llama/llama-4'] === 'other' || (console.log(JSON.stringify(lm)), false));
    await P(id => window.pet.settings.set({ 'models.judge': { adapter: id, model: '' } }), agg.id);
    const sw2 = app.windows().find(w => /settings\.html/.test(w.url()));
    const judgeOpts = () => sw2.evaluate(() => [...document.querySelector('select[aria-label="判断模型的模型"]').options].map(o => o.value || o.textContent));
    if (sw2) {
      await sw2.evaluate(() => [...document.querySelectorAll('nav button')].find(b => b.textContent.includes('模型')).click()); await sleep(1500);
      let o = await judgeOpts();
      check('默认只列最新的和认不出的，旧的藏起来', o.includes('claude-opus-5-5') && o.includes('gpt-6.2-sol') && o.includes('meta-llama/llama-4') && !o.includes('gpt-5.5') && !o.includes('anthropic/claude-opus-4.5') && o.some(x => /还有 3 个旧模型/.test(x)) || (console.log(o), false));
      check('模型页有「显示旧模型」和各家最新模型', await sw2.evaluate(() => /显示旧模型/.test(document.body.innerText) && /各家最新模型/.test(document.body.innerText)));
      await sw2.evaluate(() => [...document.querySelectorAll('label.check')].find(l => /显示旧模型/.test(l.textContent)).querySelector('input').click()); await sleep(1500);
      o = await judgeOpts();
      check('打开「显示旧模型」后旧的也列出来', o.includes('gpt-5.5') && o.includes('anthropic/claude-opus-4.5') && o.includes('gemini-2.5-pro') || (console.log(o), false));
      await sw2.screenshot({ path: OUT + '/settings-models-old.png', fullPage: true });
      // 努力度：这个连接支持就有下拉，选了存进 models.judge.effort
      const effOpts = await sw2.evaluate(() => { const e = document.querySelector('select[aria-label="判断模型的努力度"]'); return e ? [...e.options].map(o => o.value) : null; });
      check('判断模型旁边有努力度可选', JSON.stringify(effOpts) === JSON.stringify(['', 'low', 'medium', 'high', 'xhigh']) || (console.log(effOpts), false));
      await sw2.selectOption('select[aria-label="判断模型的努力度"]', 'high'); await sleep(800);
      const st = (await P(() => window.pet.settings.get())).settings;
      check('选的努力度存下来了', st.models.judge.effort === 'high' && st.models.judge.adapter === agg.id || (console.log(JSON.stringify(st.models.judge)), false));
      check('假模型（自定义命令，参数里没写 {effort}）努力度那一格是灰的', await sw2.evaluate(() => { const e = document.querySelector('select[aria-label="语言模型的努力度"]'); return !!e && e.disabled && e.options[0].textContent === '不分努力度'; }));
    } else check('设置窗还开着', false);
    await P(() => window.pet.settings.set({ showOldModels: false, 'models.judge': { adapter: '', model: '' } }));
    srv.close();
  } catch (e) { console.log('出错', e); failed++; }
  check('主进程没有报脚本错误', errors.length === 0 || (console.log(errors.join('\n')), false));
  await app.close().catch(() => {});
  console.log(failed ? `${failed} 项失败` : '全部通过');
  process.exit(failed ? 1 : 0);
})();
