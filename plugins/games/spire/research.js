// 找思路（用户 2026-11-14："在有问题的时候让她可以调用 gemini 搜索攻略或思路，但不影响爬塔本身，归纳和合并思路在后台进行"）
//
// 联网的连接：Claude Code（自带 WebSearch / WebFetch，用 Claude 订阅，默认优先）、Gemini API（Google 搜索）、Claude API（web_search 工具）。
// 她拿不准的时候（想的时候写了 question）、一局输了之后、或者你在窗口里点「找思路」，就把问题交给一个能联网搜索的连接
// （默认找 Gemini API；Claude API 也行）去搜。全在后台跑：不占「她在想」、不挡出牌，游戏照常进行。
// 搜到的东西先简单写成几条思路，再在后台和现有心得合并（去重、合并、删掉矛盾的），存成心得的新一版，跟复盘一样能看、能改、能退回。
// 一次只搜一个，排队最多 2 个；自动触发的每局最多 cfg.searchPerRun 次、两次之间至少隔 90 秒（手动点不受这两个限制）。

const L = require('./lessons');
const PM = require('../play-model');
const SEARCH_SCHEMA = {
  type: 'object', additionalProperties: false, required: ['answer', 'tips'],
  properties: {
    answer: { type: 'string', description: '对这个问题的简短回答（150 字内，中文）' },
    tips: { type: 'array', maxItems: 6, items: { type: 'string' }, description: '能直接照着做的具体思路，每条一句话，开头写类别「构筑：」「战斗：」「路线：」（中文，卡牌和遗物名保留游戏里的原名）' },
  },
};
const MERGE_SCHEMA = {
  type: 'object', additionalProperties: false, required: ['lessons', 'changes'],
  properties: {
    lessons: { type: 'array', items: { type: 'string' }, description: '合并后的完整心得，每条开头写类别「构筑：」「战斗：」「路线：」（三类都通用的才不写）' },
    changes: { type: 'string', description: '这次加了 / 合并了 / 删了什么（60 字内）；什么都没改写「没改」' },
  },
};
const COOLDOWN = 90e3;

