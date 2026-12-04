// 朗读插件的语音引擎：把一句话变成音频。朗读插件和直播插件都用它。
//   system  返回 null（在窗口里用 speechSynthesis 直接读）
//   openai  OpenAI 的 /audio/speech
//   http    自己的语音服务（比如本机的 GPT-SoVITS），地址模板里 {text} 换成要读的话
//   voicestudio  本机的 VoiceStudio（默认 http://127.0.0.1:3900/generate），用参考音克隆音色：
//           cfg.voicestudio = { url, ref_audio(本机文件), instruct, seed, engine, effect_preset, language }
const fs = require('fs');
const path = require('path');
const { getEnv } = require('../../../src/core/env');
const DEFAULTS = { openai: { base: 'https://api.openai.com/v1', model: 'gpt-4o-mini-tts' } };
async function fetchAudio(cfg, text) {
  if (cfg.engine === 'openai') {
    const o = cfg.openai, key = getEnv(o.keyEnv);
    if (!key) throw new Error(`没找到 ${o.keyEnv}：到「连接」页填 key，或者设环境变量`);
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
    let v = cfg.voicestudio || {};
    // dir：人设文件夹，音色用里面 desk-pet.json 的 live.voice；这里自己填了的（参考音、instruct、seed）优先
    if (v.dir) {
      const k = require('../../live/pack').readPack(v.dir);
      if (!k.voice) throw new Error(`人设文件夹里没有配音参数（${k.error || 'desk-pet.json 的 live.voice'}）`);
      const own = Object.fromEntries(Object.entries(v).filter(([key, x]) => key !== 'dir' && x !== '' && x != null));
      v = { ...k.voice, ...own };
    }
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

module.exports = { fetchAudio };
