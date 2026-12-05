# 爬塔的「直觉」：接 AlphaDefect

直觉是可选的。开了以后，她每次想的时候提示里多一段「你的直觉」，内容是 AlphaDefect 网络对这一步给出的前 3 个选项和把握，战斗里是它这一回合一步步会怎么打，记录里用 ✦ 标出来。拿主意的是她自己：默认照直觉有把握的走法来，要改得在打算里说出直觉没算到的具体理由（设置里「信直觉」可以关，关了直觉只当参考）。

AlphaDefect（https://github.com/hmty-CHEN/AlphaDefect-Public ，代码和网络权重是 MIT）是《杀戮尖塔2》的强化学习网络，进阶 10 胜率大约六到七成。这个插件不带它的代码和权重，需要你自己下载。

## 什么时候有直觉

- 底层模组要用 STS2-Agent，因为要用到这局的种子和卡牌、事件的内部 ID。
- 要是她来玩的单人局。「你玩她看」时你自己点的步子插件看不到，引擎会跟不上。多人联机局没有直觉，网络只学过单人。
- 这局要从头开始跟。插件在后台开一个无头引擎，用同样的种子、角色和进阶开同一局，真游戏每走一步，引擎也走一步。中途接上的局插件没记下前面的步子，打了存档补丁（见下面装法 1.5）就按游戏存档接上，没打就没有直觉。桌宠重开没关系，走过的步子存在插件数据目录的 `intuition/<种子>.json` 里，会照着重放。
- 引擎和真游戏要对得上。血量、金币、手牌、敌人任何一样不一样就算跟丢了（只差一步画面不算）：打了存档补丁的话，插件读游戏的存档 `current_run.save` 在引擎里按存档重开，接着给直觉；没打补丁这局余下就不给了。记录里都会说原因。常见的原因有：游戏版本不对、解锁进度和引擎不一样（奖励池不同）、你手动点了一下、水晶球小游戏。
- 网络锁游戏版本。下面这几个角色的网络能在 **v0.113.1** 上用：

| 角色 | 权重（放在 AlphaDefect 目录下） | Release |
|---|---|---|
| 铁甲战士 IRONCLAD | `weights/files_v6/ironclad_ema_v24782.pt` | weights-v6 |
| 亡灵契约师 NECROBINDER | `weights/files_v6/necrobinder_raw_v25875.pt` | weights-v6 |
| 愚者 FOOL | `weights/files_v5/fool_ema_v24181.pt` | weights-v5 |
| 故障机器人 DEFECT | `weights/files_v1/student_e_v165018.pt` | weights-v1 |
| 静默猎手 SILENT | `weights/files_v4/silent_ema_v26428.pt`（插件会自动用 obs_format 23） | weights-v4 |

储君（Regent）只有 v0.111.0 的网络，所以没有直觉。

引擎版本要和游戏版本一致，否则同一个种子开出来的局不一样，引擎跟不上：

- 游戏是 **v0.113.1**：用仓库顶层的引擎，设置里「游戏版本」选 v0.113.1。
- 游戏是 **v0.114.0**（2026-11-25 的公测版）：用仓库里 `game-v0.114.0/` 的引擎，设置里「游戏版本」选 v0.114.0。目前还没有在 v0.114.0 上训练过的网络，用的还是上面那些 v0.113 的网络。AlphaDefect 作者说明它能正确载入旧网络。这次更新主要改的是愚者（约四十张牌重做，新增一张牌），另外改了伤害的结算方式，所以铁甲、亡灵、故障机器人、静默猎手的直觉应该和以前差不多，愚者的直觉会弱一些，因为网络没见过新牌。

## 装法（Windows，PowerShell）

需要：.NET 9 SDK、Python 3.12（再装 numpy 和 torch，CPU 版就够）、Git，还有 GitHub CLI（`gh`，用来下载权重，也可以去网页上手动下载）。

