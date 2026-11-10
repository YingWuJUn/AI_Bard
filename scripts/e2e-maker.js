// 端到端测试：角色工坊（决策 #81）。假语言模型（scripts/fake-llm.js）+ 假绘图命令（scripts/fake-image.js）。
// 检查：素材（文字 + 文件 + 参考图）→ 一问一答 → 生成文字 → 重写台词 → 画风（默认 Q 版水彩，可自定义）→ 画 4 张主图挑一张 → 确认主图后 AI 写差分提示词（数量可调、可改）→ 照主图画差分 → 单张重画 → 存成角色包。
// npm i --no-save playwright-core && node scripts/e2e-maker.js [输出文件夹]
const { _electron: electron } = require('playwright-core');
const fs = require('fs'), path = require('path'), os = require('os');
const { execFileSync } = require('child_process');
const APP = path.join(__dirname, '..'), OUT = path.resolve(process.argv[2] || path.join(os.tmpdir(), 'xiaoke-maker')), DATA = path.join(OUT, 'data'), LOG = path.join(OUT, 'images.log');
const sleep = ms => new Promise(r => setTimeout(r, ms));
let failed = 0; const check = (name, ok) => { console.log((ok ? '通过 ' : '失败 ') + name); if (!ok) failed++; };
require('./out-dir').prepare(OUT); fs.mkdirSync(DATA, { recursive: true });

const FAKE_LLM = path.join(__dirname, 'fake-llm.js'), FAKE_IMG = path.join(__dirname, 'fake-image.js');
fs.writeFileSync(path.join(DATA, 'settings.json'), JSON.stringify({
  providers: [
    { id: 'fake', type: 'command', name: '假模型', options: { command: process.execPath, args: `"${FAKE_LLM}"`, promptVia: 'stdin' } },
    { id: 'fakeimg', type: 'command', name: '假绘图', options: { command: process.execPath, args: '{prompt}', imageArgs: `"${FAKE_IMG}" --prompt {prompt} --out {out} --ref {ref}` } },
  ],
  models: { idle: { adapter: 'fake', model: '' }, chat: { adapter: 'fake', model: '' }, judge: { adapter: '', model: '' }, image: { adapter: 'fakeimg', model: '' } },
  moderation: { politics: false, r18: false }, welcomeDone: true, workshop: { submitUrl: 'https://github.com/example/workshop/issues/new?template=submit.yml' },
}));
// 参考图：用假绘图命令先画一张
const REF = path.join(OUT, 'ref.png');
execFileSync(process.execPath, [FAKE_IMG, '--prompt', 'reference', '--out', REF]);

