# 直播交接文档

> 2026-12-04：这个插件在界面上改名叫「主播」（插件 id、文件夹 `plugins/live`、数据文件夹都没变），多了一个不接直播也能用的主播模式（`source: 'none'`，`activity.js`）。下面写的接直播间的部分照旧。

写于 2026-11-27（main = 6afe95a，PR #53 之后）。给接手的人或新会话看：直播这块现在做到哪、东西在哪、哪些事已经定了不用再问、还剩什么。

和代码不一致时以代码为准；本机部署的状态（第 7 节）是写文档时在作者 Windows 上查过的。口令、主播身份码、账号号码这些不写进来。

## 1. 一句话

小克在 B 站当主播，一边玩杀戮尖塔 2 一边回弹幕。直播插件 `plugins/live` 负责读弹幕、挑着回、念出来、驱动 Live2D 和直播间网页；开播、关播永远是人自己在直播姬里点，插件不发弹幕、不发动态。

## 2. 进度

- [x] 直播插件：弹幕姬转发、彩排、导播、礼物答谢、冷场找话题、花费上限、直播日记（#39 起）
- [x] VoiceStudio 配音，一句说完才排下一句，一句尽量 20 字内，音量 -3dB
- [x] 联动爬塔、联动跑团，游戏大事点评（#44）
- [x] 酒馆风直播间网页 `/room`：白天 / 夜晚 4K 背景、牌匾、爬塔状态栏、弹幕栏、Live2D 半身像、底栏
- [x] 直播音乐（#52）：本机曲库 BGM、说话时压低、曲名牌、跟着爬塔画面换歌单
- [x] 直播封面 16:9 和 4:3
- [x] 全部合进 main（#53）；作者 Windows 上跑的是 `xiaoke-local`（见第 7 节）
- [ ] Live2D 乐器动作 zz73t：模型做好了，没进直播间，没有触发，乐器还没挑
- [ ] 第一次正式开播（要作者自己点、自己同意）

## 3. 代码在哪（`plugins/live/`）

| 文件 | 干什么 |
|---|---|
| `index.js` | 插件入口：设置（`DEFAULTS`）、开播 / 下播、语音、联动游戏、音乐、控制台接口 |
| `director.js` | 导播：弹幕排队和优先级、挑一条回、生成台词、截短、冷场、暖场、花费上限 |
| `games.js` | 爬塔 / 跑团的局面描述和「大事」判断 |
| `overlay.js` | 本机 HTTP 服务（只听 127.0.0.1，默认端口 47330，地址带口令）：画面、直播间、弹幕转发入口、Live2D 文件、音乐文件 |
| `overlay-page.js` / `overlay.html` | 透明画面（立绘或 Live2D、字幕、语音播放、口型） |
| `room.html` / `room-page.js` | 直播间页面 `/o/<口令>/room` |
| `music.js` / `music-page.js` | 直播音乐：后台挑歌，页面里放 |
| `bili.js` | 弹幕格式统一（网页版 DANMU_MSG、开放平台、自己的格式）；开放平台长连接（留着备用） |
| `crowd.js` / `rehearsal.js` | 彩排用的假弹幕（AI 观众 / 样例） |
| `pack.js` | 读人设文件夹里的 `desk-pet.json`（直播人设文件、配音参数） |
| `console.html` / `console-ui.js` | 直播控制台窗口 |
| `danmuji/XiaokeForward.cs` | 弹幕姬插件：把弹幕 POST 到 `/o/<口令>/danmaku` |

测试：`node scripts/test-live.js`（不开 Electron、不花钱；要先 `npm install`，不然「pixi 随程序给」那一项会失败），端到端 `npm i --no-save playwright-core && node scripts/e2e-live.js`。

## 4. 各部分怎么工作

### 4.1 弹幕：弹幕姬转发

- `source: 'forward'`。弹幕姬（bililive_dm）+ 自己写的插件 `XiaokeForward`（DLL 放 `我的文档\弹幕姬\Plugins`，地址写在同目录 `XiaokeForward.txt` 第一行，就是控制台里给的 `…/danmaku` 地址）。
- 弹幕姬现在的版本**只能用主播身份码连**，填房间号不够。身份码在 B 站直播姬 / 开放平台里拿，只存在弹幕姬里，不进仓库、不进这份文档。
- 弹幕姬要从开始菜单的 `.appref-ms` 启动（直接开 exe 会说「打開方式不正確」）；远程时用 `explorer.exe "<appref 路径>"`。
- 进来的弹幕先上直播间弹幕栏（屏蔽词、想改她设定的不上屏），再进导播。没开播时收到的只计数，控制台能看到转发通了。

