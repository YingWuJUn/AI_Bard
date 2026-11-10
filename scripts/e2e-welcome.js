// 端到端测试：新手向导（决策 #80）。全新数据第一次打开会弹向导；能选角色；能找到本机已有的 AI（这里用假的 codex 命令
// 和一个假的 key 环境变量）；点「用这个」就接上；试聊一句（假模型）；完成后不再弹；已有连接的老用户不弹。
// 需要 playwright-core：npm i --no-save playwright-core && node scripts/e2e-welcome.js [输出文件夹]
const { _electron: electron } = require('playwright-core');
const fs = require('fs'), path = require('path'), os = require('os');
const APP = path.join(__dirname, '..'), OUT = path.resolve(process.argv[2] || path.join(os.tmpdir(), 'xiaoke-welcome')), DATA = path.join(OUT, 'data');
let failed = 0; const check = (name, ok) => { console.log((ok ? '通过 ' : '失败 ') + name); if (!ok) failed++; };
const sleep = ms => new Promise(r => setTimeout(r, ms));
require('./out-dir').prepare(OUT); fs.mkdirSync(DATA, { recursive: true });
// 假的 codex 命令放进 PATH：向导只看"装没装"
const BIN = path.join(OUT, 'bin'); fs.mkdirSync(BIN);
if (process.platform === 'win32') fs.writeFileSync(path.join(BIN, 'codex.cmd'), '@echo off\r\n');
else { fs.writeFileSync(path.join(BIN, 'codex'), '#!/bin/sh\n'); fs.chmodSync(path.join(BIN, 'codex'), 0o755); }
const env = { ...process.env, XIAOKE_PET_DATA: DATA, PATH: BIN + path.delimiter + process.env.PATH, DEEPSEEK_API_KEY: 'sk-fake-for-test' };

async function launch() {
  const app = await electron.launch({ executablePath: require('electron'), args: [APP, ...(process.platform === 'linux' ? ['--no-sandbox'] : [])], env, cwd: APP });
  app.process().stderr.on('data', d => fs.appendFileSync(OUT + '/app.log', d)); app.process().stdout.on('data', d => fs.appendFileSync(OUT + '/app.log', d));
  await app.firstWindow(); await sleep(3500);
  return app;
}
const welcomeWin = app => app.windows().find(w => /welcome\.html/.test(w.url()));

(async () => {
  let app = await launch();
  try {
    const w = welcomeWin(app);
    check('全新数据第一次打开会弹向导', !!w);
    if (w) {
      await w.waitForLoadState(); await sleep(500);
      // 第 0 步：数据放哪（决策 #94）。测试用 XIAOKE_PET_DATA 指定了文件夹，只能看、不能改
      await w.screenshot({ path: path.join(OUT, '0-data.png') });
      check('第一步显示数据文件夹位置', (await w.evaluate(() => document.getElementById('dataDir').textContent)) === DATA);
      check('指定了数据文件夹时不能改', /XIAOKE_PET_DATA/.test(await w.evaluate(() => document.body.innerText)) && !(await w.isVisible('#pickDir')));
      check('换位置的接口也拒绝', await w.evaluate(() => window.pet.dataDir.pick().then(() => false, () => true)));
      check('第一步没有「上一步」', !(await w.isVisible('#back')));
      await w.click('#next'); await sleep(500);
      await w.screenshot({ path: path.join(OUT, '1-pick.png') });
      check('第一步列出角色包（带头像）', await w.evaluate(() => document.querySelectorAll('.card img').length >= 2));
      await w.click('.card[aria-pressed=false]'); await sleep(400);
      const st = await w.evaluate(() => window.pet.welcome.state());
      check('点角色就换上', st.current !== 'xiaoke');
      await w.click('.card[aria-pressed=false]'); await sleep(300);
      await w.click('#next'); await sleep(2500);
      await w.screenshot({ path: path.join(OUT, '2-connect.png') });
      const text = await w.evaluate(() => document.body.innerText);
      check('找到了装好的 Codex', /Codex/.test(text) && /已安装/.test(text));
      check('找到了设好的 DeepSeek key（只说变量名）', /DEEPSEEK_API_KEY/.test(text) && !/sk-fake/.test(text));
      check('没接 AI 前「下一步」不能点', await w.evaluate(() => document.getElementById('next').disabled));
      for (const r of await w.$$('.row')) if (/DeepSeek/.test(await r.innerText())) { await (await r.$('button')).click(); break; }
      await sleep(1200);
      const s = await w.evaluate(() => window.pet.settings.get());
      check('点「用这个」就加上连接、用到语言模型上', s.providers.length === 1 && /deepseek/i.test(s.providers[0].type) && s.settings.models.chat.adapter === s.providers[0].id);
      check('接上后能点下一步', !(await w.evaluate(() => document.getElementById('next').disabled)));
      // 换成假模型，试聊不花钱
      const FAKE = path.join(__dirname, 'fake-llm.js');
      await w.evaluate(([exe, fake]) => window.pet.settings.set({ providers: [{ id: 'fake', type: 'command', name: '假模型', options: { command: exe, args: `"${fake}"`, promptVia: 'stdin' } }], 'models.chat': { adapter: 'fake', model: '' }, 'models.idle': { adapter: 'fake', model: '' } }), [process.execPath, FAKE]);
      await w.click('#next'); await sleep(500);
      await w.click('.say button'); await sleep(6000);
      await w.screenshot({ path: path.join(OUT, '3-chat.png') });
      check('试聊收到回复', await w.evaluate(() => document.querySelectorAll('.msg.them').length >= 1));
      await w.click('#next'); await sleep(800);
      const s2 = await app.windows()[0].evaluate(() => window.pet.settings.get());
      check('完成后记成做过了、窗口关上', s2.settings.welcomeDone === true && !welcomeWin(app));
    }
  } catch (e) { console.log('出错', e); failed++; }
  await app.close().catch(() => {});

  app = await launch();
  check('做过以后再打开不弹', !welcomeWin(app));
  await app.close().catch(() => {});

  // 老用户：已有连接、没有 welcomeDone
  const sf = path.join(DATA, 'settings.json'), s = JSON.parse(fs.readFileSync(sf, 'utf8'));
  delete s.welcomeDone; fs.writeFileSync(sf, JSON.stringify(s));
  app = await launch();
  check('已经接过 AI 的老用户不弹', !welcomeWin(app));
  await app.close().catch(() => {});
  console.log(failed ? `${failed} 项失败` : '全部通过');
  process.exit(failed ? 1 : 0);
})();
