// AI 弹幕（彩排用）：让一个便宜的模型扮演直播间里的几个观众，看着刚才的对话和游戏情况打弹幕（用户 2026-11-26：「开一个直播测试……使用AI弹幕」）。
// 一次要一小批（几条），按间隔一条一条放出去；用完了再要。只在彩排里用，不连 B 站，不发任何东西。
const SCHEMA = {
  type: 'object', additionalProperties: false, required: ['comments'],
  properties: {
    comments: {
      type: 'array', minItems: 1, maxItems: 8,
      items: { type: 'object', additionalProperties: false, required: ['name', 'text'], properties: { name: { type: 'string' }, text: { type: 'string' } } },
    },
  },
};

const SYSTEM = `你在模拟 B 站一个小直播间里的观众。主播是一个 AI 虚拟主播（吟游诗人小克），有时在直播玩《杀戮尖塔2》。
按给你的「刚才」和「游戏情况」写接下来几秒到半分钟里观众会打的弹幕：像真的弹幕那样短（大多 2~20 个字），口语，有的接主播的话、有的问游戏（出什么牌、选哪条路、血够不够）、有的刷梗（哈哈哈、666、？）、偶尔有新观众打招呼或问主播是谁。
几个常驻观众各有口气，偶尔来个新昵称。不要每条都提问，不要复读主播的原话，不要辱骂、政治、色情、广告，不要说自己是 AI 或模拟的。`;

function makeCrowd({ llm, context, batch = 5, log = () => {} }) {
  let queue = [], pending = null, lastErr = '', calls = 0;
  const NAMES = ['爬塔老玩家', '咸鱼本鱼', '今天也要早睡', '一只橘猫', '深夜写代码', '会飞的土豆'];

  async function refill() {
    if (pending) return pending;
    pending = (async () => {
      const ctx = context() || {};
      const content = `常驻观众：${NAMES.join('、')}\n\n游戏情况：${ctx.game || '（没在玩游戏）'}\n\n刚才：\n${ctx.recent || '（刚开播）'}\n\n写 ${batch} 条接下来的弹幕。`;
      try {
        const r = await llm({ system: SYSTEM, messages: [{ role: 'user', content }], schema: SCHEMA });
        calls++;
        const list = (r && Array.isArray(r.comments) ? r.comments : []).map(c => ({ name: String(c.name || '').trim().slice(0, 20), text: String(c.text || '').trim().slice(0, 60) })).filter(c => c.text);
        queue.push(...list); lastErr = '';
      } catch (e) { lastErr = e.message; log(`AI 弹幕没要到：${e.message}`); }
    })().finally(() => { pending = null; });
    return pending;
  }

  // 下一条（没有了就去要一批，这次先空着）
  function next() {
    if (queue.length <= 1) refill();
    return queue.shift() || null;
  }
  return { next, refill, view: () => ({ queued: queue.length, calls, error: lastErr }), reset: () => { queue = []; } };
}

module.exports = { makeCrowd, SCHEMA, SYSTEM };
