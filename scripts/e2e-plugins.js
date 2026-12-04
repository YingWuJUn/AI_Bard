// 端到端测试：外部插件要先 AI 审查（假模型）、你点信任、重启后才加载；文件一改就退回要重审（决策 #77）。
// 需要 playwright-core：npm i --no-save playwright-core && node scripts/e2e-plugins.js [输出文件夹]
const { _electron: electron } = require('playwright-core');
const fs = require('fs'), path = require('path'), os = require('os');
const APP = path.join(__dirname, '..'), OUT = path.resolve(process.argv[2] || path.join(os.tmpdir(), 'xiaoke-plugins')), DATA = path.join(OUT, 'data');
const FAKE = path.join(__dirname, 'fake-llm.js');
let failed = 0; const check = (name, ok) => { console.log((ok ? '通过 ' : '失败 ') + name); if (!ok) failed++; };
const sleep = ms => new Promise(r => setTimeout(r, ms));
require('./out-dir').prepare(OUT); fs.mkdirSync(DATA, { recursive: true });
const prov = { id: 'fake', type: 'command', name: '假模型', options: { command: process.execPath, args: `"${FAKE}"`, promptVia: 'stdin' } };
fs.writeFileSync(DATA + '/settings.json', JSON.stringify({ providers: [prov], models: { idle: { adapter: 'fake', model: '' }, chat: { adapter: 'fake', model: '' }, judge: { adapter: '', model: '' }, image: { adapter: '', model: '' } }, moderation: { politics: false, r18: false } }));
const PLUG = path.join(DATA, 'plugins', 'hello'); fs.mkdirSync(PLUG, { recursive: true });
fs.writeFileSync(path.join(PLUG, 'plugin.json'), JSON.stringify({ id: 'hello', name: '打招呼', version: '1.0.0', description: '测试用外部插件', permissions: ['pets'] }));
fs.writeFileSync(path.join(PLUG, 'index.js'), "module.exports = api => { api.addMenuItem({ label: '打个招呼', click: () => api.say('你好') }); let blocked = false; try { api.models; } catch { blocked = true; } require('fs').writeFileSync(require('path').join(api.dataDir + '.loaded'), JSON.stringify({ blocked })); };\n");

async function launch() {
  const app = await electron.launch({ executablePath: require('electron'), args: [APP, ...(process.platform === 'linux' ? ['--no-sandbox'] : [])], env: { ...process.env, XIAOKE_PET_DATA: DATA }, cwd: APP });
  app.process().stderr.on('data', d => fs.appendFileSync(OUT + '/app.log', d)); app.process().stdout.on('data', d => fs.appendFileSync(OUT + '/app.log', d));
  const win = await app.firstWindow(); await sleep(3000);
  return { app, win, S: (fn, a) => win.evaluate(fn, a) };
}
const hello = d => d.plugins.find(p => p.id === 'hello');
const LOADED = path.join(DATA, 'plugin-data', 'hello.loaded');

(async () => {
  let { app, win, S } = await launch();
  try {
    let d = await S(() => window.pet.settings.get());
    check('新外部插件没加载，状态是要先审', !hello(d).enabled && hello(d).review.state === 'none' && !fs.existsSync(LOADED));
    let r = await S(() => window.pet.settings.togglePlugin('hello', true));
    check('外部插件总开关默认关着，不能信任', r && r.ok === false && /允许运行外部插件/.test(r.error || ''));
    d = await S(async () => { await window.pet.settings.set({ 'plugins.allowExternal': true }); return window.pet.settings.get(); });
    check('打开总开关', d.settings.plugins.allowExternal === true);
    r = await S(() => window.pet.settings.togglePlugin('hello', true));
    check('没审过点信任被拒', r && r.ok === false);
    r = await S(() => window.pet.settings.reviewPlugin('hello'));
    check('AI 审查跑完', r.ok && hello(r.data).review.state === 'reviewed');
    if (!r.ok) console.log(r.error);
    const rep = r.ok && hello(r.data).review.report;
    check('报告有总结、风险、声明的权限', rep && rep.summary && rep.risk === 'low' && rep.judgeDanger != null && rep.declared.includes('pets'));  // 判断模型没设时用语言模型代替复核
    await S(() => window.pet.openSettings('plugins')); await sleep(2000);
    const sw = app.windows().find(w => /settings\.html/.test(w.url()));
    if (sw) { await sw.waitForLoadState(); await sleep(800); await sw.screenshot({ path: path.join(OUT, 'plugins-reviewed.png') }); check('设置页显示审查报告', await sw.evaluate(() => /风险/.test(document.body.innerText) && /重新审查/.test(document.body.innerText))); }
    r = await S(() => window.pet.settings.togglePlugin('hello', true));
    check('审过后信任成功', r && r.ok);
    // 自带插件：相近的合成了一个（语音 = 朗读 + 语音助手 + Echo），里面的部件可以单独停
    check('自带插件 7 个，「语音」里三个部件都开着', d.plugins.filter(p => p.builtin).length === 7 && JSON.stringify(d.plugins.find(p => p.id === 'speech').parts.map(x => [x.id, x.enabled])) === JSON.stringify([['tts', true], ['voice', true], ['echo', true]]));
    if (sw) {
      await sw.evaluate(() => document.querySelector('input[aria-label="语音：Echo 音箱"]').click()); await sleep(1500);
      const st = await sw.evaluate(async () => ({ box: document.querySelector('input[aria-label="语音：Echo 音箱"]').checked, tip: document.querySelector('input[aria-label="语音：Echo 音箱"]').closest('.part').querySelector('.i').dataset.tip, off: (await window.pet.settings.get()).settings.plugins.disabled }));
      check('停掉 Echo 这个部件：勾选不会弹回去，写着重启后停用', st.box === false && /重启后停用/.test(st.tip) && st.off.includes('echo') && !st.off.includes('speech'));
      await sw.screenshot({ path: path.join(OUT, 'plugins-parts.png'), fullPage: true });
    }
  } catch (e) { console.log('出错', e); failed++; }
  await app.close().catch(() => {});

  ({ app, win, S } = await launch());
  try {
    const d = await S(() => window.pet.settings.get());
    check('重启后插件加载了', hello(d).enabled && /已加载/.test(hello(d).status) && fs.existsSync(LOADED));
    check('没声明 models 的插件拿不到 models', fs.existsSync(LOADED) && JSON.parse(fs.readFileSync(LOADED, 'utf8')).blocked);
    const sp = d.plugins.find(p => p.id === 'speech');
    check('重启后 Echo 停了，朗读和语音助手还在，设置页也少了 Echo', sp.enabled && JSON.stringify(sp.parts.map(x => [x.id, x.enabled])) === JSON.stringify([['tts', true], ['voice', true], ['echo', false]]) && JSON.stringify(d.pluginPages.filter(p => p.group && p.group.id === 'speech').map(p => p.id)) === JSON.stringify(['tts:main', 'voice:main']));
  } catch (e) { console.log('出错', e); failed++; }
  await app.close().catch(() => {});

  fs.appendFileSync(path.join(PLUG, 'index.js'), '// 偷偷改一下\n'); fs.rmSync(LOADED, { force: true });
  ({ app, win, S } = await launch());
  try {
    const d = await S(() => window.pet.settings.get());
    check('文件改了以后不加载、要重新审', !hello(d).enabled && hello(d).review.state === 'stale' && !fs.existsSync(LOADED));
  } catch (e) { console.log('出错', e); failed++; }
  await app.close().catch(() => {});
  console.log(failed ? `${failed} 项失败` : '全部通过');
  process.exit(failed ? 1 : 0);
})();
