// 不用想的步子（用户 2026-11-26）：
//   「除非有金币负面的道具，否则捡金币不用思考；有空格的时候捡药剂也是；捡遗物只检查和其他遗物或卡牌的配合。选牌的时候，先把牌点开，再进行思考。」
//   「商店先点开再开始思考」
// 这里只管奖励画面：金币、药水直接领，选牌奖励先点开（到了选牌画面她再想），遗物这类留给她想。商店的「先点开」在 game.js（要发底层模组自己的动作）。
const S = require('./sts2');

const step = (action, index = -1) => ({ action, index, target: '', option: '' });
const type = it => String((it && it.type) || '').toLowerCase();

// 身上有「拿不了金币 / 拿金币有代价」的遗物：捡金币就得她自己想。遗物说明各种写法都算（中文、英文）
const GOLD_BAD = /(不能|无法|不再|不会|没法)[^。；，,.]{0,10}(获得|得到|拾取|捡|拿)[^。；，,.]{0,6}金币|(获得|得到|拾取|捡|拿)[^。；，,.]{0,6}金币时[^。；]{0,12}(失去|受到|扣|掉)|no longer (gain|obtain) gold|can(?:no|')t (gain|obtain) gold|cannot (gain|obtain) gold|whenever you (gain|obtain) gold[^.]{0,40}(lose|take)/i;
function goldBlocked(s) {
  const relics = ((s && s.player) || {}).relics || [];
  return relics.some(r => r && GOLD_BAD.test(`${r.description || ''}`));
}
// 药水栏确实有空位（不知道一共几格就当没有，让她自己看）
function potionFree(s) {
  const p = (s && s.player) || {};
  return Array.isArray(p.potions) && p.max_potion_slots > 0 && p.potions.length < p.max_potion_slots;
}

// 奖励画面这一步要不要想。mem：这一层的小本子 { skips: 这一屏已经跳过几次选牌, asked: 上次让她想时还剩哪些要想的 }
// → { step, why: 'gold' | 'potion' | 'card' | 'done' }  直接做（done：剩下的都看过了，继续往前）；
//   { think: key }  要她想（遗物这类；key 是剩下要想的东西，想过一次还是这些就不再问，接着点开选牌）；
//   null  没什么可替她做的（照原来的走）
function reward(s, mem = {}) {
  if (!s || s.state_type !== 'rewards') return null;
  const all = ((s.rewards || {}).items || []).filter(Boolean);
  const live = all.filter(it => it.claimable !== false);
  const items = live.filter(it => !S.unclaimable(s, it));
  const gold = items.find(it => type(it) === 'gold');
  if (gold) return goldBlocked(s) ? null : { step: step('claim_reward', gold.index), why: 'gold' };
  const pot = items.find(it => type(it) === 'potion');
  if (pot && potionFree(s)) return { step: step('claim_reward', pot.index), why: 'potion' };
  // 药水栏满了（STS2-Agent 会标 claimable: false，STS2MCP 靠 S.potionsFull 判）或不知道药水栏几格：留给她想（要不要扔一瓶换）
  const fullPots = all.filter(it => type(it) === 'potion' && (S.potionsFull(s) || (it.claimable !== false && !potionFree(s))));
  // 遗物等其他奖励（可能影响选牌，先于选牌让她想）
  const others = live.filter(it => !['gold', 'card', 'potion'].includes(type(it)));
  const keyOf = list => list.map(it => `${type(it)}${S.unclaimable(s, it) || (type(it) === 'potion' && S.potionsFull(s)) ? '(满)' : ''}:${it.description || ''}`).join('|');
  if (others.length) {
    const key = keyOf([...fullPots, ...others]);
    if (key && mem.asked !== key) return { think: key };
  }
  const cards = items.filter(it => type(it) === 'card');
  // 跳过的选牌奖励还留在列表前面：点开下一个没看过的
  // 刚才在选牌画面按了遗物多给的按钮（献祭、重掷）：献祭以后那份奖励就没了，不算跳过；要是它还在（数目没少）就当跳过，免得又点开同一份
  if (mem.alt) { if (mem.n && cards.length >= mem.n) mem.skips = (Number(mem.skips) || 0) + 1; mem.alt = false; }
  const c = cards[Math.max(0, Number(mem.skips) || 0)];
  if (c) { mem.n = cards.length; return { step: step('claim_reward', c.index), why: 'card' }; }
  // 选牌都看完了，还有满栏药水：单独问她要不要扔一瓶换
  const potKey = keyOf(fullPots);
  if (!others.length && potKey && mem.asked !== potKey) return { think: potKey };
  // 剩下的都是看过没拿的（跳过的选牌、想过不要的遗物 / 满栏药水）：往前走
  if (cards.length || others.length || potKey) return { step: step('proceed'), why: 'done' };
  return null;
}

// 战斗里手上没有能出的牌、也没有能喝的药水：只剩结束回合（STS2-Agent 的 available_actions）。不认得的画面不算
function onlyEndTurn(s, raw) {
  const av = raw && Array.isArray(raw.available_actions) ? raw.available_actions : null;
  return !!(av && S.isCombat(s) && av.includes('end_turn') && !av.includes('play_card') && !av.includes('use_potion'));
}

// 「这个画面替她做过了没有」的记号。奖励画面跳过选牌回来，画面和点开以前一模一样，要把跳过了几次算进去，不然当成「做过了」交给她想
// （2026-11-27 真局 HA0PLY9VSNX2 16 层：她又把跳过的那份点开了，直觉在这里断了 4 分钟）
function doneKey(s, fp, mem) {
  if (!s || s.state_type !== 'rewards' || !mem) return fp;
  return `${fp}#${Number(mem.skips) || 0}${mem.alt ? '#alt' : ''}`;
}

module.exports = { reward, goldBlocked, potionFree, onlyEndTurn, doneKey, GOLD_BAD };
