# 小克酒馆主题（Claude Code）

给 Claude Code 换上吟游诗人小克和酒馆的样子。颜色取自小克的立绘（橙色头发、琥珀色眼睛、红帽檐、棕色斗篷、金色饰扣）和直播间的酒馆背景（白天和夜里）。

一个插件里有两部分：

| 在哪里看 | 有什么 | 怎么选 |
| --- | --- | --- |
| 终端（命令行里的 `claude`） | 4 套配色：小克（深色）、小克（浅色）、酒馆·夜（深色）、酒馆·日（浅色） | 输入 `/theme`，在列表里选 |
| 桌面 App、手机 App | 3 种风格：小克、酒馆、小克酒馆（默认），带配色、背景、消息样式和音效 | 装好就生效；用 `/xiaoke-theme 小克`、`/xiaoke-theme 酒馆`、`/xiaoke-theme 小克酒馆` 切换，`/xiaoke-theme 关` 关掉 |

终端只认配色：背景、消息样式和声音只有桌面 App 和手机 App 画得出来。终端的底色是终端软件自己的，深色配色配深色终端、浅色配色配浅色终端最好看。

## 三种风格

- **小克**：奶白和橙色（浅色模式），贝雷帽的深棕（深色模式）；底下铺一层很淡的八分音符；你发的消息是橙色描边的气泡。只有提示音，没有环境声。
- **酒馆**：木板墙、两盏灯笼、一把鲁特琴、右边一扇拱窗。浅色模式是白天（蓝天、白云、阳光里飘的灰尘），深色模式是夜里（月亮、星星、萤火）。回复写在羊皮纸卡片上，你的话写在深色木牌上。环境声是壁炉的噼啪声，偶尔有人拨一下鲁特琴。
- **小克酒馆**：酒馆的背景和声音，配小克的颜色，羊皮纸卡片的角是小克的橙色。

背景全是矢量画，动得很慢（灯笼光一呼一吸、星星闪、灰尘飘）；系统设置了「减少动态效果」时它就停在一张完整的画上。声音要在会话标题栏点一下喇叭才会响，音效也可以单独留着、只关环境声。

## 安装

在终端的 Claude Code 里输入：

```
/plugin install xiaoke-tavern-theme --marketplace YingWuJUn/Fantastic_Journey
```

问 `Add marketplace?` 时回 `y`，范围选「user」（所有项目都用）。装完：

- 终端：输入 `/theme`，选「小克（深色）」之类。
- 桌面 App：新开一个 Code 会话就是「小克酒馆」风格。

从命令行（PowerShell 或 Mac 的终端）装也可以：

```
claude plugin install xiaoke-tavern-theme --marketplace YingWuJUn/Fantastic_Journey
```

桌面 App 里没有 `/plugin` 命令的话：点输入框旁边的 +，选 Plugins，Add marketplace 填 `YingWuJUn/Fantastic_Journey`，再 Add plugin。

如果仓库还是私有的，电脑上要先能用 git 拉这个仓库（装过 GitHub Desktop、`gh auth login` 加 `gh auth setup-git`，或者配好 SSH key 都行），安装过程不会弹出登录。

也可以从本地文件夹装：把仓库拉到本地，然后

```
claude plugin marketplace add <仓库所在的文件夹>
claude plugin install xiaoke-tavern-theme@fantastic-journey
```

## 更新和卸载

```
claude plugin update xiaoke-tavern-theme@fantastic-journey
claude plugin uninstall xiaoke-tavern-theme@fantastic-journey
```

卸载前想先恢复 App 原来的样子，用 `/xiaoke-theme 关`。

## 要求

- 终端配色需要支持自定义主题的 Claude Code（2.1.118 以后）。
- 桌面 App 的背景、消息样式和音效需要较新的版本；旧版本不认消息样式或音效时，插件会自动退回只换配色和背景，`/xiaoke-theme` 会说明原因。

## 文件

- `themes/*.json`：终端配色，格式和 `~/.claude/themes/` 里的自定义主题一样。
- `hooks/palettes.ts`：桌面 App 的配色。
- `hooks/scene.ts`：酒馆背景（SVG）。
- `hooks/looks.ts`：三种风格的消息样式和音效。
- `hooks/register.tsx`：会话开始时套用风格，`/xiaoke-theme` 命令。
- `hooks/make-colors.js`：Claude Code 自带的配色生成器，原样复制，不要改。

![预览](preview.png)

背景和配色是为这个主题新画的，不含任何图片或角色立绘。代码按仓库的 MIT 许可证。
