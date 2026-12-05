#!/usr/bin/env python3
"""Resident speech server for the desk pet "tts" plugin (engine "local").

The model is loaded once and kept in memory, so each sentence only costs its own
synthesis time. Everything runs on this computer; nothing is sent anywhere.

Run with the Python of the model's own environment:
  python tts_server.py --kind cosyvoice --repo <CosyVoice checkout> [--model <model folder>]
  python tts_server.py --kind indextts  --repo <index-tts checkout> [--model <checkpoints folder>]
  python tts_server.py --kind voxcpm    [--model <model folder or Hugging Face id>]

Each kind is a small adapter (class ...Backend below) that follows the model's published
usage. To plug in another model without touching this file, write your own script that
speaks the same protocol and pick "own script" in the plugin settings.

Protocol: one JSON object per line.
  stdin  (plugin -> server)
    {"cmd": "speak", "id": 1, "text": ..., "ref_audio": path?, "ref_text": ...?, "instruct": ...?,
     "seed": int?, "speed": float?}
    {"cmd": "quit"}
  stdout (server -> plugin)
    {"ev": "loading", "what": ...}
    {"ev": "ready", "rate": 24000, "model": "CosyVoice3", "device": "cuda", "load_s": 12.3}
    {"ev": "chunk", "id": 1, "pcm": "<base64 mono int16>", "rate": 24000}   one or more per request
    {"ev": "done", "id": 1, "seconds": 2.4, "took": 0.9, "first": 0.4}
    {"ev": "error", "id": 1?, "msg": ...}
  Anything the model's libraries print goes to stderr; stdout carries protocol lines only.

What a request's voice fields mean to each kind:
  cosyvoice  ref_audio + instruct -> inference_instruct2 (clone the voice, follow the instruction)
             ref_audio + ref_text -> inference_zero_shot
             ref_audio only       -> inference_cross_lingual
             none                 -> the checkout's sample clip (asset/zero_shot_prompt.wav)
  indextts   ref_audio is the voice (none -> the checkout's examples/voice_01.wav);
             instruct is passed as the emotion description (emo_text)
  voxcpm     ref_audio + ref_text -> continue from that clip; ref_audio only -> clone its voice;
             none -> the model picks a voice
"""
import argparse
import base64
import json
import os
import sys
import time

END = '<|endofprompt|>'
SYSTEM = 'You are a helpful assistant.'


def claim_stdout():
    """Keep a private handle for protocol lines and point fd 1 at stderr: the libraries
    loaded below print to stdout, and that would break the line protocol."""
    fd = os.dup(1)
    os.dup2(2, 1)
    sys.stdout = sys.stderr
    return os.fdopen(fd, 'w', encoding='utf-8', newline='\n')


OUT = None


def emit(**ev):
    OUT.write(json.dumps(ev, ensure_ascii=False) + '\n')
    OUT.flush()


def keep_qwen_weights_fp32():
    """Transformers 5 builds the Qwen text model in the dtype named by its (blank) config,
    bf16, and the trained fp32 weights loaded afterwards get rounded. Ask for fp32 unless
    the caller chose a dtype. Transformers 4 already did this."""
    try:
        import torch
        import transformers
    except Exception:
        return
    cls = getattr(transformers, 'Qwen2ForCausalLM', None)
    if cls is None or int(transformers.__version__.split('.')[0]) < 5:
        return
    load = cls.from_pretrained   # bound to the class

    def from_pretrained(*args, **kw):
        if 'dtype' not in kw and 'torch_dtype' not in kw:
            kw['dtype'] = torch.float32
        return load(*args, **kw)

    cls.from_pretrained = staticmethod(from_pretrained)


def count_cached_tokens_in_mask(model):
    """CosyVoice decodes one token at a time and passes an attention mask for the new token
    only. Newer Transformers take that mask literally and stop attending to the cached
    prompt. Give the text model a mask that also covers what is in the cache."""
    import torch
    llm = getattr(getattr(model, 'model', None), 'llm', None)
    enc = getattr(llm, 'llm', None)
    lm = getattr(enc, 'model', None)
    if lm is None or not hasattr(enc, 'forward_one_step'):
        return

    def cached(cache):
        if cache is None:
            return 0
        if hasattr(cache, 'get_seq_length'):
            return int(cache.get_seq_length())
        return int(cache[0][0].shape[-2])

    def forward_one_step(xs, masks, cache=None):
        mask = masks[:, -1, :]
        n = cached(cache)
        if n and mask.shape[-1] == xs.shape[1]:
            mask = torch.cat((mask.new_ones((mask.shape[0], n)), mask), dim=-1)
        outs = lm(inputs_embeds=xs, attention_mask=mask, output_hidden_states=True,
                  return_dict=True, use_cache=True, past_key_values=cache)
        return outs.hidden_states[-1], outs.past_key_values

    enc.forward_one_step = forward_one_step


