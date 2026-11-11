// 旧版设置升级：以前模型直接写的是类型 id（比如 codex-cli、jev），自动转成连接。
const adapters = require('../core/adapters');
const { getEnv } = require('../core/env');

function migrateSettings(settings) {
  const provs = [...(settings.get('providers') || [])], patch = {};
  for (const [role, cfg] of Object.entries(settings.get('models'))) {
    if (!cfg.adapter || provs.some(p => p.id === cfg.adapter)) continue;
    const a = adapters.get(cfg.adapter);
    if (!a) { patch[`models.${role}`] = { adapter: '', model: '' }; continue; }
    let p = provs.find(x => x.type === a.id);
    if (!p) {
      const options = adapters.defaults(a);
      if (a.id === 'jev' && !getEnv(options.apiKeyEnv)) options.mode = 'cli';  // 以前用的是命令行登录
      p = { id: a.id + '-' + Math.random().toString(36).slice(2, 6), type: a.id, name: a.name, options }; provs.push(p);
    }
    patch[`models.${role}.adapter`] = p.id;
  }
  if (Object.keys(patch).length) settings.apply({ providers: provs, ...patch }, { record: false });
  // 默认值调整：还停在当时默认值的跟着调，自己改过的不动。按升级前的版本判断"当时的默认值"是多少：
  //   rev 0（0.1.1 及以前）每天 5 张；rev 1（0.1.2～0.1.4）每天 10 张；rev 2（0.1.5，用户 2026-11-11）每天 5 张、新图先审核。
  // 自动画图的开关不替老用户关（关掉会让已经在用的功能突然不动），只有新装的默认关
  const rev = settings.get('defaultsRev') || 0;
  if (rev < 2) {
    const p = { defaultsRev: 2 }, oldDefault = rev < 1 ? 5 : 10;
    if (settings.get('autoGen.imagesPerDay') === oldDefault) p['autoGen.imagesPerDay'] = 5;
    if (settings.get('autoGen.reviewImages') === false) p['autoGen.reviewImages'] = true;
    settings.apply(p, { record: false });
  }
}

module.exports = { migrateSettings };
