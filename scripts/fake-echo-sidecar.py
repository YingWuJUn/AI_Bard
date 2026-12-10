"""Fake Echo sidecar for scripts/test-echo.js: same protocol, no Amazon.

Every command is appended to $FAKE_ECHO_LOG as one JSON line.
"""
import json
import os
import sys
import time

LOG = os.environ.get("FAKE_ECHO_LOG", "")
DEVICES = [{"serial": "G1", "name": "Echo Dot", "family": "ECHO", "model": "", "online": True}]


def out(o):
    sys.stdout.write(json.dumps(o, ensure_ascii=False) + "\n")
    sys.stdout.flush()


def log(m):
    if LOG:
        with open(LOG, "a", encoding="utf-8") as f:
            f.write(json.dumps(m, ensure_ascii=False) + "\n")


sys.stdout.reconfigure(encoding="utf-8")
sys.stdin.reconfigure(encoding="utf-8")
if os.path.exists(os.environ.get("FAKE_ECHO_NOLIB", "-")):
    out({"ev": "ready", "ok": False, "error": "ModuleNotFoundError: No module named 'aioamazondevices'"})
    for line in sys.stdin:
        if json.loads(line).get("cmd") == "quit":
            break
    sys.exit(0)
if os.path.exists(os.environ.get("FAKE_ECHO_SLOW", "-")):  # 起得慢：测「太久没准备好就关掉」
    time.sleep(8)
out({"ev": "ready", "ok": True, "version": "fake"})
logged = False
for line in sys.stdin:
    m = json.loads(line)
    log(m)
    cmd, mid = m.get("cmd"), m.get("id")
    if cmd == "quit":
        break
    if cmd == "login":
        if m.get("password") != "pw":
            out({"id": mid, "ok": False, "code": "auth", "error": "CannotAuthenticate: wrong"})
            continue
        logged = True
        out({"ev": "login-data", "data": {"token": "t1", "site": "https://www.amazon.co.jp"}})
        out({"id": mid, "ok": True, "devices": DEVICES, "domain": "co.jp"})
    elif cmd == "restore":
        logged = m.get("data", {}).get("token") == "t1"
        out({"id": mid, "ok": logged, "devices": DEVICES, "domain": "co.jp"} if logged else {"id": mid, "ok": False, "code": "auth", "error": "expired"})
    elif not logged:
        out({"id": mid, "ok": False, "code": "not-logged-in", "error": "no"})
    elif cmd == "routines":
        out({"id": mid, "ok": True, "routines": ["おやすみ"]})
    elif cmd == "devices":
        out({"id": mid, "ok": True, "devices": DEVICES})
    elif cmd == "act":
        out({"id": mid, "ok": True, "device": "Echo Dot"})
    elif cmd == "logout":
        logged = False
        out({"id": mid, "ok": True})
    else:
        out({"id": mid, "ok": False, "code": "bad-cmd", "error": cmd})