```powershell
# 0. 放在哪都行，比如 E:\AI\AlphaDefect-Public
cd E:\AI
git clone https://github.com/hmty-CHEN/AlphaDefect-Public.git
cd AlphaDefect-Public

# 1. 拷一份游戏程序集，再解出本地化文本（游戏在 v0.113.1 分支上）
$G = "C:\Program Files (x86)\Steam\steamapps\common\Slay the Spire 2"
$V = "E:\AI\sts2-game\v0.113.1"
robocopy "$G\data_sts2_windows_x86_64" $V /E
python tools\extract_pck.py "$G\SlayTheSpire2.pck" "$V\res" localization/eng/ localization/zhs/ localization/completion.json

# 1.5（建议）给引擎打「从存档开局」的补丁：直觉跟丢了能按游戏存档接上（中途接上的局也能有直觉）。重复运行不会重复改
python <桌宠目录>\plugins\games\spire\intuition\engine_patch.py E:\AI\AlphaDefect-Public   # 游戏 v0.114.0 就写 ...\AlphaDefect-Public\game-v0.114.0

# 2. 编译无头引擎，再自检一下（游戏是 v0.114.0 的话，第 1 步的目录换成 v0.114.0，这里换成 cd game-v0.114.0\engine\Sts2Headless; 编译完 cd ..\..\..）
cd engine\Sts2Headless; dotnet build -c Release -p:Sts2GameDir=$V; cd ..\..
$env:STS2_GAME_DIR = $V; dotnet engine\Sts2Headless\bin\Release\net9.0\Sts2Headless.dll selfcheck

# 3. Python 环境（插件会自动找 AlphaDefect 目录里的 .venv）
py -3.12 -m venv .venv
.venv\Scripts\pip install numpy torch

# 4. 下载网络权重，核对校验和（下面以铁甲战士为例）
gh release download weights-v6 -R hmty-CHEN/AlphaDefect-Public -D weights/files_v6
```

然后打开爬塔窗口，进「设置」：

1. 「底层模组」选 STS2-Agent。
2. 勾上「直觉」。「AlphaDefect 目录」填 `E:\AI\AlphaDefect-Public`，「游戏程序集」填上面的 `$V`（`E:\AI\sts2-game\v0.113.1`）。「Python」可以不填。
3. 点「检查直觉」，看到「准备好了」就可以了（后面写着「跟丢了能按存档接上」说明补丁打上了）。第一次要载入 torch，会慢一点。
4. 开一局新的（从主菜单开始，让她点「出发」最稳），记录里出现 ✦ 开头的行就说明直觉在工作。

## 说明

- 每局开始时引擎要先启动，载入网络大约需要几秒到十几秒，之后每一步不到一秒（CPU 就够，一个网络约 78 MB 内存）。
- 战斗里她一次会写好一整回合的出牌，所以直觉给的也是这一回合的整套打法：在引擎里存下现在的局面，照网络最看好的一步步走到结束回合，再恢复原样。推的时候先换掉以后要用的随机数、重洗抽牌堆，手里一多出新牌就停，所以看不到真游戏接下来的牌序。战斗以外只看当前这一步。
- 直觉的选项用游戏画面上的名字写（牌名、敌人名、手牌编号），她好对上号。
- 复盘对照（设置里可以关）：每局打完，在另一个引擎里照她这局走过的步子重放一遍，每个要选的地方对照网络的看法，把各类画面一致多少、常见的分歧、代价最大的几步连同当时的局面写进她的复盘，让她自己找出是哪条心得、哪种习惯选错了。结果存在插件数据目录的 `intuition/audit-<种子>.json`。只在一局结束以后做，大约半分钟到两分钟。
- 直接照做（设置里「直接照做 … 把握到 90% 时」，填 0 关掉）：直觉最看好的一步把握到了这个数，就停 0.4 秒直接点，不再问模型，记录里写「直觉 N%，直接照做」。不到这个数的还是她自己想。奖励画面（领金币、药水、遗物）不走这一条，网络训练时这些是自动领的，没学过。
- 选牌时「不拿牌」是正式的选项。网络给的选项里本来就有「跳过」，现在不管它排第几，直觉里都单独写一行「不拿牌（跳过）：N%」，她和判断模型的提示里也各有一句提醒。
- 不用想的步子（和开不开直觉无关）：奖励画面上的金币直接领（身上有「拿不到金币」这类遗物时才交给她想）；药水栏有空位时药水直接领；有遗物时问她一次，只让她看和现有遗物、卡牌的配合；选牌奖励先点开，看到牌再想；领完了自己点继续。进商店先打开货架，看到货再想。
- 水晶球小游戏引擎跟不了，这个房间里没有直觉；打完、游戏写了新存档以后按存档接上（要打存档补丁）。
- 选牌画面底下除了「跳过」，有的遗物会多给一个按钮（佩尔之翼的「献祭」、重掷）。原版 STS2-Agent 的 `skip_reward_cards` 只会按第一个能按的按钮，所以她点不了别的，直觉里这一项会注明「现在的模组点不了」。模组要是支持 `skip_reward_cards` 带 `option_index`（按第几个按钮），并在 `reward.alternatives` 的每一项里带 `enabled`，插件就会把这些按钮列给她（动作 `card_reward_alt`），直觉也能对上。
- 打开「选择题交给判断模型」时，判断模型也能看到直觉。
- AlphaDefect 是在 Linux / WSL 上开发的，Windows 原生运行它的引擎还没实测过。要是「检查直觉」不通过，把提示的原因发给我。
- 插件和 AlphaDefect 之间的协议见 `intuition/alphadefect_bridge.py` 开头的说明。
