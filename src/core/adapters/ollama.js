// 本机 ollama：免费，适合当待机模型或判断模型。
const { fetchT, jsonT } = require('../net');
module.exports = {
  id: 'ollama',
  textOnly: true,   // 只出文字：别人写的提示词交给它，碰不到这台电脑上的文件
  name: 'Ollama（本机模型）',
  group: '本机',
  description: '在自己电脑上跑开源模型，免费、不联网。适合当待机模型或判断模型。',
  setup: [
    '去 ollama.com 下载安装 Ollama，装好后它会在后台运行',
    '在终端下载一个模型，比如 ollama pull qwen3:8b（显存小就用更小的模型）',
    '回到这里点"测试连接"，「模型」页的下拉框会列出你已经下载的模型',
  ],
  kinds: ['llm'], vision: true,
  models: ['qwen3:8b', 'llama3.2', 'gemma3'],
  fields: [{ key: 'host', label: '地址', default: 'http://127.0.0.1:11434', tip: 'Ollama 默认就是这个地址，一般不用改。装在别的电脑上时才改成那台电脑的地址。' }],
  available: () => true,
  async listModels(o) {
    const res = await fetch(`${o.host}/api/tags`, { signal: AbortSignal.timeout(5000) });
    return res.ok ? ((/** @type {any} */ (await res.json())).models || []).map(m => m.name) : [];
  },
  /** @param {import('../types').ChatOptions} opts */
  async chat({ system, messages, schema, images, model, options = {}, onUsage }) {
    if (images && images.length) { messages = [...messages]; const i = messages.map(m => m.role).lastIndexOf('user'); if (i >= 0) messages[i] = { ...messages[i], images: images.map(x => x.data) }; }
    const res = await fetchT(`${options.host}/api/chat`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model, stream: false, format: schema || undefined, messages: [{ role: 'system', content: system }, ...messages] }),
    }, 300e3);   // 本机模型第一次要加载，慢一些
    if (!res.ok) throw new Error(`ollama ${res.status}`);
    const d = await jsonT(res);
    if (onUsage) onUsage({ input: d.prompt_eval_count || 0, output: d.eval_count || 0 });
    return d.message.content.trim();
  },
};
