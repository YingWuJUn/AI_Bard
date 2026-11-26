"""小克爬塔的「直觉」：用 AlphaDefect 的网络给当前局面的候选打分（用户 2026-11-25：「把它写成小克的直觉」）。

AlphaDefect（https://github.com/hmty-CHEN/AlphaDefect-Public ，MIT）是《杀戮尖塔2》的强化学习网络，用户自己下载仓库、权重、编译它的无头引擎；
这里不带它的任何代码，运行时从用户给的目录 import。

做法（同 AlphaDefect 直播用的「镜像」，见它的 python/sts2rl/headless_search.py）：
  网络读的观测只有它的无头引擎（跑游戏自己的代码）编得出来，所以开一个无头引擎进程，用真游戏这局的种子、角色、进阶开同一局，
  真游戏里每走一步，这里在引擎里走对应的那一步；引擎的局面和真游戏一样时，网络在引擎的观测上给候选打分，就是真游戏这一步的直觉。
  对不上（中途接上的局、玩家手动点了、模组和引擎的流程不一样、解锁进度不同导致奖励池不同……）这一局余下就不给直觉。

协议：标准输入一行一个 JSON 请求，标准输出一行一个 JSON 回答（带同样的 id）。日志只写标准错误。
  {"id":1,"op":"hello"}
  {"id":2,"op":"start","character":"IRONCLAD","ascension":10,"seed":"WXJVZBQFK2","weights":"…/ironclad_ema_v24782.pt","replay":[3,0,…]}
  {"id":3,"op":"advise","real":{…},"k":3}             → {"ok":true,"top":[{"canon":[…],"p":0.62,"label":"出 STRIKE_IRONCLAD → CULTIST"}],…}
  {"id":4,"op":"step","want":{"k":"play","hand":0,"target":{"id":"CULTIST","nth":0}},"real":{…}}   → {"ok":true,"index":3,"tape":[…]}
  {"id":5,"op":"solve","budget":900}   → 作弊模式：另开一个引擎从现在这一步起反复推演，找一条通关路线
      推演中会先回几行 {"id":5,"progress":{…}}，最后 {"ok":true,"win":true,"tape":[…],"tries":12,…}
  {"id":6,"op":"pick","cands":[want…],"real":{…}}   → 照通关路线，真游戏这一步该点 cands 里的哪一个：{"ok":true,"pick":2,"label":"…"}
  {"id":7,"op":"trial","character":"IRONCLAD","weights":"…","deck":[{"id":"BASH","up":0},…],"options":[{"label":"拿旋风斩","add":[{"id":"WHIRLWIND"}]},…],
      "encounters":["elite","ENCOUNTER.XXX"],"n":8}   → 双人局用：拿她自己的牌组在引擎里单人试打几场，比较各个选项的胜率和掉血
  {"id":8,"op":"close"}
real 是插件从真游戏读到的简况：screen、hp、max_hp、gold，战斗里再有 hand（卡牌 ID 列表）、enemies（[{id, hp}]）。
用法：python -I alphadefect_bridge.py --ad <AlphaDefect 目录> --game <游戏程序集目录> [--dll …] [--dotnet dotnet]
"""
from __future__ import annotations

import argparse
import json
import os
import struct
import subprocess
import sys
import traceback
from pathlib import Path

MODE_RUN = 1
# 引擎的决策类型（sts2env.protocol.DecisionKind）→ 真游戏（STS2-Agent）里可能出现的屏幕
KIND_SCREENS = {
    "COMBAT": {"COMBAT"}, "CARD_SELECT": {"CARD_SELECTION", "COMBAT"}, "CARD_REWARD": {"REWARD"}, "BUNDLE": {"BUNDLE_SELECTION"},
    "REWARDS": {"REWARD"}, "EVENT": {"EVENT"}, "REST_SITE": {"REST"}, "SHOP": {"SHOP", "FAKE_MERCHANT"}, "TREASURE": {"CHEST"},
    "MINIGAME": {"CRYSTAL_SPHERE"}, "MAP": {"MAP"}, "GAME_OVER": {"GAME_OVER"},
}
LEAVE_FORMS = {"leave", "cancel", "skip_relic"}


def n_(x) -> str:
    """ID 统一写法：去掉 CARD. / MONSTER. 这类前缀和升级的 +，大写（模组和引擎写法可能不一样）。"""
    return str(x if x is not None else "").rsplit(".", 1)[-1].rstrip("+").upper()


def log(*a):
    print(*a, file=sys.stderr, flush=True)


