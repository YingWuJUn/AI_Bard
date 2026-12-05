// 单测（决策 #94）：zip 读写、角色包导入导出（重名、替换、不安全路径、文件类型）、协议识别和改编限制、数据文件夹换位置和搬家。
// node scripts/test-packs.js
const fs = require('fs'), path = require('path'), os = require('os');
const zip = require('../src/core/zip');
const packs = require('../src/core/packs');
const licenses = require('../src/core/licenses');
const DD = require('../src/core/datadir');

let failed = 0; const check = (name, ok) => { console.log((ok ? '通过 ' : '失败 ') + name); if (!ok) failed++; };
const throws = (fn, re) => { try { fn(); return false; } catch (e) { return re ? re.test(e.message) : true; } };
const T = fs.mkdtempSync(path.join(os.tmpdir(), 'xk-packs-'));
const ROOT = path.join(__dirname, '..');

// ---------- zip ----------
{
  const files = [{ name: 'a.txt', data: Buffer.from('你好') }, { name: 'dir/b.bin', data: Buffer.alloc(5000, 7) }, { name: '中文/图.png', data: Buffer.from([1, 2, 3]) }];
  const back = zip.read(zip.write(files));
  check('zip 写了能读回来（含中文名、压缩和不压缩）', back.length === 3 && back.every((f, i) => f.name === files[i].name && f.data.equals(files[i].data)));
  check('文件太大会被拒绝', throws(() => zip.read(zip.write([{ name: 'big', data: Buffer.alloc(3000) }]), { file: 1000 }), /太大/));
  check('解压后总大小有上限', throws(() => zip.read(zip.write([{ name: 'a', data: Buffer.alloc(800) }, { name: 'b', data: Buffer.alloc(800) }]), { total: 1000 }), /太大/));
  check('不是 zip 的会报错', throws(() => zip.read(Buffer.from('hello world, this is not a zip file')), /不是 zip/));
  const z = zip.write([{ name: 'x.txt', data: Buffer.from('abcdefabcdefabcdef') }]); z[40] ^= 0xff;
  check('内容坏了能发现', throws(() => zip.read(z)));
}

// ---------- 角色包 ----------
const builtinDir = path.join(ROOT, 'characters'), userDir = path.join(T, 'characters');
const dirs = { builtinDir, userDir };
const packZip = (id, extra = [], prefix = '') => zip.write([
  { name: `${prefix}character.json`, data: Buffer.from(JSON.stringify({ id, name: '测试' + id, version: '1.0.0', moods: { 平静: 'sprites/a.png' }, states: { idle: '平静' }, license: 'CC-BY-4.0' })) },
  { name: `${prefix}sprites/a.png`, data: Buffer.from([137, 80, 78, 71]) }, { name: `${prefix}identity.md`, data: Buffer.from('# 人设') }, ...extra]);
{
  const r = packs.importZip(packZip('alice', [{ name: 'evil.exe', data: Buffer.from('MZ') }, { name: '__MACOSX/._x', data: Buffer.from('x') }]), dirs);
  check('导入角色包', r.id === 'alice' && fs.existsSync(path.join(userDir, 'alice', 'sprites', 'a.png')));
  check('角色包用不到的文件类型（exe）不导入', !fs.existsSync(path.join(userDir, 'alice', 'evil.exe')));
  const l = packs.list(dirs);
  check('列表里有内置包和导入的包', l.some(x => x.id === 'xiaoke' && x.builtin) && l.some(x => x.id === 'alice' && !x.builtin && x.license === 'CC-BY-4.0'));
  check('小克包认得出 CC BY-NC-SA', l.find(x => x.id === 'xiaoke').license === 'CC-BY-NC-SA-4.0');
  const p = packs.preview(packZip('alice'), dirs);
  check('重名时预览会说出来', p.conflict && !p.conflict.builtin);
  const r2 = packs.importZip(packZip('alice'), dirs);
  check('重名默认另存一份', r2.id === 'alice-2' && fs.existsSync(path.join(userDir, 'alice', 'character.json')));
  fs.writeFileSync(path.join(userDir, 'alice', 'old.txt'), 'x');
  const r3 = packs.importZip(packZip('alice'), { ...dirs, mode: 'replace' });
  check('选替换就替换旧的', r3.id === 'alice' && !fs.existsSync(path.join(userDir, 'alice', 'old.txt')));
  const r4 = packs.importZip(packZip('xiaoke'), { ...dirs, mode: 'new' });
  check('和内置包重名：另存，不盖住内置', r4.id === 'xiaoke-2');
  check('内置包不能被替换', throws(() => packs.importZip(packZip('xiaoke'), { ...dirs, mode: 'replace' }), /内置/));
  const r5 = packs.importZip(packZip('bob', [], 'bob-pack/'), dirs);
  check('zip 里包了一层文件夹也能导入', r5.id === 'bob' && fs.existsSync(path.join(userDir, 'bob', 'identity.md')));
  check('路径带 .. 的拒绝', throws(() => packs.importZip(packZip('eve', [{ name: '../escape.md', data: Buffer.from('x') }]), dirs), /不安全/));
  check('没逃出去', !fs.existsSync(path.join(T, 'escape.md')));
  check('没有 character.json 的拒绝', throws(() => packs.importZip(zip.write([{ name: 'a.md', data: Buffer.from('x') }]), dirs), /character\.json/));
  check('导入失败不留临时文件夹', !fs.readdirSync(userDir).some(n => n.startsWith('.import-')));
  const out = zip.read(packs.exportZip(path.join(builtinDir, 'xiaoke')));
  check('导出 zip：带 character.json、立绘和 LICENSE.md', out.some(f => f.name === 'character.json') && out.some(f => f.name.startsWith('sprites/')) && out.some(f => f.name === 'LICENSE.md'));
  const r6 = packs.importZip(packs.exportZip(path.join(builtinDir, 'xiaoke')), dirs);
  check('导出的 zip 能再导入', r6.id === 'xiaoke-3' && Object.keys(JSON.parse(fs.readFileSync(path.join(userDir, r6.id, 'character.json'))).moods).length > 5);
  packs.remove(userDir, 'bob');
  check('删除自己的包', !fs.existsSync(path.join(userDir, 'bob')));
  check('内置包删不了', throws(() => packs.remove(userDir, 'dafeiyu')));
}

