// OpenAI 格式的 API。一个通用类型（带服务商预设），外加 Command Code API、OpenCode Zen 两个单独的类型。
const fs = require('fs');
const { getEnv, keyFields } = require('../env');
const { fetchT, jsonT, IMAGE_MS } = require('../net');

const PRESETS = {
  openai:     { label: 'OpenAI', baseUrl: 'https://api.openai.com/v1', apiKeyEnv: 'OPENAI_API_KEY', models: ['gpt-6.2-sol', 'gpt-6.1-terra', 'gpt-6-luna', 'gpt-6.3-astra'], imageModel: 'gpt-image-2', imageModels: ['gpt-image-2', 'gpt-image-2.6-sunburst', 'gpt-image-2.6-flare', 'gpt-image-1-mini'], site: 'platform.openai.com' },   // 画图模型 2026-11-09 按 OpenAI 文档核对（gpt-image-1 已于 10-23 下线）
  openrouter: { label: 'OpenRouter', baseUrl: 'https://openrouter.ai/api/v1', apiKeyEnv: 'OPENROUTER_API_KEY', models: [], site: 'openrouter.ai' },
  siliconflow:{ label: '硅基流动', baseUrl: 'https://api.siliconflow.cn/v1', apiKeyEnv: 'SILICONFLOW_API_KEY', models: ['deepseek-ai/DeepSeek-V3'], site: 'cloud.siliconflow.cn' },
  dashscope:  { label: '通义千问（百炼）', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', apiKeyEnv: 'DASHSCOPE_API_KEY', models: ['qwen-plus', 'qwen-turbo', 'qwen-max'], site: 'bailian.console.aliyun.com' },
  moonshot:   { label: 'Kimi（Moonshot）', baseUrl: 'https://api.moonshot.cn/v1', apiKeyEnv: 'MOONSHOT_API_KEY', models: ['kimi-latest'], site: 'platform.moonshot.cn' },
  zhipu:      { label: '智谱 GLM', baseUrl: 'https://open.bigmodel.cn/api/paas/v4', apiKeyEnv: 'ZHIPU_API_KEY', models: ['glm-4-plus', 'glm-4-flash'], site: 'open.bigmodel.cn' },
  xai:        { label: 'xAI Grok', baseUrl: 'https://api.x.ai/v1', apiKeyEnv: 'XAI_API_KEY', models: [], site: 'console.x.ai' },
  custom:     { label: '其他（自己填地址）', baseUrl: '', apiKeyEnv: '', models: [] },
};

/** @param {import('../types').OpenAiSpec} spec */
function make({ id, name, description, setup, preset, fixed }) {
  const resolve = o => { const p = fixed || PRESETS[o.preset || preset || 'custom'] || PRESETS.custom; return { ...p, ...Object.fromEntries(Object.entries(o).filter(([, v]) => v !== '' && v != null)) }; };
  const fields = fixed
    ? [...keyFields(fixed.apiKeyEnv)]
    : [{ key: 'preset', label: '服务商', type: 'select', options: Object.entries(PRESETS).map(([v, p]) => [v, p.label]), default: 'openai', tip: '选一个服务商，地址和变量名会自动填好，下面两项可以留空。列表里没有的选"其他"，自己填地址。' },
       { key: 'baseUrl', label: '接口地址', placeholder: '选了服务商可以留空', tip: '服务商文档里写的 OpenAI 兼容地址，一般以 /v1 结尾。' },
       ...keyFields('').map(f => f.key === 'apiKeyEnv' ? { ...f, default: undefined, placeholder: '选了服务商可以留空' } : f),
       { key: 'imageModel', label: '画图模型', placeholder: '不画图就留空', tip: '只有支持画图的服务商要填，比如 OpenAI 填 gpt-image-2。填了以后这个连接也能当绘图模型。' }];
  return {
    id, name, description, setup, group: 'API（要 key）', textOnly: true,
    kinds: fixed ? ['llm'] : ['llm', 'image'], vision: id !== 'deepseek-api', models: fixed ? fixed.models : [], fields, PRESETS: fixed ? null : PRESETS,
    modelsFor: o => resolve(o).models || [],
    imageModelsFor: o => { const r = resolve(o); return r.imageModels || (r.imageModel ? [r.imageModel] : []); },
    available: o => !!getEnv(resolve(o).apiKeyEnv, o.keyScope),
    // 努力度：reasoning_effort。中转站转给不支持的模型时会报错，那样就去掉努力度再发一次
    efforts: ['low', 'medium', 'high', 'xhigh'],
    // 从服务商的 GET /models 拉模型列表（拉不到就用内置列表）
    async listModels(options) {
      const o = resolve(options), key = getEnv(o.apiKeyEnv, o.keyScope);
      if (!key || !o.baseUrl) return [];
      const res = await fetch(`${o.baseUrl.replace(/\/$/, '')}/models`, { headers: { authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(10000) });
      if (!res.ok) return [];
      const data = /** @type {any} */ (await res.json());
      return (data.data || data.models || []).map(m => m.id || m.name).filter(Boolean);
    },

    async chat({ system, messages, schema, images, model, effort, options, onUsage }) {
      const o = resolve(options), key = getEnv(o.apiKeyEnv, o.keyScope);
      if (!key) throw new Error(`还没有 key：在设置「模型」页的「连接」里粘贴，或者设环境变量 ${o.apiKeyEnv || '（变量名没填）'}`);
      if (!o.baseUrl) throw new Error('接口地址没填');
      const body = { model: model || (o.models || [])[0], messages: [{ role: 'system', content: system }, ...messages] };
      if (!body.model) throw new Error('模型名没填');
      if (images && images.length) { const i = body.messages.map(m => m.role).lastIndexOf('user'); if (i > 0) body.messages[i] = { role: 'user', content: [...images.map(x => ({ type: 'image_url', image_url: { url: `data:${x.mime};base64,${x.data}` } })), { type: 'text', text: body.messages[i].content }] }; }
      if (schema) body.messages[0].content += `\n\n只输出一个符合这个 JSON Schema 的 JSON 对象，不要其他文字：${JSON.stringify(schema)}`;
      const send = b => fetchT(`${o.baseUrl.replace(/\/$/, '')}/chat/completions`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` }, body: JSON.stringify(b) });
      let res = await send(effort ? { ...body, reasoning_effort: effort } : body), data = await jsonT(res, {});
      if (effort && res.status === 400 && /reasoning|effort/i.test(data.error?.message || data.message || '')) { res = await send(body); data = await jsonT(res, {}); }
      if (!res.ok) throw new Error(res.status === 401 ? `${o.label || name} 拒绝了这个 key（401）：${o.apiKeyEnv} 的 key 不对或已经作废` : `${o.label || name} ${res.status}: ${data.error?.message || data.message || ''}`);
      if (onUsage && data.usage) onUsage({ input: data.usage.prompt_tokens || 0, output: data.usage.completion_tokens || 0 });
      return data.choices[0].message.content.trim();
    },

    async generateImage({ prompt, refImages = [], outPath, model, options }) {
      const o = resolve(options), key = getEnv(o.apiKeyEnv, o.keyScope);
      if (!key) throw new Error(`还没有 key：在设置「模型」页的「连接」里粘贴，或者设环境变量 ${o.apiKeyEnv}`);
      // 「模型」页给绘图模型选的模型优先；以前存的是聊天模型名（比如 gpt-6.1-sol）时不算，用连接里的「画图模型」
      const im = model && /image|dall-e/i.test(model) ? model : o.imageModel;
      if (!im) throw new Error('这个连接没有填画图模型');
      const base = o.baseUrl.replace(/\/$/, '');
      const send = transparent => {
        if (refImages.length) {
          const fd = new FormData();
          fd.append('model', im); fd.append('prompt', prompt); fd.append('size', '1024x1536'); if (transparent) fd.append('background', 'transparent');
          for (const r of refImages) fd.append('image[]', new Blob([fs.readFileSync(r)], { type: 'image/png' }), 'ref.png');
          return fetchT(`${base}/images/edits`, { method: 'POST', headers: { authorization: `Bearer ${key}` }, body: fd }, IMAGE_MS);
        }
        return fetchT(`${base}/images/generations`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` }, body: JSON.stringify({ model: im, prompt, size: '1024x1536', ...(transparent ? { background: 'transparent' } : {}) }) }, IMAGE_MS);
      };
      let res = await send(true), data = await jsonT(res);
      // 有的画图模型不支持透明背景：去掉这项再画一次（白底之后会自动抠掉）
      if (!res.ok && /background|transparen/i.test(data.error?.message || '')) { res = await send(false); data = await jsonT(res); }
      if (!res.ok) throw new Error(`画图失败 ${res.status}: ${data.error?.message || ''}`);
      const item = data.data[0];
      fs.writeFileSync(outPath, item.b64_json ? Buffer.from(item.b64_json, 'base64') : Buffer.from(await (await fetchT(item.url, {}, IMAGE_MS)).arrayBuffer()));
      return outPath;
    },
  };
}