class Backend:
    """One model family. load() once, then synth(req) yields mono chunks in [-1, 1]
    (torch tensors or numpy arrays; int16 arrays are taken as they are)."""
    label = ''
    rate = 24000

    def __init__(self, repo, model):
        self.repo = repo
        self.model_path = model

    def check(self):
        """Return a message when the folders are not usable, else ''."""
        return ''

    def load(self):
        raise NotImplementedError

    def synth(self, req):
        raise NotImplementedError


def need_file(path, what):
    if path and not os.path.isfile(path):
        raise ValueError(what + '读不到：' + os.path.basename(str(path)))


class CosyVoiceBackend(Backend):
    def check(self):
        if not os.path.isdir(os.path.join(self.repo, 'cosyvoice')):
            return '这个文件夹不是 CosyVoice：' + self.repo
        self.model_dir = self.pick_model_dir()
        if not self.model_dir or not os.path.isdir(self.model_dir):
            return '没找到模型文件夹（CosyVoice 的 pretrained_models 下面）'
        return ''

    def pick_model_dir(self):
        if self.model_path:
            return self.model_path
        root = os.path.join(self.repo, 'pretrained_models')
        names = sorted(os.listdir(root)) if os.path.isdir(root) else []
        for y in ('cosyvoice3.yaml', 'cosyvoice2.yaml', 'cosyvoice.yaml'):   # newest generation first
            for n in names:
                if os.path.exists(os.path.join(root, n, y)):
                    return os.path.join(root, n)
        return ''

    def load(self):
        for p in (os.path.join(self.repo, 'third_party', 'Matcha-TTS'), self.repo):
            if p not in sys.path:
                sys.path.insert(0, p)
        keep_qwen_weights_fp32()
        from cosyvoice.cli.cosyvoice import AutoModel
        self.model = AutoModel(model_dir=self.model_dir)
        import transformers
        if int(transformers.__version__.split('.')[0]) >= 5:
            count_cached_tokens_in_mask(self.model)
        self.rate = int(getattr(self.model, 'sample_rate', 24000) or 24000)
        self.label = type(self.model).__name__

    def synth(self, req):
        return cosy_synth(self.model, self.repo, req)


class IndexTTSBackend(Backend):
    """IndexTTS2 (index-tts checkout). Its loader reads auxiliary models through paths
    relative to the checkout, so the working directory is switched to it.

    A 2.5 checkout ships indextts/infer_v2_5.py and config_v2_5.yaml (under configs/, or
    next to the weights); the config.yaml inside its weights folder is not meant for loading.
    Both generations are loaded the way their README does."""
    label = 'IndexTTS2'
    QWEN_EMO = 'qwen0.6bemo4-merge'

    def check(self):
        if not os.path.isdir(os.path.join(self.repo, 'indextts')):
            return '这个文件夹不是 IndexTTS：' + self.repo
        self.ckpt = self.model_path or os.path.join(self.repo, 'checkpoints')
        self.cfg25 = ''
        if os.path.isfile(os.path.join(self.repo, 'indextts', 'infer_v2_5.py')):
            for d in (self.ckpt, os.path.join(self.repo, 'configs')):
                if os.path.isfile(os.path.join(d, 'config_v2_5.yaml')):
                    self.cfg25 = os.path.join(d, 'config_v2_5.yaml')
                    break
        if not self.cfg25 and not os.path.isfile(os.path.join(self.ckpt, 'config.yaml')):
            return '没找到模型（IndexTTS 的 checkpoints 文件夹里要有 config.yaml）'
        if not os.path.isfile(os.path.join(self.ckpt, 'gpt.pth')):
            return '没找到模型（IndexTTS 的 checkpoints 文件夹里要有 gpt.pth）：' + self.ckpt
        return ''

    def load(self):
        os.chdir(self.repo)
        if self.repo not in sys.path:
            sys.path.insert(0, self.repo)
        self.rate = 22050
        if self.cfg25:
            from indextts.infer_v2_5 import IndexTTS2
            # the text-to-emotion model is only needed for a tone description; skip it when its weights are absent
            self.emo = os.path.isdir(os.path.join(self.ckpt, self.QWEN_EMO))
            self.tts = IndexTTS2(cfg_path=self.cfg25, model_dir=self.ckpt, use_bf16=True, use_cuda_kernel=False,
                                 use_torch_compile=False, use_qwen_emo=self.emo)
            self.label = 'IndexTTS 2.5'
        else:
            from indextts.infer_v2 import IndexTTS2
            self.emo = True
            self.tts = IndexTTS2(cfg_path=os.path.join(self.ckpt, 'config.yaml'), model_dir=self.ckpt, use_fp16=False)

    @staticmethod
    def lang_of(text):
        """IndexTTS 2.5 wants the language of the text: kana means Japanese, other CJK Chinese, else English."""
        if any('\u3040' <= c <= '\u30ff' for c in text):
            return 'JA'
        if any('\u4e00' <= c <= '\u9fff' for c in text):
            return 'ZH'
        return 'EN'

    def synth(self, req):
        ref = req.get('ref_audio') or ''
        need_file(ref, '参考音')
        if not ref:
            ref = os.path.join(self.repo, 'examples', 'voice_01.wav')
            if not os.path.isfile(ref):
                raise ValueError('没有参考音：填一个参考音文件')
        instruct = str(req.get('instruct') or '').strip()
        kw = {'use_emo_text': True, 'emo_text': instruct} if instruct and self.emo else {}
        if self.cfg25:
            kw['lang'] = self.lang_of(req['text'])
        out = self.tts.infer(spk_audio_prompt=ref, text=req['text'], output_path=None, verbose=False, **kw)
        if not out:
            return
        rate, wav = out
        self.rate = int(rate)
        yield wav