module.exports = function makeResearch({ models, cfg, saveCfg, getNotes, saveNotes, withNotes, add, push, onUsage, onFound, maxLessons = 20 }) {
  const queue = [];
  let running = null, lastAuto = 0, autoThisRun = 0;
  const recent = [];   // 最近查到的（窗口里看，想的时候也带上）

  // 用哪个连接查：设置里明确选了的就用它（它不在了就不查，不悄悄换别的连接）；没选才自动挑。
  // 自动挑时优先 Claude Code（用户 2026-11-14："能不能不用 Gemini API，改用 Claudecode 的内置浏览器"：用它自带的 WebSearch / WebFetch，走 Claude 订阅），其次 Gemini API
  const auto = list => list.find(c => c.type === 'cli-claude') || list.find(c => c.type === 'gemini-api') || list[0];
  const pick = () => {
    const r = PM.pickConn(models() ? models().searchConnections() : [], cfg().search, auto);
    const pinned = PM.pinAuto(cfg().search, r.conn);
    if (pinned) { cfg().search = pinned; if (saveCfg) saveCfg(); }
    return r;
  };
  const conn = () => pick().conn;
  const NO_CONN = '没有能联网搜索的连接：在设置的「连接」里添加一个 Claude Code（或 Gemini API / Claude API）';
  const GONE = '「找思路」选的那个连接已经不在了：到爬塔的设置里重新选一个';

  // auto：她自己想查的 / 输了之后自动查的；manual：用户点的
  function ask(question, context, { auto = true, cooldown = true } = {}) {
    const q = String(question || '').trim().slice(0, 200);
    if (!q) return { ok: false, text: '要查什么？' };
    const { conn: c, gone } = pick();
    if (!c) return { ok: false, text: gone ? GONE : NO_CONN };
    if (auto) {
      if (!cfg().searchAuto) return { ok: false, text: '自动找思路关着' };
      if (autoThisRun >= cfg().searchPerRun) return { ok: false, text: '这局查够次数了' };
      if (cooldown && Date.now() - lastAuto < COOLDOWN) return { ok: false, text: '刚查过，等一会儿' };
    }
    if (queue.length >= 2) return { ok: false, text: '已经有几个在排队了' };
    if ([running, ...queue].some(x => x && x.q === q)) return { ok: false, text: '这个已经在查了' };
    if (auto) { lastAuto = Date.now(); autoThisRun++; }
    queue.push({ q, context: String(context || '').slice(0, 3000), auto, t: Date.now() });
    add('learn', `去查：${q}（后台慢慢查，不耽误玩）`);
    if (!running) setImmediate(next);
    push();
    return { ok: true, text: '去查了' };
  }

  async function next() {
    if (running || !queue.length) return;
    running = queue.shift(); push();
    const job = running, { conn: c, gone } = pick();
    try {
      if (!c) throw new Error(gone ? GONE : '能联网搜索的连接不见了');
      // 明确选了连接才带上选的模型和努力度；自动挑的连接用它自己的默认模型
      const want = cfg().search || {}, mine = want.adapter === c.id;
      const use = (mine && models().effortUse && models().effortUse({ adapter: c.id, model: want.model || '' }, want.effort || '')) || { adapter: c.id, model: mine ? want.model || '' : '' };
      let sources = [], searches = 0;
      const r = await models().llm('chat', {
        use, label: 'spire-search', webSearch: { maxUses: 4 }, onSources: (s, n) => { sources = s || []; searches = n || 0; }, schema: SEARCH_SCHEMA, maxTokens: 1500,
        system: '你在帮一个玩电子游戏《杀戮尖塔2》（Slay the Spire 2，卡牌构筑爬塔）的玩家找攻略和思路。先联网搜索（攻略站、维基、社区讨论都行，注意是 2 代不是 1 代），' +
          '再把搜到的、和这个问题有关、能直接照着做的东西整理出来。搜不到靠谱的就照实说，别编。',
        messages: [{ role: 'user', content: `问题：${job.q}${job.context ? `\n\n现在的局面：\n${job.context}` : ''}` }],
      });
      onUsage && onUsage(searches);
      const tips = (Array.isArray(r.tips) ? r.tips : []).map(x => String(x).trim()).filter(Boolean).slice(0, 6);
      const item = { t: Date.now(), q: job.q, answer: String(r.answer || '').trim().slice(0, 400), tips, sources: sources.slice(0, 6), searches, merged: '' };
      recent.push(item); if (recent.length > 12) recent.shift();
      try { onFound && onFound(item); } catch {}
      add('learn', `查到了：${job.q}\n${item.answer}${tips.length ? '\n' + tips.map(x => '· ' + x).join('\n') : ''}`, { sources: item.sources });
      push();
      if (tips.length) await merge(item, use);
    } catch (e) {
      add('err', `找思路没成：${e.message}`);
    } finally {
      running = null; push();
      if (queue.length) setImmediate(next);
    }
  }

  // 合并进心得：也在后台，用同一个连接（不联网）；和复盘轮流改心得，不会互相覆盖
  async function merge(item, use) {
    await withNotes(async () => {
      const notes = getNotes();
      const r = await models().llm('chat', {
        use, label: 'spire-search', schema: MERGE_SCHEMA, maxTokens: 1500,
        system: `你在整理一份《杀戮尖塔2》的打法心得（玩的人每次做决定都会看）。把新查到的思路合并进去：重复的合成一条，和新思路矛盾、更不靠谱的旧心得改掉或删掉，太空泛的不要。` +
          `心得分构筑（拿牌、遗物、删牌、升级、商店）、战斗（出牌、目标、格挡、药水）、路线（地图、篝火、事件）三类，每条开头写类别。每条一句话，具体、能照着做。每类最多 ${L.PER_CAT} 条，超了就删那一类里最不重要的。旧心得里玩的人自己写的、复盘出来的经验，没有明确理由别删。`,
        messages: [{ role: 'user', content: `现在的心得：\n${notes.lessons.map(x => '- ' + x).join('\n') || '（还没有）'}\n\n新查到的（问题：${item.q}）：\n${item.tips.map(x => '- ' + x).join('\n')}` }],
      });
      const lessons = L.cap((Array.isArray(r.lessons) ? r.lessons : []).map(x => String(x).trim()).filter(Boolean)).slice(0, maxLessons);
      const changes = String(r.changes || '').trim() || '没改';
      if (!lessons.length || /^没改/.test(changes)) { item.merged = '没改'; add('learn', `合并心得：${changes}`); return; }
      saveNotes({ lessons, jev: notes.jev }, `查攻略：${changes}`);
      item.merged = changes;
      add('learn', `合并进心得（第 ${getNotes().rev} 版，${lessons.length} 条）：${changes}`);
    }).catch(e => add('err', `合并心得没成：${e.message}`));
    push();
  }

  return {
    ask,
    newRun: () => { autoThisRun = 0; },
    // 想的时候带上：这局最近查到的两条
    hint: () => recent.slice(-2).filter(x => Date.now() - x.t < 30 * 60e3).map(x => `- 问：${x.q}\n  ${x.answer}${x.tips.length ? '\n  ' + x.tips.join('；') : ''}`).join('\n'),
    view: () => { const { conn: c, gone } = pick(); return { conn: c ? { id: c.id, name: c.name } : null, gone, conns: models() ? models().searchConnections() : [], running: running && running.q, queue: queue.map(x => x.q), recent: recent.slice(-6).reverse() }; },
    get busy() { return !!running; },
  };
};
module.exports.SEARCH_SCHEMA = SEARCH_SCHEMA;
module.exports.MERGE_SCHEMA = MERGE_SCHEMA;
