# 发 beta 版之前

1. `npm run release-check`：模型和单价有没有缺、核对日期有没有过期（`scripts/check-models.js`），再跑全部测试。界面测试 `scripts/e2e-*.js` 要在 xvfb 下另跑。
2. 到各家官方页面看有没有新模型、有没有调价（Anthropic 模型文档，OpenAI、Google Gemini、DeepSeek 的 API 价格页）。有变化改 `src/core/prices.js`、`src/core/model-catalog.js`、各连接和 `plugins/studio/harness.js` 的模型列表；`check-models.js` 的输出会指到缺的地方。
3. 代码审查交给 GPT-6.2 Sol High，逐条核对，属实的改掉并加测试（见 DECISIONS.md #125 #130）。
4. 改版本号，CHANGELOG 写这一版（`npm run check` 会核对版本号写进了 CHANGELOG）。
