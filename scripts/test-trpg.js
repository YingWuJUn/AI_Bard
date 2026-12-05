// 跑团插件的回归测试：骰子和 COC7 规则（固定骰子），再用假的桌宠句柄跑完一局（不开 Electron）。
// node scripts/test-trpg.js
const fs = require('fs'), path = require('path'), os = require('os');
const C = require('../plugins/games/trpg/coc7');
let failed = 0; const check = (name, ok, extra) => { console.log((ok ? '通过 ' : '失败 ') + name + (ok || extra === undefined ? '' : `：${JSON.stringify(extra)}`)); if (!ok) failed++; };
const seq = arr => { let i = 0; return () => arr[i++ % arr.length]; };

// ---------- 骰子表达式 ----------
C.setRng(n => n);
check('2d6+3 取最大 = 15', C.roll('2d6+3').total === 15);
check('(2d6+6)*5 = 90', C.roll('(2d6+6)*5').total === 90);
check('4d6kh3 = 18', C.roll('4d6kh3').total === 18);
check('1d6+db（db=1d4）= 10', C.roll('1d6+db', { db: '1d4' }).total === 10);
check('负的 db：1d3+db（db=-2）= 1', C.roll('1d3+db', { db: '-2' }).total === 1);
let threw = false; try { C.roll('2d6; rm -rf /'); } catch { threw = true; }
check('乱写的表达式报错', threw);
threw = false; try { C.roll('1000d1000'); } catch { threw = true; }
check('骰子太多报错', threw);

// ---------- 检定等级 ----------
check('1 是大成功', C.level(1, 40) === 'critical');
check('技能 <50 时 96 是大失败', C.level(96, 40) === 'fumble');
check('技能 ≥50 时 96 只是失败', C.level(96, 60) === 'fail');
check('100 永远大失败', C.level(100, 99) === 'fumble');
check('≤1/5 极难成功', C.level(12, 60) === 'extreme');
check('≤1/2 困难成功', C.level(30, 60) === 'hard');
check('≤技能 成功', C.level(60, 60) === 'regular');
// 十位骰 / 个位骰：rng 依次给 个位 4（→3）、十位 7（→6）、十位 2（→1）
C.setRng(seq([4, 7, 2]));
let r = C.check(50, { bonus: 1 });
check('奖励骰取小：63 和 13 取 13，困难成功', r.value === 13 && r.level === 'hard' && r.success, r);
C.setRng(seq([4, 7, 2]));
r = C.check(50, { bonus: -1 });
check('惩罚骰取大：取 63，失败', r.value === 63 && !r.success, r);
C.setRng(seq([1, 1]));   // 个位 0、十位 0 → 100
r = C.check(99);
check('00+0 算 100，大失败', r.value === 100 && r.level === 'fumble');
C.setRng(seq([5, 4]));   // 个位 4、十位 3 → 34
r = C.check(60, { difficulty: '困难' });
check('困难检定：34 > 30 失败', r.value === 34 && !r.success && r.target === 30, r);

// ---------- 理智 ----------
C.setRng(seq([5, 4, 6]));   // 34 ≤ 50 成功，扣 1
r = C.sanCheck(50, '1/1d6');
check('理智成功扣前面的', r.lost === 1 && r.after === 49, r);
C.setRng(seq([1, 1]));       // 100 大失败：扣 1d6 的最大值 6
r = C.sanCheck(50, '1/1d6');
check('理智大失败扣最大值', r.lost === 6 && r.after === 44, r);
C.setRng(seq([10, 10, 6]));  // 99 失败，1d6=6，一次 ≥5 提示临时疯狂
r = C.sanCheck(50, '1/1d6');
check('一次失去 5 点以上有提示', r.lost === 6 && r.notes.some(n => n.includes('临时疯狂')), r);

