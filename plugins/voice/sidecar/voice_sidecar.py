#!/usr/bin/env python3
"""Local voice sidecar for the desk pet "voice" plugin.

Everything runs on this computer: microphone capture, voice activity detection
(Silero VAD via sherpa-onnx), wake-word spotting (sherpa-onnx keyword spotter)
and speech-to-text (faster-whisper). No audio is written to disk or sent anywhere;
only recognised text is printed to stdout for the plugin.

Protocol: one JSON object per line.
  stdin  (plugin -> sidecar)
    {"cmd": "set", "wake": bool, "record": bool, "muted": bool, "sensitivity": 0..1}
    {"cmd": "listen"}          treat the next utterance as a command (hotkey / menu)
    {"cmd": "cancel"}          drop a pending command
    {"cmd": "probe", "sec": 5} transcribe whatever is said in the next few seconds (mic test)
    {"cmd": "quit"}
  stdout (sidecar -> plugin)
    {"ev": "ready", ...} {"ev": "loading", "what": ...} {"ev": "error", "msg": ...} {"ev": "log", "msg": ...}
    {"ev": "wake", "manual": bool}       wake word heard (or listen requested)
    {"ev": "wake-wait"}                  only the wake word was said; waiting for the actual request
    {"ev": "wake-timeout"}               nothing followed the wake word
    {"ev": "command", "text": ...}       the request that followed the wake word
    {"ev": "transcript", "text", "start", "end", "command": bool}   continuous-record mode
    {"ev": "probe", "text": ..., "peak": float}
    {"ev": "speech", "on": bool}         someone started / stopped talking (for the indicator)

Test without a microphone:  --wav file.wav  feeds a 16 kHz mono wav instead of the mic.
"""
import argparse
import glob
import json
import os
import queue
import re
import sys
import threading
import time
import wave

import numpy as np

SR = 16000
BLOCK = 1600  # 100 ms

try:
    sys.stdout.reconfigure(encoding="utf-8")
    sys.stdin.reconfigure(encoding="utf-8")
except Exception:
    pass

_out_lock = threading.Lock()


def emit(ev, **kw):
    line = json.dumps({"ev": ev, **kw}, ensure_ascii=False)
    with _out_lock:
        sys.stdout.write(line + "\n")
        sys.stdout.flush()


# Ways whisper tends to write the wake word; everything up to and including the
# last match is stripped from a command.
WAKE_RE = re.compile(r"(?:小|晓|筱|肖|笑|校)\s*(?:克|可|科|柯|客|刻|课|咳|颗|壳|珂|轲)")
LEAD_PUNCT = re.compile(r"^[\s,，.。!！?？、:：;；~～…\-]+")
# Typical whisper hallucinations on silence / noise.
HALLUCINATIONS = re.compile(
    r"(字幕|订阅|点赞|关注|谢谢观看|感谢观看|请不吝|by\s*\w+|Amara|明镜|栏目|中文字幕|社群提供)", re.I
)
# Keep this free of phrases the user is likely to say: whisper tends to drop speech that repeats the prompt.
INITIAL_PROMPT = "以下是普通话的句子，使用简体中文。人名：小克、影舞君。"


def strip_wake(text):
    last = None
    for m in WAKE_RE.finditer(text):
        last = m
    if last is None:
        return text.strip(), False
    return LEAD_PUNCT.sub("", text[last.end():]).strip(), True


def find_kws_files(d):
    def pick(prefix):
        c = [p for p in glob.glob(os.path.join(d, prefix + "-*.onnx")) if ".int8." not in p]
        c.sort(key=lambda p: ("epoch-12" not in p, p))  # prefer the fine-tuned epoch-12 files
        return c[0] if c else None

    files = {k: pick(k) for k in ("encoder", "decoder", "joiner")}
    files["tokens"] = os.path.join(d, "tokens.txt")
    if not all(files.values()) or not os.path.isfile(files["tokens"]):
        raise FileNotFoundError("唤醒词模型文件不全：" + d)
    return files


