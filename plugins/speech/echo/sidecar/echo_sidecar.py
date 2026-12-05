"""Echo bridge sidecar for the desk pet.

Talks to Amazon Alexa through aioamazondevices (the library behind Home
Assistant's "Alexa Devices" integration). It is an unofficial API: Amazon can
change it at any time.

Protocol: one JSON object per line.
  stdin  {"id": 1, "cmd": "...", ...}
  stdout {"id": 1, "ok": true, ...} / {"id": 1, "ok": false, "error": "...", "code": "..."}
         {"ev": "login-data", "data": {...}}   refreshed login data, caller stores it
         {"ev": "log", "msg": "..."}

The account password is only used for the interactive login and is never
written to disk. Login data (tokens and cookies) is handed back to the caller,
which stores it encrypted; it is passed in again with "restore".
"""

from __future__ import annotations

import argparse
import asyncio
import json
import logging
import sys
from typing import Any

try:
    from aiohttp import ClientSession
    from aioamazondevices.api import AmazonEchoApi
    from aioamazondevices.exceptions import (
        AmazonError,
        CannotAuthenticate,
        CannotConnect,
        InvalidInputError,
    )
    from aioamazondevices.structures import AmazonMediaControls, AmazonSaveDataConfig

    IMPORT_ERROR = ""
except Exception as exc:  # noqa: BLE001 - reported to the caller
    IMPORT_ERROR = f"{type(exc).__name__}: {exc}"

INFO_SKILLS = {
    "weather": "Alexa.Weather.Play",
    "time": "Alexa.Time.Play",
    "date": "Alexa.Date.Play",
    "news": "Alexa.FlashBriefing.Play",
    "joke": "Alexa.Joke.Play",
    "goodmorning": "Alexa.GoodMorning.Play",
    "goodnight": "Alexa.GoodNight.Play",
    "calendar": "Alexa.Calendar.PlayToday",
}
MEDIA = {
    "play": "Play",
    "pause": "Pause",
    "stop": "Stop",
    "next": "Next",
    "previous": "Previous",
}
MAX_TEXT = 500

_out_lock = asyncio.Lock()


async def emit(obj: dict[str, Any]) -> None:
    async with _out_lock:
        sys.stdout.write(json.dumps(obj, ensure_ascii=False) + "\n")
        sys.stdout.flush()


class StdoutLogHandler(logging.Handler):
    """Forward library warnings to the caller without leaking secrets."""

    def emit(self, record: logging.LogRecord) -> None:  # noqa: D401
        msg = record.getMessage()[:300]
        sys.stdout.write(json.dumps({"ev": "log", "msg": msg}, ensure_ascii=False) + "\n")
        sys.stdout.flush()