// ---------- 车卡（调查员页） ----------
const A = { STR: 50, CON: 60, SIZ: 65, DEX: 70, APP: 50, INT: 70, POW: 60, EDU: 80, LUCK: 50, aged: true };
C.setRng(n => Math.ceil(n / 2));
const s = C.makeSheet({ name: '小克', occupation: '作家', attrs: A, skills: ['技艺（文学）', '历史', '图书馆使用', '神秘学', '外语', '母语', '心理学', '侦查'], interests: ['潜行', '聆听', '乱写的技能'], weapons: ['小刀', '不存在的枪'] });
const sum = o => Object.values(o).reduce((x, y) => x + y, 0);
check('HP = (体质+体型)/10', s.hp === 12 && s.hpMax === 12);
check('SAN = 意志，MP = 意志/5', s.san === 60 && s.mp === 12);
check('闪避 = 敏捷/2', s.skills.闪避 === 35);
check('母语 = 教育', s.skills.母语 === 80);
check('作家的本职点 = 教育×4，兴趣点 = 智力×2', s.points.occ === 320 && s.points.int === 140 && s.points.formula.includes('教育'), s.points);
check('分出去的点不超过总点数', sum(s.alloc.occ) <= 320 && sum(s.alloc.int) <= 140 && s.points.occLeft >= 0, s.alloc);
check('信用评级在职业范围里（作家 9~30）', s.skills.信用评级 >= 9 && s.skills.信用评级 <= 30);
check('「技艺（文学）」（旧叫法）认成「艺术(文学)」本职技能', s.occSkills.includes('艺术(文学)'), s.occSkills);
check('「神秘学」填进「博物学|神秘学」那格', s.occSkills.includes('神秘学'));
check('兴趣技能：认识的才加、不和本职重复', s.intSkills.includes('潜行') && !s.intSkills.includes('乱写的技能'), s.intSkills);
check('本职技能不超过 80', s.occSkills.every(k => s.skills[k] <= 80 || k === '母语'));
check('武器：只留认识的，徒手总在', s.weapons.includes('徒手') && s.weapons.includes('小刀') && !s.weapons.includes('不存在的枪'));
check('伤害加值 / 体格（力量+体型 115 → 0 / 0）', s.db === '0' && s.build === 0, [s.db, s.build]);
check('伤害加值：力量+体型 130 → +1d4 / 1', C.makeSheet({ attrs: { ...A, STR: 65 } }).db === '1d4');
check('有资产（信用评级查表）', s.wealth && s.wealth.cash > 0 && s.wealth.assets > 0, s.wealth);
check('背景故事十项都在', Object.keys(C.BACKSTORY).every(k => k in s.backstory));
check('职业表：126 个以上（调查员手册 + 规则书），本职技能都能落实成 8 个真技能', Object.keys(C.OCCUPATIONS).length >= 126 && Object.keys(C.OCCUPATIONS).every(k => (r => new Set(r).size === 8 && r.every(x => x in C.SKILLS))(C.resolveOccSkills(k, []))));
check('「格斗(任一)」挑想要的专攻', C.resolveOccSkills('替身演员', ['格斗(刀剑)', '驾驶(船)']).includes('格斗(刀剑)') && C.resolveOccSkills('替身演员', ['驾驶(船)']).includes('驾驶(船)'));
check('角色卡上的简写：图书馆、重机、科学(天文)、操纵(飞行器)', C.canon('图书馆') === '图书馆使用' && C.canon('重机') === '操作重型机械' && C.canon('科学(天文)') === '科学(天文学)' && C.canon('操纵（飞行器）') === '驾驶(飞行器)');
check('1920 年代的卡上没有计算机使用，现代的有', !('计算机使用' in s.skills) && '计算机使用' in C.makeSheet({ attrs: A, era: '现代' }).skills);
check('现代的资产按现代的表', C.wealth(30, '现代').spend === 200 && C.wealth(30, '1920 年代').spend === 10);
// 分点
let threw2 = ''; const tryAlloc = x => { try { C.setAlloc(s, x); return ''; } catch (e) { return e.message; } };
threw2 = tryAlloc({ occ: { 信用评级: 20, 历史: 400 } }); check('本职点超了报错', /超了/.test(threw2), threw2);
threw2 = tryAlloc({ occ: { 信用评级: 20, '射击(手枪)': 10 } }); check('不是本职技能不能用本职点', /不是本职/.test(threw2), threw2);
threw2 = tryAlloc({ occ: { 信用评级: 50 } }); check('信用评级超出职业范围报错', /信用评级/.test(threw2), threw2);
threw2 = tryAlloc({ occ: { 信用评级: 20 }, int: { 克苏鲁神话: 5 } }); check('克苏鲁神话不能加点', /克苏鲁神话/.test(threw2), threw2);
threw2 = tryAlloc({ occ: { 信用评级: 20, 图书馆使用: 70 }, int: { 图书馆使用: 20 } }); check('技能超过 99 报错', /99/.test(threw2), threw2);
threw2 = tryAlloc({ occ: { 信用评级: 20, 图书馆使用: 60, 历史: 50 }, int: { 潜行: 30 } });
check('合法的分点写回卡上', !threw2 && s.skills.图书馆使用 === 80 && s.skills.历史 === 55 && s.skills.潜行 === 50 && s.skills.信用评级 === 20 && s.points.occLeft === 190, [threw2, s.skills.图书馆使用, s.skills.历史, s.points]);
// 快速车卡
const q = C.makeSheet({ name: '阿梨', occupation: '记者', attrs: A, mode: 'quick' });
check('快速车卡：第一个本职技能 70、后面 60', q.skills[q.occSkills[0]] === 70 && q.skills[q.occSkills[1]] === 60, q.occSkills.map(k => k + q.skills[k]));
// 年龄
const old = C.makeSheet({ name: '老人', occupation: '教授', age: 72, attrs: { ...A, aged: false } });
const young = C.makeSheet({ name: '年轻人', occupation: '教授', age: 25, attrs: { ...A, aged: false } });
check('70 多岁：力量 / 体质 / 敏捷一共扣 40、外貌扣 20、移动更慢', (A.STR + A.CON + A.DEX) - (old.attrs.STR + old.attrs.CON + old.attrs.DEX) === 40 && old.attrs.APP === 30 && old.mov < young.mov && old.ageNotes.length > 0, [old.attrs, old.mov, young.mov]);
// 武器伤害：极难成功的贯穿武器 = 最大伤害 + 再掷一次
C.setRng(n => n);
check('.38 左轮普通命中 1d10', C.weaponDamage(s, '.38 左轮').total === 10);
check('.38 左轮极难成功贯穿：10 + 1d10', C.weaponDamage(s, '.38 左轮', { extreme: true }).total === 20);
check('棍棒极难成功（不贯穿）：最大伤害', C.weaponDamage(s, '棍棒', { extreme: true }).total === 6);
C.setRng(n => Math.ceil(n / 2));
check('别名：侦察 → 侦查', C.valueOf(s, '侦察').key === '侦查');
check('属性：灵感 → 智力', C.valueOf(s, '灵感').value === s.attrs.INT);
check('只写「射击」找同类最高的', /^射击/.test(C.valueOf(s, '射击').key));
C.setValue(s, 'hp', '-', 3); check('.st hp-3', s.hp === s.hpMax - 3);
C.setValue(s, '侦查', '=', 80); check('.st 侦查80', s.skills.侦查 === 80);
C.recalc(s); check('.st 改过的技能重算后还在', s.skills.侦查 === 80);
const big = C.damage(s, Math.ceil(s.hpMax / 2));
check('一次伤害 ≥ 最大体力一半算重伤', s.status.includes('重伤') && big.notes.length > 0);
C.damage(s, 99); check('伤害超过最大体力：死亡', s.status.includes('死亡'));

