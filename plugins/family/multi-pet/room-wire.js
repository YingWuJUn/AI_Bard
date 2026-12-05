// 联机聊天室在电脑之间传的消息：格式检查。别的电脑发来的东西先过这里，不像样的整条不要。
// 三种消息（频道 'room'）：
//   加入方 → 房主   { t: 'user', text }                      那台电脑上的人说了一句
//   加入方 → 房主   { t: 'say', topic, pet, text, mood?, next? }    它带来的角色说了一句（topic：它是接着哪个话题想的）
//   房主 → 加入方   { t: 'state', topic, cast, paused, thinking, scan }   现在的话题（整份）
const MAX_TEXT = 600, MAX_MESSAGES = 300, MAX_CAST = 80;
const ID = /^[\w-]{1,48}$/, WHO = /^(user|u:[\w-]{1,48}|r:[\w-]{1,48}:[\w-]{1,48}|[\w-]{1,48})$/;
const isObj = x => !!x && typeof x === 'object' && !Array.isArray(x);
// 一段话：去掉控制字符（换行留着），掐头去尾，太长或者空的不要
const text = (s, max = MAX_TEXT) => { if (typeof s !== 'string' || s.length > max * 2) return null; const t = s.replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, '').trim(); return t && t.length <= max ? t : null; };
const short = (s, max) => (typeof s === 'string' && s.length <= max ? s.replace(/[\u0000-\u001f\u007f]/g, '').trim() : null);
const rid = (computer, pet) => `r:${computer}:${pet}`;
const isRemote = id => typeof id === 'string' && id.startsWith('r:');
// 别的电脑带来的角色和这边的重名了：名字后面带上主人的名字。两段都截短，拼出来不超过名字的上限（60 字），不然对方会因为一个名字太长拒收整份话题
const farName = (name, owner, k = 1) => `${String(name).slice(0, 30)}（${String(owner).slice(0, 20)}${k > 1 ? k : ''}）`;

// from：这条消息是谁发的，'guest'（我是房主，加入方发来的）或 'host'（我在别人的房间里，房主发来的）
function check(d, from) {
  if (!isObj(d)) return null;
  if (from === 'guest') {
    const t = text(d.text); if (!t) return null;
    if (d.t === 'user') return { t: 'user', text: t };
    if (d.t !== 'say' || typeof d.pet !== 'string' || !ID.test(d.pet) || typeof d.topic !== 'string' || !/^\w{1,24}$/.test(d.topic)) return null;
    const out = { t: 'say', topic: d.topic, pet: d.pet, text: t };
    if (d.mood !== undefined) { const m = short(d.mood, 24); if (m === null) return null; if (m) out.mood = m; }
    if (d.next !== undefined) { const n = short(d.next, 60); if (n === null) return null; if (n) out.next = n; }
    return out;
  }
  if (from !== 'host' || d.t !== 'state') return null;
  const cast = Array.isArray(d.cast) && d.cast.length <= MAX_CAST ? d.cast.map(c => (isObj(c) && typeof c.id === 'string' && WHO.test(c.id) && short(c.name, 60) ? { id: c.id, name: short(c.name, 60) } : null)) : null;
  if (!cast || cast.includes(null)) return null;
  const thinking = Array.isArray(d.thinking) && d.thinking.length <= 20 ? d.thinking.map(n => short(n, 60)) : null;
  if (!thinking || thinking.some(n => !n)) return null;
  const num = (x, lo, hi) => (typeof x === 'number' && Number.isFinite(x) ? Math.min(hi, Math.max(lo, x)) : lo);
  const out = { t: 'state', paused: !!d.paused, thinking, cast, scan: { min: num(isObj(d.scan) ? d.scan.min : 0, 1, 3600), max: num(isObj(d.scan) ? d.scan.max : 0, 1, 3600) }, topic: null };
  if (d.topic === null || d.topic === undefined) return out;
  const t = d.topic;
  if (!isObj(t) || typeof t.id !== 'string' || !/^\w{1,24}$/.test(t.id) || typeof t.started !== 'number' || !Number.isFinite(t.started)) return null;
  if (typeof t.title !== 'string' || t.title.length > 80 || typeof t.summary !== 'string' || t.summary.length > MAX_TEXT * 2) return null;
  if (typeof t.moderator !== 'string' || !WHO.test(t.moderator)) return null;
  if (!Array.isArray(t.participants) || t.participants.length > MAX_CAST || t.participants.some(x => typeof x !== 'string' || !WHO.test(x))) return null;
  if (!Array.isArray(t.messages) || t.messages.length > MAX_MESSAGES) return null;
  const messages = []; let last = -1;
  for (const m of t.messages) {
    if (!isObj(m) || !Number.isSafeInteger(m.i) || m.i <= last || typeof m.t !== 'number' || !Number.isFinite(m.t) || typeof m.who !== 'string' || !WHO.test(m.who)) return null;
    const body = text(m.text, MAX_TEXT + 20), name = short(m.name, 60); if (!body || name === null) return null;
    last = m.i;
    const x = { i: m.i, t: m.t, who: m.who, name, text: body };
    if (m.mood !== undefined) { const v = short(m.mood, 24); if (v === null) return null; if (v) x.mood = v; }
    if (m.next !== undefined) { const v = short(m.next, 60); if (v === null) return null; if (v) x.next = v; }
    if (m.system) x.system = true;
    messages.push(x);
  }
  out.topic = { id: t.id, title: short(t.title, 80) || '', started: t.started, ended: !!t.ended, summary: text(t.summary, MAX_TEXT * 2) || '', moderator: t.moderator, participants: t.participants.slice(), messages };
  return out;
}

module.exports = { check, rid, isRemote, farName, MAX_TEXT, MAX_MESSAGES, MAX_CAST };
