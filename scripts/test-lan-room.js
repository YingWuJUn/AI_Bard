// 联机聊天室：两台「电脑」（两份假的插件接口 + 两个真的联机房间实例）在本机上连起来聊。
// 用假的模型（每个角色说固定的话），不要 Electron。node scripts/test-lan-room.js
const fs = require('fs'), path = require('path'), os = require('os');
const { Lan } = require('../src/core/lan');
const makeRoom = require('../plugins/family/multi-pet/room');
const wire = require('../plugins/family/multi-pet/room-wire');
let failed = 0; const check = (name, ok, extra) => { console.log((ok ? '通过 ' : '失败 ') + name + (ok || extra === undefined ? '' : `：${JSON.stringify(extra)}`)); if (!ok) failed++; };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const until = async (fn, ms = 8000) => { const t = Date.now(); while (Date.now() - t < ms) { if (await fn()) return true; await sleep(30); } return false; };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lan-room-'));
const PNG = 'data:image/png;base64,iVBORw0KGgo=';

// 一台假电脑：几个假角色（roomTalk 按 script 回话）、一个假窗口（记下最后一次发给窗口的内容）
function computer(name, petDefs) {
  const dir = path.join(tmp, name), handlers = {}, sent = [];
  const lan = new Lan({ file: path.join(dir + '-lan.json'), name, port: 0, discPort: 47398, pollMs: 300, retryMs: 30 });
  const pets = petDefs.map(([id, pname]) => ({
    id, name: pname, isMain: id === 'main', alive: true, visible: true, notes: [], said: [], calls: [], script: null,
    avatar: () => 'file:///x.png', avatarData: () => PNG, bounds: () => null, character: () => ({ id: 'pack-' + id }), hide() {}, show() {},
    noteRoom(e) { this.notes.push(e); }, say(t) { this.said.push(t); },
    async roomTalk(o) { this.calls.push(o); const r = this.script ? this.script(o, this.calls.length) : null; return r === undefined ? null : r; },
  }));
  const api = {
    id: 'multi-pet', lan, dataDir: path.join(dir, 'data'), syncDir: n => path.join(dir, 'memory', '_' + n), log() {}, costOf: () => 0,
    on: (ev, fn) => { (handlers[ev] = handlers[ev] || []).push(fn); }, emit: (ev, d) => { for (const fn of handlers[ev] || []) fn(d); },
    pets: { list: () => pets, get: id => pets.find(p => p.id === id) || null },
    window: () => ({ send: (ch, d) => { if (ch === 'room') sent.push(d); }, bounds: () => null }), openWindow() {},
  };
  const room = makeRoom(api);
  return { name, lan, pets, room, api, pet: id => pets.find(p => p.id === id), view: () => room.view(), rooms: () => path.join(dir, 'memory', '_rooms') };
}
const talk = text => (o, n) => ({ say: `${text}${n}`, mood: 'happy', next: '' });

