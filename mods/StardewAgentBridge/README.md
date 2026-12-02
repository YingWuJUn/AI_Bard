# Stardew Agent Bridge

《星露谷物语》的 SMAPI 模组：在本机开一个 HTTP 接口，让桌宠（`plugins/stardew`）读游戏状态、操作角色。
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
| GET | `/api/state?r=20` | 完整状态：时间天气、玩家（位置、体力、钱、技能、任务、好感）、背包、这张地图（出口、耕地和作物、物件、家具、树石、NPC、动物、建筑）、打开的界面（对话、商店、箱子、升级……和可点的按钮）、剧情、正在做的动作和最近的结果 |
| GET | `/api/map?r=12`（可加 `&x=&y=`） | 身边的文字地图，一格一个字，带图例 |
| GET | `/api/events?since=N` | 之后发生的事：换地图、打开界面、屏幕提示、得到东西、升级、动作完成 / 失败 |
| POST | `/api/act` | `{ "actions": [ {...}, ... ], "replace": true }` 或单个动作对象；按顺序排队做，`replace` 为 true（默认）时先取消还没做完的 |
| POST | `/api/time` | `{ "mode": "run" \| "freeze" \| "auto" }` |
| POST | `/api/stop` | 取消正在做和排队的动作 |

动作（参数见 `/api/health` 的 `actions`）：

- 走路：`move_to {x,y}`、`go_to {location[,x,y]}`（自动穿过门和地图出口）、`face {dir}`
- 干活：`use_tool {item?, x,y | tiles}`、`interact {x,y | tiles, item?}`（收菜、捡东西、开箱子、进门、播种、放进机器、放置）、`fish {x,y}`、`swing {dir?}`
- 人和动物：`talk {npc}`、`gift {npc,item}`、`animal {name,item?}`
- 背包：`select`、`eat`、`equip`、`swap {from,to}`、`trash`、`craft {recipe,qty}`、`cook {recipe,qty}`
- 一天：`ship {items:[{item,qty}]}`、`wait {minutes}`、`sleep`
- 界面：`dialogue_next`、`dialogue_answer {index}`、`menu_click {target}`、`menu_text {text,field?}`、`menu_close`、`buy {item|index,qty}`、`sell {item|slot,qty}`、`chest_take {index,qty?}`、`chest_put {item|slot,qty?}`、`open_menu {tab}`、`skip_event`
- 标题画面：`load_save {save}`、`new_game {name,farm,favorite,farmType?,gender?}`

一串动作里有一个没做成（或者被对话框、商店、剧情打断），后面的就取消，结果写在 `state.action.recent` 和事件里，由桌宠决定接下来怎么办。
进门时弹出提示（锁着、不在营业时间、周三不开）算 `go_to` 没做成，原因里带着游戏的那句话。

POST 都要带请求体（没有参数就写 `{}`）：Windows 的 HTTP 服务不收没有长度的 POST，`curl -X POST` 不带 `-d` 会得到 411。

例子：

```
curl -s http://127.0.0.1:17850/api/state
curl -s -X POST http://127.0.0.1:17850/api/act -d "{\"actions\":[{\"action\":\"use_tool\",\"item\":\"watering can\",\"tiles\":[[60,15],[61,15]]},{\"action\":\"interact\",\"x\":62,\"y\":15}]}"
```
