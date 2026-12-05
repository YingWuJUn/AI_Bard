// 朗读插件的语音引擎：把一句话变成音频。朗读插件和直播插件都用它。
//   system  返回 null（在窗口里用 speechSynthesis 直接读）
//   openai  OpenAI 的 /audio/speech
//   http    自己的语音服务（比如本机的 GPT-SoVITS），地址模板里 {text} 换成要读的话
//   voicestudio  本机的 VoiceStudio（默认 http://127.0.0.1:3900/generate），用参考音克隆音色：
//           cfg.voicestudio = { url, ref_audio(本机文件), instruct, seed, engine, effect_preset, language }
//   local   本机模型（直接调用）：自己起一个常驻的语音模型进程（local.js），不用开 VoiceStudio：
//           cfg.local = { kind(哪种模型), repo(它的文件夹), python, model, script, dir(人设文件夹), ref_audio, ref_text, instruct, seed }
const fs = require('fs');
const path = require('path');
const { getEnv } = require('../../../src/core/env');
const DEFAULTS = { openai: { base: 'https://api.openai.com/v1', model: 'gpt-4o-mini-tts' } };
// 音色：v.dir 是人设文件夹，用里面 desk-pet.json 的 live.voice；v 里自己填了的（参考音、instruct、seed）优先
function voiceOf(v) {
  v = v || {};
  if (!v.dir) return v;
  const k = require('../../live/pack').readPack(v.dir);
  if (!k.voice) throw new Error(`人设文件夹里没有配音参数（${k.error || 'desk-pet.json 的 live.voice'}）`);
  const own = Object.fromEntries(Object.entries(v).filter(([key, x]) => key !== 'dir' && x !== '' && x != null));
  return { ...k.voice, ...own };
}
// 本机模型要的那几样：参考音、参考音念的字、语气描述、seed、语速
const localVoice = (cfg, v = voiceOf(cfg.local)) => ({ ref_audio: v.ref_audio || '', ref_text: v.ref_text || '', instruct: v.instruct || '', seed: v.seed, speed: Number(v.speed) || Number(cfg.rate) || 1 });

