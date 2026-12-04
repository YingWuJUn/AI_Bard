// 旧版设置升级：以前模型直接写的是类型 id（比如 codex-cli、jev），自动转成连接。
const adapters = require('../core/adapters');
const { getEnv } = require('../core/env');
const SHRINK = 320 - 245;   // 桌宠窗口矮了多少（app/ctx.js 的 BASE_H：0.2 以前 320，现在 245）

function migrateSettings(settings, profiles) {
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
  // rev 3（0.2）：桌宠窗口变矮了（角色小了 30%，气泡不变），存着的位置是窗口左上角，往下挪同样的高度，脚还站在原来的地方；
  // 连接名还是当时默认的「反重力（Antigravity）」的，跟着改成 Antigravity（自己起过名字的不动）
  if (rev < 3) {
    const drop = scale => Math.round(SHRINK * (Number(scale) || 1)), p = { defaultsRev: 3 }, scale = settings.get('scale');
    // 副角色的位置在档案里：挪过的那份自己带着记号（posRev，和位置一起存），重跑也不会挪两次。
    // 档案这次没存上（文件被占着）的话，主设置先不记「升级过了」，下次启动整步再来一遍
    if (profiles) {
      let hit = false;
      for (const x of profiles.list()) if (!(x.posRev >= 3)) { if (x.y != null) x.y += drop(x.scale == null ? scale : x.scale); x.posRev = 3; hit = true; }
      if (hit && !profiles.save()) return;
    }
    if (settings.get('y') != null) p.y = settings.get('y') + drop(scale);
    const list = settings.get('providers') || [];
    if (list.some(x => x.name === '反重力（Antigravity）')) p.providers = list.map(x => (x.name === '反重力（Antigravity）' ? { ...x, name: 'Antigravity' } : x));
    settings.apply(p, { record: false });
  }
}

module.exports = { migrateSettings };