(async () => {
  // ---------- 传的消息的格式 ----------
  check('加入方发来的：只收 user / say，文字去掉控制字符、有长度上限', JSON.stringify(wire.check({ t: 'say', topic: 'abc1', pet: 'main', text: ' 你\u0001好 ', mood: 'happy', next: '', junk: 1 }, 'guest')) === '{"t":"say","topic":"abc1","pet":"main","text":"你好","mood":"happy"}' && wire.check({ t: 'say', pet: 'main', text: '没写是哪个话题的' }, 'guest') === null
    && !wire.check({ t: 'say', pet: '../x', text: 'a' }, 'guest') && !wire.check({ t: 'say', pet: 'main', text: 'x'.repeat(601) }, 'guest') && !wire.check({ t: 'user', text: '   ' }, 'guest') && !wire.check({ t: 'state', cast: [], thinking: [] }, 'guest'));
  const goodState = { t: 'state', paused: false, thinking: [], cast: [{ id: 'main', name: '小克' }], scan: { min: 1, max: 2 }, topic: { id: 'abc', title: 't', started: 1, ended: false, summary: '', moderator: 'main', participants: ['main', 'r:g1:main'], messages: [{ i: 0, t: 1, who: 'u:h1', name: '房主', text: '话题：t' }, { i: 1, t: 2, who: 'r:g1:main', name: '早苗', text: '嗯' }] } };
  check('房主发来的：整份话题逐项检查，编号要递增', !!wire.check(goodState, 'host') && !wire.check(goodState, 'guest') && !wire.check({ ...goodState, topic: { ...goodState.topic, messages: [goodState.topic.messages[1], goodState.topic.messages[0]] } }, 'host')
    && !wire.check({ ...goodState, topic: { ...goodState.topic, moderator: 'a b' } }, 'host') && !wire.check({ ...goodState, topic: { ...goodState.topic, messages: [{ i: 0, t: 1, who: '<img>', name: 'x', text: 'y' }] } }, 'host')
    && !wire.check({ ...goodState, topic: { ...goodState.topic, messages: Array.from({ length: 301 }, (_, i) => ({ i, t: 1, who: 'main', name: 'x', text: 'y' })) } }, 'host') && wire.check({ ...goodState, topic: null }, 'host').topic === null);

  const H = computer('房主', [['main', '小克'], ['p1', '早苗']]), G = computer('阿明', [['main', '小克'], ['p2', '灵梦']]);
  H.room.setCfg({ scanMin: 1, scanMax: 1, perMinute: 60, minTurns: 50, maxTurns: 60 }); G.room.setCfg({ scanMin: 1, scanMax: 1 });
  const st = await H.lan.open();
  await G.lan.join({ address: '127.0.0.1', port: st.port, code: st.code });
  check('进了房间，双方都把自己桌面上的角色报出来（带小头像）', await until(() => H.lan.members().length === 2 && H.lan.members()[1].pets.length === 2 && G.lan.members().find(m => m.host) && G.lan.members().find(m => m.host).pets.length === 2) && H.lan.members()[1].pets[0].avatar === PNG);
  const gid = G.lan.me.id, hid = H.lan.me.id, rMain = `r:${gid}:main`, rP2 = `r:${gid}:p2`;
  let v = H.view();
  check('房主的聊天室里看得到别的电脑带来的角色；重名的带上主人的名字', v.pets.length === 4 && v.pets.find(p => p.id === rMain).name === '小克（阿明）' && v.pets.find(p => p.id === rP2).name === '灵梦' && v.pets.find(p => p.id === rP2).remote && v.lan.role === 'host' && v.lan.computers === 2, v.pets.map(p => p.name));
  check('加入方不能自己开话题、暂停、收尾', /房主/.test(G.room.newTopic({}).text) && /房主/.test(G.room.pause(true).text) && /房主/.test(G.room.end().text));

  // ---------- 开聊 ----------
  for (const p of H.pets) p.script = talk(p.name + '说');
  G.pet('main').script = talk('阿明家小克说'); G.pet('p2').script = () => ({ pass: true });
  H.room.userSay('聊聊猫');
  check('房主开话题：参加的有两边的四个角色，主持者是房主这边的', H.view().topic.participants.join() === ['main', 'p1', rMain, rP2].join() && H.view().topic.moderator === 'main');
  check('加入方看到同一个话题；房主说的话在加入方那边显示成房主的名字', await until(() => { const t = G.view().topic; return t && t.title === '聊聊猫' && t.messages[0].who === 'u:' + hid && t.messages[0].name === '房主'; }), G.view().topic);
  check('加入方带来的角色用自己电脑上的模型接话，发到房主的聊天室里', await until(() => H.view().topic.messages.some(m => m.who === rMain)) && H.view().topic.messages.find(m => m.who === rMain).name === '小克（阿明）' && /^阿明家小克说/.test(H.view().topic.messages.find(m => m.who === rMain).text));
  check('有别的电脑在的话题：两边的角色接话时都标成联机（不带自己的重点记忆）', await until(() => G.pet('main').calls.length > 0 && H.pet('main').calls.length > 0) && G.pet('main').calls.every(c => c.shared === true) && H.pet('main').calls.filter(c => c.topic === H.view().topic.title).every(c => c.shared === true), [G.pet('main').calls.map(c => c.shared), H.pet('main').calls.map(c => c.shared)]);
  check('她在自己那台电脑的桌面上说出来（房主收下了才说）', await until(() => G.pet('main').said.length > 0) && H.pet('main').said.every(t => !/阿明家/.test(t)));
  check('不想说的可以不说（灵梦一直没开口）', G.pet('p2').calls.length > 0 && !H.view().topic.messages.some(m => m.who === rP2));
  const call = G.pet('main').calls[0];
  check('加入方的角色看到的记录里：自己的话标着 me，房主是有名字的人不是「用户」，参加者是房间里的名字', call.participants.join() === '小克,早苗,小克（阿明）,灵梦' && call.transcript[0].name === '房主' && call.moderator === false && call.canPass === true, call);
  check('房主这边的角色把别的电脑的发言记进自己的日记', await until(() => H.pet('p1').notes.some(n => n.name === '小克（阿明）' && /阿明家小克说/.test(n.content))));
  check('加入方的角色把这场聊天记进自己电脑上的日记（自己说的标着 mine）', await until(() => G.pet('main').notes.some(n => n.mine && /阿明家小克说/.test(n.content)) && G.pet('p2').notes.some(n => n.name === '小克' && /小克说/.test(n.content)) && G.pet('p2').notes.some(n => n.name === '房主')));
  check('加入方窗口里：自己带来的角色靠右，别人的靠左，都有头像', G.view().pets.find(p => p.id === rMain).side === 'right' && G.view().pets.find(p => p.id === 'main').side === 'left' && (() => { const t = G.view().topic, m = t.messages.find(x => x.who === 'main'); return t.avatars[m.av] === PNG && !('avatar' in m) && t.avatars.length <= new Set(t.messages.map(x => x.who)).size; })() && G.view().lan.host === '房主');

  // 加入方那边的人说话；点到名的一定接
  const before = G.pet('p2').calls.length; G.pet('p2').script = (o) => (o.canPass ? { pass: true } : { say: '灵梦被叫到了', mood: 'happy', next: '早苗' });
  G.room.userSay('灵梦你怎么看');
  check('加入方的人说的话进了房主的话题，带着他的名字', await until(() => H.view().topic.messages.some(m => m.who === 'u:' + gid && m.name === '阿明' && m.text === '灵梦你怎么看')));
  check('房主这边的角色日记里记的是「阿明」说的', await until(() => H.pet('main').notes.some(n => n.name === '阿明' && n.content === '灵梦你怎么看')));
  check('被点名的角色一定接话；在她自己电脑上，主人的话算「用户」', await until(() => H.view().topic.messages.some(m => m.who === rP2 && m.text === '灵梦被叫到了')) && G.pet('p2').calls.slice(before).some(c => c.canPass === false && c.transcript.some(x => x.name === '用户' && x.text === '灵梦你怎么看')));
  check('加入方窗口里，自己说的话记成自己（u:自己的电脑）', G.view().topic.messages.some(m => m.who === G.view().lan.me && m.text === '灵梦你怎么看'));

  // ---------- 房主这边的规矩对别的电脑一样管用 ----------
  H.room.pause(true); await until(() => G.view().paused === true);
  const n0 = H.view().topic.messages.length;
  await G.lan.send('room', { t: 'say', pet: 'main', text: '暂停时硬塞一句' }); await sleep(200);
  check('暂停的时候别的电脑发来的话不收', H.view().topic.messages.length === n0 && G.view().paused === true);
  for (const p of [...H.pets, ...G.pets]) p.script = () => ({ pass: true });   // 大家先都别说话，下面一句一句手动发
  H.room.pause(false); H.room.userSay('接着聊'); await sleep(100);
  const n1 = H.view().topic.messages.length;
  const tid = H.view().topic.id;
  await G.lan.send('room', { t: 'say', topic: 'zzz' + tid.slice(3), pet: 'main', text: '接着别的话题想的' });
  await G.lan.send('room', { t: 'say', topic: tid, pet: 'main', text: '第一句' }); await G.lan.send('room', { t: 'say', topic: tid, pet: 'main', text: '自己接自己' });
  await G.lan.send('room', { t: 'say', topic: tid, pet: 'nobody', text: '不是它带来的角色' }); await sleep(200);
  const tail = H.view().topic.messages.slice(n1).map(m => m.text);
  check('不能连着自己接自己的话；没报过的角色不收；接着别的话题想的不收', tail.join() === '第一句', tail);
  H.room.setCfg({ perMinute: 1 });
  await G.lan.send('room', { t: 'say', pet: 'p2', text: '超过每分钟上限' }); await sleep(200);
  check('每分钟句数上限对别的电脑一样算', !H.view().topic.messages.some(m => m.text === '超过每分钟上限'));
  H.room.setCfg({ perMinute: 60 });

  // ---------- 有人离开、话题结束 ----------
  G.room.setCfg({ absent: ['p2'] });
  check('加入方把一个角色勾掉：房主的话题里她离开了，记录里说一声', await until(() => !H.view().topic.participants.includes(rP2) && H.view().topic.messages.some(m => m.system && /灵梦离开了聊天室/.test(m.text))), H.view().topic.participants);
  H.pet('main').script = () => ({ say: '今天就到这', mood: 'happy', end: true, summary: '聊了猫' });
  H.room.end();
  check('主持者收尾：加入方也看到话题结束和总结', await until(() => { const t = G.view().topic; return t && t.ended && t.summary === '聊了猫'; }));
  const copyId = 'L' + H.lan.me.id.replace(/[^\w]/g, '').slice(0, 12) + '_' + H.view().topic.id, copy = path.join(G.rooms(), copyId + '.json');
  check('聊完了加入方那台电脑上也存一份记录（以后能翻），总结记进她的日记', await until(() => fs.existsSync(copy)) && JSON.parse(fs.readFileSync(copy, 'utf8')).messages.some(m => m.who === 'user' && m.text === '灵梦你怎么看') && G.pet('main').notes.some(n => n.summary && n.content === '聊了猫') && G.view().archive.some(a => a.id === copyId));

  // 别的电脑上的人灌水：一分钟最多收 12 句（话题已经结束，第一句会开一个新话题）
  for (let i = 0; i < 20; i++) await G.lan.send('room', { t: 'user', text: '灌水' + i });
  await sleep(200);
  const flood = H.view().topic.messages.filter(m => /灌水\d/.test(m.text)).length;
  check('别的电脑上的人一分钟最多说 12 句，多的不收（也不进这边角色的日记）', flood >= 8 && flood <= 12 && /^话题：灌水0$/.test(H.view().topic.messages[0].text) && H.pet('main').notes.filter(n => /灌水/.test(n.content || '')).length <= 12, flood);

  G.lan.leave();
  await until(() => H.lan.members().length === 1);
  {
    // 只是看着的电脑（不带角色、不说话）：房主这边的角色接话时也不带重点记忆；它进来之前说的话不发给它
    for (const p of [...H.pets]) { p.script = talk(p.name + '私下说'); p.calls.length = 0; }
    H.room.newTopic({ title: '没人看着的时候' });
    await until(() => H.view().topic.messages.filter(m => !m.system && m.who !== 'user').length >= 2, 6000);
    const before = H.view().topic.messages.filter(m => m.priv).map(m => m.text);
    check('没有别的电脑时：带着重点记忆接话，这些话标成只在这台电脑上', before.length >= 2 && H.pets.some(p => p.calls.some(c => c.shared === false)), before);
    let slow = null; H.pet('main').script = () => new Promise(r => { slow = () => r({ say: '带着记忆想到一半的话', mood: 'happy', next: '' }); });
    H.pet('p1').script = () => ({ pass: true });
    await until(() => !!slow, 6000);
    const W = computer('旁听', []);
    await W.lan.join({ address: '127.0.0.1', port: st.port, code: H.lan.code });
    await until(() => H.lan.members().length === 2 && !!W.view().topic);
    H.pet('main').calls.length = 0; H.pet('main').script = talk('有人看着时说');
    slow();
    check('想到一半有电脑进来：那句带着记忆想的话不说出去，重新想一句（这次不带重点记忆）', await until(() => H.view().topic.messages.some(m => /有人看着时说/.test(m.text)), 6000) && !H.view().topic.messages.some(m => /想到一半/.test(m.text)) && H.pet('main').calls.every(c => c.shared === true), H.pet('main').calls.map(c => c.shared));
    const call = H.pet('main').calls[0];
    check('重新想的时候，上下文里没有之前私下说的话', !!call && !call.transcript.some(x => /私下说/.test(x.text)), call && call.transcript);
    check('旁听的电脑：看得到进来以后说的，看不到进来之前说的', await until(() => (W.view().topic.messages || []).some(m => /有人看着时说/.test(m.text)), 6000) && !W.view().topic.messages.some(m => /私下说|想到一半/.test(m.text)), W.view().topic.messages.map(m => m.text));
    W.lan.leave(); await until(() => H.lan.members().length === 1);
    H.room.pause(true);
  }
  check('离开房间：加入方回到自己的聊天室，房主那边少了他带来的角色', await until(() => H.view().pets.length === 2) && G.view().lan === null && G.view().topic === null && G.view().pets.length === 2);
  G.room.setCfg({ absent: [] });
  check('离开以后可以照常在自己这边开话题', G.room.newTopic({ title: '自己聊' }).ok === true && G.view().topic.participants.join() === 'main,p2' || (console.log(G.view().topic), false));
  H.lan.close();
  check('关了房间，房主的聊天室照常', H.view().lan === null && H.room.newTopic({ title: '关了以后' }).ok === true);

  fs.rmSync(tmp, { recursive: true, force: true });
  console.log(failed ? `\n${failed} 项失败` : '\n全部通过');
  process.exit(failed ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