class Engine:
    """AlphaDefect 的无头引擎进程（engine/Sts2Headless serve）：一行 JSON 请求，回长度前缀的二进制。"""

    def __init__(self, dotnet: str, dll: Path, game: Path):
        env = dict(os.environ, STS2_GAME_DIR=str(game), DOTNET_CLI_TELEMETRY_OPTOUT="1")
        self.p = subprocess.Popen([dotnet, str(dll), "serve"], stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=sys.stderr, env=env, bufsize=0)

    def ask(self, req: dict) -> bytes:
        self.p.stdin.write((json.dumps(req, ensure_ascii=False) + "\n").encode("utf-8"))
        self.p.stdin.flush()
        (n,) = struct.unpack("<i", self._read(4))
        body = self._read(n)
        if n >= 4 and struct.unpack_from("<i", body)[0] == -1:
            raise RuntimeError("引擎：" + body[4:].decode("utf-8", "replace"))
        return body

    def _read(self, n: int) -> bytes:
        out = b""
        while len(out) < n:
            c = self.p.stdout.read(n - len(out))
            if not c:
                raise RuntimeError(f"引擎进程退出了（返回码 {self.p.poll()}）")
            out += c
        return out

    def close(self):
        try:
            self.p.stdin.write(b'{"op":"close"}\n'); self.p.stdin.flush(); self.p.wait(timeout=5)
        except Exception:
            self.p.kill()


