// 用户拍板过的默认值和门槛。以前只写在 DECISIONS.md 里，AI「顺手调一下」也不会有人发现；现在改了这里就会红。
// node scripts/test-decided-defaults.js
//
// 「#N」是原来 DECISIONS.md 的编号，完整原文：git show ce6490a:DECISIONS.md
// 真要改（用户改主意了）：改代码、改这里的期望值，并在 DECISIONS.md 记一句是谁、哪天定的。
const settings = require('../src/core/settings');
const { DEFAULTS: LIVE } = require('../plugins/live/index');
const { DEFAULTS: DIRECTOR } = require('../plugins/live/director');
const { DEFAULTS: STUDIO } = require('../plugins/studio/index');
const { DEFAULTS: LIFE } = require('../plugins/lifestyle/index');
const { DEFAULTS: FAMILY } = require('../plugins/family/multi-pet/index');
const { ROOM_DEFAULTS: ROOM } = require('../plugins/family/multi-pet/room');
const { DEFAULTS: TTS } = require('../plugins/speech/tts/index');
const { DEFAULTS: GUT } = require('../plugins/games/spire/intuition');
const { CORE_P, PERSONA_P } = require('../src/core/reflect');

const S = new settings.Settings(require('os').tmpdir() + '/xk-decided-' + process.pid).get();
const at = (o, p) => p.split('.').reduce((x, k) => (x == null ? x : x[k]), o);

// [哪里, 路径, 期望, 谁定的 / 为什么]
const PINS = [
  [S, 'models.chat.adapter', '', '#27 所有连接都要自己添加，模型默认全空'],
  [S, 'providers.length', 0, '#27 没有内置连接'],
  [S, 'autoGen.images', false, '#99 自动画差分默认关'],
  [S, 'autoGen.imagesPerDay', 5, '#99 每天默认 5 张'],
  [S, 'autoGen.reviewImages', true, '#99 新图先审核'],
  [S, 'plugins.allowExternal', false, '#93 外部插件总开关默认关（插件没有隔离）'],
  [S, 'memory.reviewAt', 100000, '#39 日记 100K token 审视一次'],
  [S, 'memory.coreCap', 20000, '#43 重点记忆上限 20K'],
  [S, 'memory.archiveDays', 0, '#42 日记归档默认永久保留'],
  [{ CORE_P, PERSONA_P }, 'CORE_P', 0.8, '#38 #134 她改重点记忆要 0.8 以上的把握'],
  [{ CORE_P, PERSONA_P }, 'PERSONA_P', 0.9, '#38 性格修改申请要 0.9 以上的把握'],
  [FAMILY, 'talkEvery', 10, '#95 角色之间闲聊默认 10 分钟一次'],
  [FAMILY, 'turns', 10, '#95 每次 10 句'],
  [FAMILY, 'showTime', 2, '#97 闲聊气泡显示时间 ×2'],
  [ROOM, 'perMinute', 10, '#95 聊天室每分钟最多 10 句'],
  [ROOM, 'maxTurns', 90, '#95 每个话题最多 90 句'],
  [ROOM, 'minTurns', 24, '#95 主持者聊够 24 句才能收尾'],
  [ROOM, 'scanMin', 10, '#107 每 10~15 秒看一眼'],
  [ROOM, 'scanMax', 15, '#107'],
  ...['menuRoom', 'menuStudio', 'menuTrpg', 'menuSpire', 'menuStardew', 'menuLive'].map(k => [LIFE, k, false, '#100 右键菜单开关默认都关']),
  [LIFE, 'studioGather', false, '#100'],
  [LIFE, 'watch.enabled', false, '#58 「看应用」默认关'],
  [LIFE, 'watch.allowDisk', false, '#75 截图默认不落盘'],
  [STUDIO, 'swarm', false, '#101 蜂群模式默认关'],
  [STUDIO, 'parallel', 3, '#101 最多 3 个任务同时做'],
  [STUDIO, 'branches', true, '#102 每人一个分支默认开'],
  [STUDIO, 'serve', false, '#123 联机时默认不接别人派来的活'],
  [STUDIO, 'persona', false, '#69 工作室默认不带人设'],
  [TTS, 'enabled', false, '#100 朗读默认关'],
  [TTS, 'queue', 1, '#128 默认只排 1 句'],
  [TTS, 'waitGen', true, '#128 声音生成好之前不想后面的话'],
  [LIVE, 'source', 'none', '#129 主播模式默认不接直播间'],
  [LIVE, 'voiceDb', -3, '直播交接 4.3：音量 -3dB（作者 2026-11-27）'],
  [DIRECTOR, 'maxChars', 20, '直播交接 4.3：一句尽量 20 字以内（作者 2026-11-27）'],
  [DIRECTOR, 'coldSeconds', 10, '直播交接 4.2：冷场 10 秒找话题（作者 2026-11-15）'],
  [DIRECTOR, 'dmWait', 12, '直播交接 4.2：游戏先说，等了 12 秒的弹幕先回（作者 2026-11-24）'],
  [DIRECTOR, 'narrateEvery', 60, '#129 桌面解说手头有事才隔 60 秒说一句'],
  [GUT, 'on', false, '#115 直觉默认关，要用户自己装 AlphaDefect'],
  [GUT, 'cheat', false, '用户目标是提高小克自己的胜率，不要机器代打（2026-11-26）'],
];

let failed = 0;
for (const [obj, p, want, why] of PINS) {
  const got = at(obj, p), ok = Object.is(got, want);
  if (!ok) { failed++; console.log(`失败 ${p} = ${JSON.stringify(got)}，应该是 ${JSON.stringify(want)}（${why}）`); }
}
console.log(failed ? `\n${failed} 个拍板过的默认值被改了。真是用户改主意了，就改这个文件并在 DECISIONS.md 记一句` : `拍板过的默认值 ${PINS.length} 个都没变`);
process.exit(failed ? 1 : 0);
