#!/usr/bin/env python3
"""Resident CosyVoice speech server for the desk pet "tts" plugin (engine "local").

The model is loaded once and kept in memory, so each sentence only costs its own
synthesis time. Everything runs on this computer; nothing is sent anywhere.

Run with the Python of a CosyVoice environment:
  python cosyvoice_server.py --repo <CosyVoice checkout> [--model <model folder>] [--fp16]

Protocol: one JSON object per line.
  stdin  (plugin -> server)
    {"cmd": "speak", "id": 1, "text": ..., "ref_audio": path?, "ref_text": ...?, "instruct": ...?,
     "seed": int?, "speed": float?, "stream": bool?}
    {"cmd": "quit"}
  stdout (server -> plugin)
    {"ev": "loading", "what": ...}
    {"ev": "ready", "rate": 24000, "model": "CosyVoice3", "device": "cuda", "load_s": 12.3}
    {"ev": "chunk", "id": 1, "pcm": "<base64 mono int16>", "rate": 24000}   one or more per request
    {"ev": "done", "id": 1, "seconds": 2.4, "took": 0.9, "first": 0.4}
    {"ev": "error", "id": 1?, "msg": ...}

Which CosyVoice call a request maps to:
  ref_audio + instruct -> inference_instruct2   (clone the voice, follow the instruction)
  ref_audio + ref_text -> inference_zero_shot
  ref_audio only       -> inference_cross_lingual
  none of them         -> the checkout's own sample clip (asset/zero_shot_prompt.wav) as the voice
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


def load(repo, model_dir, fp16):
    for p in (os.path.join(repo, 'third_party', 'Matcha-TTS'), repo):
        if p not in sys.path:
            sys.path.insert(0, p)
    emit(ev='loading', what='model')
    t0 = time.time()
    keep_qwen_weights_fp32()
    import torch
    from cosyvoice.cli.cosyvoice import AutoModel
    kw = {'model_dir': model_dir}
    if fp16 and torch.cuda.is_available():
        kw['fp16'] = True
    model = AutoModel(**kw)
    import transformers
    if int(transformers.__version__.split('.')[0]) >= 5:
        count_cached_tokens_in_mask(model)
    return model, round(time.time() - t0, 1)


def pick_model_dir(repo, model):
    if model:
        return model
    root = os.path.join(repo, 'pretrained_models')
    names = sorted(os.listdir(root)) if os.path.isdir(root) else []
    yamls = ('cosyvoice3.yaml', 'cosyvoice2.yaml', 'cosyvoice.yaml')
    for y in yamls:   # newest generation first
        for n in names:
            if os.path.exists(os.path.join(root, n, y)):
                return os.path.join(root, n)
    return ''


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


def synth(model, repo, req):
    """Yield float32 tensors (1-D) for one request."""
    text = str(req.get('text') or '').strip()
    if not text:
        raise ValueError('没有要读的话')
    v3 = type(model).__name__ == 'CosyVoice3'
    ref = req.get('ref_audio') or ''
    ref_text = str(req.get('ref_text') or '').strip()
    instruct = str(req.get('instruct') or '').strip()
    if ref and not os.path.isfile(ref):
        raise ValueError('参考音读不到：' + os.path.basename(str(ref)))
    if not ref:
        ref = os.path.join(repo, 'asset', 'zero_shot_prompt.wav')
        ref_text = ''
        if not os.path.isfile(ref):
            raise ValueError('没有参考音：填一个参考音文件')
    kw = {'stream': bool(req.get('stream')), 'speed': float(req.get('speed') or 1.0)}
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


def main():
    global OUT
    ap = argparse.ArgumentParser()
    ap.add_argument('--repo', required=True, help='CosyVoice checkout (the folder with cosyvoice/ and third_party/)')
    ap.add_argument('--model', default='', help='model folder; default: the newest one under <repo>/pretrained_models')
    ap.add_argument('--fp16', action='store_true', help='half precision; measured slower than fp32 on an RTX 5080, so the plugin does not use it')
    ap.add_argument('--warm', default='', help='a short text to synthesize once after loading (with --warm-ref)')
    ap.add_argument('--warm-ref', default='')
    args = ap.parse_args()
    OUT = claim_stdout()
    repo = os.path.abspath(args.repo)
    if not os.path.isdir(os.path.join(repo, 'cosyvoice')):
        emit(ev='error', msg='这个文件夹不是 CosyVoice：' + repo)
        return 2
    model_dir = pick_model_dir(repo, args.model)
    if not model_dir or not os.path.isdir(model_dir):
        emit(ev='error', msg='没找到模型文件夹（CosyVoice 的 pretrained_models 下面）')
        return 2
    try:
        model, load_s = load(repo, model_dir, args.fp16)
    except Exception as e:   # noqa: BLE001
        emit(ev='error', msg='模型没加载上：%s: %s' % (type(e).__name__, e))
        return 3
    import numpy as np
    import torch
    rate = int(getattr(model, 'sample_rate', 24000) or 24000)

    def pcm(x):
        a = np.clip(x.detach().float().cpu().numpy(), -1.0, 1.0)
        return base64.b64encode((a * 32767.0).astype('<i2').tobytes()).decode('ascii'), len(a)

    if args.warm:   # first run pays for CUDA start-up and the text normalizer; do it before anyone waits
        try:
            emit(ev='loading', what='warm')
            for _ in synth(model, repo, {'text': args.warm, 'ref_audio': args.warm_ref}):
                pass
        except Exception:   # noqa: BLE001
            pass
    emit(ev='ready', rate=rate, model=type(model).__name__, device='cuda' if torch.cuda.is_available() else 'cpu', load_s=load_s)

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
            if req.get('seed') not in (None, ''):
                torch.manual_seed(int(req['seed']))
            for x in synth(model, repo, req):
                data, k = pcm(x)
                if first is None:
                    first = round(time.time() - t0, 2)
                n += k
                emit(ev='chunk', id=rid, pcm=data, rate=rate)
            if not n:
                raise RuntimeError('模型没有出声音')
            emit(ev='done', id=rid, seconds=round(n / rate, 2), took=round(time.time() - t0, 2), first=first)
        except Exception as e:   # noqa: BLE001
            emit(ev='error', id=rid, msg='%s: %s' % (type(e).__name__, e))
    return 0


if __name__ == '__main__':
    sys.exit(main())