class Bridge:
    def __init__(self, a):
        self.ad = Path(a.ad).expanduser().resolve()
        self.game = Path(a.game).expanduser().resolve() if a.game else None
        self.dll = Path(a.dll).expanduser().resolve() if a.dll else self.ad / "engine" / "Sts2Headless" / "bin" / "Release" / "net9.0" / "Sts2Headless.dll"
        self.dotnet = a.dotnet or "dotnet"
        self.engine: Engine | None = None
        self.nets: dict[str, object] = {}
        self.net = None
        self.obs = None
        self.reset_req: dict | None = None
        self.tape: list[int] = []
        self.off = ""          # 这一局对不上了：原因（空 = 还跟着）
        self.mods = None
        self.solver: Engine | None = None   # 作弊模式推演用的第二个引擎（不打扰跟着真游戏的那个）
        self.trialer: Engine | None = None  # 双人局试打用的引擎（单场战斗模式）
        self.route: list[int] = []          # 推演出来的通关路线（从开局起的整条动作序列）
        self.emit = lambda rid, obj: None   # 推演进度：main() 换成往标准输出写一行

    # ---- 准备

    def _import(self):
        if self.mods:
            return self.mods
        sys.path.insert(0, str(self.ad / "python"))
        import numpy as np  # noqa: F401
        import torch
        from sts2env.protocol import parse, DecisionKind
        from sts2rl.model import ModelConfig, PolicyValueNet, load_state
        from sts2rl.features import Ragged, collate_ragged
        from sts2rl.greedy import equivalence_classes
        torch.set_num_threads(max(1, min(4, os.cpu_count() or 1)))
        self.mods = dict(np=__import__("numpy"), torch=torch, parse=parse, DecisionKind=DecisionKind, ModelConfig=ModelConfig,
                         PolicyValueNet=PolicyValueNet, load_state=load_state, Ragged=Ragged, collate=collate_ragged, eq=equivalence_classes)
        return self.mods

    def hello(self, req):
        problems = []
        if not (self.ad / "python" / "sts2rl").is_dir():
            problems.append(f"AlphaDefect 目录不对（找不到 {self.ad / 'python' / 'sts2rl'}）")
        if not self.dll.is_file():
            problems.append(f"还没编译无头引擎（找不到 {self.dll}）")
        if not self.game or not (self.game / "sts2.dll").is_file():
            problems.append(f"游戏程序集目录不对（{self.game or '没填'} 里没有 sts2.dll）")
        ver = ""
        try:
            ver = (self.ad / "engine" / "game_version.txt").read_text("utf-8").strip()
        except Exception:
            pass
        try:
            self._import()
        except Exception as e:
            problems.append(f"Python 里缺东西（要 numpy 和 torch）：{e}")
        try:   # 打过「从存档开局」的补丁没有（engine_patch.py）：打过了跟丢能按存档接上
            resync = "小克爬塔插件补丁" in (self.ad / "engine" / "Sts2Headless" / "Server.cs").read_text("utf-8-sig")
        except Exception:
            resync = False
        return {"ok": not problems, "problems": problems, "engine_game_version": ver, "python": sys.version.split()[0], "resync": resync}

    def _load_net(self, path: str):
        if path in self.nets:
            return self.nets[path]
        m = self._import()
        blob = m["torch"].load(path, map_location="cpu", weights_only=True)
        net = m["PolicyValueNet"](m["ModelConfig"](**blob["config"]["model"])).eval()
        m["load_state"](net, blob["state"], blob.get("content_names"))
        self.nets[path] = (net, int(blob.get("obs_format") or 0))
        return self.nets[path]

    # ---- 一局

    def start(self, req):
        net, fmt = self._load_net(req["weights"])
        self.net = net
        if self.engine is None:
            self.engine = Engine(self.dotnet, self.dll, self.game)
        self.reset_req = {"op": "reset", "mode": "run", "character": req["character"], "ascension": int(req.get("ascension") or 0),
                          "seed": str(req["seed"]), "labels": True, "auto_relics": False, "auto_gold": False,
                          # 地图决策附带路线摘要：网络训练、评测时都开着（run_search 也是）。没开时网络选路几乎是瞎选，
                          # 同一批 12 个种子贪心打进阶 10：没开赢 2 局，开了赢 8 局（2026-11-26 实测）
                          "route_summary": True}
        fmt = int(req.get("obs_format") or 0) or fmt     # 有的网络换游戏版本要指定观测格式（静默猎手在 v0.113.1 上用 23）
        if fmt:
            self.reset_req["obs_format"] = fmt
        replay = [int(x) for x in (req.get("replay") or [])]
        r = dict(self.reset_req)
        if replay:
            r["replay"] = replay
        self.obs = self._parse(self.engine.ask(r))
        self.tape = replay
        self.off = ""
        self.route = [int(x) for x in (req.get("route") or [])]
        return {"ok": True, "decision": self._kind(), "floor": int(self.obs.floor), "steps": len(self.tape)}

    def resync(self, req):
        """跟丢了以后按真游戏现在的样子接着来：用真游戏的整局存档（进房间时存的）在引擎里重新开局，
        再补上进房间以后已经做过的动作（wants），对得上就接着给直觉。要先给引擎打补丁（engine_patch.py）。"""
        if self.engine is None or self.net is None:
            return {"ok": False, "error": "还没在引擎里开局"}
        save = req.get("save")
        if not save:
            return {"ok": False, "error": "没有存档"}
        r = {"op": "reset", "mode": "save", "save": save if isinstance(save, str) else json.dumps(save, ensure_ascii=False),
             "labels": True, "auto_relics": False, "auto_gold": False, "route_summary": True}
        fmt = (self.reset_req or {}).get("obs_format")
        if fmt:
            r["obs_format"] = fmt
        try:
            self.obs = self._parse(self.engine.ask(r))
        except RuntimeError as e:
            if "character" in str(e) or "KeyNotFound" in str(e):
                return {"ok": False, "error": "引擎还没打「从存档开局」的补丁（运行 plugins/spire/intuition/engine_patch.py 再重新编译）"}
            raise
        self.tape = []
        self.route = []
        self.card_skips = 0
        real = req.get("real") or {}
        for want in req.get("wants") or []:
            if (want or {}).get("k") == "noop":
                continue
            want = self._skip_adj(want)
            st = self._state()
            idx = match(want, st.get("choices") or [], st)
            if idx is None and want.get("k") == "map":
                # 存档是打完房间时写的（PreFinishedRoom），读出来引擎停在奖励 / 休息处这类收尾画面，真游戏已经点掉了：替它点到地图再选
                # （2026-11-26 第 2 局：战斗、休息处后跟丢，每次都要等进了下一个房间、有新存档才接上）
                st = self._catch_up({"screen": "MAP"}, st)
                idx = match(want, st.get("choices") or [], st)
            if idx is None:
                if _passes(want):
                    continue
                self.off = f"按存档重开以后补不上这一步（{json.dumps(want, ensure_ascii=False)}；引擎在 {self._kind()}，候选 {json.dumps((st.get('choices') or [])[:8], ensure_ascii=False)}）"
                return {"ok": False, "off": self.off}
            self._step(idx)
            self._skip_note(want)
        st = self._catch_up(real, self._state())
        why = "" if not _same_screen(real, self._kind()) else self._check(real, st)
        if why:
            self.off = "按存档重开了也对不上：" + why
            return {"ok": False, "off": self.off}
        self.off = ""
        return {"ok": True, "decision": self._kind(), "floor": int(self.obs.floor), "steps": len(self.tape)}

    def _parse(self, body: bytes):
        return self._import()["parse"](body)

    def _kind(self) -> str:
        return self._import()["DecisionKind"](int(self.obs.header[1])).name

    def _state(self) -> dict:
        return json.loads(self.engine.ask({"op": "state"}).decode("utf-8"))

    def _step(self, idx: int):
        self.obs = self._parse(self.engine.ask({"op": "step", "action": int(idx)}))
        self.tape.append(int(idx))

    # 引擎停在真游戏已经过去的画面（比如奖励只剩「离开」、宝箱拿完、事件结束）：替它点掉，最多几步
    def _catch_up(self, real: dict, st: dict) -> dict:
        screen = str(real.get("screen") or "").upper()
        for _ in range(6):
            if not screen or screen in KIND_SCREENS.get(self._kind(), set()):
                return st
            # 引擎在选路线：说明引擎已经走在真游戏前面了（真游戏还停在奖励 / 事件上点「继续」），选路线要等真游戏自己选，不能替它点。
            # （第 7 层断线就是这里：领完药水引擎直接到了地图，真游戏还在奖励界面，这里替它走了唯一的路线，引擎跑到了第 8 层。）
            if self._kind() == "MAP":
                return st
            ch = st.get("choices") or []
            leave = [i for i, c in enumerate(ch) if c and c[0] in LEAVE_FORMS]
            if len(ch) == 1:
                self._step(0)
            elif len(leave) == 1:
                self._step(leave[0])
            else:
                return st
            st = self._state()
        return st

    def _check(self, real: dict, st: dict) -> str:
        """引擎和真游戏对得上吗？对不上返回原因。"""
        screen = str(real.get("screen") or "").upper()
        if screen and screen not in KIND_SCREENS.get(self._kind(), {screen}):
            return f"画面不一样（引擎在 {self._kind()}，游戏在 {screen}）"
        if st.get("in_combat"):
            p = st.get("player") or {}
            hp, gold = p.get("hp"), p.get("gold")
        else:
            p = st.get("run") or {}
            hp, gold = p.get("hp"), p.get("gold")
        for k, v in (("hp", hp), ("gold", gold)):
            rv = real.get(k)
            if rv is not None and v is not None and int(rv) != int(v):
                return f"{'血量' if k == 'hp' else '金币'}不一样（引擎 {v}，游戏 {rv}）"
        if st.get("in_combat") and real.get("hand") is not None:
            eh = [n_(c.get("id")) for c in st.get("hand") or []]
            if sorted(eh) != sorted(n_(x) for x in real["hand"]):
                return f"手牌不一样（引擎 {eh}，游戏 {real['hand']}）"
        if st.get("in_combat") and real.get("enemies") is not None:
            ee = sorted((n_(e.get("id")), e.get("hp")) for e in st.get("enemies") or [] if e.get("alive"))
            re_ = sorted((n_(e.get("id")), e.get("hp")) for e in real["enemies"])
            if ee != re_:
                return f"敌人不一样（引擎 {ee}，游戏 {re_}）"
        return ""

    def advise(self, req):
        if self.engine is None or self.net is None or self.obs is None:
            return {"ok": False, "off": "还没在引擎里开局"}
        if self.off:
            return {"ok": False, "off": self.off}
        real = req.get("real") or {}
        st = self._catch_up(real, self._state())
        if not _same_screen(real, self._kind()):
            # 画面不一样多半是一边快了一步（真游戏还在点「继续」），等下一步对上再说，不算跟丢
            return {"ok": True, "top": [], "kind": self._kind(), "behind": f"画面不一样（引擎在 {self._kind()}，游戏在 {real.get('screen')}）"}
        why = self._check(real, st)
        if why:
            self.off = why
            return {"ok": False, "off": why}
        m = self._import()
        o = self.obs
        n = o.num_actions
        if n <= 1:
            return {"ok": True, "top": [], "kind": self._kind(), "single": True}
        logits, values = self._net_out(o)
        p = m["torch"].softmax(logits, -1).numpy()
        # 一模一样的候选（两张一样的打击）合成一类，概率加起来（同 AlphaDefect 的 greedy.merged_argmax）
        cls = m["eq"](o)
        tot: dict[int, float] = {}
        for i, c in enumerate(cls):
            tot[c] = tot.get(c, 0.0) + float(p[i])
        choices = st.get("choices") or []
        labels = o.labels or []
        k = max(1, min(8, int(req.get("k") or 3)))
        top = sorted(tot.items(), key=lambda x: -x[1])[:k]
        return {"ok": True, "kind": self._kind(), "value": values,
                "top": [{"index": i, "p": round(v, 4), "canon": choices[i] if i < len(choices) else None, "label": labels[i] if i < len(labels) else ""} for i, v in top]}

    def _net_out(self, o):
        """网络对这个观测的候选打分（logits，只取前 num_actions 个）和局面估值。"""
        m = self._import()
        r = m["Ragged"].from_obs([o], m["np"].array([MODE_RUN]))
        r.tok_priv[:] = 0          # 不给网络看隐藏信息（AlphaDefect 实机也是这样）
        with m["torch"].no_grad():
            logits, values = self.net(m["collate"](r).to("cpu"))
        return logits[0, :o.num_actions].float(), (float(values[0]) if values is not None else None)

    def _choose(self, o, temp: float, rng) -> int:
        """推演时选一步：temp <= 0 时照网络最看好的（一样的候选合成一类再比），否则按概率抽。"""
        n = o.num_actions
        if n <= 1:
            return 0
        m = self._import()
        logits, _ = self._net_out(o)
        if temp <= 0:
            p = m["torch"].softmax(logits, -1).numpy()
            cls = m["eq"](o)
            tot: dict[int, float] = {}
            for i, c in enumerate(cls):
                tot[c] = tot.get(c, 0.0) + float(p[i])
            best = max(tot, key=lambda c: tot[c])
            return next(i for i, c in enumerate(cls) if c == best)
        p = m["torch"].softmax(logits / temp, -1).numpy().astype("float64")
        p /= p.sum()
        return int(rng.choice(n, p=p))

    # ---- 作弊模式：用这局的种子在引擎里反复推演，找一条通关的路

    def _rollout(self, eng: "Engine", start: list, temp: float, rng, max_steps: int = 8000) -> dict:
        m = self._import()
        r = dict(self.reset_req)
        if start:
            r["replay"] = list(start)
        o = m["parse"](eng.ask(r))
        tape, maps = list(start), []
        for _ in range(max_steps):
            if o.done:
                break
            if m["DecisionKind"](int(o.header[1])).name == "MAP":
                maps.append(len(tape))      # 选路之前的位置：之后从这里回退重来
            a = self._choose(o, temp, rng)
            o = m["parse"](eng.ask({"op": "step", "action": int(a)}))
            tape.append(int(a))
        return {"win": bool(o.done and o.victory), "done": bool(o.done), "act": int(o.act), "floor": int(o.floor), "hp": int(o.hp), "tape": tape, "maps": maps}

    def solve(self, req):
        """先照网络最看好的走一遍；没通关就从死前几层的选路处回退，按概率换着走，越试不出来退得越远，直到通关或时间用完。"""
        import time
        if self.net is None or self.reset_req is None:
            return {"ok": False, "error": "还没在引擎里开局"}
        m = self._import()
        rid = req.get("id")
        t0 = time.time()
        budget = max(10.0, float(req.get("budget") or 900))
        temp = float(req.get("temp") or 0.8)
        per = max(1, int(req.get("per") or 6))
        rng = m["np"].random.default_rng(int(req.get("rng") or 1))
        if self.solver is None:
            self.solver = Engine(self.dotnet, self.dll, self.game)
        prefix = list(self.tape)
        score = lambda x: (x["win"], x["floor"], x["hp"])  # noqa: E731
        best = self._rollout(self.solver, prefix, 0.0, rng)
        tries, back, used = 1, 1, 0
        self.emit(rid, {"tries": tries, "floor": best["floor"], "act": best["act"], "secs": round(time.time() - t0)})
        while not best["win"] and time.time() - t0 < budget:
            pts = [k for k in best["maps"] if k >= len(prefix)] or [len(prefix)]
            i = max(0, len(pts) - back)
            line = self._rollout(self.solver, best["tape"][:pts[i]], temp, rng)
            tries += 1
            used += 1
            if score(line) > score(best):
                best, back, used = line, 1, 0
            elif used >= per:
                back, used = (back + 1 if i > 0 else 1), 0
            self.emit(rid, {"tries": tries, "floor": best["floor"], "act": best["act"], "secs": round(time.time() - t0)})
        res = {"ok": True, "win": best["win"], "tries": tries, "secs": round(time.time() - t0), "floor": best["floor"], "act": best["act"], "hp": best["hp"]}
        if best["win"]:
            # 再从头放一遍确认：同一条动作序列在引擎里确实通关
            r = dict(self.reset_req)
            r["replay"] = best["tape"]
            o = m["parse"](self.solver.ask(r))
            if not (o.done and o.victory):
                return {**res, "win": False, "error": "通关路线重放对不上（引擎不确定？）"}
            self.route = best["tape"]
            res["tape"] = best["tape"]
        return res

    # ---- 双人局的推演：引擎只能开单人局，所以拿她自己的牌组单人试打本幕的精英 / Boss，比较选项（只当相对参考）

    def trial(self, req):
        import time
        net, fmt = self._load_net(req["weights"])
        m = self._import()
        if self.trialer is None:
            self.trialer = Engine(self.dotnet, self.dll, self.game)
        t0 = time.time()
        budget = max(5.0, float(req.get("budget") or 120))
        n = max(1, min(40, int(req.get("n") or 8)))
        rid = req.get("id")
        fmt = int(req.get("obs_format") or 0) or fmt
        base = [{"id": n_(c.get("id")), "up": int(c.get("up") or 0)} for c in req.get("deck") or []]
        encounters = [str(e) for e in (req.get("encounters") or ["elite"])][:4]
        old_net, self.net = self.net, net
        results = []
        opts = req.get("options") or [{"label": "现在的牌组"}]
        try:
            for oi, opt in enumerate(opts):
                cap = budget * (oi + 1) / len(opts)   # 每个选项分到一样的时间，后面的选项不会因为前面用完了时间就一场没打
                deck = [dict(c) for c in base]
                for c in opt.get("remove") or []:
                    k = next((i for i, x in enumerate(deck) if x["id"] == n_(c)), None)
                    if k is not None:
                        deck.pop(k)
                for c in opt.get("upgrade") or []:
                    k = next((i for i, x in enumerate(deck) if x["id"] == n_(c) and x["up"] == 0), None)
                    if k is not None:
                        deck[k]["up"] = 1
                for c in opt.get("add") or []:
                    deck.append({"id": n_(c.get("id") if isinstance(c, dict) else c), "up": int((c.get("up") if isinstance(c, dict) else 0) or 0)})
                row = {"label": opt.get("label") or f"选项 {oi + 1}", "fights": 0, "wins": 0, "hp_lost": 0, "by": {}}
                for enc in encounters:
                    w = lost = cnt = 0
                    for k in range(n):
                        if time.time() - t0 > cap:
                            break
                        spec = {"character": req["character"], "ascension": int(req.get("ascension") or 0), "seed": f"T{k}", "act": int(req.get("act") or 0),
                                "encounter": enc, "deck": [{"id": c["id"], "upgrades": c["up"]} for c in deck],
                                "relics": [n_(x) for x in (req.get("relics") or []) + (opt.get("relics_add") or [])] or None, "potions": [n_(x) for x in ((opt["potions"] if "potions" in opt else req.get("potions")) or [])],
                                "hp": int(req.get("hp") or 0) or None, "max_hp": int(req.get("max_hp") or 0) or None}
                        r = {"op": "reset", "mode": "combat", "spec": spec, "labels": False}
                        if fmt:
                            r["obs_format"] = fmt
                        o = m["parse"](self.trialer.ask(r))
                        hp0 = int(o.hp)
                        for _ in range(3000):
                            if o.done:
                                break
                            a = self._choose(o, 0.0, None)
                            o = m["parse"](self.trialer.ask({"op": "step", "action": int(a)}))
                        won = bool(o.done and o.victory)
                        cnt += 1
                        w += won
                        lost += (hp0 - int(o.hp)) if won else hp0
                    row["by"][enc] = {"fights": cnt, "wins": w, "hp_lost": lost}
                    row["fights"] += cnt
                    row["wins"] += w
                    row["hp_lost"] += lost
                results.append(row)
                self.emit(rid, {"done": oi + 1, "of": len(req.get("options") or [1]), "secs": round(time.time() - t0)})
        finally:
            self.net = old_net
        return {"ok": True, "results": results, "secs": round(time.time() - t0)}

    def pick(self, req):
        """照通关路线：真游戏这一步该点哪一个候选（cands 是插件把真游戏能点的每个动作翻成的 want）。"""
        if self.engine is None or self.obs is None:
            return {"ok": False, "off": "还没在引擎里开局"}
        if self.off:
            return {"ok": False, "off": self.off}
        route = [int(x) for x in (req.get("route") or self.route)]
        pos = len(self.tape)
        cands = req.get("cands") or []
        real = req.get("real") or {}
        st = self._state()
        ch = st.get("choices") or []
        if not route or route[:pos] != self.tape or pos >= len(route):
            return {"ok": False, "off": "这局已经离开通关路线了" if pos < len(route) else "通关路线走完了", **self._detour(cands, ch, st)}
        target = route[pos]
        labels = self.obs.labels or []
        label = labels[target] if target < len(labels) else json.dumps(ch[target] if target < len(ch) else target, ensure_ascii=False)
        for i, w in enumerate(cands):
            if match(w, ch, st) == target:
                return {"ok": True, "pick": i, "label": label}
        # 真游戏要先点一下才看得到路线要的那个（开宝箱、打开商店货架）
        for i, w in enumerate(cands):
            if (w or {}).get("k") == "noop":
                return {"ok": True, "pick": i, "label": "打开"}
        # 真游戏还停在上一个画面要点「继续 / 确认」，引擎已经过去了
        if not _same_screen(real, self._kind()):
            for i, w in enumerate(cands):
                if _passes(w or {}):
                    return {"ok": True, "pick": i, "label": "继续"}
        return {"ok": False, "off": f"真游戏里找不到通关路线的下一步（{label}）", **self._detour(cands, ch, st)}

    def _detour(self, cands, ch, st):
        """路线断了：真游戏和引擎都有的选项里挑网络最看好的一个先走（引擎还能跟上），走完插件再从这里重新推演。
        真游戏这一步在引擎里一个都对不上（比如事件的随机物品不一样）就返回空，没法接着跟。"""
        both = [(i, j) for i, j in ((i, match(w, ch, st)) for i, w in enumerate(cands)) if j is not None]
        if not both:
            return {}
        try:
            logits, _ = self._net_out(self.obs)
            i, j = max(both, key=lambda x: float(logits[x[1]]) if x[1] < len(logits) else -1e9)
        except Exception:
            i, j = both[0]
        labels = self.obs.labels or []
        return {"detour": i, "detour_label": labels[j] if j < len(labels) else ""}

    def step(self, req):
        if self.engine is None or self.net is None or self.obs is None:
            return {"ok": False, "off": "还没在引擎里开局"}
        if self.off:
            return {"ok": False, "off": self.off}
        want = req.get("want") or {}
        if want.get("k") == "noop":
            return {"ok": True, "index": None, "steps": len(self.tape)}
        want = self._skip_adj(want)
        st = self._state()
        ch = st.get("choices") or []
        idx = match(want, ch, st)
        if idx is None:
            # 引擎还停在上一个画面（真游戏自己点掉的）：先追一下再找
            st = self._catch_up(req.get("real") or {}, st)
            ch = st.get("choices") or []
            idx = match(want, ch, st)
        if idx is None and _passes(want) and not _same_screen(req.get("real") or {}, self._kind()):
            # 真游戏还停在上一个画面里点「继续 / 确认」（比如涅奥选完遗物后的「继续」），引擎已经自己走过去了：这一步不用跟
            return {"ok": True, "index": None, "steps": len(self.tape)}
        if idx is None:
            self.off = f"引擎里找不到这一步（{json.dumps(want, ensure_ascii=False)}；引擎的候选 {json.dumps(ch[:12], ensure_ascii=False)}）"
            return {"ok": False, "off": self.off, "engine": _brief(self._kind(), st)}
        self._step(idx)
        self._skip_note(want)
        return {"ok": True, "index": idx, "steps": len(self.tape), "tape": self.tape, "engine": _brief(self._kind(), self._state())}

    # 选牌奖励点了「跳过」：真游戏里那个奖励还留在列表上（第几个照算），引擎里直接没了。
    # 之后真游戏说「第 n 个选牌奖励」，引擎里要减掉这一屏已经跳过的个数（2026-11-26 第 5 局：COLORFUL_PHILOSOPHERS 给三个选牌奖励，跳过两个后第三个对不上）
    def _skip_adj(self, want: dict) -> dict:
        n = getattr(self, "card_skips", 0)
        if n and want.get("k") == "reward" and _reward_kind(want.get("type")) == "CARD":
            return {**want, "nth": max(0, int(want.get("nth") or 0) - n)}
        return want

    def _skip_note(self, want: dict):
        if want.get("k") == "card_skip":
            self.card_skips = getattr(self, "card_skips", 0) + 1
        elif self._kind() not in ("REWARDS", "CARD_REWARD"):
            self.card_skips = 0

    def close(self, req=None):
        if self.engine:
            self.engine.close()
            self.engine = None
        for k in ("solver", "trialer"):
            if getattr(self, k):
                getattr(self, k).close()
                setattr(self, k, None)
        return {"ok": True}


