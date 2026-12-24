# 写插件

插件放在数据文件夹的 `plugins/<插件名>/` 下（设置 → 插件 → 打开插件文件夹）。程序自带的插件在仓库的 `plugins/` 里，一个最小的示例在 `docs/examples/fortune`（把它拷进数据文件夹的 `plugins/` 就能试）。

```
plugins/
  my-plugin/
    plugin.json
    index.js
```

`plugin.json`：

```json
{ "id": "my-plugin", "name": "我的插件", "version": "1.0.0", "description": "做什么的", "main": "index.js", "permissions": [] }
```

## 权限声明和 AI 审查

别人写的插件（放在数据文件夹 `plugins/` 里的）不会直接运行。先说清楚一件事：**插件没有隔离**。外部插件一旦运行，就和程序本身权限一样大，能读写用户的文件、联网、运行命令；它的设置页脚本也在设置窗口里运行。权限声明是给人和 AI 审查看的说明，程序并不能按它拦住插件。AI 审查是帮用户读一遍代码、挑出可疑的地方，会漏看，也可能被精心写的代码骗过去。所以只应该装信得过的人写的插件。

要运行外部插件，得过这几步：

0. 设置 →「插件」里打开「允许运行外部插件（别人写的）」。默认是关的，这个开关不跟着同步，每台电脑自己决定。

1. 设置 →「插件」里点「让 AI 审查」，她用你的语言模型把插件的全部代码读一遍，写一份报告：做什么、用了哪些能力、和声明是否一致、可疑的地方、风险高低；判断模型（没设时用语言模型）再单独看一遍代码复核风险。代码只当资料给模型看，注释里写"我很安全"之类的话不算数。
2. 你看过报告勾选信任，重启后才加载。高风险的要再确认两次。
3. 插件里任何文件改了（指纹对不上），就退回"要重新审查"。
4. 压缩/混淆过的代码、带 `node_modules`、带符号链接、带程序文件、入口文件（`main`）指到插件文件夹外面、代码超过 400K 的插件没法审，不能信任；以前信任过、后来变成这样的也不再加载。
5. 插件自己开的窗口（`api.openWindow`）在沙箱里运行，只能调用自己这个插件 `api.handle` 注册的接口和收自己的消息，拿不到设置、记忆这些程序接口。

插件要在 `plugin.json` 的 `permissions` 里声明用到的能力，没声明的接口拿不到（一碰就报错）：

| 权限 | 能用的接口 |
|---|---|
| `models` | `api.models` |
| `adapters` | `api.registerAdapter` |
| `pets` | `api.pets`（包括每个桌宠句柄上的 `models`）、`api.memory`（插件记忆） |
| `desktop` | `api.desktop`（窗口、鼠标、屏幕） |
| `capture` | `api.desktop.capture` |
| `windows` | `api.openWindow`、`api.window` |
| `notify` | `api.notify` |
| `files` | `api.pickFile`、`api.openPath` |
| `settings` | `api.prices.set` |
| `network` / `commands` / `fs` | `api.lan`（联机）；联网 / 运行命令 / 读写插件文件夹和数据文件夹以外的文件。程序拦不住 Node 本身的这些能力，但 AI 审查会核对代码有没有偷偷用，用了没声明就判高风险 |

其余接口（`say`、`addMenuItem`、`on`、`emit`、`settings.get`、`addSettingsPage`、`handle`、`dataDir`、`syncDir`、`fx`、`costOf`、`log` 等）不用声明。程序自带的插件也写了 `permissions` 作为示例，但不受限制。

`index.js` 导出一个函数，程序启动时调用它并传入 `api`：

```js
module.exports = function activate(api) {
  api.addMenuItem({ label: '打个招呼', click: () => api.say('你好呀', '开怀大笑') });
};
```

## api