### 4.2 导播（`director.js`）

- 先后顺序（作者 2026-11-24 定）：**游戏里的事先说**（游戏台词按顺序念、再点评大事），再答谢、回弹幕，最后才冷场找话题。`dmWait: 12`：游戏连着说了两句以后，等了 12 秒的弹幕先回（0 = 严格游戏优先）。
- 叫她名字、问问题的弹幕优先；舰长、粉丝牌高的稍微加一点。弹幕多时判断模型挑（`useJudge`）。
- 礼物、SC、上舰用模板答谢，不花模型钱。
- 冷场 10 秒找话题（作者 2026-11-15 定）；开播先打招呼，前 5 分钟是暖场期。
- 上限：每分钟 8 句（`perMinute`），每小时 15 美元（`costCap`，到了只答谢不聊天）。
- 有一句已经想好在排队，就不再想新的（念一句要 20~40 秒，防止回话越堆越旧）。
- 下播存一份场次记录（本机 `plugin-data/live/sessions/`），再写一篇直播日记进插件记忆。

### 4.3 语音（VoiceStudio）

- `voice: 'pack'`：用人设文件夹 `desk-pet.json` 里 `live.voice` 的参考音和 instruct，调本机 VoiceStudio（`POST http://127.0.0.1:3900/generate`）。人设和音色放在作者的私人仓库里，**不进这个公开仓库**。
- 作者 2026-11-27 定的三条，都在代码里：
  1. **上一句说完再排下一句**：`index.js` 的 `show()` 按 WAV 实际时长等，画面提前说「念完了」也要等够；导播 `speak()` 一句一句排。
  2. **一句 ≤ 20 字**：提示词里要求，`director.js` 的 `maxChars: 20` 超出很多时在句末 / 逗号处截断。
  3. **音量 -3dB**：`voiceDb: -3`，页面里换算成增益（≈0.71）。
- VoiceStudio 第一次调用要 ~75 秒加载模型，之后每句约 8~40 秒；显存紧时会 OOM。

### 4.4 联动爬塔、联动跑团（#44）

- 爬塔发 `spire:state`（画面变了或每 15 秒）、`spire:say`（她说的话）、`spire:status`（状态灯、直觉前三）。直播这边：回弹幕时带上局面，她在游戏里说的话念给观众，出大事点评一句（进 Boss / 精英、打赢精英 / Boss、血量 ≤30%、换幕），两次点评至少隔 20 秒（`eventGap`）。
- **爬塔不等她说完话**（作者 2026-11-27）：游戏照常出手，说话那边自己排。爬塔里原来的 `liveWait` 已经删掉，**不要加回来**。开播时的免打扰（`plugin:live`）不会让爬塔停。
- 跑团相反：会等她在直播里把游戏里的话说完再往下（`live:backlog` 事件 + `plugins/games/trpg/table.js` 的 `liveWait`，最多等 60 秒）。点评跑团开场、大成功、大失败、疯狂、重伤倒下、结局。
- 开关：设置 `spire` / `trpg` 的 `{ on, say, react }`。

### 4.5 直播间网页 `/room`（酒馆风）

- 地址 `http://127.0.0.1:47330/o/<口令>/room`，在控制台里能复制。设计尺寸 1920×1080，浏览器源开 3840×2160 也行（页面整体缩放，PIXI 分辨率跟着提高）。
- 布局：左边牌匾标题 + 爬塔状态栏（角色 / 幕层 / 进阶 / 画面；HP / 金币 / 能量 / 药水 / 遗物；状态灯「思考中…」），中间挖空给游戏画面（默认 x88 y205 1280×720，`?gx ?gy ?gw` 可改），右边弹幕栏和 Live2D 半身像，底栏左边状态灯右边她说的话。
- 背景：`room.bg`（夜）/ `room.bgDay`（白天），18:00 换夜、06:00 换白天，交叉淡入；`?time=day|night` 强制。作者用的是 4K 放大过的酒馆图 `tavern-night-3840.png` / `tavern-day-3840.png`。
- 参数：`?pose=bust|stage`（默认半身）、`?gut=1` 显示直觉（默认不上直播画面）、`?music=0` 这一页不放音乐、`?preview=1` 预览。
- 页面文件每次请求现读，改 html / js 只要刷新浏览器源，不用重启桌宠。
- 说话时播模型的 `Talk` 动作组（幅度已调小），说得久每 4 秒再来一段。
- **换 Live2D 模型**：PIXI 按地址缓存贴图，改了模型文件页面不一定重读。稳妥的办法是把 `.model3.json` 复制成一个新文件名，设置 `live2d.model` 指向新文件，再重启桌宠，页面收到新地址会重载。不用去点直播姬。