def _brief(kind: str, st: dict) -> dict:
    """跟丢时引擎那边的样子（记下来查原因）：画面、层数、血、敌人血。"""
    p = (st.get("player") if st.get("in_combat") else st.get("run")) or {}
    out = {"kind": kind, "hp": p.get("hp"), "gold": p.get("gold")}
    if st.get("in_combat"):
        out["enemies"] = [(n_(e.get("id")), e.get("hp")) for e in st.get("enemies") or [] if e.get("alive")]
        out["hand"] = [n_(c.get("id")) for c in st.get("hand") or []]
    return out


def _reward_kind(x) -> str:
    """奖励类别两边写法不一样：模组 Card / RemoveCard / SpecialCard，引擎 CARDS / CardRemovalReward / SpecialCardReward。"""
    k = n_(x)
    if k.endswith("REWARD"):
        k = k[:-6]
    k = k.rstrip("S")
    return {"CARDREMOVAL": "REMOVECARD"}.get(k, k)


def _passes(want: dict) -> bool:
    """只是离开当前画面、不做选择的动作（继续、确认、取消，事件里的「继续 / 离开」）。"""
    k = want.get("k")
    if k in ("proceed", "confirm", "cancel"):
        return True
    return k == "event" and any(w in str(want.get("text_key") or "").upper() for w in ("PROCEED", "LEAVE"))


