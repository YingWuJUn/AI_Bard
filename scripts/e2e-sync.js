// 端到端测试：同一台电脑上开两个桌宠（两份用户数据），打开同步、配对、互相同步一条日记，截图设置里的同步页。
// 需要 playwright-core：npm i --no-save playwright-core && node scripts/e2e-sync.js [输出文件夹]
const { _electron: electron } = require('playwright-core');
const fs = require('fs'), path = require('path'), os = require('os');
const APP = path.join(__dirname, '..'), OUT = path.resolve(process.argv[2] || path.join(os.tmpdir(), 'xiaoke-e2e'));
const sleep = ms => new Promise(r => setTimeout(r, ms));
require('./out-dir').prepare(OUT); fs.mkdirSync(OUT, { recursive: true });
let failed = 0; const check = (name, ok) => { console.log((ok === true ? '通过 ' : ok === 'soft' ? '未通过（不计） ' : ok ? '通过 ' : '失败 ') + name); if (!ok) failed++; };

async function launch(name) {
  const dir = path.join(OUT, name); fs.mkdirSync(dir, { recursive: true });
  const app = await electron.launch({ executablePath: require('electron'), args: [APP, ...(process.platform === 'linux' ? ['--no-sandbox'] : [])], env: { ...process.env, XIAOKE_PET_DATA: dir }, cwd: APP });
  const log = path.join(OUT, name + '.log');
  app.process().stdout.on('data', d => fs.appendFileSync(log, d)); app.process().stderr.on('data', d => fs.appendFileSync(log, d));
  const win = await app.firstWindow(); await sleep(3000);
  return { app, win, dir, call: (m, a) => win.evaluate(([m, a]) => window.pet.plugin.call('core-sync', m, a), [m, a]) };
}

(async () => {
  const A = await launch('A'), B = await launch('B');
  await A.win.screenshot({ path: path.join(OUT, 'pet.png') });
  // 整个屏幕截一张，看透明窗口和菜单栏/托盘图标（截不了就算了）
  try {
    const shot = path.join(OUT, 'screen.png'), { execFileSync } = require('child_process');
    if (process.platform === 'darwin') execFileSync('screencapture', ['-x', shot]);
    else if (process.platform === 'win32') execFileSync('powershell', ['-NoProfile', '-Command', `Add-Type -AssemblyName System.Windows.Forms,System.Drawing; $b=[System.Windows.Forms.Screen]::PrimaryScreen.Bounds; $m=New-Object System.Drawing.Bitmap $b.Width,$b.Height; [System.Drawing.Graphics]::FromImage($m).CopyFromScreen($b.Location,[System.Drawing.Point]::Empty,$b.Size); $m.Save('${shot}')`]);
  } catch (e) { console.log('整屏截图失败：', e.message); }
  check('A 打开同步', (await A.call('enable', { on: true })).enabled);
  check('B 打开同步', (await B.call('enable', { on: true })).enabled);
  await sleep(2500);
  const day = new Date().toISOString().slice(0, 10), rel = ['memory', 'xiaoke', 'diary', day + '.jsonl'];
  const fa = path.join(A.dir, ...rel), fb = path.join(B.dir, ...rel);
  fs.mkdirSync(path.dirname(fa), { recursive: true });
  fs.appendFileSync(fa, JSON.stringify({ t: Date.now(), role: 'user', content: '同步测试：来自A' }) + '\n');
  const code = await A.call('code'), sa = await A.call('state');
  await sleep(1500);
  const seenA = (await A.call('state')).seen, seenB = (await B.call('state')).seen;
  console.log('A 在局域网里看到：', JSON.stringify(seenA), ' B 看到：', JSON.stringify(seenB));
  check('局域网里互相发现（同一台电脑上不一定成功，仅供参考）', seenA.length > 0 && seenB.length > 0 || 'soft');
  // 先用错的码试一次（这时 B 还没配对，被拒绝的原因只能是码不对），再用对的
  const wrong = await B.call('pair', { host: '127.0.0.1', port: sa.port, code: code.code === '000000' ? '111111' : '000000' });
  check('错的配对码被拒绝，并且说的是配对码不对 ' + JSON.stringify(wrong), /配对码/.test(wrong.error || ''));
  const r = await B.call('pair', { host: '127.0.0.1', port: sa.port, code: code.code, prefer: 'them' });
  check('配对 ' + JSON.stringify(r), !r.error);
  await sleep(7000);
  check('A 的日记同步到 B', fs.existsSync(fb) && fs.readFileSync(fb, 'utf8').includes('来自A'));
  fs.appendFileSync(fb, JSON.stringify({ t: Date.now(), role: 'user', content: '同步测试：来自B' }) + '\n');
  console.log('B 立即同步：', JSON.stringify(await B.call('syncNow', {})));
  await sleep(6000);
  check('B 的日记同步回 A', fs.readFileSync(fa, 'utf8').includes('来自B'));
  await B.win.evaluate(() => window.pet.openSettings('core-sync:main'));
  await sleep(3000);
  const sw = B.app.windows().find(w => w.url().includes('settings'));
  if (sw) await sw.screenshot({ path: path.join(OUT, 'sync-page.png') });
  check('设置窗口打开', !!sw);
  await A.app.close(); await B.app.close();
  console.log(failed ? `有 ${failed} 项失败` : '全部通过');
  process.exit(failed ? 1 : 0);
})().catch(e => { console.error('出错', e); process.exit(1); });