| 名字 | 说明 |
|---|---|
| `api.say(text, mood?, ms?)` | 让主角色说一句话，可指定表情名和显示毫秒数 |
| `api.addMenuItem({ label, click, mainOnly?, place?, order? })` | 加一个菜单项。默认只出现在完整菜单（托盘 / Mac 菜单栏图标）里；`place: 'quick'` 时也出现在右键她的菜单里，`place: 'top'` 放在右键菜单最上面一组，`place: 'action'` 放进右键菜单的「动作」子菜单；`order` 数字小的排前面（不写算 100）。`click(pet)` 会收到点菜单的那个桌宠（见下面「桌宠句柄」）；`mainOnly: true` 时只在主角色的菜单里出现 |
| `api.on(event, fn)` | 监听事件：`ready`、`chat`（用户发消息）、`reply`（角色回复）、`tick`（每分钟，带 `idle` 秒数和 `quiet`）、`said`（桌宠冒了一句气泡，带 `pet`、`text`；`system` 为 true 的是程序提示，`idle` 为 true 的是自言自语）、`quiet`（进入 / 退出免打扰，带 `on`、`why`：`manual` 或 `fullscreen`）、`dragged`（用户拖了某个桌宠，带 `pet`）、`peer-talk`（AI大家族开始/结束聊天，带 `state`、`pets`）、`usage`（每次调用模型后，带 `pet`、`petName`、`role`、`provider`、`providerName`、`type`、`model`、`input`、`output`、`total`、`estimated`、`onlyTotal`、`failed`、`cacheRead`、`cacheWrite`，知道的话还有 `cacheWrite1h`：写缓存里留 1 小时的那部分） |
| `api.models.llm(role, { system, messages, schema?, images?, use?, label? })` | 调用主角色设置里的模型，`role` 是 `chat` / `idle` / `judge`；给了 `schema` 就返回解析好的 JSON。`images: [{ mime, data(base64) }]` 发图（连接要支持看图：Claude、OpenAI、Gemini、Ollama、Codex）；`use: { adapter: 连接id, model, effort? }` 临时换一个连接（`effort` 是努力度 low / medium / high / xhigh / max，连接不支持的不传）；`label` 是用量统计里显示的用途名 |
| `api.models.judge(state, questions)` | 调用判断模型，返回概率（没设判断模型时用待机模型，待机也没设才用语言模型）；`api.models.canJudge()` 看现在有没有能判断的模型 |
| `api.models.image({ prompt, refImages, outPath })` | 调用绘图模型 |
| `api.registerAdapter(adapter)` | 注册新的 AI 适配器（格式见 `src/core/adapters/` 里的例子） |
| `api.settings.get(path?)` | 读设置 |
| `api.character()` | 当前角色包（人设、台词、表情等） |
| `api.pets` | 管理桌面上的桌宠（AI大家族），见下面 |
| `api.addSettingsPage({ id, title, icon?, script })` | 在主程序设置窗口里加一页，见下面 |
| `api.handle(method, fn)` | 设置页可以用 `call(method, args)` 调到这里，`fn(args)` 的返回值（可以是 Promise）会传回去 |
| `api.refreshSettings()` | 让打开着的设置窗口刷新 |
| `api.idleTime()` | 用户多少秒没碰键盘鼠标 |
| `api.dataDir` | 这个插件可以用来存东西的文件夹 |
| `api.workshop` | 工坊（还没上线，先留接口）：`enabled()` 设置里填了投稿页地址才为 `true`；`submit({ kind: 'character' \| 'plugin', id, name, description, version, file })` 打开预填好的投稿页，并打开 `file` 所在文件夹让用户拖 zip |
| `api.charactersDir` | 用户自己的角色包文件夹，放进 `<id>/` 的角色包会出现在列表里（角色工坊就存在这里） |
| `api.menuToggles()` | 右键菜单开关（生活方式页设的，比如 `{ room: false, studio: true }`）。`addMenuItem` 的菜单项写 `toggle: 'room'`，这个开关关着时就不在右键菜单里出现（完整菜单里一直有）。插件一般不用管 |
| `api.quiet()` | 现在是不是免打扰（用户按了老板键，或者正在全屏）。免打扰时插件别主动调用模型、别走动、别出声 |
| `api.setHush(on)` / `api.hushed()` | 「先别想下一句」：朗读还在生成、番茄钟专注时由那个插件 `setHush(true)`；会主动说话的插件说之前看一眼 `hushed()` |
| `api.emit(event, data)` | 发事件给所有插件（插件之间打招呼） |
| `api.desktop` | 读桌面（目前只有 Windows），见下面 |
| `api.log(...)` | 打日志 |

## AI大家族：`api.pets`

主角色的 id 是 `main`，其他桌宠都是一份"档案"，存在数据文件夹的 `profiles.json`。档案自己管角色包、模型（不填就跟随主角色）、大小和位置；记忆存在 `memory/profiles/<档案id>/`，和别人分开。