def resolve_mic(sd, want):
    """'' -> system default; digits -> device index; text -> first input device whose name contains it.
    The same microphone shows up once per Windows audio API, so prefer the default host API (MME)."""
    want = (want or "").strip()
    if not want:
        return None
    if want.isdigit():
        return int(want)
    devs = list(enumerate(sd.query_devices()))
    hits = [i for i, d in devs if d["max_input_channels"] > 0 and want.lower() in d["name"].lower()]
    if not hits:
        raise ValueError("找不到名字里带「%s」的麦克风" % want)
    default_api = sd.query_hostapis(sd.default.hostapi)["name"] if sd.default.hostapi is not None and sd.default.hostapi >= 0 else ""
    hits.sort(key=lambda i: sd.query_hostapis(devs[i][1]["hostapi"])["name"] != default_api)
    return hits[0]


class Sidecar:
    def __init__(self, a):
        self.a = a
        self.wake = False
        self.record = False
        self.muted = False
        self.sensitivity = 0.5
        self.audio_q = queue.Queue()
        self.stt_q = queue.Queue()
        self.lock = threading.Lock()
        self.pending = None  # {"deadline": t, "waiting": bool} while a command is expected
        self.probe = None  # {"until": t, "chunks": []}
        self.kws = self.kws_stream = None
        self.vad = None
        self.whisper = None
        self.speaking = False
        self.stop = threading.Event()
        self.t0 = time.time()
        self.fed = 0  # samples fed to the VAD so far

    # ---------- models ----------
    def load_vad(self):
        import sherpa_onnx

        c = sherpa_onnx.VadModelConfig()
        c.silero_vad.model = self.a.vad_model
        c.silero_vad.min_silence_duration = self.a.silence
        c.silero_vad.min_speech_duration = 0.25
        c.silero_vad.max_speech_duration = self.a.max_segment
        c.sample_rate = SR
        self.vad = sherpa_onnx.VoiceActivityDetector(c, buffer_size_in_seconds=120)
        self.vad_window = c.silero_vad.window_size
        self.vad_buf = np.zeros(0, dtype=np.float32)

    def load_kws(self):
        import sherpa_onnx

        f = find_kws_files(self.a.kws_dir)
        kw_file = os.path.join(self.a.kws_dir, "keywords.txt")
        self.kws = sherpa_onnx.KeywordSpotter(
            tokens=f["tokens"], encoder=f["encoder"], decoder=f["decoder"], joiner=f["joiner"],
            keywords_file=kw_file, num_threads=1, max_active_paths=4, num_trailing_blanks=1, provider="cpu",
        )
        self.new_kws_stream()

    def new_kws_stream(self):
        if not self.kws:
            return
        s = max(0.0, min(1.0, float(self.sensitivity)))
        score = 1.0 + 2.0 * s  # boost
        thr = 0.40 - 0.30 * s  # lower threshold = triggers more easily
        lines = [f"{t} :{score:.2f} #{thr:.2f} @{name}" for t, name in self.a.keywords]
        self.kws_stream = self.kws.create_stream("/".join(lines))

    def load_whisper(self):
        if self.whisper is not None:
            return
        emit("loading", what="whisper")
        from faster_whisper import WhisperModel

        try:
            self.whisper = WhisperModel(self.a.whisper_model, device=self.a.device, compute_type=self.a.compute)
        except Exception as e:  # no GPU / CUDA problem: fall back to CPU
            emit("log", msg=f"whisper 用 {self.a.device} 加载失败，改用 CPU：{e}")
            self.whisper = WhisperModel(self.a.whisper_model, device="cpu", compute_type="int8")
        emit("loading", what="whisper", done=True)

    def transcribe(self, samples):
        segs, _info = self.whisper.transcribe(
            samples, language=self.a.language, beam_size=5, vad_filter=False,
            initial_prompt=INITIAL_PROMPT, condition_on_previous_text=False,
            temperature=0.0, no_speech_threshold=0.6,
        )
        parts = []
        for s in segs:
            if s.no_speech_prob > 0.6 and s.avg_logprob < -0.8:
                continue
            t = s.text.strip()
            if t and not HALLUCINATIONS.search(t):
                parts.append(t)
        text = "".join(parts).strip()
        if text and text in INITIAL_PROMPT:  # prompt echo on near-silence
            return ""
        return text

    # ---------- stdin commands ----------
    def read_commands(self):
        for line in sys.stdin:
            line = line.strip()
            if not line:
                continue
            try:
                m = json.loads(line)
            except Exception:
                continue
            c = m.get("cmd")
            with self.lock:
                if c == "set":
                    old_s = self.sensitivity
                    for k in ("wake", "record", "muted"):
                        if k in m:
                            setattr(self, k, bool(m[k]))
                    if "sensitivity" in m:
                        self.sensitivity = float(m["sensitivity"])
                    if self.sensitivity != old_s:
                        self.new_kws_stream()
                    if self.muted:
                        self.pending = None
                elif c == "listen":
                    self.pending = {"deadline": time.time() + 8, "waiting": True}
                    emit("wake", manual=True)
                elif c == "cancel":
                    self.pending = None
                elif c == "probe":
                    self.probe = {"until": time.time() + float(m.get("sec", 5)), "chunks": []}
                elif c == "quit":
                    self.stop.set()
                    return
        if not self.a.wav:  # stdin closed: the plugin is gone
            self.stop.set()

    # ---------- audio ----------
    def mic_thread(self):
        import sounddevice as sd

        dev = resolve_mic(sd, self.a.mic)
        rate = SR
        try:
            sd.check_input_settings(device=dev, samplerate=SR, channels=1, dtype="float32")
        except Exception:
            rate = int(sd.query_devices(dev, "input")["default_samplerate"])
            emit("log", msg=f"麦克风不支持 16kHz，用 {rate}Hz 录再换算")
        block = int(rate * BLOCK / SR)

        def cb(indata, frames, t, status):
            x = indata[:, 0].copy()
            if rate != SR:
                n = int(round(len(x) * SR / rate))
                x = np.interp(np.linspace(0, len(x) - 1, n), np.arange(len(x)), x).astype(np.float32)
            self.audio_q.put(x)

        with sd.InputStream(device=dev, channels=1, samplerate=rate, blocksize=block, dtype="float32", callback=cb):
            name = sd.query_devices(dev, "input")["name"]
            emit("ready", mic=name)
            self.stop.wait()

    def wav_thread(self):
        with wave.open(self.a.wav, "rb") as w:
            assert w.getframerate() == SR and w.getnchannels() == 1 and w.getsampwidth() == 2, "need 16k mono s16 wav"
            data = np.frombuffer(w.readframes(w.getnframes()), dtype=np.int16).astype(np.float32) / 32768.0
        emit("ready", mic="wav:" + os.path.basename(self.a.wav))
        data = np.concatenate([data, np.zeros(SR * 3, dtype=np.float32)])  # trailing silence closes the last segment
        for i in range(0, len(data), BLOCK):
            self.audio_q.put(data[i:i + BLOCK])
            time.sleep(BLOCK / SR / max(0.1, self.a.wav_speed))
        time.sleep(2)
        self.audio_q.put(None)

    # ---------- processing ----------
    def process(self):
        while not self.stop.is_set():
            try:
                x = self.audio_q.get(timeout=0.5)
            except queue.Empty:
                self.check_deadlines()
                continue
            if x is None:
                self.stt_q.put(None)
                return
            with self.lock:
                muted, wake = self.muted, self.wake
                probe = self.probe
            if probe is not None:
                probe["chunks"].append(x)
                if time.time() >= probe["until"]:
                    self.probe = None
                    self.stt_q.put(("probe", np.concatenate(probe["chunks"]), 0, 0))
            if muted:
                continue
            if wake and self.kws_stream is not None:
                self.kws_stream.accept_waveform(SR, x)
                while self.kws.is_ready(self.kws_stream):
                    self.kws.decode_stream(self.kws_stream)
                r = self.kws.get_result(self.kws_stream)
                if r:
                    self.kws.reset_stream(self.kws_stream)
                    with self.lock:
                        if self.pending is None:
                            self.pending = {"deadline": time.time() + 8, "waiting": False}
                            emit("wake", manual=False, kw=r)
            self.feed_vad(x)
            self.check_deadlines()

    def feed_vad(self, x):
        if self.fed == 0:
            self.t0 = time.time() - len(x) / SR
        self.vad_buf = np.concatenate([self.vad_buf, x])
        w = self.vad_window
        while len(self.vad_buf) >= w:
            self.vad.accept_waveform(self.vad_buf[:w])
            self.vad_buf = self.vad_buf[w:]
            self.fed += w
        sp = self.vad.is_speech_detected()
        if sp != self.speaking:
            self.speaking = sp
            emit("speech", on=sp)
            if sp:
                with self.lock:
                    if self.pending:  # user is talking: give them time to finish
                        self.pending["deadline"] = max(self.pending["deadline"], time.time() + self.a.max_segment + 2)
        while not self.vad.empty():
            seg = self.vad.front
            samples = np.array(seg.samples, dtype=np.float32)
            start = self.t0 + seg.start / SR
            self.vad.pop()
            with self.lock:
                is_cmd = self.pending is not None
                rec = self.record
            if is_cmd or rec:
                self.stt_q.put(("seg", samples, start, start + len(samples) / SR, is_cmd))

    def check_deadlines(self):
        with self.lock:
            p = self.pending
            if p and time.time() > p["deadline"] and not self.speaking:
                self.pending = None
                emit("wake-timeout")

    def stt_worker(self):
        while True:
            job = self.stt_q.get()
            if job is None:
                self.stop.set()
                return
            try:
                self.load_whisper()
                kind, samples = job[0], job[1]
                text = self.transcribe(samples)
                if kind == "probe":
                    emit("probe", text=text, peak=float(np.max(np.abs(samples))) if len(samples) else 0.0)
                    continue
                _, _, start, end, was_cmd = job
                with self.lock:
                    pending = self.pending
                    rec = self.record
                if was_cmd and pending is not None:
                    cmd, had_kw = strip_wake(text)
                    if pending.get("waiting"):
                        cmd = text if not had_kw else cmd
                    if len(cmd) >= 2:
                        with self.lock:
                            self.pending = None
                        emit("command", text=cmd)
                    else:
                        with self.lock:
                            if self.pending is not None:
                                self.pending["waiting"] = True
                                self.pending["deadline"] = time.time() + 8
                        emit("wake-wait")
                if rec and text:
                    emit("transcript", text=text, start=round(start, 2), end=round(end, 2), command=bool(was_cmd))
            except Exception as e:
                emit("error", msg=f"转写失败：{e}")

    def run(self):
        try:
            self.load_vad()
        except Exception as e:
            emit("error", msg=f"人声检测模型加载失败：{e}", fatal=True)
            return 2
        try:
            self.load_kws()
        except Exception as e:
            emit("error", msg=f"唤醒词模型加载失败（只能用快捷键唤起）：{e}")
        threading.Thread(target=self.read_commands, daemon=True).start()
        threading.Thread(target=self.stt_worker, daemon=True).start()
        threading.Thread(target=self.process, daemon=True).start()
        if self.a.preload:
            threading.Thread(target=self.load_whisper, daemon=True).start()
        try:
            if self.a.wav:
                threading.Thread(target=self.wav_thread, daemon=True).start()
                self.stop.wait()
            else:
                self.mic_thread()
        except Exception as e:
            emit("error", msg=f"麦克风打不开：{e}", fatal=True)
            return 3
        return 0