module.exports = [
  make({ id: 'openai-api', name: 'OpenAI 兼容 API', description: 'OpenAI、OpenRouter、硅基流动、通义千问、Kimi、智谱、xAI 等用同一种格式的接口。OpenAI 官方还能画图。',
    setup: ['在下面"服务商"里选一个', '去那家服务商的网站创建 API key', '把 key 粘贴到下面的「Key」里，或者存成环境变量（变量名会自动填好，鼠标放到它旁边的 ⓘ 上看设置方法）', '在「模型」页填模型名，回来点"测试连接"'] }),
  make({ id: 'deepseek-api', name: 'DeepSeek API', description: 'DeepSeek 官方接口，便宜，中文好。',
    fixed: { label: 'DeepSeek', baseUrl: 'https://api.deepseek.com', apiKeyEnv: 'DEEPSEEK_API_KEY', models: ['deepseek-flash', 'deepseek-v4-pro'] },
    setup: ['在 platform.deepseek.com 充值，然后在 API keys 页面创建 key', '把 key 粘贴到下面的「Key」里（加密存在这台电脑；也可以存成环境变量 DEEPSEEK_API_KEY）', 'deepseek-flash 便宜快，适合待机和判断；deepseek-v4-pro 更聪明，适合聊天', '回来点"测试连接"'] }),
  make({ id: 'commandcode-api', name: 'Command Code API', description: 'Command Code 的接口，一个 key 能用很多家模型（OpenAI 格式）。',
    fixed: { label: 'Command Code', baseUrl: 'https://api.commandcode.ai/provider/v1', apiKeyEnv: 'COMMAND_CODE_API_KEY', models: ['deepseek/deepseek-v4.1-flash', 'deepseek/deepseek-v4-pro'] },
    setup: ['登录 commandcode.ai，在 Settings → API keys（commandcode.ai/settings/keys）创建 key', '把 key 粘贴到下面的「Key」里（加密存在这台电脑；也可以存成环境变量 COMMAND_CODE_API_KEY）', '模型名在 Command Code 的模型列表里查，写成 服务商/模型 的形式，比如 deepseek/deepseek-v4-flash', '判断用的 JEV 是单独的一种连接，用同一个 key'] }),
  make({ id: 'opencode-zen', name: 'OpenCode Zen API', description: 'opencode 官方的模型网关，一个 key 用很多家模型（OpenAI 格式）。',
    fixed: { label: 'OpenCode Zen', baseUrl: 'https://opencode.ai/zen/v1', apiKeyEnv: 'OPENCODE_API_KEY', models: [] },
    setup: ['登录 opencode.ai 的 Zen 页面，充值并创建 API key', '把 key 粘贴到下面的「Key」里（加密存在这台电脑；也可以存成环境变量 OPENCODE_API_KEY）', '模型名用 Zen 文档里列的 id（不带 opencode/ 前缀），回来点"测试连接"'] }),
];
