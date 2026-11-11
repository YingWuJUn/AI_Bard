// Google Gemini API（AI Studio 的 key）。能聊天，图像模型能参考立绘画差分。
const fs = require('fs');
const { getEnv, keyFields } = require('../env');
const { fetchT, jsonT, IMAGE_MS } = require('../net');
const BASE = 'https://generativelanguage.googleapis.com/v1beta';

async function call(model, key, body, onUsage, ms) {
  const res = await fetchT(`${BASE}/models/${model}:generateContent`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-goog-api-key': key }, body: JSON.stringify(body) }, ms);
  const data = await jsonT(res);
  if (!res.ok) throw new Error(`Gemini ${res.status}: ${data.error?.message || ''}`);
  const u = data.usageMetadata; if (onUsage && u) onUsage({ input: u.promptTokenCount || 0, output: (u.candidatesTokenCount || 0) + (u.thoughtsTokenCount || 0) });
  return data.candidates?.[0]?.content?.parts || [];
}

module.exports = {
  id: 'gemini-api',
  name: 'Gemini API',
  group: 'API（要 key）',
  description: 'Google AI Studio 的 Gemini 接口。聊天和画图都能用，有免费额度。',
  setup: ['打开 aistudio.google.com，点 Get API key 创建 key', '把 key 粘贴到下面的「Key」里（加密存在这台电脑；也可以存成环境变量 GEMINI_API_KEY）', '回到这里点"测试连接"'],
  kinds: ['llm', 'image'], vision: true,
  imageModels: ['gemini-3.1-flash-image-preview', 'gemini-3-pro-image-preview'],   // Nano Banana 2 / Nano Banana Pro
  models: ['gemini-4-argon', 'gemini-3.1-pro-preview', 'gemini-3.8-flash', 'gemini-3.5-flash-lite'],   // 常用；能联网时会列出 key 能用的全部模型
  fields: [
    ...keyFields('GEMINI_API_KEY'),
    { key: 'imageModel', label: '画图模型', default: 'gemini-3.1-flash-image-preview', tip: '当绘图模型时用的模型名。不画图可以不管。' },
  ],
  available: o => !!getEnv(o.apiKeyEnv, o.keyScope),
  // 档位：thinkingConfig.thinkingLevel（Gemini 3 以后的模型）。旧模型不认的话去掉再发一次
  efforts: ['low', 'medium', 'high'],

  async listModels(o) {
    const key = getEnv(o.apiKeyEnv, o.keyScope); if (!key) return [];
    const res = await fetch(`${BASE}/models?pageSize=200`, { headers: { 'x-goog-api-key': key }, signal: AbortSignal.timeout(10000) });
    return res.ok ? ((await res.json()).models || []).filter(m => (m.supportedGenerationMethods || []).includes('generateContent')).map(m => m.name.replace(/^models\//, '')) : [];
  },

  async chat({ system, messages, schema, images, model, effort, options: o, onUsage }) {
    const key = getEnv(o.apiKeyEnv, o.keyScope); if (!key) throw new Error(`还没有 key：在设置的「连接」里粘贴，或者设环境变量 ${o.apiKeyEnv}`);
    const body = {
      systemInstruction: { parts: [{ text: system }] },
      contents: (messages.length ? messages : [{ role: 'user', content: '（开始）' }]).map(m => ({ role: m.role === 'user' ? 'user' : 'model', parts: [{ text: m.content }] })),
    };
    if (images && images.length) { const last = [...body.contents].reverse().find(c => c.role === 'user'); if (last) last.parts.unshift(...images.map(x => ({ inlineData: { mimeType: x.mime, data: x.data } }))); }
    if (schema) body.generationConfig = { responseMimeType: 'application/json' }, body.systemInstruction.parts[0].text += `\n\n只输出符合这个 JSON Schema 的 JSON：${JSON.stringify(schema)}`;
    if (effort) {
      const withLevel = { ...body, generationConfig: { ...(body.generationConfig || {}), thinkingConfig: { thinkingLevel: effort } } };
      try { return (await call(model || this.models[0], key, withLevel, onUsage)).filter(p => !p.thought).map(p => p.text || '').join('').trim(); }
      catch (e) { if (!/ 400: .*(thinking|level)/i.test(e.message)) throw e; }
    }
    return (await call(model || this.models[0], key, body, onUsage)).filter(p => !p.thought).map(p => p.text || '').join('').trim();
  },

  async generateImage({ prompt, refImages = [], outPath, model, options: o }) {
    const key = getEnv(o.apiKeyEnv, o.keyScope); if (!key) throw new Error(`还没有 key：在设置的「连接」里粘贴，或者设环境变量 ${o.apiKeyEnv}`);
    const parts = [...refImages.map(r => ({ inlineData: { mimeType: 'image/png', data: fs.readFileSync(r).toString('base64') } })), { text: prompt }];
    const out = (await call(model && /image/i.test(model) ? model : o.imageModel, key, { contents: [{ role: 'user', parts }], generationConfig: { responseModalities: ['IMAGE'] } }, null, IMAGE_MS)).find(p => p.inlineData);
    if (!out) throw new Error('Gemini 没有返回图片');
    fs.writeFileSync(outPath, Buffer.from(out.inlineData.data, 'base64'));
    return outPath;
  },
};
