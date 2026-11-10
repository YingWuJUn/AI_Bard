// 示例插件。api 能用的东西见 docs/PLUGINS.md
// 今日运势：每个桌宠每天只算一次，再点就重复今天的结果（也省额度）
const fs = require('fs');
const path = require('path');

const SCHEMA = { type: 'object', additionalProperties: false, required: ['say', 'mood'], properties: { say: { type: 'string' }, mood: { type: 'string' } } };
const localDay = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

module.exports = function activate(api) {
  const file = path.join(api.dataDir, 'fortune.json');
  const load = () => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return {}; } };
  api.addMenuItem({
    label: '今日运势', place: 'quick', order: 4,
    // pet 是被右键的那个桌宠（AI大家族时可能不是主角色）
    click: async pet => {
      pet = pet || api.pets.get('main');
      const c = pet.character(), moods = Object.keys(c.moods || {}), key = `${localDay()}:${pet.id}`;
      const fitMood = m => (moods.includes(m) ? m : c.states.happy);
      const saved = load();
      for (const k of Object.keys(saved)) if (!k.startsWith(localDay())) delete saved[k];  // 只留今天的
      if (saved[key]) return pet.say(`今天已经算过啦：${saved[key].say}`, fitMood(saved[key].mood));
      pet.say('我算算', c.states.think, 20000);
      try {
        const r = await pet.models.llm('idle', {
          system: c.personaText + `\n\n你的名字是${pet.name}。用一两句很短的话给用户说说今天的运势，轻松一点，别太玄。mood 从这些表情里选一个：${moods.join('、')}。`,
          messages: [{ role: 'user', content: `今天是 ${new Date().toLocaleDateString('zh-CN')}` }], schema: SCHEMA,
        });
        saved[key] = { say: String(r.say || '').trim(), mood: r.mood };
        fs.mkdirSync(api.dataDir, { recursive: true }); fs.writeFileSync(file, JSON.stringify(saved));
        pet.say(saved[key].say, fitMood(r.mood));
      } catch (e) {
        pet.say('今天的星星没看清，等会儿再算');
        api.log(e.message);
      }
    },
  });
  api.on('ready', () => api.log('今日运势插件已加载'));
};