class Bridge:
    def __init__(self, data_dir: str) -> None:
        self.data_dir = data_dir
        self.session: ClientSession | None = None
        self.api: AmazonEchoApi | None = None
        self.devices: dict[str, Any] = {}
        self.last_login_json = ""

    async def _session(self) -> ClientSession:
        if self.session is None or self.session.closed:
            self.session = ClientSession()
        return self.session

    def _new_api(self, email: str, password: str, login_data: dict | None) -> "AmazonEchoApi":
        # _reset() runs first, so every login gets a fresh session and no old cookies mix in.
        return AmazonEchoApi(
            self.session,  # type: ignore[arg-type]
            email,
            password,
            save_data=AmazonSaveDataConfig(path=self.data_dir),
            login_data=login_data,
        )

    async def _reset(self) -> None:
        self.api = None
        self.devices = {}
        if self.session is not None and not self.session.closed:
            await self.session.close()
        self.session = None

    async def _push_login_data(self, data: dict | None) -> None:
        if not data:
            return
        text = json.dumps(data, sort_keys=True, default=str)
        if text != self.last_login_json:
            self.last_login_json = text
            await emit({"ev": "login-data", "data": json.loads(text)})

    def _stored(self) -> dict | None:
        if self.api is None:
            return None
        try:
            return self.api._session_state_data.login_stored_data  # noqa: SLF001
        except AttributeError:
            return None

    def _device_list(self) -> list[dict[str, Any]]:
        out = []
        for d in self.devices.values():
            if not getattr(d, "voice_control_supported", True) and not getattr(d, "media_player_supported", False):
                continue
            out.append(
                {
                    "serial": d.serial_number,
                    "name": d.account_name,
                    "family": d.device_family,
                    "model": d.model or "",
                    "online": bool(d.online),
                }
            )
        out.sort(key=lambda x: (not x["online"], x["name"]))
        return out

    async def _load_devices(self) -> list[dict[str, Any]]:
        assert self.api is not None
        self.devices = await self.api.get_devices_data()
        await self._push_login_data(self._stored())
        return self._device_list()

    def _device(self, serial: str | None):
        if serial and serial in self.devices:
            return self.devices[serial]
        online = [d for d in self.devices.values() if d.online and getattr(d, "voice_control_supported", True)]
        if online:
            return online[0]
        raise LookupError("no-device")

    # ---- commands ----
    async def cmd_ping(self, _: dict) -> dict:
        return {"version": _lib_version(), "loggedIn": self.api is not None}

    async def cmd_login(self, m: dict) -> dict:
        email, password, otp = str(m.get("email", "")), str(m.get("password", "")), str(m.get("otp", ""))
        if not email or not password:
            raise ValueError("missing-credentials")
        await self._reset()
        await self._session()
        self.api = self._new_api(email, password, None)
        try:
            data = await self.api.login.login_mode_interactive(otp.replace(" ", ""))
        except Exception:
            await self._reset()
            raise
        await self._push_login_data(data)
        devices = await self._load_devices()
        return {"devices": devices, "domain": self.api.domain}

    async def cmd_restore(self, m: dict) -> dict:
        data = m.get("data")
        if not isinstance(data, dict) or not data:
            raise ValueError("no-login-data")
        await self._reset()
        await self._session()
        self.api = self._new_api(str(m.get("email", "")), "", data)
        self.last_login_json = json.dumps(data, sort_keys=True, default=str)
        try:
            await self.api.login.login_mode_stored_data()
        except Exception:
            await self._reset()
            raise
        devices = await self._load_devices()
        return {"devices": devices, "domain": self.api.domain}

    async def cmd_logout(self, _: dict) -> dict:
        await self._reset()
        self.last_login_json = ""
        return {}

    def _need_login(self) -> AmazonEchoApi:
        if self.api is None:
            raise PermissionError("not-logged-in")
        return self.api

    async def cmd_devices(self, _: dict) -> dict:
        self._need_login()
        return {"devices": await self._load_devices()}

    async def cmd_routines(self, _: dict) -> dict:
        api = self._need_login()
        await api.update_routines()
        return {"routines": list(api.routines)[:100]}

    async def cmd_providers(self, _: dict) -> dict:
        api = self._need_login()
        providers = await api.music_providers
        return {
            "providers": [
                {"id": p.provider_id, "name": p.provider_name, "default": bool(p.default_provider)}
                for p in providers.values()
            ]
        }

    async def cmd_act(self, m: dict) -> dict:
        api = self._need_login()
        if not self.devices:
            await self._load_devices()
        kind = str(m.get("kind", ""))
        text = str(m.get("text", ""))[:MAX_TEXT]
        dev = self._device(m.get("device"))
        if kind == "speak":
            await api.call_alexa_speak(dev, text)
        elif kind == "announce":
            await api.call_alexa_announcement(dev, text)
        elif kind == "command":
            await api.call_alexa_text_command(dev, text)
        elif kind == "music":
            providers = await api.music_providers
            pid = str(m.get("provider") or "")
            if pid not in providers:
                pid = next((p.provider_id for p in providers.values() if p.default_provider), "")
                pid = pid or next(iter(providers), "AMAZON_MUSIC")
            await api.call_alexa_music(dev, text, pid)
        elif kind == "volume":
            level = int(m.get("level", 50))
            await api.set_device_volume(dev, max(0, min(100, level)))
        elif kind == "media":
            name = MEDIA.get(str(m.get("op", "")))
            if not name:
                raise ValueError("bad-media-op")
            await api.send_media_command(dev, AmazonMediaControls[name])
        elif kind == "routine":
            await api.update_routines()
            if text not in api.routines:
                raise ValueError("no-such-routine")
            await api.call_routine(text)
        elif kind == "info":
            skill = INFO_SKILLS.get(text)
            if not skill:
                raise ValueError("bad-info")
            await api.call_alexa_info_skill(dev, skill)
        elif kind == "sound":
            await api.call_alexa_sound(dev, text)
        else:
            raise ValueError("bad-kind")
        await self._push_login_data(self._stored())
        return {"device": dev.account_name}

    async def cmd_history(self, _: dict) -> dict:
        api = self._need_login()
        records = await api.sync_history_state()
        items = []
        for serial, r in (records or {}).items():
            items.append({"serial": serial, "t": r.timestamp, "title": r.title, "sub": r.sub_title, "intent": r.intent})
        return {"items": items[:50]}