### 4.6 Live2D（zz73r）

- 直播用的是 zz73r（齐肩发、外棕内橙披肩、棕帽、风吹物理）。模型和 Cubism Core 都不在仓库里（Core 是 Live2D 的专有文件），设置里填路径。
- 2026-11-27 改过的地方（都有备份，见第 7 节）：
  - 帽子、头发的白边去掉了（defringe）。
  - 待机 / 说话动作调平静：眼球左右上下 ×0.25、歪头 AngleZ ×0.35（作者：少左右看、少歪头）。
  - 眼睛画到前发下面（改了 moc3 的绘制顺序，闭眼贴片去掉了头发），眉毛仍在头发上面。
- 以后重做或改绑骨用 skill `live2d-ai-rigging`；拆层规则：头发从上到下一整束不能断，眼睛图层不含头发、画在头发下面。

### 4.7 直播音乐（#52）

- 只放本机曲库，**不开放点歌**（作者 2026-11-26 定）。音乐在直播间页面里放，直播姬不用另加音源。
- 设置 `music`：`{ on, dir, volume 35, duck 25, fade 2, scene true, order 'shuffle' }`。她说话时压到 25%；开播开始放、下播停。
- 曲库结构：根目录（或「平时」）= 平时放的；子文件夹「战斗」「Boss」「商店」「篝火」= 爬塔到那种画面放的（没有就退回平时，Boss 没有用战斗的）。
- 曲名：先看 `曲目.json` / `music.json`，再看 mp3 / m4a 标签，最后按文件名「作者 - 曲名」猜，去掉 `01`、`P1-` 这种序号。右下角曲名牌「♪ 曲名 — 作者」。
- 控制台有「下一首 / 暂停 / 重新读曲库」。
- 作者用的曲库是本机一个现成文件夹（36 首 m4a，商用歌曲，没有分场景子文件夹）。**B 站版权风险作者知道，2026-11-27 决定直接用**，不用再问。

### 4.8 直播姬（哔哩哔哩直播姬 6.12）

- 作者用直播姬开播，不是 OBS。场景 2：**游戏采集**（杀戮尖塔 2）+ **游戏音频** + **浏览器源「小克直播间」**（就是 `/room`，盖在游戏采集上面，游戏从挖空处露出来）。桌面音频和麦克风静音（她的声音和音乐都从浏览器源出）。
- 改之前的直播姬配置备份在 `%LOCALAPPDATA%\bililive\User Data\<账号号码>\backup-before-xiaoke-20261127-003535`。
- 远程用 Windows-MCP 点直播姬不可靠（菜单、弹窗截不到），能不碰就不碰。

### 4.9 封面

16:9（1920×1080）和 4:3（1440×1080）两张：酒馆全景 + 左上大标题 + 高清眨眼半身像（去过白边）。成品和源文件在项目文件 `xiaoke-obs/`（`xiaoke-live-cover-*.jpg`、`cover/cover.html`、`cover43.html`、`shot*.ps1`），不在仓库。

### 4.10 Live2D 乐器动作 zz73t（未接入）

- zz73t = zz73s + 乐器：参数 `ParamInstrument` 切换（0 垂手 / 1 鲁特琴 / 2 里拉琴 / 3 小提琴），`ParamStrum` 让拨弦的手臂转；动作组 `PlayLute` / `PlayLyre` / `PlayViolin`（12 秒循环，fade 0）。预览 `play-preview.mp4`。
- 现在**没进直播间、直播插件里没有任何触发**，作者**还没挑用哪种乐器**（草图里推荐 A 鲁特琴 / C 里拉琴 / D 小提琴，长笛、陶笛会挡嘴）。
- 详细交接在 `E:\AI\xiaoke\live2d\v7\PROGRESS.md`（项目文件也有一份 `xiaoke-live2d/handoff/PROGRESS.md`）。那之后 Gemini 可能改过文件，接手前先看一遍。