def _same_screen(real: dict, kind: str) -> bool:
    screen = str(real.get("screen") or "").upper()
    return not screen or screen in KIND_SCREENS.get(kind, {screen})


def _nth_enemy(enemies: list, idx):
    """敌人下标 → (ID, 同 ID 里第几只)；和真游戏那边一样按全部敌人（含死了的）的顺序数。"""
    if idx is None or idx < 0 or idx >= len(enemies):
        return None
    eid = n_(enemies[idx].get("id"))
    return (eid, sum(1 for e in enemies[:idx] if n_(e.get("id")) == eid))


def match(want: dict, ch: list, st: dict):
    """插件发来的真游戏动作（want）→ 引擎候选的下标；找不到返回 None。候选的规范形式见 AlphaDefect 的 engine/Sts2Headless/Engine/StateProbe.cs。"""
    k = want.get("k")
    enemies = st.get("enemies") or []
    tgt = want.get("target")
    tkey = (n_(tgt.get("id")), int(tgt.get("nth") or 0)) if isinstance(tgt, dict) else None
    wid = n_(want.get("id"))
    up = lambda x: 1 if x else 0  # noqa: E731
    found = []
    for i, c in enumerate(ch):
        if not c:
            continue
        f = c[0]
        if k == "play" and f == "play" and c[1] == want.get("hand") and _nth_enemy(enemies, c[2]) == tkey:
            found.append(i)
        elif k == "end_turn" and f == "end_turn":
            found.append(i)
        elif k == "potion" and f == "potion" and (c[1] == want.get("slot") or n_(c[1]) == wid) and (not st.get("in_combat") or _nth_enemy(enemies, c[2]) == tkey):
            found.append(i)
        elif k == "discard_potion" and f == "discard_potion" and (c[1] == want.get("slot") or n_(c[1]) == wid):
            found.append(i)
        elif k == "select" and f == "select" and n_(c[1]) == wid and up(c[2]) == up(want.get("up")) and c[3] == int(want.get("nth") or 0):
            found.append(i)
        elif k == "confirm" and f == "confirm":
            found.append(i)
        elif k == "map" and f == "map" and c[1] == want.get("row") and c[2] == want.get("col"):
            found.append(i)
        elif k == "card_reward" and f == "card_reward" and n_(c[1]) == wid and up(c[2]) == up(want.get("up")):
            found.append(i)
        elif k == "rest" and f == "rest" and str(c[1]).upper() == str(want.get("id") or "").upper():
            found.append(i)
        elif k == "relic" and f == "relic" and n_(c[1]) == wid:
            found.append(i)
        elif k == "skip_relic" and f == "skip_relic":
            found.append(i)
        elif k == "bundle" and f == "bundle" and c[1] == want.get("index"):
            found.append(i)
        elif k == "buy" and f == "buy" and str(c[1]).upper() == str(want.get("cat") or "").upper() and (want.get("cat") == "REMOVAL" or n_(c[2]) == wid):
            found.append(i)
        elif k == "event" and f == "event" and want.get("text_key") and c[1] == want.get("text_key"):
            found.append(i)
    if found:
        if k == "event" and len(found) > 1:
            # 同一个 text_key 有好几个选项（2026-11-26 第 7 局：THE_FUTURE_OF_POTIONS 每瓶药水一个 POTION 选项，配成了第一瓶，给的牌不一样）
            return found[min(int(want.get("kn") or 0), len(found) - 1)]
        return found[0]
    if k == "play" and tkey is not None:
        # 真游戏出牌带了目标，引擎里这张牌不选目标（2026-11-26 第 5 局：FRANTIC_ESCAPE 对 THE_INSATIABLE）：同一张手牌不带目标的就是它
        loose = [i for i, c in enumerate(ch) if c and c[0] == "play" and c[1] == want.get("hand") and c[2] is None]
        if len(loose) == 1:
            return loose[0]
    if k == "potion":
        # 引擎里有的药水不选目标（比如攻击药水是选一张牌），真游戏却带着目标：同一个药水位不带目标的那个就是它
        # （2026-11-26 第 5 局：攻击药水对 ENTOMANCER 用，引擎候选是 ["potion", 1, null]）
        loose = [i for i, c in enumerate(ch) if c and c[0] == "potion" and c[2] is None and (c[1] == want.get("slot") or n_(c[1]) == wid)]
        if loose:
            return loose[0]
    if k == "reward":            # 同类奖励里的第几个（STS2-Agent 不给药水、遗物奖励的 ID）
        same = [i for i, c in enumerate(ch) if c and c[0] == "reward" and _reward_kind(c[1]) == _reward_kind(want.get("type"))]
        n = int(want.get("nth") or 0)
        return same[n] if n < len(same) else None
    if k == "card_skip":
        alts = [i for i, c in enumerate(ch) if c and c[0] == "card_alt"]
        skip = [i for i in alts if "skip" in str(ch[i][1]).lower()]
        return (skip or alts or [None])[0]
    if k == "event":             # 没有 text_key（或两边的写法对不上）：按事件选项的顺序
        evs = [i for i, c in enumerate(ch) if c and c[0] == "event"]
        tk = str(want.get("text_key") or "")
        if tk and "." in tk and any(str(ch[i][1]).startswith(tk.split(".")[0] + ".") for i in evs):
            return None          # 同一个事件、写法一样却对不上：真游戏这个选项引擎里没有（比如无尽传送带上的随机物品），别按顺序硬配
        n = want.get("index")
        return evs[n] if isinstance(n, int) and 0 <= n < len(evs) else None
    if k == "proceed":
        lv = [i for i, c in enumerate(ch) if c and c[0] in LEAVE_FORMS]
        if lv:
            return lv[0]
        evs = [i for i, c in enumerate(ch) if c and c[0] == "event" and "PROCEED" in str(c[1]).upper()]
        if evs:
            return evs[0]
        # 只剩一个候选也别把「继续」配到地图的路口上：休息处锻造选完牌，引擎直接回到地图，真游戏还要点一下「继续」；
        # 以前这一步会被当成「走地图第 0 个路口」，引擎进了别的房间（2026-11-26 第 4 局三次跟丢都是这样）
        return 0 if len(ch) == 1 and (ch[0] or [None])[0] != "map" else None
    if k == "cancel":
        lv = [i for i, c in enumerate(ch) if c and c[0] == "cancel"]
        return lv[0] if lv else None
    return None


