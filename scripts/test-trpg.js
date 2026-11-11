// 跑团插件的回归测试：骰子和 COC7 规则（固定骰子），再用假的桌宠句柄跑完一局（不开 Electron）。
// node scripts/test-trpg.js
const fs = require('fs'), path = require('path'), os = require('os');
const C = require('../plugins/trpg/coc7');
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

// ---------- 车卡 ----------
C.setRng(n => Math.ceil(n / 2));
const s = C.makeSheet({ name: '小克', occupation: '吟游诗人', interests: ['神秘学', '潜行', '乱写的技能'] });
check('HP = (体质+体型)/10', s.hp === Math.floor((s.attrs.CON + s.attrs.SIZ) / 10));
check('SAN = 意志', s.san === s.attrs.POW);
check('闪避 = 敏捷/2', s.skills.闪避 === Math.floor(s.attrs.DEX / 2));
check('母语 = 教育', s.skills.母语 === s.attrs.EDU);
check('本职第一技能 70', s.skills.表演 === 70);
check('兴趣技能 50', s.skills.神秘学 === 50);
check('不认识的技能不加进卡', !('乱写的技能' in s.skills));
check('别名：侦察 → 侦查', C.valueOf(s, '侦察').key === '侦查');
check('属性：灵感 → 智力', C.valueOf(s, '灵感').value === s.attrs.INT);
check('只写「射击」找同类最高的', /^射击/.test(C.valueOf(s, '射击').key));
C.setValue(s, 'hp', '-', 3); check('.st hp-3', s.hp === s.hpMax - 3);
C.setValue(s, '侦查', '=', 80); check('.st 侦查80', s.skills.侦查 === 80);
const big = C.damage(s, Math.ceil(s.hpMax / 2));
check('一次伤害 ≥ 最大体力一半算重伤', s.status.includes('重伤') && big.notes.length > 0);
C.damage(s, 99); check('伤害超过最大体力：死亡', s.status.includes('死亡'));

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

// ---------- 跑一局（假的桌宠） ----------
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'trpg-'));
const handlers = {}, said = [], notes = [], emitted = [];
const fakePet = (id, name, brain) => ({ id, name, alive: true, isMain: id === 'main', avatar: () => null, say: (t) => said.push([name, t]), noteRoom: e => notes.push([name, e]), actAs: brain });
let kpCalls = 0;
const kpBrain = async ({ schema, task }) => {
  if (schema.required.includes('intro')) return { title: '雾港失踪案', intro: '你们收到一封信，说港口的灯塔看守失踪了。', secret: '看守被深潜者带走了。线索：日记、渔夫、地下室。' };
  if (schema.required.includes('occupation')) return { occupation: '作家', age: 30, background: '写怪谈的作家', skills: ['侦查', '图书馆使用'], interests: ['神秘学'] };
  kpCalls++;
  if (task.includes('必须结束')) return { narration: '灯塔熄灭了，一切归于平静。', mood: '', checks: [], sanity: [], damage: [], ask: [], memo: '', end: true, epilogue: '调查员们救出了看守。' };
  if (kpCalls === 1) return { narration: '雾很浓。灯塔的门半开着。', mood: '', checks: [{ who: '大肥鱼', skill: '侦查', difficulty: '普通', bonus: 0, reason: '看门口' }, { who: '阿梨', skill: '聆听', difficulty: '困难', bonus: 0, reason: '听里面' }], sanity: [], damage: [], ask: ['大肥鱼', '阿梨'], memo: '第一幕', end: false, epilogue: '' };
  if (kpCalls === 2) return { narration: '地下室里有湿漉漉的脚印，一只鳞片手伸了出来！', mood: '', checks: [], sanity: [{ who: '阿梨', loss: '1/1d6', reason: '看到鳞片手' }, { who: '大肥鱼', loss: '0/1d3', reason: '' }], damage: [{ who: '大肥鱼', amount: '1d3', reason: '被抓伤' }], ask: [], memo: '第二幕', end: false, epilogue: '' };
  return { narration: '你们继续往下走。', mood: '', checks: [], sanity: [], damage: [], ask: [], memo: '', end: false, epilogue: '' };
};
const pcBrain = name => async ({ schema }) => {
  if (schema.required.includes('occupation')) return { occupation: '退伍军人', age: 28, background: `${name}以前当过兵`, skills: ['侦查', '格斗(斗殴)'], interests: ['聆听'] };
  return { say: `（${name}握紧手电）我去看看。`, mood: '', roll: { skill: '侦查', difficulty: '普通', reason: '搜索' } };
};
const pets = [fakePet('main', '小克', kpBrain), fakePet('p1', '大肥鱼', pcBrain('大肥鱼'))];
const sent = [];
const api = {
  dataDir: path.join(TMP, 'data'), syncDir: n => path.join(TMP, 'mem', '_' + n),
  window: () => ({ send: (ch, d) => sent.push(d), isOpen: true }), openWindow: () => ({}),
  pets: { list: () => pets }, on: (ev, fn) => { (handlers[ev] = handlers[ev] || []).push(fn); }, emit: (ev, d) => emitted.push([ev, d]),
  log: () => {}, costOf: () => 0.001, quiet: () => false,
};
const table = require('../plugins/trpg/table')(api);
table.setCfg({ perMinute: 60 });
const wait = ms => new Promise(r => setTimeout(r, ms));
const until = async (f, ms = 20000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (f()) return true; await wait(50); } return false; };