## 5. 已经定了、不用再问的

- 开播、关播、第一次正式开播都要作者自己点 / 同意；插件不发弹幕、不发动态。
- 先游戏、再弹幕、最后冷场；冷场 10 秒。
- 语音：上一句说完再下一句、≤20 字、-3dB。
- 爬塔直播时不等说话；跑团等。
- 音乐只放本机曲库、不点歌；用现成的商用曲库，风险已知。
- Live2D 动作要克制（少看左右、少歪头）。
- 人设、音色只放私人仓库，不进这个仓库。

## 6. 已知问题

- 直播回弹幕的模型现在设的是 codex 命令行（最高档），11-26 彩排里一句回话要 ~90 秒；Claude Sonnet 低档 2~22 秒。要不要换没定。
- 直播设置里 `director.topic` 还写着「彩排测试」，正式开播前改掉。
- 曲库 36 首都没有标签，只有 3 首能从文件名猜出作者；有几首文件名有错字。作者给出作者名的话可以写一份 `曲目.json`。
- 帽子下面那条深色带是前发贴图里画的发带，提过可以去掉，作者没回。
- 内存：11-26 彩排时 Windows 提交内存到上限（同时开着 ComfyUI、PSD2Live），桌宠崩、录像截断。直播前把这些关掉。
- GitHub CI 的 Windows / Mac 任务在 main 上也是没跑起来就失败（没有 runner），不是代码问题。

## 7. 作者 Windows 上的部署（写文档时查过）

- 程序：`E:\AI\xiaoke\app`，分支 `xiaoke-local`（9102bdc），没切到 main。main 只多了 #42 的「爬塔心得每类最多 20 条」，切不切都行，没问过作者。
- 直播设置：`%APPDATA%\xiaoke-pet\plugin-data\live\config.json`（有口令，别外传）。现在是 `source: forward`、`voice: pack`、`voiceDb: -3`、`quietPet: true`，联动爬塔 / 跑团全开。
- Live2D：`live2d.model = E:\AI\xiaoke\live2d\v7\zz73r\anim\runtime\xiaoke-eyeunder.model3.json`（为了让页面重载换过文件名），Core `E:\AI\xiaoke\live2d\cubism-core\live2dcubismcore.min.js`。备份：`anim\textures_before_defringe_20261127`、`anim\motions_before_calm_20261127`、`anim\textures_before_eyefix_20261127`、`anim\moc_before_eyeunder_20261127`。
- 乐器模型：`E:\AI\xiaoke\live2d\v7\zz73t\anim\runtime\`（`xiaoke-instruments.model3.json`）。
- 背景：`E:\AI\xiaoke\obs\tavern-night-3840.png`、`tavern-day-3840.png`（放大脚本 `obs\upscale\up4k.py`，1920 原图在 `obs\bg\1920-orig`）。
- 曲库：`E:\AI\xiaoke\obs\music`（36 首 m4a + 一个 txt）。
- 人设：`E:\AI\xiaoke\persona`（私人仓库的本机克隆）。
- 弹幕姬插件地址：`我的文档\弹幕姬\Plugins\XiaokeForward.txt`。
- 彩排录像和复盘：`E:\AI\xiaoke\archive\live-spire-test-20261126\`。部署时别动 `archive\`。

## 8. 接下来

1. 让作者挑乐器（鲁特琴 / 里拉琴 / 小提琴），再定什么时候拿出来（比如放音乐时、冷场时、作者手动）。然后：直播间换成 zz73t 模型（按 4.5 换新文件名的办法），在 `overlay-page.js` / `index.js` 加触发，播 `Play*` 动作组；记得说话时的 `Talk` 动作别把乐器切掉。
2. 正式开播前：改 `director.topic`、定回弹幕的模型、关掉吃内存的程序、用彩排（`source: rehearsal`）走一遍。
3. 作者愿意的话，补曲库的 `曲目.json` 和分场景子文件夹。
4. 要不要把 Windows 切到 main，问作者一句。