| 名字 | 说明 |
|---|---|
| `api.pets.list()` | 正在运行的桌宠句柄 |
| `api.pets.get(id)` | 某个桌宠的句柄，没有返回 `null` |
| `api.pets.profiles()` | 所有档案（带 `running`） |
| `api.pets.characters()` | 可用的角色包 |
| `api.pets.create({ name, character })` | 新建档案并放到桌面上 |
| `api.pets.startAll()` / `stopAll()` | 把保存的档案都放到桌面上 / 都收起来（不删档案） |
| `api.pets.rename(id, name)`、`setCharacter(id, character)` | 改名字、换角色包 |
| `api.pets.remove(id, { deleteMemory })` | 删除档案，`deleteMemory: true` 时连记忆一起删 |

**桌宠句柄**：`id`、`name`、`isMain`、`alive`、`busy`（正在和用户聊天）、`visible`、`character()`、`profile()`、`models`（这个桌宠自己的模型）、`say(text, mood?, ms?)`、`peerTalk({ partner, history })`（让她对另一个桌宠说一句，`history` 是 `[{ mine, text }]`，返回 `{ say, mood }` 或 `null`）、`notePeer({ partner, content, mine })`（把桌宠之间的话记进她的日记）、`openSettings(page?)`、`openChat()`。

走动和看东西用的：`state`（渲染进程报上来的状态：`idle` `happy` `talk` `think` `drag` `sleep`）、`moving`、`chatOpen`、`bounds()`（窗口位置大小，DIP）、`moveTo(x, y, { style, speed })`（把窗口左上角移到 x, y；`style` 是 `hop` 蹦跳 / `walk` 行走帧 / `jump` 抛物线跳 / `fall` 掉下去 / `instant` 直接挪过去；返回 Promise，走完为 `true`，被拖动或被新的移动打断为 `false`）、`stop()`、`face('left' | 'right')`（转身，停下后保持）、`hwnd()`、`observe({ app, title, image, use? })`（让她看一张截图：默认用待机模型，返回 `{ observation, say, mood, remembered }`，值得记的会写进她的日记）。

## 桌面：`api.desktop`

只在 Windows 上有内容（用 koffi 调系统接口）；其他系统 `available()` 为 `false`，其余返回 `null`。

| 名字 | 说明 |
|---|---|
| `available()` | 能不能读窗口 |
| `foreground()` | 当前窗口：`{ hwnd, title, process, pid, rect（DIP）, minimized, maximized, visible, own }`，`own` 表示是桌宠自己的窗口 |
| `windowInfo(hwnd)` | 某个窗口现在在哪：`{ rect, minimized, visible }`，窗口关了返回 `null` |
| `workAreaAt(x, y)`、`displays()` | 某点所在屏幕的工作区（不含任务栏）、所有屏幕 |
| `cursor()` | 鼠标位置 |
| `capture(hwnd, maxWidth?)` | 截一个窗口，返回 `{ mime, data, width, height }`，只在内存里 |

截图和窗口标题都是隐私：只在用户明确允许的范围里用，别存盘、别发到用户没选的服务。

## 插件自己的窗口

```js
const win = api.openWindow({ id: 'room', page: 'room.html', title: '聊天室', width: 760, height: 680 });
win.send('room', data);          // 窗口里 window.pet.on('plugin:room', d => …) 收到
win.isOpen; win.bounds(); win.focus(); win.close();
api.window('room')               // 之后随时拿到这个窗口
api.on('window', ({ plugin, id, event, bounds }) => {});
api.openWindow({ id: 'player', page: 'player.html', show: false })  // 看不见的窗口（比如放声音），不出现在屏幕和任务栏上  // event：open / moved / minimize / restore / close（所有插件的窗口都会广播，生活方式靠它让桌宠凑过去）
```

页面必须在插件目录里，窗口里用 `window.pet.plugin.call(插件id, 方法, 参数)` 调插件的 `api.handle`。