(async () => {
  const app = await electron.launch({ executablePath: require('electron'), args: [APP, ...(process.platform === 'linux' ? ['--no-sandbox'] : [])], env: { ...process.env, XIAOKE_PET_DATA: DATA, FAKE_IMAGE_LOG: LOG }, cwd: APP });
  app.process().stderr.on('data', d => fs.appendFileSync(path.join(OUT, 'app.log'), d)); app.process().stdout.on('data', d => fs.appendFileSync(path.join(OUT, 'app.log'), d));
  const pet = await app.firstWindow(); await sleep(4000);
  await pet.evaluate(() => window.pet.plugin.call('character-maker', 'open')); await sleep(2000);
  const w = app.windows().find(x => x.url().includes('maker.html'));
  check('角色工坊窗口打开了', !!w);
  await w.setViewportSize({ width: 1000, height: 820 }).catch(() => {});
  const call = (m, a) => w.evaluate(([m, a]) => window.pet.plugin.call('character-maker', m, a), [m, a]);
  const until = async (fn, n = 60) => { let s; for (let i = 0; i < n; i++) { s = await call('state'); if (!s.busy && fn(s)) return s; await sleep(500); } return s; };
  const shot = n => w.screenshot({ path: path.join(OUT, `maker-${n}.png`) });

  // 1 素材
  await w.fill('#srcText', '她是住在旧书店里的猫娘，喜欢下雨天。');
  await w.locator('#srcText').blur();
  await call('addFile', { name: '经历.md', content: '﻿小时候被书店老板捡回来。' });
  await call('setRef', { name: 'ref.png', data: fs.readFileSync(REF).toString('base64') });
  let s = await call('state');
  check('文字、文件和参考图都收下了', s.draft.source.text.includes('旧书店') && s.draft.source.text.includes('【经历.md】\n小时候') && s.draft.source.files[0] === '经历.md' && !!s.draft.refUrl);
  let threw = ''; try { await call('addFile', { name: 'x.exe', content: 'x' }); } catch (e) { threw = e.message; }
  check('不是 .txt / .md 的文件不收', /txt/.test(threw));
  await w.reload(); await sleep(800);
  check('关掉窗口再打开，草稿还在', (await w.inputValue('#srcText')).includes('旧书店'));
  await shot('1-source');

  // 2 问答
  await w.click('#startInterview');
  s = await until(x => !!x.draft.question);
  check('AI 问了第一个问题（模型看不了图时不带图重试）', s.draft.question && s.draft.question.q === '她叫什么名字？' && s.draft.question.options.length === 2);
  await shot('2-interview');
  await w.click('button.opt >> nth=0');
  s = await until(x => x.draft.qa.length === 1 && !!x.draft.question);
  check('点参考答案就算回答了，接着问下一个', s.draft.qa[0].a === '阿梨' && s.draft.question.q.includes('说话'));
  await w.fill('#answer', '慢吞吞的，爱用"喵"结尾');
  await w.click('#sendAnswer');
  s = await until(x => x.draft.qa.length === 2);
  check('问清楚了就不再问', !s.draft.question);

  // 3 文字
  await w.click('#generate');
  s = await until(x => x.draft.step === 'text');
  const T = s.draft.text;
  check('生成了人设、性格、记忆规则和台词', T.name === '阿梨' && T.identity.includes('人设') && T.personality && T.memoryRules && T.lines.click.length === 3 && T.lines.greet.morning[0] === '早');
  check('外观描述里不带画风和背景', !/white background/.test(T.style));
  check('画风默认 Q 版水彩', s.draft.art.preset === 'watercolor' && /chibi/.test(s.artPrompt) && /watercolor/.test(s.artPrompt));
  await shot('3-text');
  await w.click('[role=tab] >> text=台词');
  await w.fill('#hint', '更可爱一点');
  await w.click('#rewrite');
  s = await until(x => x.draft.text.lines.click[0] === '重写过的点我', 30);
  check('让 AI 重写台词', s.draft.text.lines.click[0] === '重写过的点我');
  await w.click('[role=tab] >> text=人设');
  await w.fill('#editText', '# 阿梨的人设\n- 我手改过');
  await w.locator('#editText').blur(); await sleep(400);
  s = await call('state');
  check('手改人设存下来了', s.draft.text.identity.includes('我手改过'));

  // 4 主图
  await w.click('#drawMains');
  s = await until(x => x.draft.mains.length === 4);
  const log = () => fs.readFileSync(LOG, 'utf8').trim().split('\n').map(l => JSON.parse(l));
  check('画了 4 张主图，都照着参考图画', s.draft.mains.length === 4 && log().length === 4 && log().every(x => x.ref && x.ref.includes('ref-')));
  check('主图提示词：Q 版、水彩、写死了透明背景', log().every(x => /chibi/.test(x.prompt) && /watercolor/.test(x.prompt) && /TRANSPARENT BACKGROUND IS REQUIRED/.test(x.prompt) && x.prompt.includes('pear-colored')));
  await w.click('#mains .pic >> nth=1');
  s = await call('state');
  check('挑了第二张当主图', s.draft.main === s.draft.mains[1]);
  await shot('4-main');

  // 画风可以自定义（之后画的图用新画风）
  await w.selectOption('#artPreset', 'custom'); await sleep(300);
  await w.fill('#artCustom', 'thick oil painting, chibi'); await w.locator('#artCustom').blur(); await sleep(400);
  s = await call('state');
  check('画风可以自己写', s.draft.art.preset === 'custom' && s.artPrompt === 'thick oil painting, chibi');

  // 5 差分提示词：确认主图后 AI 写，默认 8 张，数量可调，可以改
  check('默认 8 张差分', s.draft.variantCount === 8 && (await w.inputValue('#count')) === '8');
  await w.fill('#count', '6'); await w.click('#confirmMain');
  s = await until(x => x.draft.step === 'prompts' && x.draft.variants.length > 0);
  await shot('5-prompts');
  check('确认主图后 AI 写了 6 条差分提示词（重名的去掉了）', s.draft.variantCount === 6 && s.draft.variants.length === 6 && new Set(s.draft.variants.map(v => v.name)).size === 6 && s.draft.variants[0].use === 'happy');
  check('提示词先给你看，还没开始画', log().length === 4 && s.draft.variants.every(v => v.status === 'todo'));
  await w.fill('#prompts [aria-label="第 1 张的提示词"]', 'jumping with joy, both arms up'); await w.locator('#prompts [aria-label="第 1 张的提示词"]').blur(); await sleep(300);
  await w.click('#addVariant'); await sleep(300);
  s = await call('state');
  const added = s.draft.variants[6];
  await call('setVariant', { key: added.key, field: 'prompt', value: 'waving goodbye' });
  await call('setVariant', { key: added.key, field: 'name', value: '再见' });
  await call('removeVariant', { key: s.draft.variants[5].key });
  s = await call('state');
  check('能改提示词、加一张、删一张', s.draft.variants[0].prompt === 'jumping with joy, both arms up' && s.draft.variants.length === 6 && s.draft.variants[5].name === '再见');

  // 6 差分
  await w.click('#drawSet');
  s = await until(x => x.draft.step === 'sprites' && x.draft.variants.filter(v => v.status === 'done').length === 6, 80);
  const L2 = log().slice(4);
  check('照主图画了 6 张差分，用的是改过的提示词和新画风', L2.length === 6 && L2.every(x => x.ref && x.ref.endsWith(s.draft.main) && x.prompt.startsWith('thick oil painting, chibi') && /TRANSPARENT BACKGROUND IS REQUIRED/.test(x.prompt)) && L2[0].prompt.includes('jumping with joy') && L2[5].prompt.includes('waving goodbye'));
  const v1 = s.draft.variants[1], before = v1.file;
  await w.click(`[data-key="${v1.key}"] .redraw`);
  s = await until(x => x.draft.variants[1].file !== before);
  check('单张重画', s.draft.variants[1].status === 'done' && log().length === 11 && !fs.existsSync(path.join(DATA, 'plugin-data', 'character-maker', 'draft', before)));
  // 模型画了假的透明格子：换成这种图时格子也要去掉
  const CHK = path.join(OUT, 'checker.png'); execFileSync(process.execPath, [FAKE_IMG, '--prompt', 'checker', '--out', CHK, '--checker']);
  await app.evaluate(({ dialog }, f) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [f] }); }, CHK);
  s = await call('ownMood', { key: s.draft.variants[2].key });
  const chkFile = path.join(DATA, 'plugin-data', 'character-maker', 'draft', s.draft.variants[2].file);
  const corners = await app.evaluate(({ nativeImage }, f) => { const im = nativeImage.createFromPath(f), { width: w, height: h } = im.getSize(), b = im.toBitmap(); return [0, w - 1, (h - 1) * w, h * w - 1].map(p => b[p * 4 + 3]); }, chkFile);
  check('假的透明格子也去掉了', corners.every(a => a === 0));
  await shot('6-sprites');

  // 6 存
  await w.click('#save');
  s = await until(x => x.draft.step === 'saved');
  await shot('7-saved');
  const dir = path.join(DATA, 'characters', 'ali-cat');
  const meta = (() => { try { return JSON.parse(fs.readFileSync(path.join(dir, 'character.json'), 'utf8')); } catch { return null; } })();
  check('存成了角色包 characters/ali-cat（文件夹名整理过）', !!meta && s.draft.saved.id === 'ali-cat');
  check('主图 + 6 张差分、状态和参考图都填好了', meta && Object.keys(meta.moods).length === 7 && meta.states.idle === '平静微笑' && meta.states.happy === '开心' && meta.states.pat === '害羞' && meta.states.poke === '平静微笑' && meta.states.talk === '平静微笑' && meta.reference === 'sprites/01_main.png' && Object.keys(meta.moods).includes('再见') && Object.values(meta.moods).every(f => fs.existsSync(path.join(dir, f))));
  check('人设、性格、记忆规则、台词写进去了', fs.readFileSync(path.join(dir, 'identity.md'), 'utf8').includes('我手改过') && JSON.parse(fs.readFileSync(path.join(dir, 'lines.json'), 'utf8')).click[0] === '重写过的点我' && fs.existsSync(path.join(dir, 'memory-rules.md')));
  const transparent = await app.evaluate(({ nativeImage }, f) => { const b = nativeImage.createFromPath(f).toBitmap(); return b[3] === 0; }, path.join(dir, 'sprites', '01_main.png'));
  check('白底去掉了', transparent);
  // 工坊接口：填了投稿页才有按钮；点了打开预填好的投稿页
  await app.evaluate(({ shell }) => { global.__opened = []; shell.openExternal = async u => { global.__opened.push(u); }; shell.showItemInFolder = () => {}; });
  await w.click('#submit'); await sleep(300);
  const opened = await app.evaluate(() => global.__opened);
  check('投稿到工坊：打开预填好的投稿页', opened.length === 1 && opened[0].startsWith('https://github.com/example/workshop/issues/new?template=submit.yml&title=') && decodeURIComponent(opened[0].replace(/\+/g, ' ')).includes('id：ali-cat'));
  const settingsChars = await pet.evaluate(() => window.pet.plugin.call('character-maker', 'state').then(() => true));
  check('角色包文件夹里有她', settingsChars && fs.readdirSync(path.join(DATA, 'characters')).includes('ali-cat'));
  const cur = JSON.parse(fs.readFileSync(path.join(DATA, 'settings.json'), 'utf8')).character;
  check('没有自动换主角色', cur !== 'ali-cat');

  // 再做一个：直接生成、用自己的图当主图、不画表情就存；同名不覆盖
  await call('reset');
  await call('setSource', { text: '另一只猫' });
  await call('generate'); s = await until(x => x.draft.step === 'text');
  await app.evaluate(({ dialog }, f) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [f] }); }, REF);
  await call('ownMain');
  s = await call('save');
  const meta2 = JSON.parse(fs.readFileSync(path.join(DATA, 'characters', 'ali-cat-2', 'character.json'), 'utf8'));
  check('同名的存成 ali-cat-2，没覆盖前一个', s.draft.saved.id === 'ali-cat-2' && fs.existsSync(path.join(dir, 'character.json')));
  check('没画差分：状态都用主图', Object.keys(meta2.moods).length === 1 && meta2.states.poke === '平静微笑' && s.draft.saved.missing.length === 0);
  check('自己的主图没调用绘图模型', log().length === 11);
  check('默认协议 CC BY-NC-SA 4.0，写了 LICENSE.md', meta.license === 'CC-BY-NC-SA-4.0' && /CC BY-NC-SA 4\.0/.test(fs.readFileSync(path.join(dir, 'LICENSE.md'), 'utf8')));

  // ---------- 从现有角色包改（决策 #94） ----------
  await call('reset');
  s = await call('remix', { id: 'xiaoke' });
  const xk = JSON.parse(fs.readFileSync(path.join(APP, 'characters', 'xiaoke', 'character.json'), 'utf8'));
  check('拿小克做底子：文字和全部表情都拷过来了', s.draft.base && s.draft.base.id === 'xiaoke' && s.draft.variants.length === Object.keys(xk.moods).length - 1 && s.draft.variants.every(v => v.status === 'done' && v.url) && /小克/.test(s.draft.text.identity) && !!s.draft.mainUrl);
  check('画风沿用原包，状态沿用原包', s.draft.art.preset === 'pack' && s.draft.variants.some(v => v.use === 'happy'));
  check('改编 CC BY-NC-SA 的包：只能选同一个协议', JSON.stringify(s.license.options.map(o => o.id)) === '["CC-BY-NC-SA-4.0"]' && /相同方式共享/.test(s.license.note));
  await sleep(500); await shot('8-remix-text');
  await call('setText', { field: 'name', value: '夏装小克' }); await call('setText', { field: 'id', value: 'xiaoke-summer' });
  await call('setLicense', { author: '测试者' });
  await call('goto', 'prompts'); await sleep(500);
  check('有空着的提示词时有「补上」按钮', await w.isVisible('#fillPrompts'));
  await call('fillPrompts'); s = await until(x => x.draft.variants.every(v => v.prompt));
  check('AI 按名字补上了提示词', s.draft.variants.every(v => /^filled pose/.test(v.prompt)));
  const before2 = log().length, key = s.draft.variants[0].key;
  await call('redraw', { key }); s = await until(x => x.draft.variants[0].status === 'done' && !x.draft.variants[0].own);
  const last = log().slice(-1)[0];
  check("重画一张表情差分：照主图画、用原包的画风和外观", log().length === before2 + 1 && /orange hair/.test(last.prompt) && /filled pose 1/.test(last.prompt) && !!last.ref);
  await call('goto', 'sprites'); await sleep(500); await shot('9-remix-sprites');
  check('存包前能看到协议和作者', await w.isVisible('#license') && (await w.inputValue('#author')) === '测试者');
  s = await call('save');
  const rdir = path.join(DATA, 'characters', 'xiaoke-summer'), rmeta = JSON.parse(fs.readFileSync(path.join(rdir, 'character.json'), 'utf8'));
  check('存成新的角色包，原包不动', s.draft.saved.id === 'xiaoke-summer' && rmeta.name === '夏装小克' && Object.keys(rmeta.moods).length === Object.keys(xk.moods).length && JSON.stringify(JSON.parse(fs.readFileSync(path.join(APP, 'characters', 'xiaoke', 'character.json'), 'utf8'))) === JSON.stringify(xk));
  check('新包写着协议、作者和改编来源', rmeta.license === 'CC-BY-NC-SA-4.0' && rmeta.author === '测试者' && rmeta.basedOn.id === 'xiaoke' && /改编自「小克」.*原作署名：形象参考 @ZipZipPipe，二次创作 @影舞君/.test(fs.readFileSync(path.join(rdir, 'LICENSE.md'), 'utf8')));
  const X = JSON.parse(fs.readFileSync(path.join(APP, 'characters', 'xiaoke', 'lines.json'), 'utf8')), RL = JSON.parse(fs.readFileSync(path.join(rdir, 'lines.json'), 'utf8'));
  check('原包的台词分类和状态都留着', Object.keys(X).every(k => k in RL) && rmeta.states.idle === xk.states.idle && rmeta.states.sleep === xk.states.sleep);
  s = await call('remix', { id: 'dafeiyu' });
  check('改编「相同方式共享」的包（大肥鱼）：只能用同一个协议', JSON.stringify(s.license.options.map(o => o.id)) === '["CC-BY-NC-SA-4.0"]');

  // ---------- AI大家族的角色包管理（决策 #94） ----------
  const P = (m, a) => pet.evaluate(([m, a]) => window.pet.plugin.call('multi-pet', m, a), [m, a]);
  // 小一点的 zip（整包小克有好几 MB，传进页面太慢）：和刚存的包同名
  const zipB64 = require('../src/core/zip').write([{ name: 'summer/character.json', data: Buffer.from(JSON.stringify({ id: 'xiaoke-summer', name: '夏装小克', license: 'CC-BY-NC-SA-4.0', basedOn: { id: 'xiaoke', name: '小克' }, moods: { 平静: 'a.png' }, states: { idle: '平静' } })) }, { name: 'summer/a.png', data: fs.readFileSync(REF) }]).toString('base64');
  const pv = await P('packs.preview', { name: 'summer.zip', data: zipB64 });
  check('拖进来的 zip 先预览：认出重名', pv.id === 'xiaoke-summer' && pv.conflict && !pv.conflict.builtin && /BY-NC-SA/.test(pv.licenseName));
  const imp = await P('packs.import', { token: pv.token, mode: 'new' });
  check('另存一份导入', imp.id === 'xiaoke-summer-2' && fs.existsSync(path.join(DATA, 'characters', 'xiaoke-summer-2', 'a.png')));
  const plist = await P('packs.list');
  check('列表里有内置包和自己的包，标着协议和谁在用', plist.some(p => p.id === 'xiaoke' && p.builtin && p.usedBy.length) && plist.some(p => p.id === 'xiaoke-summer-2' && !p.builtin && p.basedOn && p.basedOn.id === 'xiaoke'));
  check('正在用的包删不了', await P('packs.remove', { id: 'xiaoke' }).then(() => false, () => true));
  await P('packs.remove', { id: 'xiaoke-summer-2' });
  check('删除自己的包', !fs.existsSync(path.join(DATA, 'characters', 'xiaoke-summer-2')));
  // 闲聊气泡显示时间：默认 2 倍，能改，超出范围会收回来（用户 2026-11-10）
  check('闲聊气泡默认显示 2 倍时间', (await P('state')).cfg.showTime === 2);
  check('显示时间能改、有上限', (await P('setConfig', { showTime: 3.5 })).showTime === 3.5 && (await P('setConfig', { showTime: 99 })).showTime === 5);
  await P('setConfig', { showTime: 2 });
  await pet.evaluate(() => window.pet.openSettings('multi-pet:pets')); await sleep(2500);
  const sw = app.windows().find(x => x.url().includes('settings.html'));
  if (sw) {
    await sw.setViewportSize({ width: 1000, height: 1400 }).catch(() => {});
    await sw.locator('#packDrop').scrollIntoViewIfNeeded().catch(() => {}); await sleep(300);
    await sw.screenshot({ path: path.join(OUT, 'packs.png') });
    check('设置里有角色包管理（列表 + 拖放区）', (await sw.$$('.item.pack')).length === plist.length - 1 && await sw.isVisible('#packDrop'));
    // 在页面里模拟把 zip 拖进来
    await sw.evaluate(b64 => { const dt = new DataTransfer(); dt.items.add(new File([Uint8Array.from(atob(b64), c => c.charCodeAt(0))], 'summer.zip', { type: 'application/zip' })); document.getElementById('packDrop').dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true })); }, zipB64);
    await sleep(1500);
    check('拖 zip 进来会弹出确认', await sw.isVisible('dialog.modal'));
    await sw.screenshot({ path: path.join(OUT, 'packs-drop.png') });
    await sw.click('dialog.modal button.primary'); await sleep(1500);
    check('重名时点「替换旧的」：换成了 zip 里的', Object.keys(JSON.parse(fs.readFileSync(path.join(DATA, 'characters', 'xiaoke-summer', 'character.json'), 'utf8')).moods).join() === '平静' && (await P('packs.list')).length === plist.length - 1);
  } else check('设置窗口打开了', false);
  await app.close();
  console.log(failed ? `有 ${failed} 项失败` : '全部通过'); process.exit(failed ? 1 : 0);
})().catch(e => { console.error('出错', e); process.exit(1); });
