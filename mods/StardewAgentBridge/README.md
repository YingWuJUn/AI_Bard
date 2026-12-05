# Stardew Agent Bridge

《星露谷物语》的 SMAPI 模组：在本机开一个 HTTP 接口，让桌宠（`plugins/games/stardew`）读游戏状态、操作角色。
她只管拿主意，模组负责「找路走过去、转向、按键」这种整段动作，还能在她想的时候把游戏时钟停住。

- 只听 `127.0.0.1`，别的电脑连不上；带 `Origin` 头的请求（浏览器里的网页）一律拒绝。
- 游戏版本：1.6（SMAPI 4.x）。在 1.6.15 + SMAPI 4.5.2 上实机测过。
- 走路是模组按 A* 找好路以后逐帧挪位置（带走路动画），所以游戏窗口不在前台也能走；不会穿墙，但会穿过 NPC。
- 工具走的是游戏自己的按键处理（`Game1.pressUseToolButton`），动作键走游戏的「检查这一格」（`Game1.tryToCheckAt`，检查时让游戏看到动作键刚按下，电视、家具、箱子才会响应），体力、工具效果、对话、送礼和手动玩一样。
- 出货、买卖、箱子、做东西是直接改背包（和点界面的结果一样，只是不用一格格点）。
- 钓鱼是实验性的：甩竿和咬钩用游戏自己的鱼竿，小游戏里的绿条由模组跟着鱼走。

## 编译和安装

1. 装 SMAPI（https://smapi.io ），跑一次游戏确认能进。
2. 装 .NET 6 SDK 以上。
3. 在这个文件夹里：

   ```
   dotnet build -c Release -p:GamePath="E:\SteamLibrary\steamapps\common\Stardew Valley"
   ```

   `Pathoschild.Stardew.ModBuildConfig` 会把编译好的模组直接放进游戏的 `Mods/StardewAgentBridge/`（游戏在默认 Steam 位置时可以不写 `GamePath`）。
4. 用 SMAPI 启动游戏（`StardewModdingAPI.exe`，或 Steam 启动项里设成 SMAPI），控制台里看到
   `Agent API listening on http://127.0.0.1:17850/api` 就好了。

`config.json`（第一次启动后生成在模组文件夹里）：

| 设置 | 默认 | 说明 |
|---|---|---|
| `Port` | 17850 | 接口端口 |
| `KeepRunningWhenUnfocused` | true | 游戏窗口不在前台时也继续跑（关掉游戏自己的「失去焦点时暂停」） |
| `TimeMode` | `run` | 启动时的时钟模式：`run` 照常 / `freeze` 一直停 / `auto` 没有动作在做时停 |
| `StateRadius` | 20 | `/api/state` 列出身边多少格内的物件、NPC、树和石头 |
| `LogActions` | true | 每个动作在 SMAPI 控制台打一行 |

SMAPI 控制台命令 `agent_status` 显示接口地址、时钟模式和正在做的动作。

