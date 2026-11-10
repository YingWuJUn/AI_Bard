# 做角色包

最省事的办法：右键她 → 设置 →「角色与记忆」→「做新角色」，打开**角色工坊**。给一段性格初稿、人物小志或经历（可以拖进 .txt / .md 文件），或者一张参考图；AI 一个一个地问清楚没说明白的地方，写好人设、初始性格、记忆规则和台词（每部分都能改、能让 AI 按要求重写），再画 4 张主图让你挑一张、照它画整套 12 个表情（每张能重画或换成自己的图），最后选好作者和公开协议，存成下面这种角色包。存好不会自动换角色，要用时在「角色与记忆」里选她。

也可以拿现有的角色包改：角色工坊第一步选「从已有的角色改」，或者设置 → AI大家族 →「角色包」里点「微调成新角色」。文字和全部表情会拷进来，改完存成新的包，原包不动。

别人分享的角色包（zip）：设置 → AI大家族 →「角色包」，把 zip 拖进去导入。zip 里 `character.json` 要在根目录，或者只包一层文件夹；只会导入 json、md、txt 和图片。

想手工做也可以：

角色包是一个文件夹，放在数据文件夹的 `characters/<id>/` 下（设置 → 角色和记忆 → 自定义角色包文件夹）。内置的小克在仓库 `characters/xiaoke/`，可以照着改。

```
characters/my-char/
  character.json    基本信息、表情和立绘的对应
  identity.md       人设：先天设定（名字、外观、来历、关系、底线），永远不会被改
  personality.md    初始性格：后天培养的部分，用户批准后会随相处变化
  memory-rules.md   记忆规则：记什么、不记什么、怎么用
  lines.json        预设台词
  sprites/          立绘差分（透明 PNG，脚踩在图片底边）
```

## character.json

| 字段 | 说明 |
|---|---|
| `id` `name` | 角色 id（和文件夹同名）和名字 |
| `identity` `personality` `memoryRules` `lines` | 对应文件名（旧版的 `persona` 仍然支持，整份当作人设） |
| `moods` | 表情名 → 图片路径。AI 聊天时会从这里选表情 |
| `states` | 桌宠状态用哪个表情：`idle` `happy` `talk` `think` `drag` `sleep`；可选 `pat`（被摸头）、`poke`（被连戳）、`idleVariants`（待机时偶尔换上的小表情，数组） |
| `anim`（可选） | 行走动画：`{ "walk": ["sprites/walk1.png", "sprites/walk2.png", ...], "flip": true }`。有行走帧时「生活方式」会用它走路（每 130 毫秒换一帧），没有就蹦蹦跳跳。往左走默认镜像，画的本来就分左右时设 `"flip": false` |
| `reference` | 生成新差分时当参考的立绘 |
| `style` | 生成新差分时的画风描述（英文效果更好） |
| `author` `license`（可选） | 作者和协议。`license` 用 SPDX 写法：`CC-BY-NC-SA-4.0` `CC-BY-NC-4.0` `CC-BY-SA-4.0` `CC-BY-4.0` `CC0-1.0`，只给自己用写 `personal`。详细的写在包里的 `LICENSE.md` |
| `basedOn`（可选） | 改编自哪个包：`{ "id", "name", "author", "license" }`，角色工坊改编时自动填 |

## lines.json

键：`click` `idle` `drag` `drop` `wake` `sleep` `thinking` `error` `sit` `pat`（被摸头） `poke`（被连戳）（数组），`greet`（`morning` `noon` `evening` `night`），`hourly`（含 `{h}` 的字符串）。

## AI 生成的东西放哪

角色自己画的新表情、攒的新台词存在数据文件夹 `learned/<id>/`，不会改动角色包本身。想把它们并进角色包，就把图片拷进 `sprites/`、在 `moods` 里加一行。


## 记忆和成长

记忆不在角色包里，只存在用户电脑的数据目录（`memory/<角色id>/`）。分五层：人设和性格（角色包）、重点记忆、压缩记忆、日记、眼前的对话。日记攒到阈值时她会"审视自身"：整理重点记忆，压缩其余内容，并对照性格提出修改申请，用户批准才生效。设置 →「角色与记忆」→「导出角色包」可以把当前角色（包括成长后的性格、她画的表情和攒的台词）导出成一个新的角色包，不含任何记忆。