class VoxCPMBackend(Backend):
    """VoxCPM (pip package "voxcpm"). --model is a local model folder or a Hugging Face id;
    a local folder is loaded without touching the network."""
    label = 'VoxCPM'
    DEFAULT = 'openbmb/VoxCPM2'

    def load(self):
        from voxcpm import VoxCPM
        src = self.model_path or self.DEFAULT
        self.model = VoxCPM.from_pretrained(src, load_denoiser=False, local_files_only=os.path.isdir(src), optimize=False)
        self.rate = int(self.model.tts_model.sample_rate)
        if 'voxcpm2' in src.lower():
            self.label = 'VoxCPM2'

    def synth(self, req):
        ref = req.get('ref_audio') or ''
        need_file(ref, '参考音')
        ref_text = str(req.get('ref_text') or '').strip()
        kw = {}
        if ref and ref_text:
            kw = {'prompt_wav_path': ref, 'prompt_text': ref_text}
        elif ref:
            kw = {'reference_wav_path': ref}
        yield self.model.generate(text=req['text'], **kw)


BACKENDS = {'cosyvoice': CosyVoiceBackend, 'indextts': IndexTTSBackend, 'voxcpm': VoxCPMBackend}


VOICES = {}   # (reference file, its mtime, prompt text) -> registered speaker id


def voice_id(model, prompt_text, ref):
    """Tokenizing the reference clip and taking its speaker embedding costs about a second.
    The same clip is used for every sentence, so do it once and let CosyVoice reuse it."""
    try:
        key = (os.path.abspath(ref), os.path.getmtime(ref), prompt_text)
    except OSError:
        return ''
    if key not in VOICES:
        if len(VOICES) >= 16:   # a handful of voices at most; do not grow forever
            old = next(iter(VOICES))
            model.frontend.spk2info.pop(VOICES.pop(old), None)
        name = 'deskpet-%d' % (len(VOICES) + int(time.time() * 1000) % 100000)
        try:
            model.add_zero_shot_spk(prompt_text, ref, name)
        except Exception:   # noqa: BLE001  older checkouts: fall back to passing the clip each time
            return ''
        VOICES[key] = name
    return VOICES[key]


