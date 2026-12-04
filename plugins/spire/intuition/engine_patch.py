"""给本地的 AlphaDefect 无头引擎加一个「从游戏存档开局」的入口（只改用户自己电脑上那份，不随本仓库分发引擎代码）。

直觉跟丢了（真游戏和引擎对不上）时，插件读真游戏的 current_run.save，用 {"op":"reset","mode":"save","save":<存档 JSON>}
在引擎里按真游戏此刻的样子重新开局，再补上这个房间里已经做过的动作，直觉就能接着判断。

用法：python engine_patch.py <AlphaDefect 的游戏版本目录，例如 E:\\AI\\AlphaDefect-Public\\game-v0.114.0>
改完要重新编译：dotnet build engine/Sts2Headless -c Release。重复运行不会重复加。
"""
import sys
from pathlib import Path

MARK = "小克爬塔插件补丁"

HEADLESS_ANCHOR = "    /// <summary>按游戏的单人开局流程开一局：建立后进入第一幕（Neow）。</summary>"
HEADLESS_ADD = f'''    /// <summary>（{MARK}）按游戏自己「继续游戏」的流程，从整局存档（current_run.save 的内容）接着开局。</summary>
    public static async Task LoadSave(string json)
    {{
        var r = MegaCrit.Sts2.Core.Saves.SaveManager.FromJson<MegaCrit.Sts2.Core.Saves.SerializableRun>(json);
        if (!r.Success || r.SaveData == null) throw new InvalidOperationException("存档读不了：" + r.ErrorMessage);
        var save = r.SaveData;
        var state = RunState.FromSerializable(save);
        await RunManager.Instance.SetUpSavedSingleplayer(state, save);
        RunManager.Instance.Launch();
        await RunManager.Instance.GenerateMap();   // 地图按存档里的 saved_map 还原
        var pre = save.PreFinishedRoom != null ? MegaCrit.Sts2.Core.Rooms.AbstractRoom.FromSerializable(save.PreFinishedRoom, state) : null;
        await RunManager.Instance.LoadIntoLatestMapCoord(pre);
    }}

'''

SESSION_ANCHOR = "    public static RunSession StartCombat(CombatSpec spec)"
SESSION_ADD = f'''    /// <summary>（{MARK}）从游戏自己的整局存档开局。</summary>
    public static RunSession StartFromSave(string saveJson)
    {{
        Observation.Stage = 0; Observation.BossPrev = Observation.BossNext = 0;
        var s = Begin(() => HeadlessRun.LoadSave(saveJson), combatOnly: false);
        s._origin = "从存档开局";
        return s;
    }}

    /// <summary>（{MARK}）按实时画面快照构造单帧决策（联机单人直觉参考用）。</summary>
    public static RunSession StartLive(Func<Task> setup, bool combatOnly)
    {{
        Observation.Stage = 0; Observation.BossPrev = Observation.BossNext = 0;
        var s = Begin(setup, combatOnly);
        s._origin = "实时快照";
        return s;
    }}

'''
SELECT_ANCHOR = "    internal PendingCardChoice? Selecting => _selecting;"
SELECT_NEW = "    internal PendingCardChoice? Selecting => _selecting;\n    internal IReadOnlyList<int> SelectedIndices => _selected;\n    internal void SetSelectingForLive(PendingCardChoice? pc) { _selecting = pc; _selected.Clear(); }"

SERVER_OLD = '''                        run = mode == "combat"
                            ? RunSession.StartCombat('''
SERVER_NEW = f'''                        run = mode == "save"   // {MARK}：从游戏存档开局
                            ? RunSession.StartFromSave(req.GetProperty("save").ValueKind == JsonValueKind.String ? req.GetProperty("save").GetString()! : req.GetProperty("save").GetRawText())
                            : mode == "combat"
                            ? RunSession.StartCombat('''
SERVER_LIVE_OLD = '''                    else throw new ArgumentException("未知操作 " + op);
                    decision = run!.GetDecision();'''
SERVER_LIVE_NEW = '''                    else if (op == "live")
                    {
                        var snap = req.GetProperty("snap").Deserialize<LiveSnap>(JsonOptions) ?? throw new ArgumentException("snap 不能为空");
                        (run, decision) = LiveSnapshot.Build(snap);
                        Time("live", sw);
                    }
                    else throw new ArgumentException("未知操作 " + op);
                    decision = op == "live" ? decision! : run!.GetDecision();'''


def patch(path: Path, anchor: str, add: str, replace: bool = False, check_text: str = "") -> str:
    raw = path.read_bytes()
    bom = raw.startswith(b"\xef\xbb\xbf")
    s = raw.decode("utf-8-sig")
    if "\r\n" in s:   # Windows 换行
        anchor, add = anchor.replace("\n", "\r\n"), add.replace("\n", "\r\n")
    marker = check_text or MARK
    if marker in s:
        return f"{path.name}（{marker}）：已经改过"
    if anchor not in s:
        raise SystemExit(f"{path} 里找不到要改的位置（引擎版本变了？）")
    s = s.replace(anchor, add if replace else add + anchor, 1)
    path.write_bytes((b"\xef\xbb\xbf" if bom else b"") + s.encode("utf-8"))
    return f"{path.name}：改好了"


def main():
    root = Path(sys.argv[1] if len(sys.argv) > 1 else ".").expanduser().resolve()
    eng = root / "engine" / "Sts2Headless"
    if not (eng / "Server.cs").is_file():
        raise SystemExit(f"{eng} 里没有 Server.cs")
    print(patch(eng / "HeadlessRun.cs", HEADLESS_ANCHOR, HEADLESS_ADD, check_text="LoadSave("))
    print(patch(eng / "Engine" / "RunSession.cs", SESSION_ANCHOR, SESSION_ADD, check_text="StartLive("))
    print(patch(eng / "Engine" / "RunSession.cs", SELECT_ANCHOR, SELECT_NEW, replace=True, check_text="SetSelectingForLive"))
    print(patch(eng / "Server.cs", SERVER_OLD, SERVER_NEW, replace=True, check_text="StartFromSave"))
    print(patch(eng / "Server.cs", SERVER_LIVE_OLD, SERVER_LIVE_NEW, replace=True, check_text="LiveSnapshot.Build"))


if __name__ == "__main__":
    main()