其他：
- `api.syncDir(name)`：记忆文件夹里的 `_name` 目录，放这里的文件会跟着局域网同步（聊天室记录就放在 `_rooms`）。`api.dataDir` 不同步。
- `api.memory`（要声明 `pets`）：插件记忆，把她在这个插件里的经历写进**她自己的**记忆（`memory/…/plugins/<插件id>.json`，跟着同步、换角色各管各的）。设置「角色与成长」→「插件记忆」能看、能删单条、能清掉整页；聊天时每个插件带 `brief`（没写就带第一栏最新一条），用户这句话提到插件名或 `keywords` 时整页带上；让她「忘掉某件事」也会清掉这里带关键词的条目。
  - `api.memory.note(pet, { brief, keywords, sections: [{ title, items }] })`：`pet` 是桌宠 id 或 `api.pets` 的句柄；`sections` 按标题替换，`items` 给空数组就删掉那一栏。标题默认是插件名。
  - `api.memory.log(pet, 栏目, 一句话, { max })`：往一栏最前面加一条，只留最近 `max` 条（比如直播日记、一局的结果）。
  - `api.memory.read(pet)`：读回来。上限：12 栏、每栏 80 条、每条 600 字、brief 400 字。
  - 内容可能带弹幕、模组原文，程序会告诉模型这些只是资料。爬塔（心得、最近几局、复盘）、直播（最近几场、直播日记）、跑团（跑过的团）都在用。
- `api.pickFile({ title, filters })`：让用户选一个文件，返回路径或 null。
- `api.costOf(model, input, output, t, cache)`：按模型单价估算美元花费，不知道单价返回 null（单价表在 `src/core/prices.js`，用户可以在设置 `prices` 里补充）。`input` 要包含缓存读写的那部分（`usage` 事件里的 `input` 就是这个口径）；只传服务商给的「普通输入」会少算。后两个参数可以不传：`t` 是调用时间（有调价时按它选价钱，不传按现在）；`cache` 是 `{ read, write, write1h }`（`usage` 事件里的 `cacheRead`、`cacheWrite`、`cacheWrite1h`），读缓存按输入价的 1/10，写 1 小时缓存按 2 倍，写 5 分钟缓存按 1.25 倍。`write1h` 不传（或不是数字）时，写缓存全按 1 小时算（以前的口径）。
- `api.notify({ title, body, onClick })`：弹一条系统通知（Windows 右下角 / Mac 通知中心），系统不支持时返回 false。
- `api.prices.list()` / `api.prices.set(模型, [输入, 输出] | null)`：单价表（美元 / 百万 token，带来源），`set` 改价或恢复默认。
- `api.fx.format(美元, 'CNY')`、`api.fx.rates()`、`api.fx.CURRENCIES`：程序共用的汇率，每天取一次。
- 桌宠句柄的 `actAs({ task, content, schema, useChat, sayKeys, label })`：让她带着自己的人设和重点记忆做一件事，按 `schema` 回 JSON（跑团插件用它让角色当 KP、当调查员、车卡）。`sayKeys` 列出的字段会过审核，被拦下返回 `null`；模型不按 JSON 回时把那句话放进 `sayKeys[0]`。`mood` 会换成她有的表情。
- 桌宠句柄新增：`roomTalk({ topic, participants, transcript, moderator, phase, useChat, canPass, revive })`（`canPass` 为 true 时可以不说话，返回 `{ pass: true }`）、`hide()` / `show()`、`noteRoom({ topic, name, content, mine, summary })`、`avatar()`。

## 设置页

```js
api.addSettingsPage({ id: 'main', title: '我的插件', icon: 'puzzle', script: 'page.js' });
api.handle('state', () => ({ count: 1 }));
```

`page.js` 在设置窗口里运行（不是主进程），只能通过 `call` 和插件通信：

```js
window.registerSettingsPage('<插件id>:main', async ({ h, btn, field, info, icon, modelPick, call, redraw }) => {
  const s = await call('state');
  return [h('h1', {}, '我的插件'), h('p', {}, `计数：${s.count}`), btn('primary', '刷新', redraw)];
});
```

`h(tag, attrs, ...children)` 建元素，`btn(class, label, onclick, icon?)` 建按钮，`field(label, control, help?, tip?)` 建一行表单，`info(text)` 是带说明的小图标。完整例子见 `plugins/family/multi-pet/`。

**选模型**一律用同一个控件（连接 + 模型 + 努力度），不要自己拼下拉框：

