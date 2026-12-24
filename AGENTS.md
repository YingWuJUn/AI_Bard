# AGENTS.md

小克桌宠（Electron，Windows / macOS）。开源仓库。界面文字、注释、提交信息用中文。

## 改完怎么验证

- 改了任何东西先跑 `npm run check`（不到 1 秒；Claude Code 停下前 `.claude/settings.json` 的钩子会自动跑）。它管仓库规则、用户拍板过的默认值、界面说明、文档和代码一致。没过时，报错里写着这条规则为什么存在。
- 开 PR 前跑 `npm test`（全部单测，几分钟；含 `tsc` 类型检查，查 `src/core`，模块之间的参数形状写在 `src/core/types.d.ts` 和 JSDoc 里）。发版前 `npm run release-check`。
- 这些检查守的是用户拍板过的决定。任务和检查冲突时，先别改：在回复里说清楚冲突的是哪条，等用户拍板。用户明确要改了，再同时改代码和对应的检查（`scripts/test-decided-defaults.js` 的期望值、`scripts/fixtures/frozen-ids.json`），并在 DECISIONS.md 记一句。不要为了通过检查去放宽检查。

## 代码里看不出来的

- 碰到取舍先看 DECISIONS.md，只有 6 KB：为什么这么做、否决过什么、有意留着的已知限制。
- 私人的人设、音色、聊天记录、作者本机的路径不进这个仓库。
- 第三方 GPL / AGPL 项目只照公开接口和文档写，不拷代码，不带权重、游戏数据、Live2D 模型。
- 爬塔的目标是提高小克自己的胜率：直觉只是参考，不做机器代打。