// ---------- 协议 ----------
{
  check('认出 SPDX 写法', licenses.detect({ license: 'CC-BY-SA-4.0' }) === 'CC-BY-SA-4.0');
  check('从 LICENSE.md 文字认出协议', licenses.detect({}, '按 [CC BY-NC 4.0](...) 授权') === 'CC-BY-NC-4.0');
  check('大肥鱼包是 CC BY-NC-SA（用户 2026-11-10）', licenses.detect({}, fs.readFileSync(path.join(builtinDir, 'dafeiyu', 'LICENSE.md'), 'utf8')) === 'CC-BY-NC-SA-4.0');
  check('改编相同方式共享的包只能用同一个协议', JSON.stringify(licenses.allowedFor('CC-BY-NC-SA-4.0').allowed) === '["CC-BY-NC-SA-4.0"]');
  check('改编非商用的包不能选可商用的', licenses.allowedFor('CC-BY-NC-4.0').allowed.every(k => licenses.LICENSES[k].nc || licenses.LICENSES[k].personal));
  check('改编仅个人使用的包只能个人使用', JSON.stringify(licenses.allowedFor('personal').allowed) === '["personal"]');
  const t = licenses.licenseText({ id: 'CC-BY-NC-SA-4.0', name: '阿梨', author: '某人', basedOn: { name: '小克', author: 'YingWuJUn', license: 'CC-BY-NC-SA-4.0' } });
  check('LICENSE.md 写了作者、协议和改编来源', /某人/.test(t) && /CC BY-NC-SA 4\.0/.test(t) && /改编自「小克」/.test(t));
}