def main():
    # Windows 上默认编码是系统代码页（日文系统 cp932、中文系统 gbk），中文写不出来：统一用 UTF-8
    for s, kw in ((sys.stdin, {}), (sys.stdout, {}), (sys.stderr, {"errors": "replace"})):
        try:
            s.reconfigure(encoding="utf-8", **kw)
        except Exception:
            pass
    ap = argparse.ArgumentParser()
    ap.add_argument("--ad", required=True)
    ap.add_argument("--game", default="")
    ap.add_argument("--dll", default="")
    ap.add_argument("--dotnet", default="")
    b = Bridge(ap.parse_args())
    out = sys.stdout

    def emit(rid, progress):
        out.write(json.dumps({"id": rid, "progress": progress}, ensure_ascii=False) + "\n")
        out.flush()
    b.emit = emit
    for line in sys.stdin:
        line = line.strip().lstrip("\ufeff")
        if not line:
            continue
        rid = None
        try:
            req = json.loads(line)
            rid = req.get("id")
            op = req.get("op")
            if op == "close":
                res = b.close(req)
                out.write(json.dumps({"id": rid, **res}, ensure_ascii=False) + "\n"); out.flush()
                break
            fn = {"hello": b.hello, "start": b.start, "advise": b.advise, "step": b.step, "solve": b.solve, "pick": b.pick, "trial": b.trial, "resync": b.resync}.get(op)
            res = fn(req) if fn else {"ok": False, "error": f"不认识 {op}"}
        except Exception as e:
            log(traceback.format_exc())
            res = {"ok": False, "error": f"{type(e).__name__}: {e}"}
        out.write(json.dumps({"id": rid, **res}, ensure_ascii=False) + "\n")
        out.flush()
    b.close()


if __name__ == "__main__":
    main()