(async () => {
  // 让测试快一点：发言间隔都很短
  const realSet = global.setTimeout; global.setTimeout = (fn, ms, ...a) => realSet(fn, Math.min(ms, 20), ...a);
  let res = table.newGame({ kp: 'main', players: ['p1'], userPlays: true, userName: '阿梨', userOcc: '记者', theme: '雾港', model: 'chat' });
  check('开一局', res.ok, res);
  let g = table._game();
  check('用户的调查员已经车好卡', g.players[0].id === 'user' && g.players[0].sheet.name === '阿梨' && g.players[0].sheet.skills.图书馆使用 === 70);
  check('开局通知别的插件她们在忙（peer-talk）', emitted.some(([e, d]) => e === 'peer-talk' && d.state === 'start' && d.pets.includes('main')));
  check('KP 准备好模组', await until(() => g.scenario && g.title === '雾港失踪案'));
  check('AI 调查员车好卡（名字就是她自己）', await until(() => g.players[1].sheet && g.players[1].sheet.name === '大肥鱼' && g.players[1].sheet.occupation === '退伍军人'));
  check('KP 开场后等用户', await until(() => g.wait === 'user'));
  check('AI 调查员的检定程序直接掷了', g.log.some(e => e.kind === 'roll' && e.text.includes('大肥鱼的侦查检定')));
  check('用户的检定等用户掷', g.pending.length === 1 && g.pending[0].who === 'user' && g.pending[0].difficulty === 'hard');
  check('AI 调查员轮到自己时行动并主动检定', g.log.some(e => e.kind === 'pc' && e.name === '大肥鱼') && g.log.filter(e => e.kind === 'roll' && e.text.includes('大肥鱼的侦查')).length >= 2);
  check('看不到守秘人资料', !JSON.stringify(table.view()).includes('深潜者'));
  // 用户用指令掷等着的检定：用 KP 定的「困难」
  res = table.userSay('.ra 聆听');
  check('.ra 聆听 掷掉等着的检定（困难）', res.ok && g.pending.length === 0 && g.log.some(e => e.kind === 'roll' && e.text.includes('阿梨的困难聆听检定（听里面）')));
  res = table.userSay('.st 侦查75');
  check('.st 改卡', res.ok && g.players[0].sheet.skills.侦查 === 75);
  res = table.userSay('.ra 不存在的技能');
  check('卡上没有的技能：按 0 算失败', res.ok && g.log.at(-1).text.includes('卡上没有'));
  res = table.userSay('.sc 1/1d6 @谁也不是');
  check('@不存在的人报错', !res.ok && /没有叫/.test(res.text));
  const before = kpCalls;
  table.userSay('我推开门，举着煤油灯走进去。');
  check('用户行动后 KP 接着说', await until(() => kpCalls > before && g.log.some(e => e.kind === 'kp' && e.text.includes('鳞片手'))));
  check('伤害算进卡里', g.log.some(e => e.text.includes('大肥鱼受伤')) && g.players[1].sheet.hp < g.players[1].sheet.hpMax);
  check('AI 的理智检定直接掷，用户的等着', g.log.some(e => e.text.includes('大肥鱼的理智')) && g.pending.some(x => x.kind === 'san' && x.who === 'user'));
  await until(() => g.wait === 'user');
  table.rollPending(0);
  check('点按钮掷理智检定', g.pending.length === 0 && g.log.some(e => e.text.includes('阿梨的理智')));
  check('桌宠头上冒气泡', said.some(([n]) => n === '小克') && said.some(([n]) => n === '大肥鱼'));
  check('她们的日记里记了跑团的事', notes.some(([n, e]) => n === '大肥鱼' && /^跑团/.test(e.topic)));
  // 记录存盘（会同步）
  const file = path.join(TMP, 'mem', '_trpg', g.id + '.json');
  check('这一局存进同步文件夹', fs.existsSync(file) && JSON.parse(fs.readFileSync(file, 'utf8')).log.length === g.log.length);
  // 用户让 KP 收尾
  table.end();
  check('结束：KP 写尾声', await until(() => g.ended && g.epilogue.includes('救出')));
  check('结束后能看到守秘人资料', JSON.stringify(table.view()).includes('深潜者'));
  check('结束时每个角色的日记里记一句总结', notes.filter(([, e]) => e.summary).length === 2);
  check('结束通知 peer-talk stop', emitted.some(([e, d]) => e === 'peer-talk' && d.state === 'stop'));

  // ---------- 用户当 KP ----------
  said.length = 0;
  res = table.newGame({ kp: 'user', players: ['main', 'p1'], title: '我的团' });
  g = table._game();
  check('用户当 KP：开一局', res.ok && g.kp === 'user' && !g.players.some(p => p.id === 'user'));
  check('用户当 KP：两个 AI 都车好卡后等用户开场', await until(() => g.phase === 'play' && g.wait === 'user' && g.players.every(p => p.sheet)));
  res = table.userSay('.ra 侦查');
  check('用户当 KP 掷检定要 @名字', !res.ok && /@/.test(res.text));
  res = table.userSay('.ra 侦查 @小克');
  check('.ra 侦查 @小克 用小克的卡掷', res.ok && g.log.at(-1).text.includes('小克的侦查检定'));
  table.userSay('大肥鱼，你听到楼上有脚步声。');
  check('点了名的调查员行动', await until(() => g.log.some(e => e.kind === 'pc' && e.name === '大肥鱼')));
  await until(() => g.wait === 'user');
  check('只有被点名的行动（小克没说话）', !g.log.some(e => e.kind === 'pc' && e.name === '小克'));
  table.end();
  check('用户当 KP 直接结束', g.ended);

  // 重新打开：上次没跑完的接着跑
  table.newGame({ kp: 'main', players: ['p1'], userPlays: false });
  const id = table._game().id;
  await until(() => table._game().scenario);
  const t2 = require('../plugins/trpg/table')(api);
  check('重开程序后接着上次没跑完的那局（先暂停）', t2._game() && t2._game().id === id && t2.view().paused);
  table.end(); t2.pause(true);
  global.setTimeout = realSet;
  await wait(300);
  fs.rmSync(TMP, { recursive: true, force: true });
  console.log(failed ? `\n${failed} 项失败` : '\n全部通过');
  process.exit(failed ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