def main():
    p = argparse.ArgumentParser()
    p.add_argument("--whisper-model", required=True)
    p.add_argument("--device", default="cuda")
    p.add_argument("--compute", default="float16")
    p.add_argument("--language", default="zh")
    p.add_argument("--kws-dir", default="")
    p.add_argument("--vad-model", required=True)
    p.add_argument("--keyword", action="append", default=[], help='pinyin tokens and display name, e.g. "x iǎo k è@小克"')
    p.add_argument("--mic", default="")
    p.add_argument("--silence", type=float, default=0.7, help="seconds of silence that end an utterance")
    p.add_argument("--max-segment", type=float, default=20)
    p.add_argument("--wake", action="store_true")
    p.add_argument("--record", action="store_true")
    p.add_argument("--sensitivity", type=float, default=0.5)
    p.add_argument("--preload", action="store_true", help="load whisper right away instead of on first use")
    p.add_argument("--wav", default="")
    p.add_argument("--wav-speed", type=float, default=1.0)
    a = p.parse_args()
    kws = []
    for k in a.keyword or ["x iǎo k è@小克"]:
        t, _, name = k.partition("@")
        kws.append((t.strip(), (name or t).strip()))
    a.keywords = kws
    s = Sidecar(a)
    s.wake, s.record, s.sensitivity = a.wake, a.record, a.sensitivity
    sys.exit(s.run())


if __name__ == "__main__":
    main()