// ---------- 导入模组 ----------
const I = require('../plugins/games/trpg/importer');
const FIX = path.join(__dirname, 'fixtures', 'trpg', 'module.zip');
const importTests = async () => {
  const m = await I.importModule(FIX);
  check('zip：Word 的标题变成 Markdown 标题', /^# 雾港灯塔$/m.test(m.md) && /^## 守秘人信息$/m.test(m.md), m.md.slice(0, 200));
  check('zip：Word 的表格变成 Markdown 表格', m.md.includes('| 看守的日记 | 灯塔二楼 | 侦查 |'));
  check('zip：Word 的列表', m.md.includes('- 酒馆的老渔夫知道一些传说'));
  check('zip：PDF 的文字读出来了', m.md.includes('<!-- 第 1 页 -->') && /〔m\.pdf〕[\s\S]*老汤姆/.test(m.md));
  check('zip：GBK 编码的 txt 也认得', m.md.includes('老渔夫说：海里有东西'));
  check('zip：图片当资料图', m.images.length === 1 && m.images[0].name === 'map.png' && m.images[0].data.length === 100);
  check('模组名取文件名', m.title === 'module');
  check('decode：UTF-8 BOM', I.decode(Buffer.from([0xef, 0xbb, 0xbf, 0xe4, 0xbd, 0xa0])) === '你');
  check('html：去掉脚本、标题变 #', (x => /^# 标题$/m.test(x) && x.includes('正文&') && !x.includes('alert'))(I.html('<script>alert(1)</script><h1>标题</h1><p>正文&amp;</p>').md));
  const secs = I.sections('# 一\n甲\n## 二\n乙\n# 三\n丙');
  check('分小节：按标题', secs.length === 3 && secs[1].title === '二' && secs[1].level === 2 && secs[2].text.includes('丙'), secs);
  check('没有标题的长文：切成几段', I.sections('字'.repeat(10000)).length >= 3);
  const pic = await I.importModule(path.join(__dirname, 'fixtures', 'trpg', 'pic.docx'));
  check('Word 里的图片：在原来的位置插〔资料图〕标记', /旧地图：\n\n〔资料图 image1\.png〕\n\n地图背面/.test(pic.md) && pic.images[0].name === 'image1.png', pic.md);
  const bad = path.join(TMP, 'bad.zip'); fs.writeFileSync(bad, 'not a zip');
  let e1 = ''; try { await I.importModule(bad); } catch (e) { e1 = e.message; }
  check('坏的 zip 报错', !!e1);
};

// ---------- 骰娘指令 ----------
const P = t => C.parse(t);
check('.ra 侦查', P('.ra 侦查').skill === '侦查');
check('。ra（中文句号）也认', P('。ra 聆听').skill === '聆听');
check('.rab2 困难聆听 60', (x => x.bonus === 2 && x.difficulty === 'hard' && x.value === 60 && x.skill === '聆听')(P('.rab2 困难聆听 60')));
check('.rap 侦查 @小克', (x => x.bonus === -1 && x.target === '小克')(P('.rap 侦查 @小克')));
check('.sc 1/1d6', P('.sc 1/1d6').loss === '1/1d6');
check('.st 侦查70 hp-2 san-1d6', JSON.stringify(P('.st 侦查70 hp-2 san-1d6').ops.map(o => o.op + o.amount)) === '["=70","-2","-1d6"]');
check('.r 3d6 力量', (x => x.expr === '3d6' && x.reason === '力量')(P('.r 3d6 力量')));
check('不是指令返回 null', P('我去看看门后面') === null);
C.setRng();

// ---------- Carbon 评审后补的规则 ----------
check('对抗：成功等级高的赢', C.opposed({ level: 'hard', skill: 40, value: 15 }, { level: 'regular', skill: 80, value: 60 }) === 1);
check('对抗：等级一样技能高的赢', C.opposed({ level: 'regular', skill: 40, value: 30 }, { level: 'regular', skill: 60, value: 50 }) === -1);
check('对抗：技能也一样骰子小的赢', C.opposed({ level: 'regular', skill: 50, value: 30 }, { level: 'regular', skill: 50, value: 40 }) === 1);
check('对抗：两边都失败谁也没赢', C.opposed({ level: 'fail', skill: 50, value: 80 }, { level: 'fumble', skill: 50, value: 100 }) === 0);
check('对抗：失败的赢不了成功的', C.opposed({ level: 'fail', skill: 90, value: 95 }, { level: 'regular', skill: 10, value: 9 }) === -1);
{
  const q = C.makeSheet({ occupation: '医生', mode: 'quick', age: 30 });
  const others = C.ATTRS.filter(k => k !== 'EDU').map(k => q.attrs[k]).sort((a, b) => b - a);
  check('快速开始的属性：80/70/60/60/50/50/50/40，职业的关键属性（医生的教育）拿 80', q.attrs.EDU >= 80 && JSON.stringify(others) === '[70,60,60,50,50,50,40]', q.attrs);
  C.setValue(q, '信用评级', '=', 95);
  check('.st 信用评级 会更新资产', q.wealth && q.wealth.level === C.wealth(95, q.era).level && q.wealth.level !== C.wealth(30, q.era).level, q.wealth);
  q.hp = q.hpMax = 12; q.attrs.CON = 50; q.status = [];
  C.setRng(seq([10, 10]));   // 体质检定掷 99：没过
  const w = C.damage(q, 6);
  check('重伤：当场过体质检定，没过就昏迷', q.status.includes('重伤') && q.status.includes('昏迷') && w.notes.join('').includes('体质'), w.notes);
  q.db = '1d4'; C.setRng(seq([4]));
  check('投掷武器加一半伤害加值（掷出来再除以 2）', C.weaponDamage(q, '投石').total === 4 + 2);
  C.setRng();
  check('KP 指令：.w @名字、.show、.combat、.day', (a => a[0].cmd === 'whisper' && a[0].target === '小克' && a[0].text === '你看到影子' && a[1].file === 'map' && a[2].on === false && a[3].cmd === 'day')([P('.w @小克 你看到影子'), P('.show map'), P('.combat off'), P('.day')]));
}

// ---------- 跑一局（假的桌宠，两个 AI 调查员 + 用户，带模组） ----------
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'trpg-'));
const handlers = {}, said = [], notes = [], emitted = [], seen = {};
const fakePet = (id, name, brain) => ({ id, name, alive: true, isMain: id === 'main', avatar: () => null, say: (t) => said.push([name, t]), noteRoom: e => notes.push([name, e]), actAs: async o => { (seen[name] = seen[name] || []).push(o); return brain(o); } });
let kpCalls = 0, kpPlan = null;
const EMPTY = { narration: '', mood: '', checks: [], sanity: [], damage: [], whispers: [], show: [], read: [], combat: false, ask: [], recap: '', newDay: false, memo: '', end: false, epilogue: '' };
const kpBrain = async ({ schema, task }) => {
  if (schema.required.includes('intro')) return { title: '雾港失踪案', intro: '你们收到一封信，说港口的灯塔看守失踪了。', secret: '看守被深潜者带走了。线索：日记、渔夫、地下室。' };
  if (schema.required.includes('occupation')) return { name: '小克', occupation: '作家', age: 30, gender: '女', residence: '', birthplace: '', look: '', ideology: '', people: '', place: '', treasure: '', traits: '', background: '写怪谈的作家', skills: ['侦查', '图书馆使用'], interests: ['神秘学'], weapons: [] };
  if (schema.required.includes('answer')) return { answer: '失败后打 .push 就能孤注一掷。' };
  kpCalls++;
  if (task.includes('必须结束')) return { ...EMPTY, narration: '灯塔熄灭了，一切归于平静。', end: true, epilogue: '调查员们救出了看守。' };
  if (kpPlan) { const r = kpPlan; kpPlan = null; return { ...EMPTY, ...r }; }
  return { ...EMPTY, narration: '你们继续往下走。' };
};
const pcReply = {};   // 名字 → 下一次的回答
const pcBrain = (name, occ, weapons) => async ({ schema }) => {
  if (schema.required.includes('occupation')) return { name: name + '的角色', occupation: occ, age: 28, gender: '', residence: '阿卡姆', birthplace: '', look: '高个子', ideology: '相信科学', people: '', place: '', treasure: '', traits: '', background: `${name}以前当过兵`, skills: ['侦查', '格斗(斗殴)', '射击(手枪)'], interests: ['聆听'], weapons };
  const r = pcReply[name]; pcReply[name] = null;
  return { say: `（${name}握紧手电）我去看看。`, mood: '', to: '', roll: { skill: '侦查', difficulty: '普通', weapon: '', reason: '搜索' }, push: false, ...(r || {}) };
};
const pets = [fakePet('main', '小克', kpBrain), fakePet('p1', '大肥鱼', pcBrain('大肥鱼', '士兵', ['.38 左轮'])), fakePet('p2', '早苗', pcBrain('早苗', '医生', []))];
const sent = [];
const api = {
  dataDir: path.join(TMP, 'data'), syncDir: n => path.join(TMP, 'mem', '_' + n),
  window: () => ({ send: (ch, d) => sent.push(d), isOpen: true }), openWindow: () => ({}),
  pets: { list: () => pets }, on: (ev, fn) => { (handlers[ev] = handlers[ev] || []).push(fn); }, emit: (ev, d) => emitted.push([ev, d]),
  log: () => {}, costOf: () => 0.001, quiet: () => false,
};
const table = require('../plugins/games/trpg/table')(api);
table.setCfg({ perMinute: 60 });
const wait = ms => new Promise(r => setTimeout(r, ms));
const until = async (f, ms = 20000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (f()) return true; await wait(50); } return false; };
const lastKp = () => seen['小克'].at(-1);

