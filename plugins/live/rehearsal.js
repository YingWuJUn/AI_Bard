// 彩排弹幕：控制台里自己打的弹幕、礼物、SC、上舰，和「自动冒弹幕」用的一小串假弹幕。不连 B 站，也不花模型钱（她回话照常用模型）。
const NAMES = ['路过的咸鱼', '今天也要早睡', '一只橘猫', '吃瓜群众甲', '会飞的土豆', '深夜写代码', '爬塔爱好者', '鸽子王'];
const SAMPLES = [
  '晚上好！', '主播今天弹什么曲子', '小克今天心情怎么样', '第一次来，这是 AI 吗', '哈哈哈哈哈', '能讲个故事吗',
  '最近有什么好看的视频推荐', '主播会玩杀戮尖塔吗', '今天好冷啊', '小克喜欢吃什么', '这个立绘好可爱', '下次播什么',
  '你会唱歌吗', '刚下班，来听听', '有没有人一起爬塔', '吟游诗人都去过哪些地方', '666', '晚安各位',
];
let n = 0;
const pick = a => a[Math.floor(Math.random() * a.length)];
const user = name => ({ id: 'rehearsal:' + (name || ''), name: String(name || pick(NAMES)).slice(0, 30), guard: 0, medal: 0 });

function make(o = {}) {
  const kind = ['dm', 'gift', 'sc', 'guard', 'enter'].includes(o.kind) ? o.kind : 'dm';
  const u = user(o.name || pick(NAMES)); if (o.guard) u.guard = 3;
  const id = 'r' + (++n) + '-' + Date.now();
  if (kind === 'dm') { const text = String(o.text || '').trim(); return text ? { kind, id, user: u, text } : null; }
  if (kind === 'sc') return { kind, id, user: u, text: String(o.text || '').trim(), yuan: Number(o.yuan) || 30 };
  if (kind === 'gift') { const paid = o.paid !== false; const num = Math.max(1, Number(o.num) || 1); return { kind, id, user: u, gift: String(o.gift || (paid ? '小花花' : '辣条')).slice(0, 20), num, paid, yuan: paid ? (Number(o.yuan) || 0.1) * num : 0 }; }
  if (kind === 'guard') { u.guard = 3; return { kind, id, user: u, gift: '舰长', num: 1, unit: '月' }; }
  return { kind: 'enter', id, user: u };
}
const random = () => make({ kind: 'dm', text: pick(SAMPLES) });
module.exports = { make, random, SAMPLES };