def _lib_version() -> str:
    try:
        from aioamazondevices import __version__

        return str(__version__)
    except Exception:  # noqa: BLE001
        return ""


def error_code(exc: BaseException) -> str:
    if isinstance(exc, PermissionError):
        return "not-logged-in"
    if isinstance(exc, LookupError):
        return "no-device"
    if IMPORT_ERROR == "":
        if isinstance(exc, CannotAuthenticate):
            return "auth"
        if isinstance(exc, CannotConnect):
            return "connect"
        if isinstance(exc, InvalidInputError):
            return "input"
        if isinstance(exc, AmazonError):
            return "amazon"
    if isinstance(exc, ValueError):
        return str(exc)
    if isinstance(exc, (OSError, asyncio.TimeoutError)):
        return "connect"
    return "error"


async def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--data-dir", required=True)
    args = ap.parse_args()

    log = logging.getLogger("aioamazondevices")
    log.setLevel(logging.WARNING)
    log.addHandler(StdoutLogHandler())

    if IMPORT_ERROR:
        await emit({"ev": "ready", "ok": False, "error": IMPORT_ERROR})
    else:
        await emit({"ev": "ready", "ok": True, "version": _lib_version()})

    bridge = Bridge(args.data_dir) if not IMPORT_ERROR else None
    loop = asyncio.get_running_loop()
    lock = asyncio.Lock()  # one Amazon call at a time
    while True:
        # A thread read works the same on Windows and elsewhere (no pipe support needed in the loop).
        line = await loop.run_in_executor(None, sys.stdin.buffer.readline)
        if not line:
            break
        try:
            m = json.loads(line.decode("utf-8-sig"))
        except ValueError:
            continue
        mid, cmd = m.get("id"), str(m.get("cmd", ""))
        if cmd == "quit":
            break
        if bridge is None:
            await emit({"id": mid, "ok": False, "code": "import", "error": IMPORT_ERROR})
            continue
        fn = getattr(bridge, "cmd_" + cmd, None)
        if fn is None:
            await emit({"id": mid, "ok": False, "code": "bad-cmd", "error": cmd})
            continue
        async with lock:
            try:
                res = await asyncio.wait_for(fn(m), timeout=90)
                await emit({"id": mid, "ok": True, **res})
            except Exception as exc:  # noqa: BLE001 - every failure goes back to the caller
                await emit({"id": mid, "ok": False, "code": error_code(exc), "error": f"{type(exc).__name__}: {str(exc)[:300]}"})
    if bridge is not None:
        await bridge._reset()  # noqa: SLF001


if __name__ == "__main__":
    # The caller decodes UTF-8; -I ignores PYTHONIOENCODING, so set it here as well.
    sys.stdout.reconfigure(encoding="utf-8")
    asyncio.run(main())