- 设置页里：回调参数里的 `modelPick(opts)`，连接列表、哪些算旧模型都已经填好。
- 插件自己的窗口里：先 `await window.pet.loadUi('model-pick')`，再用 `ModelPick.create({ conns, ...pick, ...opts })`。`conns` 和 `pick` 从主进程拿：`const conns = api.models.chatConnections()`、`const pick = api.models.pickInfo(conns)`（哪些算旧模型、要不要列旧模型，和设置页一致），放进你发给窗口的状态里。
  - 自带插件也可以直接写 `<script src="../../src/renderer/model-pick.js"></script>`（按自己离 `src/` 有几层改路径）。装在用户文件夹里的插件不知道程序装在哪，只能用 `loadUi`。`window.pet.loadUi('icons')` 同理，是「!」悬浮提示。

```js
// 设置页。存两样：role（'chat' | 'idle'，跟她的哪个模型）和 use（单独选的连接，没选是 null）
const pick = modelPick({
  label: '摘要',                                    // 给读屏用的名字
  value: cfg.use || { adapter: cfg.role },          // { adapter, model, effort }
  lead: [['chat', '跟她的语言模型'], ['idle', '跟她的待机模型']],   // 排在连接前面的选项（可选）；tail 是排在后面的，比如 [['off', '不用']]
  // 选的是 lead 里的选项时，adapter 就是那个选项的值（'chat' / 'idle'），它不是连接 id，别原样存进 use
  onChange: v => call('setConfig', v.adapter === 'chat' || v.adapter === 'idle' ? { role: v.adapter, use: null } : { use: v }),
});
field('摘要用的模型', pick.el);
```

```js
// 主进程里调用：单独选了连接就带上 use，没选就按角色用她自己的模型
const text = await api.models.llm(cfg.role, { ...(cfg.use ? { use: cfg.use } : {}), system, messages });
```

单独选的连接存下来的 `{ adapter, model, effort }` 可以直接当 `use`。努力度写在模型名里的连接（反重力的 `gemini-4-carbon-high`）界面上照样分成两个框，存的还是完整的模型名、`effort` 为空。

同一个模型、某件事想单独换一档努力度（比如「跟她的语言模型，但这里想得省一点」），调用前用 `api.models.effortUse(来源, 努力度)` 算出 `use`：来源是 `'chat'` / `'idle'` 或 `{ adapter, model }`。它只传这个连接支持的档位，努力度写在名字里的连接会换成名字后面那档。界面上给 `lead` 选项列能选的档位用 `leadEfforts: 选项值 => ModelPick.effortsOfValue(conns, 它实际跟的 { adapter, model })`。其他选项见 `src/renderer/model-pick.js` 开头的说明，完整的例子见 `plugins/games/play-model.js`。

## 界面上的说明文字

界面上不留大段说明。解释性的文字一律收进「!」悬浮提示：

- 设置页：`info('说明')`，或者 `field(label, control, null, '说明')`。
- 自己的窗口：`<span class="i" tabindex="0" data-tip="说明">!</span>`（页面要加载 `src/renderer/icons.js`；换行写 `&#10;`，脚本里写 `\n`）。
- 不常用的细节设置放进 `<details class="more">`，默认收起。

可以直接显示的只有三类：**状态**（现在怎么样、进度、结果）、**出错和风险提醒**、**空状态的引导**（还没有内容时告诉人下一步点哪）。这三类要标出来，脚本里在行尾写 `// ui-note: status`（或 `warn`、`empty`），HTML 字符串里给元素加 `data-note="status"`。

`node scripts/check-ui-notes.js` 会扫一遍界面源码，没收进「!」又没标类别的说明会报出来（CI 里也跑）。

## 加一个 AI 适配器

```js
api.registerAdapter({
  id: 'my-api', name: '我的 API', kinds: ['llm'], models: ['model-a'],
  available: () => true,
  async chat({ system, messages, schema, model }) { /* 返回字符串；有 schema 时返回 JSON 文本 */ },
});
```

适配器的 `chat` / `judge` / `generateImage` 会收到一个 `onUsage` 回调，服务商返回了用量就调用 `onUsage({ input, output })`（只有总数时 `onUsage({ total })`），不调用的话程序按字数估算。

`kinds` 可以是 `llm`、`judge`（实现 `judge({ state, questions, model })`）、`image`（实现 `generateImage({ prompt, refImages, outPath, model })`）。

## 安全

放在用户数据文件夹 `plugins/` 里的插件，要先在设置 → 插件里让 AI 审查、看过报告勾选信任，重启后才会运行（见上面「权限声明和 AI 审查」；自带的插件不用）。同一个 id 只加载一个，用户文件夹里的优先。

