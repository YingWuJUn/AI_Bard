// 心得分三类（用户 2026-11-14："主要决策分为构筑，战斗和路线"）
//
// 心得还是一行一条的文字，开头写「构筑：」「战斗：」「路线：」表示是哪一类，没写的算通用。
// 想的时候按画面只带对应的那一类（加上通用的），省 token，也不会拿路线的经验去想出牌。
//   构筑：拿什么牌和遗物、删牌、升级哪张、商店买什么、整副牌往哪个方向走
//   战斗：出牌顺序、打谁、什么时候挡、药水什么时候用、具体敌人怎么打
//   路线：地图怎么走（精英、篝火、商店、问号）、篝火休息还是升级、事件选哪个
const CATS = ['构筑', '战斗', '路线'];
const RE = /^\s*[【\[]?(构筑|战斗|路线|通用)[】\]]?\s*[：:]\s*/;
const catOf = x => { const m = String(x || '').match(RE); return m && m[1] !== '通用' ? m[1] : ''; };
const bodyOf = x => String(x || '').replace(RE, '').trim();
// 统一写法：「构筑：……」；没写类的保持原样（通用）
const norm = x => { const c = catOf(x), b = bodyOf(x); return b ? (c ? `${c}：${b}` : b) : ''; };

// 这个画面要用到哪几类
const COMBAT = new Set(['monster', 'elite', 'boss', 'hand_select', 'combat']);
const BUILD = new Set(['card_reward', 'combat_rewards', 'rewards', 'shop', 'fake_merchant', 'card_select', 'bundle_select', 'relic_select', 'treasure', 'crystal_sphere']);
function catsFor(s) {
  const t = String((s && s.state_type) || '');
  if (COMBAT.has(t) || (s && s.battle)) return ['战斗'];
  if (t === 'map') return ['路线'];
  if (t === 'rest_site' || t === 'event') return ['路线', '构筑'];
  if (BUILD.has(t)) return ['构筑'];
  return [];
}
// 判断模型的选择题类型（choice.js 的 type）对应哪几类
function catsForChoice(type) {
  if (type === 'map') return ['路线'];
  if (type === 'rest_site' || type === 'event') return ['路线', '构筑'];
  return ['构筑'];
}
// 挑出要带上的心得：对应类 + 通用的
const pick = (lessons, cats) => (lessons || []).filter(x => { const c = catOf(x); return !c || cats.includes(c); });
// 按类分好（窗口里显示数量）
// 上限按类算（用户 2026-11-15：放进视频心得后，总数 30 的上限把她自己打出来的战斗心得挤掉了）：每类（含通用）最多 PER_CAT 条，按原顺序留前面的
const PER_CAT = 20;
const cap = (lessons, per = PER_CAT) => { const n = {}; return (lessons || []).filter(x => { const c = catOf(x) || '通用'; n[c] = (n[c] || 0) + 1; return n[c] <= per; }); };
const count = lessons => { const n = { 构筑: 0, 战斗: 0, 路线: 0, 通用: 0 }; for (const x of lessons || []) n[catOf(x) || '通用']++; return n; };

module.exports = { CATS, catOf, bodyOf, norm, catsFor, catsForChoice, pick, count, cap, PER_CAT };
