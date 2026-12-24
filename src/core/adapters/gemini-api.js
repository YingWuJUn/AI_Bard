// Google Gemini API（AI Studio 的 key）。能聊天，图像模型能参考立绘画差分。
const fs = require('fs');
const { getEnv, keyFields } = require('../env');
const { fetchT, jsonT, IMAGE_MS } = require('../net');
const BASE = 'https://generativelanguage.googleapis.com/v1beta';

async function call(model, key, body, onUsage, ms) {
  const res = await fetchT(`${BASE}/models/${model}:generateContent`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-goog-api-key': key }, body: JSON.stringify(body) }, ms);
  const data = await jsonT(res);
  if (!res.ok) throw new Error(`Gemini ${res.status}: ${data.error?.message || ''}`);
  const u = data.usageMetadata; if (onUsage && u) onUsage({ input: (u.promptTokenCount || 0) + (u.toolUsePromptTokenCount || 0), output: (u.candidatesTokenCount || 0) + (u.thoughtsTokenCount || 0) });
  const parts = data.candidates?.[0]?.content?.parts || [];
  parts.meta = data.candidates?.[0]?.groundingMetadata || null;
  return parts;
}
// 联网搜索（Google 搜索接地）找到的网页
function sourcesOf(meta) {
  const out = [], seen = new Set();
  for (const c of (meta && meta.groundingChunks) || []) { const w = c.web || {}; if (w.uri && !seen.has(w.uri)) { seen.add(w.uri); out.push({ url: w.uri, title: String(w.title || w.uri).slice(0, 120) }); } }
  return out.slice(0, 12);
}

module.exports = {
  id: 'gemini-api',
  textOnly: true,   // 只出文字：别人写的提示词交给它，碰不到这台电脑上的文件
  name: 'Gemini API',
  group: 'API（要 key）',
  description: 'Google AI Studio 的 Gemini 接口。聊天和画图都能用，有免费额度。',
  setup: ['打开 aistudio.google.com，点 Get API key 创建 key', '把 key 粘贴到下面的「Key」里（加密存在这台电脑；也可以存成环境变量 GEMINI_API_KEY）', '回到这里点"测试连接"'],
  kinds: ['llm', 'image'], vision: true,
  imageModels: ['gemini-3.1-flash-image', 'gemini-3-pro-image', 'gemini-nano-banana-3'],   // Nano Banana 2 / Nano Banana Pro / Nano Banana 3（2026-12-24 换掉 2.1；2026-11-25：-preview 版已停用）
  models: ['gemini-4-carbon', 'gemini-4-neon', 'gemini-helium', 'gemini-3.8-flash', 'gemini-3.5-flash-lite'],   // 常用；能联网时会列出 key 能用的全部模型
  fields: [
    ...keyFields('GEMINI_API_KEY'),
    { key: 'imageModel', label: '画图模型', default: 'gemini-3.1-flash-image', tip: '当绘图模型时用的模型名。不画图可以不管。' },
  ],
  available: o => !!getEnv(o.apiKeyEnv, o.keyScope),
  // 努力度：thinkingConfig.thinkingLevel（Gemini 3 以后的模型）。旧模型不认的话去掉再发一次
  efforts: ['low', 'medium', 'high'],

  async listModels(o) {
    const key = getEnv(o.apiKeyEnv, o.keyScope); if (!key) return [];
    const res = await fetch(`${BASE}/models?pageSize=200`, { headers: { 'x-goog-api-key': key }, signal: AbortSignal.timeout(10000) });
    return res.ok ? ((/** @type {any} */ (await res.json())).models || []).filter(m => (m.supportedGenerationMethods || []).includes('generateContent')).map(m => m.name.replace(/^models\//, '')) : [];
  },

  // 联网搜索：Google 搜索接地（google_search 工具）。搜索可能另收费，AI Studio 有免费额度
  webSearch: true,

  async chat({ system, messages, schema, images, model, effort, options: o, onUsage, webSearch, onSources }) {
    const key = getEnv(o.apiKeyEnv, o.keyScope); if (!key) throw new Error(`还没有 key：在设置「模型」页的「连接」里粘贴，或者设环境变量 ${o.apiKeyEnv}`);
    const body = {
      systemInstruction: { parts: [{ text: system }] },
      contents: (messages.length ? messages : [{ role: 'user', content: '（开始）' }]).map(m => ({ role: m.role === 'user' ? 'user' : 'model', parts: [{ text: m.content }] })),
    };
    if (images && images.length) { const last = [...body.contents].reverse().find(c => c.role === 'user'); if (last) last.parts.unshift(...images.map(x => ({ inlineData: { mimeType: x.mime, data: x.data } }))); }
    // 搜索时不开 JSON 模式（有的模型不能同时用），靠提示词要 JSON，解析时会从文字里找出 JSON
    if (schema) { if (!webSearch) body.generationConfig = { responseMimeType: 'application/json' }; body.systemInstruction.parts[0].text += `\n\n只输出符合这个 JSON Schema 的 JSON：${JSON.stringify(schema)}`; }
    if (webSearch) body.tools = [{ google_search: {} }];
    const done = parts => { if (onSources && webSearch) onSources(sourcesOf(parts.meta), ((parts.meta && parts.meta.webSearchQueries) || []).length); return parts.filter(p => !p.thought).map(p => p.text || '').join('').trim(); };
    const ms = webSearch ? IMAGE_MS : undefined;
    if (effort) {
      const withLevel = { ...body, generationConfig: { ...(body.generationConfig || {}), thinkingConfig: { thinkingLevel: effort } } };
      try { return done(await call(model || this.models[0], key, withLevel, onUsage, ms)); }
      catch (e) { if (!/ 400: .*(thinking|level)/i.test(e.message)) throw e; }
    }
    return done(await call(model || this.models[0], key, body, onUsage, ms));
  },

  async generateImage({ prompt, refImages = [], outPath, model, options: o }) {
    const key = getEnv(o.apiKeyEnv, o.keyScope); if (!key) throw new Error(`还没有 key：在设置「模型」页的「连接」里粘贴，或者设环境变量 ${o.apiKeyEnv}`);
    const parts = [...refImages.map(r => ({ inlineData: { mimeType: 'image/png', data: fs.readFileSync(r).toString('base64') } })), { text: prompt }];
    // 2026-11-25：gemini-3.1-flash-image-preview / gemini-3-pro-image-preview 已停用，以前存的名字换成正式版
    const im = String((model && /image|nano-banana/i.test(model) ? model : o.imageModel) || 'gemini-3.1-flash-image').replace(/^(gemini-3(?:\.1)?-(?:flash|pro)-image)-preview$/, '$1');
    const out = (await call(im, key, { contents: [{ role: 'user', parts }], generationConfig: { responseModalities: ['IMAGE'] } }, null, IMAGE_MS)).find(p => p.inlineData);
    if (!out) throw new Error('Gemini 没有返回图片');
    fs.writeFileSync(outPath, Buffer.from(out.inlineData.data, 'base64'));
    return outPath;
  },
};