// ---------- 数据文件夹 ----------
{
  const def = path.join(T, 'appdata'), cur = def, other = path.join(T, 'D', 'pet');
  fs.mkdirSync(path.join(def, 'memory', 'x'), { recursive: true });
  fs.writeFileSync(path.join(def, 'settings.json'), '{"a":1}'); fs.writeFileSync(path.join(def, 'memory', 'x', 'core.md'), '记忆');
  fs.mkdirSync(path.join(def, 'Cache')); fs.writeFileSync(path.join(def, 'Cache', 'big'), 'cache');
  check('起初用默认位置', DD.startup(def).dir === def && !DD.startup(def).custom);
  check('不能放进现在的数据文件夹里面', throws(() => DD.plan(path.join(def, 'sub'), cur), /里面/));
  const p = DD.plan(other, cur);
  check('空文件夹：搬过去', p.mode === 'move' && p.dir === other);
  fs.mkdirSync(path.join(T, 'busy')); fs.writeFileSync(path.join(T, 'busy', 'photo.jpg'), 'x');
  const p2 = DD.plan(path.join(T, 'busy'), cur);
  check('有别的东西的文件夹：在里面建 xiaoke-pet', p2.mode === 'move' && p2.dir === path.join(T, 'busy', 'xiaoke-pet'));
  DD.choose(def, cur, p);
  const s = DD.startup(def);
  check('下次启动：搬过去了', s.dir === other && s.custom && s.notes[0].ok && fs.readFileSync(path.join(other, 'memory', 'x', 'core.md'), 'utf8') === '记忆');
  check('缓存不搬', !fs.existsSync(path.join(other, 'Cache')));
  check('旧位置只留 location.json', JSON.stringify(fs.readdirSync(def)) === JSON.stringify([DD.POINTER]));
  check('再启动还用新位置，不重复搬', DD.startup(def).dir === other && !DD.startup(def).notes.length);
  // 已经有数据的文件夹：直接改用
  const third = path.join(T, 'E'); fs.mkdirSync(third); fs.writeFileSync(path.join(third, 'settings.json'), '{"b":2}');
  const p3 = DD.plan(third, other);
  check('有数据的文件夹：直接改用那份', p3.mode === 'use');
  DD.choose(def, other, p3);
  check('改用之后不搬、不删现在这份', DD.startup(def).dir === third && fs.existsSync(path.join(other, 'settings.json')));
  // 改回默认位置
  const back = DD.plan(def, third);
  check('改回默认位置：搬回去', back.mode === 'move' && back.dir === def);
  DD.choose(def, third, back);
  const s2 = DD.startup(def);
  check('搬回默认位置后不再记着别的位置', s2.dir === def && !s2.custom && JSON.parse(fs.readFileSync(path.join(def, 'settings.json'))).b === 2);
  // 数据文件夹不见了（移动硬盘没插）
  DD.writePointer(def, { dir: path.join(T, 'nofile', 'x') });
  fs.writeFileSync(path.join(T, 'nofile'), 'i am a file');
  check('换过的位置找不到时会报出来', DD.startup(def).missing === true);
}