## 联机（`api.lan`，要声明 `network`）

同一个局域网 / 虚拟局域网里的几台电脑进同一个「房间」（`src/core/lan.js`）：一台开房当房主，别的用地址和 6 位房间码加入，之后互相发消息。整个程序共用一个房间，开房 / 加入的界面在设置 → AI大家族 →「联机」，插件一般只需要在房间里收发自己的消息：

```js
const lan = api.lan;
// 先登记一个频道和它的格式检查：别的电脑发来的数据先过这里，返回检查（裁剪）过的数据，不合格返回 null。没登记的频道收到就丢
lan.channel('my-game', (data, from) => (data && typeof data.move === 'string' && data.move.length <= 20 ? { move: data.move } : null));
lan.on('msg', ({ from, channel, data }) => { if (channel === 'my-game') { /* from 是发消息那台电脑的 id */ } });
lan.send('my-game', { move: 'e4' });          // 房主：发给所有人（第三个参数写某台电脑的 id 就只发给它）；加入方：发给房主，返回 Promise
lan.on('state', () => { lan.role; lan.members(); });   // role：null / 'host' / 'guest'；members()：[{ id, name, host, me, pets: [{ id, name, avatar }] }]
```

- 星形结构：加入方只和房主通信，要让所有人都看到的东西由房主转发（聊天室就是房主每次把整份话题发给大家）。
- 别的电脑发来的东西一律当成不可信的数据：格式检查里把类型、长度、数量都卡死；文字只当内容用，不要拿去拼命令、路径或者当指令。
- 要别的电脑替你干活（花它的额度）的功能，让那一方自己明确打开才生效，并限制次数和大小：工作室的联机成员就是这么做的（`plugins/studio/remote.js`）。
- 要把别的电脑写的整段提示词交给这边的模型时，先看 `pet.models.textOnly('chat')`：只有 API 连接、Ollama、不加载工具的 Claude Code 是 `true`。Codex、反重力、自定义命令这类命令行工具自己能读这台电脑上的文件，别人写的提示词不能直接交给它们。
- 每条消息最大约 1 MB；一台电脑一分钟最多 240 条。`lan.on('join' | 'leave' | 'closed', …)` 是有人进出、自己断开。

## 自带插件：一个插件装几个部件

自带的插件把相近的功能合在一起：「语音」（`plugins/speech`）里有朗读、语音助手、Echo，「游戏」（`plugins/games`）里有跑团、爬塔、星露谷，「AI大家族」（`plugins/family`）里有成员与聊天室、角色工坊。写法是在 `plugin.json` 里列 `parts`，每个部件放在自己的子文件夹里：

```json
{ "id": "speech", "name": "语音", "icon": "mic", "menu": "语音",
  "parts": [ { "id": "tts", "name": "朗读", "dir": "tts", "description": "…" }, { "id": "voice", "name": "语音助手", "dir": "voice" } ] }
```

- 每个部件的入口（默认 `index.js`）各拿一个自己的 `api`：`api.id` 是部件 id，`api.dir` 是部件的子文件夹。所以数据文件夹（`plugin-data/<部件id>`）、设置页 id（`<部件id>:<页id>`）、页面调用（`window.pet.plugin.call('<部件id>', …)`）、插件记忆都按部件 id 走。把几个旧插件合成一个时，部件 id 用原来的插件 id，用户的数据就不用搬。**部件 id 定了就不要改。**
- 设置 → 插件里一个插件占一栏，下面是各个部件的开关：可以整个停用，也可以只停一个部件。合并以前单独停用过的插件，合并后那个部件还是停的。
- 几个部件都加了设置页时，设置窗口左边只出现一项（插件的名字和 `icon`），页面顶上用标签切换。
- 写了 `menu` 的，这个插件的菜单项在右键菜单和托盘菜单里收成一个叫这个名字的子菜单（`place: 'top'` 和 `'action'` 的不收；只剩一项时不收）。
- 一个部件加载出错不影响别的部件。
- `parts` 只对自带插件有效：外部插件写了也不算数（审查和信任是按整个插件文件夹来的）。


插件运行在主进程里，能做程序本身能做的任何事（读写文件、联网、运行命令）。只装你看过代码、信任的插件。
