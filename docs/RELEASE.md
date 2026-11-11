# 发 beta 版之前要检查的

每次发新的 beta 版（合并到 main、装到两台电脑之前）都过一遍这几条。

1. **模型和价格是最新的**（用户 2026-11-11 要求，每次都要查）
   - 运行 `node scripts/check-models.js`。它会检查连接、「模型」页、工作室里列出的模型是不是都有单价，各家单价的核对日期是不是超过 14 天。
   - 到各家的官方页面看有没有出新模型、有没有调价：Anthropic 的模型文档，OpenAI、Google Gemini、DeepSeek 的 API 价格页。
   - 有变化就改这几个地方：
     - `src/core/adapters/*.js` 里的模型列表
     - `plugins/studio/harness.js` 的 `models` 和 `priceModel`
     - `src/core/prices.js` 的单价和 `checked` 日期（有计划中的调价就写成多段）
     - `src/core/model-catalog.js` 的「各家最新模型」和 `CHECKED` 日期：模型下拉默认只列这里的最新一代，版本号比列表里新的会自动算最新，但新出的型号名（比如新的 Claude 系列名）要加进来
     - 有必要的话，再改 `src/core/presets.js` 的档次
   - 使用量页按 `prices.js` 估钱，所以缺单价的模型在使用量页上会显示不出花了多少钱。
2. **全部测试**：`scripts/test-*.js`，以及在 xvfb 下运行的 `scripts/e2e-*.js`。
3. **复核**：把这次的改动交给 Gemini Carbon 复核，核对它提的每一条，修好属实的问题。
4. **CHANGELOG、DECISIONS 和版本号**都要更新。