(async () => {
  await importTests();
  // 让测试快一点：发言间隔都很短
  const realSet = global.setTimeout; global.setTimeout = (fn, ms, ...a) => realSet(fn, Math.min(ms, 20), ...a);

  // 模组：导入后存进同步文件夹
  const mod = await table.importModule(FIX);
  check('导入模组存进同步文件夹', fs.existsSync(path.join(TMP, 'mem', '_trpg', 'modules', mod.id, 'module.md')) && fs.existsSync(path.join(TMP, 'mem', '_trpg', 'modules', mod.id, 'images', 'map.png')));
  check('模组列表里有它', table.modules().some(m => m.id === mod.id && m.images.includes('map.png') && m.sections >= 3));
  check('窗口能看到模组列表、职业表、技能表', (v => v.modules.length === 1 && v.occupations.length >= 20 && v.skillsList.includes('侦查'))(table.view()));

  let res = table.newGame({ kp: 'main', players: ['p1', 'p2'], userPlays: true, userName: '阿梨', userOcc: '记者', userAge: 24, theme: '雾港', model: 'chat', moduleId: mod.id, sheetMode: 'standard', pcMode: 'self' });
  check('开一局（带模组）', res.ok, res);
  let g = table._game();
  check('用户的调查员已经按标准车卡（记者，本职点 = 教育×4）', g.players[0].id === 'user' && g.players[0].sheet.name === '阿梨' && g.players[0].sheet.points.occ === g.players[0].sheet.attrs.EDU * 4 && g.players[0].sheet.age === 24);
  check('开局通知别的插件她们在忙（peer-talk）', emitted.some(([e, d]) => e === 'peer-talk' && d.state === 'start' && d.pets.includes('main') && d.pets.includes('p2')));
  check('KP 准备好模组', await until(() => g.scenario && g.title === '雾港失踪案'));
  check('KP 准备时拿到了模组全文', seen['小克'][0].content.includes('老汤姆') && seen['小克'][0].task.includes('模组'));
  // 开团前改卡：分点、改背景
  const me = g.players[0].sheet;
  const occ0 = me.occSkills.find(k => k !== '母语'), base0 = me.skills[occ0] - (me.alloc.occ[occ0] || 0) - (me.alloc.int[occ0] || 0);
  res = table.editSheet({ alloc: { occ: { 信用评级: 20, [occ0]: 40 }, int: {} } });
  check('调查员页：分本职点', res.game && me.skills[occ0] === base0 + 40 && me.points.intLeft === me.points.int, [occ0, me.skills[occ0], base0]);
  let e2 = ''; try { table.editSheet({ alloc: { occ: { 信用评级: 20, [occ0]: 9999 } } }); } catch (e) { e2 = e.message; }
  check('调查员页：点数超了报错', /超了/.test(e2), e2);
  table.editSheet({ backstory: { ideology: '真相比命重要' }, background: '小报记者', weapons: ['.38 左轮', '乱写'] });
  check('调查员页：改背景故事、武器', me.backstory.ideology === '真相比命重要' && me.background === '小报记者' && me.weapons.includes('.38 左轮') && !me.weapons.includes('乱写'));
  check('两个 AI 调查员车好卡（名字就是她自己）', await until(() => g.players.slice(1).every(p => p.sheet)) && g.players[1].sheet.name === '大肥鱼' && g.players[1].sheet.occupation === '士兵' && g.players[2].sheet.occupation === '医生');
  check('AI 车卡带了背景故事和武器', g.players[1].sheet.backstory.ideology === '相信科学' && g.players[1].sheet.weapons.includes('.38 左轮'));
  check('第二个车卡的知道队友是谁（尽量互补）', seen['早苗'][0].task.includes('大肥鱼（士兵）'));
  check('车卡锁：大家车好卡后等用户点「车卡完成，开团」', await until(() => g.wait === 'ready') && g.phase === 'prep' && !seen['小克'].some(o => o.schema.required.includes('narration')));
  check('车卡锁：这时候说话会提示去点按钮', /车卡完成/.test(table.userSay('我们出发吧').text || ''));
  res = table.editSheet({ background: '小报记者，胆子大' });
  check('车卡锁：开团前还能改卡', me.background === '小报记者，胆子大');
  table.editSheet({ background: '小报记者' });

  // 第一轮：明骰、暗骰、悄悄话、资料图；只点名大肥鱼
  kpPlan = { narration: '雾很浓。灯塔的门半开着。', checks: [{ who: '大肥鱼', skill: '侦查', difficulty: '普通', bonus: 0, opposed: 0, secret: false, reason: '看门口' }, { who: '阿梨', skill: '聆听', difficulty: '困难', bonus: 0, opposed: 0, secret: false, reason: '听里面' }, { who: '阿梨', skill: '心理学', difficulty: '普通', bonus: 0, opposed: 0, secret: true, reason: '看穿守门人' }],
    whispers: [{ who: '大肥鱼', text: '你闻到一股鱼腥味，只有你注意到。' }], show: ['map'], ask: ['大肥鱼'], memo: '第一幕' };
  pcReply['大肥鱼'] = { say: '早苗，你看这脚印像不像蹼？', to: '早苗', roll: { skill: '', difficulty: '普通', weapon: '', reason: '' } };
  // 直播联动：主播（小克）在直播里还有游戏里的话没说完，跑团先等着；说完了接着跑
  const fire = (ev, d) => (handlers[ev] || []).forEach(f => f(d));
  fire('live:backlog', { n: 1, pet: 'main' });
  table.ready();
  await wait(400);
  check('直播联动：她在直播里还没说完，KP 先不往下讲', !seen['小克'].some(o => o.schema.required.includes('narration')));
  fire('live:backlog', { n: 0, pet: 'main' });
  check('跑团每条记录、局面都广播出去（直播联动用）', emitted.some(([e, d]) => e === 'trpg:state' && d && d.kp === 'main' && d.players.length === 3) && emitted.some(([e, d]) => e === 'trpg:log' && d.entry && d.entry.kind === 'intro'));
  check('KP 开场后等用户', await until(() => g.wait === 'user'));
  const kp1 = seen['小克'].find(o => o.schema.required.includes('narration'));
  check('KP 每轮拿到调查员的卡和模组', kp1.task.includes('大肥鱼（大肥鱼扮演）') && kp1.task.includes('老汤姆') && kp1.task.includes('map.png'));
  check('AI 调查员的检定程序直接掷了', g.log.some(e => e.kind === 'roll' && e.text.includes('大肥鱼的侦查检定')));
  check('用户的明骰等用户掷，暗骰程序掷了', g.pending.length === 1 && g.pending[0].who === 'user' && g.pending[0].difficulty === 'hard' && g.log.some(e => e.hidden && e.text.includes('【暗骰】阿梨的心理学')));
  check('悄悄话只给收到的人看', g.log.some(e => e.kind === 'whisper' && e.to === 'p1') && !table.view().game.log.some(e => e.kind === 'whisper') && !table.view().game.log.some(e => e.hidden));
  check('资料图（KP 写了一半名字也认）', (x => x && x.url && x.url.startsWith('file:'))(table.view().game.log.find(e => e.kind === 'handout')));
  check('被点名的大肥鱼行动，对早苗说话', g.log.some(e => e.kind === 'pc' && e.name === '大肥鱼' && e.text.includes('早苗')));
  check('早苗被叫到，插进来回了一句（AI 之间商量）', g.log.some(e => e.kind === 'pc' && e.name === '早苗'));
  const pfish = seen['大肥鱼'].find(o => o.schema.required.includes('say')), psanae = seen['早苗'].find(o => o.schema.required.includes('say'));
  check('大肥鱼看得到给自己的悄悄话，早苗看不到', pfish.content.includes('鱼腥味') && !psanae.content.includes('鱼腥味'));
  check('暗骰的结果调查员看不到', !pfish.content.includes('暗骰') && !psanae.content.includes('暗骰'), [pfish.content.match(/.*暗骰.*/), psanae.content.match(/.*暗骰.*/)]);
  check('看不到守秘人资料', !JSON.stringify(table.view()).includes('深潜者'));
  // 用户：掷等着的检定、改卡、孤注一掷、花幸运
  res = table.userSay('.ra 聆听');
  check('.ra 聆听 掷掉等着的检定（困难）', res.ok && g.pending.length === 0 && g.log.some(e => e.kind === 'roll' && e.text.includes('阿梨的困难聆听检定（听里面）')));
  res = table.userSay('.st 侦查40');
  check('.st 改卡', res.ok && me.skills.侦查 === 40);
  C.setRng(seq([6, 9]));   // 85：失败
  table.userSay('.ra 侦查');
  check('失败后能孤注一掷 / 花幸运', (x => x && x.skill === '侦查' && x.luckNeed === 45)(table.view().game.lastFail), table.view().game.lastFail);
  C.setRng(seq([1, 2]));   // 10：成功
  table.userAction('push');
  check('孤注一掷重掷', g.log.at(-1).text.includes('孤注一掷：侦查') && g.log.at(-1).success && !g.lastFail);
  let e3 = ''; try { table.userAction('push'); } catch (e) { e3 = e.message; } check('推过一次不能再推', !!e3);
  C.setRng(seq([6, 9])); table.userSay('.ra 侦查'); me.luck = 60;
  table.userAction('luck');
  check('花 45 点幸运把失败变成功', me.luck === 15 && g.log.at(-1).text.includes('花了 45 点幸运'));
  C.setRng(seq([6, 9])); table.userSay('.ra 侦查'); me.luck = 10;
  let e4 = ''; try { table.userAction('luck'); } catch (e) { e4 = e.message; } check('幸运不够报错', /幸运不够/.test(e4));
  C.setRng();
  res = table.userSay('.ra 不存在的技能');
  check('卡上没有的技能：按 0 算失败', res.ok && g.log.at(-1).text.includes('卡上没有'));
  res = table.userSay('.sc 1/1d6 @谁也不是');
  check('@不存在的人报错', !res.ok && /没有叫/.test(res.text));
  res = table.userSay('.dmg .38');
  check('.dmg 武器伤害', res.ok && g.log.at(-1).text.includes('.38 左轮'));

  // 第二轮：战斗 + 理智 + 伤害
  kpPlan = { narration: '地下室里有湿漉漉的脚印，一只鳞片手伸了出来！', combat: true, sanity: [{ who: '阿梨', loss: '1/1d6', reason: '看到鳞片手' }, { who: '早苗', loss: '0/1d3', reason: '' }], damage: [{ who: '大肥鱼', amount: '1d3', reason: '被抓伤' }], read: ['线索'] };
  pcReply['大肥鱼'] = { say: '（开枪）', roll: { skill: '射击(手枪)', difficulty: '普通', weapon: '.38 左轮', reason: '打鳞片手' } };
  const before = kpCalls;
  table.userSay('我推开门，举着煤油灯走进去。');
  check('用户行动后 KP 接着说', await until(() => kpCalls > before && g.log.some(e => e.kind === 'kp' && e.text.includes('鳞片手'))));
  const kpAt = g.log.findIndex(e => e.kind === 'kp' && e.text.includes('鳞片手'));
  const cv = sent.find(v => v.game && v.game.combat && v.game.queue.length === 3);
  const dexOrder = g.players.filter(p => p.sheet).sort((a, b) => b.sheet.attrs.DEX - a.sheet.attrs.DEX).map(p => p.id);
  check('战斗轮：所有人按敏捷排行动顺序（用户在自己的位置）', cv && JSON.stringify(cv.game.queue) === JSON.stringify(dexOrder), [cv && cv.game.queue, dexOrder]);
  check('伤害算进卡里', g.log.some(e => e.text.includes('大肥鱼受伤')) && g.players[1].sheet.hp < g.players[1].sheet.hpMax);
  check('AI 的理智检定直接掷，用户的等着', g.log.some(e => e.text.includes('早苗的理智')) && g.pending.some(x => x.kind === 'san' && x.who === 'user'));
  await until(() => g.wait === 'user');
  const shot = g.log.slice(kpAt).find(e => e.kind === 'roll' && /^大肥鱼的.*射击/.test(e.text));
  check('战斗中大肥鱼开枪：打中了程序掷伤害', dexOrder.indexOf('p1') > dexOrder.indexOf('user') || (shot && (shot.success ? g.log.some(e => e.text.startsWith('大肥鱼的伤害：.38 左轮')) : true)), shot);
  check('战斗中敏捷比用户高的先行动了，低的还没', g.players.filter(p => p.id !== 'user').every(p => g.log.slice(kpAt).some(e => e.kind === 'pc' && e.name === p.sheet.name) === (dexOrder.indexOf(p.id) < dexOrder.indexOf('user'))));
  table.rollPending(0);
  check('点按钮掷理智检定', g.pending.length === 0 && g.log.some(e => e.text.includes('阿梨的理智')));
  // 场外提问：KP 回答，不占行动
  await until(() => g.wait === 'user');
  const kpBefore = kpCalls;
  res = table.userSay('//孤注一掷怎么用？');
  check('场外提问：KP 简短回答，还是等用户行动', res.ok && await until(() => g.log.some(e => e.kind === 'kpooc' && e.text.includes('.push'))) && g.wait === 'user' && kpCalls === kpBefore);
  check('单括号开头是动作，不算场外', (() => { const n = g.log.length; table.userSay('（蹲下看脚印）'); return g.log[n].kind === 'user'; })());
  check('AI 当 KP 时用户不能用 KP 指令', /KP/.test(table.userSay('.combat on').text || ''));
  // 怪物攻击（对抗闪避，输了扣血）、线索板、新的一天
  await until(() => g.wait === 'user');
  kpPlan = { narration: '鳞片手扑向阿梨！', combat: false, checks: [{ who: '阿梨', skill: '闪避', difficulty: '普通', bonus: 0, opposed: 60, secret: false, damage: '1d6', reason: '躲开鳞片手' }], recap: '线索：看守的日记在二楼', newDay: true };
  const k2 = kpCalls; table.skip();
  check('KP 让用户对抗闪避', await until(() => kpCalls > k2 && g.pending.some(x => x.skill === '闪避' && x.damage === '1d6')) && await until(() => g.wait === 'user'));
  check('线索板给大家看', table.view().game.recap.includes('日记在二楼'));
  check('新的一天：每日理智重算', g.day === 2 && g.players.every(p => p.sheet.sanToday === 0) && g.log.some(e => e.kind === 'sys' && e.text.startsWith('第 2 天')));
  const hp0 = g.players[0].sheet.hp;
  C.setRng(seq([10, 10, 2, 1, 3]));   // 阿梨 99 失败，怪物 01 大成功，伤害 1d6=3
  table.rollPending(g.pending.findIndex(x => x.skill === '闪避')); C.setRng();
  check('对抗输了：程序扣血', g.players[0].sheet.hp === Math.max(0, hp0 - 3) && g.log.some(e => e.text.includes('阿梨受伤') && e.text.includes('躲开鳞片手')), g.log.slice(-3).map(e => e.text));
  check('掷完检定后提示「交给 KP」', (x => x.kind === 'roll' && x.who === 'user')(g.log.at(-1)));
  // 成长检定只认成长标记
  const sh = g.players[0].sheet; sh.marks = [];
  table.userSay('.en 侦查');
  check('.en 没有成长标记：不改卡', /没有成长标记|没成功过/.test(g.log.at(-1).text || table.userSay('.en 侦查').text || ''));
  sh.marks = ['侦查']; const sk0 = sh.skills.侦查; C.setRng(seq([99, 5]));
  table.userSay('.en'); C.setRng();
  check('.en 有成长标记：成长写回卡上，标记用掉', sh.skills.侦查 === Math.min(99, sk0 + 5) && !sh.marks.length, [sk0, sh.skills.侦查]);
  table.userSay('.en 侦查 30');
  check('.en 技能 数值：只掷不改卡', g.log.at(-1).text.includes('不改卡') && sh.skills.侦查 === Math.min(99, sk0 + 5));
  // 让 KP 重说：回到上一轮 KP 说话之前
  check('能让 KP 重说', table.view().canRedo);
  table.redo(); g = table._game();
  check('让 KP 重说：上一轮的描述撤掉，KP 重新说', !g.log.some(e => e.text === '鳞片手扑向阿梨！') && await until(() => g.log.some(e => e.kind === 'kp' && e.text === '你们继续往下走。')) && g.players[0].sheet.hp === hp0);
  await until(() => g.wait === 'user');
  // 暂停再继续：重新告诉别的插件她们在忙
  const st0 = emitted.filter(([e, d]) => e === 'peer-talk' && d.state === 'start').length;
  table.pause(true); table.pause(false);
  check('继续时重新发 peer-talk start', emitted.filter(([e, d]) => e === 'peer-talk' && d.state === 'start').length === st0 + 1);
  await until(() => g.wait === 'user');
  check('桌宠头上冒气泡', said.some(([n]) => n === '小克') && said.some(([n]) => n === '大肥鱼'));
  check('她们的日记里记了跑团的事', notes.some(([n, e]) => n === '大肥鱼' && /^跑团/.test(e.topic)));
  check('开团后不能重新分点', (() => { g.round = 3; try { table.editSheet({ alloc: { occ: { 信用评级: 20 } } }); return false; } catch { return true; } })());
  // 记录存盘（会同步）
  const file = path.join(TMP, 'mem', '_trpg', g.id + '.json');
  check('这一局存进同步文件夹', fs.existsSync(file) && JSON.parse(fs.readFileSync(file, 'utf8')).log.length === g.log.length);
  // 用户让 KP 收尾
  g.players[1].sheet.marks = ['侦查'];
  table.end();
  check('KP 下一轮看得到暗骰结果', seen['小克'].some(o => o.content.includes('【暗骰】阿梨的心理学')));
  check('结束：KP 写尾声', await until(() => g.ended && g.epilogue.includes('救出')));
  check('结束后能看到守秘人资料、悄悄话、暗骰', (v => v.includes('深潜者') && v.includes('鱼腥味') && v.includes('【暗骰】'))(JSON.stringify(table.view())));
  check('AI 调查员自动做成长检定', g.log.some(e => e.text.includes('大肥鱼的成长检定')));
  check('结束时每个角色的日记里记一句总结', notes.filter(([, e]) => e.summary).length === 3);
  check('结束通知 peer-talk stop', emitted.some(([e, d]) => e === 'peer-talk' && d.state === 'stop'));
  const md = fs.readFileSync(table.exportMd(g.id), 'utf8');
  check('导出记录成 Markdown（结束后带守秘人资料）', md.startsWith('# 雾港失踪案') && md.includes('## 记录') && md.includes('深潜者') && md.includes('阿梨'));

  // ---------- 用户当 KP，AI 扮演新角色 ----------
  said.length = 0;
  res = table.newGame({ kp: 'user', players: ['main', 'p1'], title: '我的团', pcMode: 'new', sheetMode: 'quick' });
  g = table._game();
  check('用户当 KP：开一局', res.ok && g.kp === 'user' && !g.players.some(p => p.id === 'user'));
  check('用户当 KP：两个 AI 都车好卡后等用户开场', await until(() => g.phase === 'play' && g.wait === 'user' && g.players.every(p => p.sheet)));
  check('扮演新角色：用 AI 起的名字', g.players[1].sheet.name === '大肥鱼的角色' && g.players[1].sheet.player === '大肥鱼');
  check('快速车卡', g.players[1].sheet.mode === 'quick');
  res = table.userSay('.ra 侦查');
  check('用户当 KP 掷检定要 @名字', !res.ok && /@/.test(res.text));
  res = table.userSay('.ra 侦查 @大肥鱼的角色');
  check('.ra 侦查 @名字 用那张卡掷', res.ok && g.log.at(-1).text.includes('大肥鱼的角色的侦查检定'));
  table.userSay('大肥鱼的角色，你听到楼上有脚步声。');
  check('点了名的调查员行动', await until(() => g.log.some(e => e.kind === 'pc' && e.name === '大肥鱼的角色')));
  await until(() => g.wait === 'user');
  check('只有被点名的行动（小克没说话）', !g.log.some(e => e.kind === 'pc' && e.name === '小克'));
  table.userSay('.en 侦查 @大肥鱼的角色');
  check('.en 成长检定', g.log.at(-1).text.includes('成长检定'));
  res = table.userSay('.ra 侦查 @小');
  check('名字只写一个字对不上人（不会乱认）', !res.ok && /没有叫/.test(res.text));
  res = table.userSay('.w @大肥鱼的角色 你觉得背后发冷');
  check('用户当 KP：.w 悄悄话', res.ok && (e => e.kind === 'whisper' && e.to === 'p1')(g.log.at(-1)));
  check('用户当 KP：.show 没有资料图时报错', !table.userSay('.show 地图').ok);
  table.userSay('.combat on');
  check('用户当 KP：.combat on', g.combat === true);
  await until(() => g.wait === 'user');
  table.userSay('怪物冲了过来！');
  const dq = g.players.filter(p => p.id !== 'user').sort((a, b) => b.sheet.attrs.DEX - a.sheet.attrs.DEX).map(p => p.id);
  check('用户当 KP：战斗中按敏捷排', JSON.stringify(g.queue.length ? g.queue : dq) === JSON.stringify(dq) || g.queue.length < 2, [g.queue, dq]);
  await until(() => g.wait === 'user');
  table.userSay('.day');
  check('用户当 KP：.day 过一天', g.day === 2);
  table.end();
  check('用户当 KP 直接结束', g.ended);

  // 删模组
  check('删掉模组', table.removeModule(mod.id) && !table.modules().length);

  // 调查员全倒下了：KP 收尾，不会自己一直说下去
  table.newGame({ kp: 'main', players: ['p1'], userPlays: false });
  g = table._game();
  await until(() => g.phase === 'play' && g.round >= 1);
  g.players[0].sheet.status.push('昏迷');
  check('调查员全倒下：KP 收尾结束这局', await until(() => g.ended) && g.epilogue.includes('救出'));

  // 重新打开：上次没跑完的接着跑
  table.newGame({ kp: 'main', players: ['p1'], userPlays: false });
  const id = table._game().id;
  await until(() => table._game().scenario);
  const t2 = require('../plugins/games/trpg/table')(api);
  check('重开程序后接着上次没跑完的那局（先暂停）', t2._game() && t2._game().id === id && t2.view().paused);
  table.end(); t2.pause(true);
  global.setTimeout = realSet;
  await wait(300);
  fs.rmSync(TMP, { recursive: true, force: true });
  console.log(failed ? `\n${failed} 项失败` : '\n全部通过');
  process.exit(failed ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
