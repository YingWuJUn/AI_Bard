# 更新记录

## beta 0.1（0.1.0-beta，2026-11-09）

第一个准备公开的版本，功能和内部版 0.14.3 一样，整理成适合开源的样子。

- 版本号从内部的 0.14.x 改成 0.1.0-beta，以后公开版从这里往上数
- 加了 LICENSE：代码 MIT；小克角色包 CC BY-NC-SA 4.0（见 characters/xiaoke/LICENSE.md）
- README 加了版本、隐私和已知问题
- 新连接「反重力（Antigravity）」：用 agy 命令行，Google 账号登录就能用 Gemini 4 Argon
- Gemini CLI：模型列表按官方最新的改（auto、pro、flash、gemini-3.1-pro-preview、gemini-3.8-flash 等），修好「not running in a trusted directory」报错；Gemini API 的常用模型也更新了
- 检查过仓库和提交历史：没有 API key、QQ 号、本机路径等个人信息

包含的功能：桌宠本体（换角色、聊天、表情、自己画新差分）、五层记忆和成长、新手向导、
几台电脑局域网同步、插件（AI 审查 + 权限声明）、AI大家族和聊天室、生活方式（走动、看应用）、
工作室、角色工坊、用量统计。

内部版 0.1 到 0.14.3 的设计过程见 DECISIONS.md。
