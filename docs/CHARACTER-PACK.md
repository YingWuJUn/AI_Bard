# 做角色包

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

## lines.json

键：`click` `idle` `drag` `drop` `wake` `sleep` `thinking` `error` `sit` `pat`（被摸头） `poke`（被连戳）（数组），`greet`（`morning` `noon` `evening` `night`），`hourly`（含 `{h}` 的字符串）。

## AI 生成的东西放哪

角色自己画的新表情、攒的新台词存在数据文件夹 `learned/<id>/`，不会改动角色包本身。想把它们并进角色包，就把图片拷进 `sprites/`、在 `moods` 里加一行。


## 记忆和成长

记忆不在角色包里，只存在用户电脑的数据目录（`memory/<角色id>/`）。分五层：人设和性格（角色包）、重点记忆、压缩记忆、日记、眼前的对话。日记攒到阈值时她会"审视自身"：整理重点记忆，压缩其余内容，并对照性格提出修改申请，用户批准才生效。设置 →「角色与记忆」→「导出角色包」可以把当前角色（包括成长后的性格、她画的表情和攒的台词）导出成一个新的角色包，不含任何记忆。