// ---------- 0.1.2：自动生成按 AI 分开设、旧默认值升级 ----------
{
  const { Settings } = require('../src/core/settings'), { Profiles, ScopedSettings } = require('../src/core/profiles'), { migrateSettings } = require('../src/app/migrate');
  const d = path.join(T, 'gen'); fs.mkdirSync(d);
  fs.writeFileSync(path.join(d, 'settings.json'), JSON.stringify({ autoGen: { lines: true, images: true, imagesPerDay: 5, reviewImages: false } }));
  const s = new Settings(d).load(); migrateSettings(s);
  check('旧设置升级到 0.1.5 默认：5 张、先审核，开关不动', s.get('autoGen.imagesPerDay') === 5 && s.get('autoGen.reviewImages') === true && s.get('autoGen.images') === true && s.get('defaultsRev') === 3);
  const d1 = path.join(T, 'gen1'); fs.mkdirSync(d1);
  fs.writeFileSync(path.join(d1, 'settings.json'), JSON.stringify({ defaultsRev: 1, autoGen: { lines: true, images: true, imagesPerDay: 10, reviewImages: false } }));
  const s1 = new Settings(d1).load(); migrateSettings(s1);
  check('0.1.2 的默认 10 张降回 5 张', s1.get('autoGen.imagesPerDay') === 5 && s1.get('autoGen.reviewImages') === true);
  const d2 = path.join(T, 'gen2'); fs.mkdirSync(d2);
  const s2 = new Settings(d2).load(); migrateSettings(s2);
  const d3 = path.join(T, 'gen3'); fs.mkdirSync(d3);
  fs.writeFileSync(path.join(d3, 'settings.json'), JSON.stringify({ autoGen: { lines: true, images: true, imagesPerDay: 10, reviewImages: false } }));
  const s3 = new Settings(d3).load(); migrateSettings(s3);
  check('0.1.1 以前自己改成 10 张的不动', s3.get('autoGen.imagesPerDay') === 10 && s3.get('defaultsRev') === 3);
  check('新装默认：不自动画、5 张、先审核', s2.get('autoGen.images') === false && s2.get('autoGen.imagesPerDay') === 5 && s2.get('autoGen.reviewImages') === true);
  s.apply({ 'autoGen.imagesPerDay': 7 }); migrateSettings(s);
  // 0.2：窗口矮了 75（乘上大小），存着的位置往下挪；默认名字的 Antigravity 连接改名，自己起的名字不动；只做一次
  const d4 = path.join(T, 'gen4'); fs.mkdirSync(d4);
  fs.writeFileSync(path.join(d4, 'settings.json'), JSON.stringify({ defaultsRev: 2, scale: 0.75, x: 100, y: 600, providers: [{ id: 'a1', type: 'cli-agy', name: '反重力（Antigravity）', options: {} }, { id: 'a2', type: 'cli-agy', name: '我的反重力', options: {} }] }));
  fs.writeFileSync(path.join(d4, 'profiles.json'), JSON.stringify([{ id: 'p1', name: 'A', character: 'x', models: {}, scale: null, x: 5, y: 500 }, { id: 'p2', name: 'B', character: 'x', models: {}, scale: 1.35, x: 5, y: null }]));
  const s4 = new Settings(d4).load(), pf = new Profiles(d4).load(); migrateSettings(s4, pf);
  check('升级到 0.2：位置往下挪、连接改名', s4.get('y') === 656 && s4.get('x') === 100 && s4.get('providers')[0].name === 'Antigravity' && s4.get('providers')[1].name === '我的反重力' && s4.get('defaultsRev') === 3, JSON.stringify([s4.get('y'), s4.get('providers').map(x => x.name)]));
  check('升级到 0.2：别的角色的位置也挪，没存过位置的不动', new Profiles(d4).load().get('p1').y === 556 && new Profiles(d4).load().get('p2').y === null);
  migrateSettings(s4, pf);
  check('升级只做一次', s4.get('y') === 656 && new Profiles(d4).load().get('p1').y === 556);
  check('自己改过的不再动', s.get('autoGen.imagesPerDay') === 7);
  // 档案那次没存上（文件被占着）：主设置不记「升级过了」，下次启动整步重来，位置不会挪两次也不会漏挪
  const d5 = path.join(T, 'gen5'); fs.mkdirSync(d5);
  fs.writeFileSync(path.join(d5, 'settings.json'), JSON.stringify({ defaultsRev: 2, scale: 1, x: 100, y: 600 }));
  fs.writeFileSync(path.join(d5, 'profiles.json'), JSON.stringify([{ id: 'p1', name: 'A', character: 'x', models: {}, scale: null, x: 5, y: 500 }]));
  const s5 = new Settings(d5).load(), pf5 = new Profiles(d5).load(), realSave = pf5.save.bind(pf5);
  pf5.save = () => false; migrateSettings(s5, pf5);
  check('档案没存上：主设置先不算升级过', s5.get('defaultsRev') === 2 && s5.get('y') === 600 && new Profiles(d5).load().get('p1').y === 500);
  const s5b = new Settings(d5).load(), pf5b = new Profiles(d5).load(); migrateSettings(s5b, pf5b);
  check('下次启动补上，各挪一次', s5b.get('defaultsRev') === 3 && s5b.get('y') === 675 && new Profiles(d5).load().get('p1').y === 575 && new Profiles(d5).load().get('p1').posRev === 3);
  pf5.save = realSave; pf5.save(); migrateSettings(new Settings(d5).load(), new Profiles(d5).load());
  check('带着记号的档案重跑也不再挪', new Profiles(d5).load().get('p1').y === 575);
  const P = new Profiles(d).load(), p = P.add({ name: '甲', character: 'xiaoke' }), sc = new ScopedSettings(s, P, p.id);
  sc.apply({ 'autoGen.images': false, 'autoGen.imagesPerDay': 3 });
  check('其他 AI 能单独设自动生成，不影响主角色', sc.get('autoGen.images') === false && sc.get('autoGen.imagesPerDay') === 3 && s.get('autoGen.images') === true && s.get('autoGen.imagesPerDay') === 7);
  s.apply({ 'autoGen.lines': false, 'autoGen.images': true });
  check('没单独设的项跟随主角色，单独设过的不跟', sc.get('autoGen.lines') === false && sc.get('autoGen.images') === false);
  sc.dispose();
}

fs.rmSync(T, { recursive: true, force: true });
console.log(failed ? `\n${failed} 项失败` : '\n全部通过');
process.exit(failed ? 1 : 0);