async function fetchAudio(cfg, text) {
  if (cfg.engine === 'local') return require('./local').synth(cfg.local || {}, text, localVoice(cfg));
  if (cfg.engine === 'openai') {
    const o = cfg.openai, key = getEnv(o.keyEnv);
    if (!key) throw new Error(`没找到 ${o.keyEnv}：到「模型」页的连接里填 key，或者设环境变量`);
    const base = String(o.base || DEFAULTS.openai.base).replace(/\/+$/, '');
    // key 会放在请求头里发出去：不是本机的地址必须用 https，免得 key 在网上明文传
    if (!/^https:\/\//i.test(base) && !/^http:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?(\/|$)/i.test(base)) throw new Error('接口地址要用 https://（本机的服务可以用 http://127.0.0.1）');
    const r = await fetch(base + '/audio/speech', {
      method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
      body: JSON.stringify({ model: o.model || DEFAULTS.openai.model, voice: o.voice || 'alloy', input: text, response_format: 'mp3', speed: Math.min(4, Math.max(0.25, Number(cfg.rate) || 1)) }),
      signal: AbortSignal.timeout(60000),
    });
    if (!r.ok) throw new Error(`语音接口返回 ${r.status}：${(await r.text()).slice(0, 200)}`);
    return { mime: 'audio/mpeg', data: Buffer.from(await r.arrayBuffer()).toString('base64') };
  }
  if (cfg.engine === 'http') {
    const url = String(cfg.http.url || '');
    if (!/^https?:\/\//i.test(url) || !url.includes('{text}')) throw new Error('语音服务地址要以 http:// 开头，里面要有 {text}');
    const r = await fetch(url.replace(/\{text\}/g, encodeURIComponent(text)), { signal: AbortSignal.timeout(60000) });
    if (!r.ok) throw new Error(`语音服务返回 ${r.status}`);
    const buf = Buffer.from(await r.arrayBuffer());
    if (buf.length > 20 * 1024 * 1024) throw new Error('返回的音频太大了');
    return { mime: r.headers.get('content-type') || 'audio/wav', data: buf.toString('base64') };
  }
  if (cfg.engine === 'voicestudio') {
    const v = voiceOf(cfg.voicestudio);
    const base = String(v.url || 'http://127.0.0.1:3900').replace(/\/+$/, '').replace(/\/generate$/, '');
    // 只连本机：参考音是自己的声音，不往外发
    if (!/^http:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/i.test(base)) throw new Error('VoiceStudio 只能连本机（http://127.0.0.1:端口）');
    const form = new FormData();
    form.append('text', text);
    form.append('language', String(v.language || 'zh'));
    form.append('engine', String(v.engine && v.engine !== 'voicestudio' ? v.engine : 'cosyvoice'));
    form.append('effect_preset', String(v.effect_preset || 'raw'));
    if (v.instruct) form.append('instruct', String(v.instruct));
    if (v.seed != null && v.seed !== '') form.append('seed', String(v.seed));
    if (v.ref_text) form.append('ref_text', String(v.ref_text));
    if (v.ref_audio) {
      let ref; try { ref = fs.readFileSync(v.ref_audio); } catch { throw new Error(`参考音读不到：${path.basename(String(v.ref_audio))}`); }
      form.append('ref_audio', new Blob([ref], { type: 'audio/wav' }), path.basename(String(v.ref_audio)));
    }
    let r;
    try { r = await fetch(base + '/generate', { method: 'POST', body: form, signal: AbortSignal.timeout(Number(v.timeout) || 120000) }); }
    catch (e) { throw new Error(`连不上 VoiceStudio（${base}）：开着吗？${e.name === 'TimeoutError' ? '等太久了' : e.message}`); }
    if (!r.ok) throw new Error(`VoiceStudio 返回 ${r.status}：${(await r.text()).slice(0, 200)}`);
    const buf = Buffer.from(await r.arrayBuffer());
    if (buf.length > 20 * 1024 * 1024) throw new Error('返回的音频太大了');
    return { mime: r.headers.get('content-type') || 'audio/wav', data: buf.toString('base64') };
  }
  return null;   // system：在窗口里直接读
}

// 按「看得见的一个字」来截（emoji、带声调符号的字不会被切成两半）
const seg = new Intl.Segmenter('zh', { granularity: 'grapheme' });
function clip(text, max) {
  const s = String(text || ''); if (s.length <= max) return s;
  let out = '';
  for (const { segment } of seg.segment(s)) { if (out.length + segment.length > max) break; out += segment; }
  return out;
}

// 一段话拆成几句，一句一句合成：第一句好了就先读，后面的边读边生成，不用等整段
function sentences(text, max = 60) {
  const out = [];
  for (const raw of String(text || '').split(/(?<=[。！？!?；;…\n])/)) {
    let s = raw.trim(); if (!s) continue;
    while (s.length > max) {   // 一句太长：在靠后的逗号处断开
      const head = clip(s, max) || seg.segment(s)[Symbol.iterator]().next().value.segment;
      let cut = -1; for (const m of head.matchAll(/[，,、：:]/g)) cut = m.index;
      const piece = cut < max / 3 ? head : head.slice(0, cut + 1);
      out.push(piece); s = s.slice(piece.length).trim();
    }
    // 只有两三个字的（「好呀。」）并到上一句后面，免得为它单跑一次
    if (s) { if (out.length && (s.length < 5 || out[out.length - 1].length < 5) && out[out.length - 1].length + s.length <= max) out[out.length - 1] += s; else out.push(s); }
  }
  return out;
}

module.exports = { fetchAudio, voiceOf, localVoice, sentences, clip };
