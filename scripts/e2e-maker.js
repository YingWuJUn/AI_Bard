// 端到端测试：角色工坊（决策 #81）。假语言模型（scripts/fake-llm.js）+ 假绘图命令（scripts/fake-image.js）。
// 检查：素材（文字 + 文件 + 参考图）→ 一问一答 → 生成文字 → 重写台词 → 画 4 张主图挑一张 → 照主图画整套 → 单张重画 → 存成角色包 → 出现在角色包列表里。
// npm i --no-save playwright-core && node scripts/e2e-maker.js [输出文件夹]
const { _electron: electron } = require('playwright-core');
const fs = require('fs'), path = require('path'), os = require('os');
const { execFileSync } = require('child_process');
const APP = path.join(__dirname, '..'), OUT = path.resolve(process.argv[2] || path.join(os.tmpdir(), 'xiaoke-maker')), DATA = path.join(OUT, 'data'), LOG = path.join(OUT, 'images.log');
const sleep = ms => new Promise(r => setTimeout(r, ms));
let failed = 0; const check = (name, ok) => { console.log((ok ? '通过 ' : '失败 ') + name); if (!ok) failed++; };
fs.rmSync(OUT, { recursive: true, force: true }); fs.mkdirSync(DATA, { recursive: true });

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
  check('画风描述补上了白底全身', /plain pure white background$/.test(T.style));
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
  await w.click('#mains .pic >> nth=1');
  s = await call('state');
  check('挑了第二张当主图', s.draft.main === s.draft.mains[1]);
  await shot('4-main');

  // 5 表情
  await w.click('#drawSet');
  s = await until(x => x.draft.step === 'sprites' && Object.values(x.draft.moodUrls).filter(m => m.status === 'done').length === 11, 80);
  const L2 = log().slice(4);
  check('照主图画了 11 个表情', L2.length === 11 && L2.every(x => x.ref && x.ref.endsWith(s.draft.main)));
  const before = s.draft.moodUrls.angry.file;
  await w.click('[data-key=angry] .redraw');
  s = await until(x => x.draft.moodUrls.angry.file !== before);
  check('单张重画', s.draft.moodUrls.angry.status === 'done' && log().length === 16 && !fs.existsSync(path.join(DATA, 'plugin-data', 'character-maker', 'draft', before)));
  await shot('5-sprites');

  // 6 存
  await w.click('#save');
  s = await until(x => x.draft.step === 'saved');
  await shot('6-saved');
  const dir = path.join(DATA, 'characters', 'ali-cat');
  const meta = (() => { try { return JSON.parse(fs.readFileSync(path.join(dir, 'character.json'), 'utf8')); } catch { return null; } })();
  check('存成了角色包 characters/ali-cat（文件夹名整理过）', !!meta && s.draft.saved.id === 'ali-cat');
  check('12 个表情、状态和参考图都填好了', meta && Object.keys(meta.moods).length === 12 && meta.states.idle === '平静微笑' && meta.states.poke === '生气' && meta.reference === 'sprites/01_calm.png' && Object.values(meta.moods).every(f => fs.existsSync(path.join(dir, f))));
  check('人设、性格、记忆规则、台词写进去了', fs.readFileSync(path.join(dir, 'identity.md'), 'utf8').includes('我手改过') && JSON.parse(fs.readFileSync(path.join(dir, 'lines.json'), 'utf8')).click[0] === '重写过的点我' && fs.existsSync(path.join(dir, 'memory-rules.md')));
  const transparent = await app.evaluate(({ nativeImage }, f) => { const b = nativeImage.createFromPath(f).toBitmap(); return b[3] === 0; }, path.join(dir, 'sprites', '01_calm.png'));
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
  check('缺的表情用主图顶上', Object.keys(meta2.moods).length === 1 && meta2.states.poke === '平静微笑' && s.draft.saved.missing.length === 11);
  check('自己的主图没调用绘图模型', log().length === 16);
  await app.close();
  console.log(failed ? `有 ${failed} 项失败` : '全部通过'); process.exit(failed ? 1 : 0);
})().catch(e => { console.error('出错', e); process.exit(1); });