def cosy_synth(model, repo, req):
    """Yield float32 tensors (1-D) for one request."""
    text = req['text']
    v3 = type(model).__name__ == 'CosyVoice3'
    ref = req.get('ref_audio') or ''
    ref_text = str(req.get('ref_text') or '').strip()
    instruct = str(req.get('instruct') or '').strip()
    need_file(ref, '参考音')
    if not ref:
        ref = os.path.join(repo, 'asset', 'zero_shot_prompt.wav')
        ref_text = ''
        if not os.path.isfile(ref):
            raise ValueError('没有参考音：填一个参考音文件')
    kw = {'stream': False, 'speed': float(req.get('speed') or 1.0)}
    if instruct:
        prompt = instruct if instruct.endswith(END) else instruct + END
        if v3 and not prompt.startswith(SYSTEM):
            prompt = SYSTEM + ' ' + prompt
        gen = model.inference_instruct2(text, prompt, ref, zero_shot_spk_id=voice_id(model, prompt, ref), **kw)
    elif ref_text:
        prompt = SYSTEM + END + ref_text if v3 and END not in ref_text else ref_text
        gen = model.inference_zero_shot(text, prompt, ref, zero_shot_spk_id=voice_id(model, prompt, ref), **kw)
    else:
        gen = model.inference_cross_lingual(SYSTEM + END + text if v3 and END not in text else text, ref, zero_shot_spk_id=voice_id(model, '', ref), **kw)
    for part in gen:
        speech = part.get('tts_speech')
        if speech is not None:
            yield speech.reshape(-1)


def to_pcm(x):
    """Mono int16 little-endian bytes (base64) and the sample count for one chunk."""
    import numpy as np
    if hasattr(x, 'detach'):
        x = x.detach().float().cpu().numpy()
    a = np.asarray(x)
    if a.ndim > 1:   # (samples, channels) or (channels, samples): keep the first channel
        a = a[:, 0] if a.shape[0] >= a.shape[-1] else a[0]
    if a.dtype != np.int16:
        a = (np.clip(a.astype('float32'), -1.0, 1.0) * 32767.0).astype('<i2')
    return base64.b64encode(a.astype('<i2').tobytes()).decode('ascii'), int(a.shape[0])


def main():
    global OUT
    ap = argparse.ArgumentParser()
    ap.add_argument('--kind', default='cosyvoice', choices=sorted(BACKENDS))
    ap.add_argument('--repo', default='', help="the model's source checkout (cosyvoice, indextts)")
    ap.add_argument('--model', default='', help='model folder (or Hugging Face id for voxcpm); default: the one the checkout ships with')
    ap.add_argument('--warm', default='', help='a short text to synthesize once after loading (with --warm-ref)')
    ap.add_argument('--warm-ref', default='')
    args = ap.parse_args()
    OUT = claim_stdout()
    backend = BACKENDS[args.kind](os.path.abspath(args.repo) if args.repo else '', args.model)
    bad = backend.check()
    if bad:
        emit(ev='error', msg=bad)
        return 2
    try:
        emit(ev='loading', what='model')
        t0 = time.time()
        backend.load()
        load_s = round(time.time() - t0, 1)
    except Exception as e:   # noqa: BLE001
        emit(ev='error', msg='模型没加载上：%s: %s' % (type(e).__name__, e))
        return 3
    try:
        import torch
    except Exception:   # noqa: BLE001
        torch = None

    if args.warm:   # first run pays for CUDA start-up and the text normalizer; do it before anyone waits
        try:
            emit(ev='loading', what='warm')
            for _ in backend.synth({'text': args.warm, 'ref_audio': args.warm_ref}):
                pass
        except Exception:   # noqa: BLE001
            pass
    device = 'cuda' if torch is not None and torch.cuda.is_available() else 'cpu'
    emit(ev='ready', rate=backend.rate, model=backend.label, device=device, load_s=load_s)

    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            req = json.loads(line)
        except ValueError:
            continue
        if req.get('cmd') == 'quit':
            break
        if req.get('cmd') != 'speak':
            continue
        rid = req.get('id')
        try:
            t0 = time.time()
            first = None
            n = 0
            req['text'] = str(req.get('text') or '').strip()
            if not req['text']:
                raise ValueError('没有要读的话')
            if torch is not None and req.get('seed') not in (None, ''):
                torch.manual_seed(int(req['seed']))
            for x in backend.synth(req):
                data, k = to_pcm(x)
                if first is None:
                    first = round(time.time() - t0, 2)
                n += k
                emit(ev='chunk', id=rid, pcm=data, rate=backend.rate)
            if not n:
                raise RuntimeError('模型没有出声音')
            emit(ev='done', id=rid, seconds=round(n / backend.rate, 2), took=round(time.time() - t0, 2), first=first)
        except Exception as e:   # noqa: BLE001
            emit(ev='error', id=rid, msg='%s: %s' % (type(e).__name__, e))
    return 0


if __name__ == '__main__':
    sys.exit(main())
