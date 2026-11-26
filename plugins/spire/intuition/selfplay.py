"""直觉自己打：在 AlphaDefect 的无头引擎里让网络从头打到尾，攒「通关经验」给小克参考。

每局用新的随机种子（不是小克在打的那局），一条路走到底，不回退、不重来（不 SL），每一步照网络最看好的走。
每局写一行 JSON 到 --out 目录下的 runs-<worker>.jsonl：
  seed、是否通关、死在第几幕第几层、
  fights：每场战斗（幕、层、敌人、进场血量、出场血量），
  picks：每个局外的选择（画面、幕、层、血量、候选、选了哪个），
  deck / relics：结束时的牌组和遗物。
可以随时停，再跑同样的命令会跳过已经打完的局。

用法（Windows 举例）：
  python -u selfplay.py --ad E:\\AI\\AlphaDefect-Public\\game-v0.114.0 --game E:\\AI\\sts2-game\\v0.114.0 --dotnet E:\\AI\\dotnet\\dotnet.exe
         --weights E:\\AI\\AlphaDefect-Public\\weights\\files_v6\\ironclad_ema_v24782.pt --character IRONCLAD --ascension 10
         --runs 1000 --workers 4 --out E:\\AI\\xiaoke\\spire-selfplay\\ironclad-a10
"""
import argparse
import json
import os
import subprocess
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from alphadefect_bridge import Bridge, n_  # noqa: E402

COMBAT = "COMBAT"


def play_one(b: Bridge, character: str, ascension: int, seed: str, fmt: int) -> dict:
    m = b._import()
    r = {"op": "reset", "mode": "run", "character": character, "ascension": ascension, "seed": seed,
         "labels": True, "auto_relics": False, "auto_gold": False}
    if fmt:
        r["obs_format"] = fmt
    b.reset_req = r
    o = m["parse"](b.engine.ask(r))
    fights, picks, fight = [], [], None
    steps = 0
    while not o.done and steps < 12000:
        kind = m["DecisionKind"](int(o.header[1])).name
        if kind == COMBAT and fight is None:
            st = json.loads(b.engine.ask({"op": "state"}).decode("utf-8"))
            foes = [n_(e.get("id")) for e in st.get("enemies") or []]
            fight = {"act": int(o.act), "floor": int(o.floor), "enemies": foes, "hp_in": int(o.hp)}
        elif kind != COMBAT and fight is not None:
            fight["hp_out"] = int(o.hp)
            fights.append(fight)
            fight = None
        a = b._choose(o, 0.0, None)
        if kind != COMBAT and o.num_actions > 1:
            labels = list(o.labels or [])
            picks.append({"kind": kind, "act": int(o.act), "floor": int(o.floor), "hp": int(o.hp),
                          "options": labels[:o.num_actions], "chose": labels[a] if a < len(labels) else a})
        o = m["parse"](b.engine.ask({"op": "step", "action": int(a)}))
        steps += 1
    if fight is not None:
        fight["hp_out"] = int(o.hp)
        fights.append(fight)
    st = {}
    try:
        st = json.loads(b.engine.ask({"op": "state"}).decode("utf-8"))
    except Exception:
        pass
    run = st.get("run") or st.get("player") or {}
    deck = run.get("deck") or st.get("deck") or []
    relics = run.get("relics") or st.get("relics") or []
    return {"seed": seed, "character": character, "ascension": ascension, "win": bool(o.done and o.victory), "done": bool(o.done),
            "act": int(o.act), "floor": int(o.floor), "hp": int(o.hp), "steps": steps,
            "fights": fights, "picks": picks,
            "deck": [(n_(c.get("id")) + ("+" if c.get("upgrades") or c.get("upgraded") else "")) if isinstance(c, dict) else n_(c) for c in deck],
            "relics": [n_(x.get("id")) if isinstance(x, dict) else n_(x) for x in relics]}


def worker(a):
    out = Path(a.out)
    out.mkdir(parents=True, exist_ok=True)
    f = out / f"runs-{a.worker}.jsonl"
    done = set()
    if f.exists():
        for line in f.read_text("utf-8").splitlines():
            try:
                done.add(json.loads(line)["seed"])
            except Exception:
                pass
    b = Bridge(a)
    net, fmt = b._load_net(a.weights)
    b.net = net
    b._import()["torch"].set_num_threads(max(1, a.threads))
    from alphadefect_bridge import Engine
    b.engine = Engine(b.dotnet, b.dll, b.game)
    mine = [i for i in range(a.runs) if i % a.workers == a.worker]
    with f.open("a", encoding="utf-8") as fh:
        for i in mine:
            seed = f"{a.prefix}{i:05d}"
            if seed in done:
                continue
            t0 = time.time()
            try:
                res = play_one(b, a.character, a.ascension, seed, int(a.obs_format or 0) or fmt)
            except Exception as e:
                res = {"seed": seed, "error": f"{type(e).__name__}: {e}"}
                try:
                    b.engine.close()
                except Exception:
                    pass
                b.engine = Engine(b.dotnet, b.dll, b.game)
            res["secs"] = round(time.time() - t0, 1)
            fh.write(json.dumps(res, ensure_ascii=False) + "\n")
            fh.flush()
            print(f"[{a.worker}] {seed} {'通关' if res.get('win') else '第 %s 幕第 %s 层' % (res.get('act'), res.get('floor'))} {res['secs']}s", flush=True)
    b.engine.close()


def main():
    for s in (sys.stdout, sys.stderr):
        try:
            s.reconfigure(encoding="utf-8", errors="replace")
        except Exception:
            pass
    ap = argparse.ArgumentParser()
    ap.add_argument("--ad", required=True)
    ap.add_argument("--game", default="")
    ap.add_argument("--dll", default="")
    ap.add_argument("--dotnet", default="")
    ap.add_argument("--weights", required=True)
    ap.add_argument("--character", default="IRONCLAD")
    ap.add_argument("--ascension", type=int, default=10)
    ap.add_argument("--obs-format", dest="obs_format", type=int, default=0)
    ap.add_argument("--runs", type=int, default=1000)
    ap.add_argument("--workers", type=int, default=1)
    ap.add_argument("--worker", type=int, default=-1, help="内部用：只跑这一份")
    ap.add_argument("--threads", type=int, default=1)
    ap.add_argument("--prefix", default="SP")
    ap.add_argument("--out", required=True)
    a = ap.parse_args()
    if a.worker >= 0:
        return worker(a)
    # 开几个子进程各跑一份（每个一个引擎）
    procs = []
    for w in range(a.workers):
        argv = [sys.executable, "-u", __file__] + [x for x in sys.argv[1:]] + ["--worker", str(w)]
        procs.append(subprocess.Popen(argv))
    for p in procs:
        p.wait()


if __name__ == "__main__":
    main()