## 接口

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/health` | 模组 / 游戏 / SMAPI 版本，是否在游戏里，动作列表和参数说明 |
| GET | `/api/state?r=20` | 完整状态：时间天气、玩家（位置、体力、钱、技能、任务、好感）、背包、这张地图（出口、耕地和作物、物件、家具、树石、NPC、怪物、动物、建筑、地上掉的东西 `ground`、能 `visit` 的地方 `spots`（含社区中心的金色卷轴 `bundle`）、矿井层数 / 怪 / 剩余石头 `mine`）、打开的界面（对话、商店、箱子、升级、日历、任务板、电梯、砸晶球、社区中心收集包……和可点的按钮）、剧情、正在做的动作和最近的结果 |
| GET | `/api/map?r=12`（可加 `&x=&y=`） | 身边的文字地图，一格一个字，带图例 |
| GET | `/api/events?since=N` | 之后发生的事：换地图、打开界面、屏幕提示、得到东西、升级、动作完成 / 失败 |
| POST | `/api/act` | `{ "actions": [ {...}, ... ], "replace": true }` 或单个动作对象；按顺序排队做，`replace` 为 true（默认）时先取消还没做完的 |
| POST | `/api/time` | `{ "mode": "run" \| "freeze" \| "auto" }`（停钟时保留这 10 分钟里已经走掉的部分，所以 `auto` 下时间整体还是照常速度走） |
| POST | `/api/stop` | 取消正在做和排队的动作 |
| GET / POST | `/api/options` | 游戏语言和音量：`{ "language": "zh", "mute": true }`，或分别给 `music` / `sound` / `ambient` / `footsteps`（0–100）。语言同时记进 startup_preferences；音量跟着存档存，下一次存档后才算存下 |

动作（参数见 `/api/health` 的 `actions`）：

- 走路：`move_to {x,y}`、`go_to {location[,x,y]}`（自动穿过门和地图出口）、`face {dir}`
- 干活：`use_tool {item?, x,y | tiles | area}`、`interact {x,y | tiles | area, item?}`（收菜、捡东西、开箱子、进门、播种、放进机器、放置）、`swing {dir?}`
  - `harvest {tiles? | area?}`：收熟了的作物（要镰刀的自动换镰刀）、机器里做好的东西、野生作物；不写格子就收整张地图
  - `water {tiles? | area?}`：浇水，不写格子就浇整张地图没浇的作物（在屋里会先回农场）；水壶空了自己去装。`refill`：去最近的水边装满水壶
  - `clear {tiles | area | radius, trees?}`：清杂草、石头、树枝、枯作物、能砍的树桩（自动换工具、敲到碎，最后捡掉落）；`trees: true` 连树一起砍
  - `forage {radius?}`：捡野生作物、贝壳；`pickup {radius?}`：捡地上掉的东西（背包满了会停下说明）
  - `fish {x,y,qty?}`：在这片水边钓鱼：自己找能甩竿的岸边（被杂草石头挡住会先清路）、甩竿、咬钩、钓鱼小游戏都由模组做；`qty` 是甩几竿。背包满了，鱼留在打开的箱子里（`chest_take {item}` 拿）
- 地方：`mail`（去信箱看信）、`visit {spot}`：走过去用某个地方——`calendar` 日历、`help_wanted` 任务板、`mailbox`、店主名 `pierre`/`marnie`/`robin`/`clint`/`willy`/`gus`/`harvey`（开店，或者弹出店主的选项框；没开门时结果里带营业时间）、矿里 `ladder`/`elevator`
- 矿洞：`ladder`（走到最近的梯子或竖井往下一层；没有就提示先 `clear` 敲石头）、`elevator {level}`（5 的倍数、去过的层，0 是入口）、`attack {npc?, qty?}`（拿剑打最近的怪，血低于四分之一时停下）
- 人和动物：`talk {npc}`、`gift {npc,item}`、`animal {name,item?}`
- 背包：`select`、`eat`、`equip`、`swap {from,to}`、`trash`、`craft {recipe,qty}`、`cook {recipe,qty}`
- 一天：`ship {items:[{item,qty}]}`、`wait {minutes}`、`sleep`
- 界面：`dialogue_next`、`dialogue_answer {index}`、`menu_click {target}`（升级选职业、砸晶球 `geodeSpot` 也用它）、`menu_text {text,field?}`、`menu_close`、`buy {item|index,qty}`、`sell {item|slot,qty}`、`chest_take {index | item, qty?}`、`chest_put {item|slot,qty?}`、`donate {item|slot,index?}`（社区中心收集包、博物馆捐赠）、`open_menu {tab}`、`skip_event`
- 标题画面：`load_save {save}`、`new_game {name,farm,favorite,farmType?,gender?}`

一串动作里有一个没做成（或者被对话框、商店、剧情打断），后面的就取消，结果写在 `state.action.recent` 和事件里，由桌宠决定接下来怎么办。
干活途中弹出的纯提示框（没有说话的人、没有选项，比如「找到了晶球」）模组会显示一下就关掉，原文附在这个动作的结果后面。
`area` 是长方形 `[x0,y0,x1,y1]`（也可以写 `{x,y,w,h}`）。走路找不到路时，如果挡路的只是杂草、石头、树枝，`move_to` / `visit` / `fish` 会先清出一条路再走。
进门时弹出提示（锁着、不在营业时间、周三不开）算 `go_to` 没做成，原因里带着游戏的那句话。

POST 都要带请求体（没有参数就写 `{}`）：Windows 的 HTTP 服务不收没有长度的 POST，`curl -X POST` 不带 `-d` 会得到 411。

例子：

```
curl -s http://127.0.0.1:17850/api/state
curl -s -X POST http://127.0.0.1:17850/api/act -d "{\"actions\":[{\"action\":\"use_tool\",\"item\":\"watering can\",\"tiles\":[[60,15],[61,15]]},{\"action\":\"interact\",\"x\":62,\"y\":15}]}"
```
