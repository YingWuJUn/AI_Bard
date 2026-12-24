// Claude API：key 从设置里填的（加密存在本机）或环境变量读取。
const { getEnv, keyFields } = require('../env');
const { fetchT, jsonT, IMAGE_MS } = require('../net');

// 新一些的模型用带「动态过滤」的版本（2026-02-09），其余用基础版
const searchType = m => (/^claude-(fable|mythos|opus-5|sonnet-5|opus-4-[678]|sonnet-4-6)/.test(String(m || '')) ? 'web_search_20260209' : 'web_search_20250305');
// 来源：回答里引用到的网页优先，没引用就取搜索结果的前几条
// 在倒数第二条消息（这次新问的那条前面）的最后一块上标缓存断点；只有一条消息时不标（系统那段已经标了）
function cacheMark(msgs) {
  if (!Array.isArray(msgs) || msgs.length < 2) return msgs;
  const i = msgs.length - 2, m = msgs[i];
  const blocks = typeof m.content === 'string' ? [{ type: 'text', text: m.content }] : Array.isArray(m.content) ? m.content.map(b => ({ ...b })) : null;
  if (!blocks || !blocks.length || (blocks[blocks.length - 1].type === 'text' && !blocks[blocks.length - 1].text)) return msgs;
  blocks[blocks.length - 1] = { ...blocks[blocks.length - 1], cache_control: { type: 'ephemeral' } };
  const out = msgs.slice(); out[i] = { ...m, content: blocks }; return out;
}

function sourcesOf(blocks) {
  const out = [], seen = new Set();
  const add = (url, title) => { if (url && !seen.has(url) && /^https?:\/\//.test(url)) { seen.add(url); out.push({ url, title: String(title || url).slice(0, 120) }); } };
  for (const b of blocks) if (b.type === 'text') for (const c of b.citations || []) add(c.url, c.title);
  if (!out.length) for (const b of blocks) if (b.type === 'web_search_tool_result' && Array.isArray(b.content)) for (const r of b.content.slice(0, 5)) add(r.url, r.title);
  return out.slice(0, 12);
}

module.exports = {
  id: 'claude-api',
  textOnly: true,   // 只出文字：别人写的提示词交给它，碰不到这台电脑上的文件
  name: 'Claude API',
  group: 'API（要 key）',
  description: 'Anthropic 官方 API，按用量计费。',
  setup: ['在 console.anthropic.com 的 API Keys 页面创建一个 key', '把 key 粘贴到下面的「Key」里（加密存在这台电脑；也可以存成环境变量 ANTHROPIC_API_KEY）（方法见"Key 的变量名"旁边的说明）', '回到这里点"测试连接"'],
  kinds: ['llm'], vision: true,
  models: ['claude-sonnet-5-5', 'claude-haiku-5-5', 'claude-opus-5-5', 'claude-fable-5-2'],   // 2026-11-25 按 Anthropic 模型列表核对（没有新模型）；Fable 5.2 最强也最贵
  fields: [...keyFields('ANTHROPIC_API_KEY'),
    { key: 'workspaceId', label: '工作区 ID', placeholder: '一般留空', tip: '只有"个人 key / 服务账号 key"在创建时没有限定工作区，才需要填。\n在 Console 的 Workspaces 页面 ID 一列能看到，形如 wrkspc_…。\n不填时调用报"must include the anthropic-workspace-id header"就是要填这个。' },
    { key: 'baseUrl', label: '接口地址', default: 'https://api.anthropic.com', tip: '一般不用改。用了中转服务时才填中转商给的地址。' }],
  available: o => !!getEnv(o.apiKeyEnv, o.keyScope),
  // 努力度：output_config.effort（不选就是模型自己的默认，一般是 medium）。高努力度会先想一会儿，想的部分也算输出 token
  efforts: ['low', 'medium', 'high', 'xhigh', 'max'],

  // 联网搜索（Anthropic 的 web_search 服务端工具）：每搜一次另收费（约 1 美分），搜到的网页按普通输入 token 计
  webSearch: true,

  async chat({ system, messages, schema, images, maxTokens, model, effort, options: o, onUsage, webSearch, onSources, cache }) {
    const key = getEnv(o.apiKeyEnv, o.keyScope);
    if (!key) throw new Error(`还没有 key：在设置「模型」页的「连接」里粘贴，或者设环境变量 ${o.apiKeyEnv}`);
    const sys = schema ? `${system}\n\n只输出一个 JSON 对象，符合这个 JSON Schema，不要任何其他文字：\n${JSON.stringify(schema)}` : system;
    if (images && images.length) { messages = [...messages]; const i = messages.map(m => m.role).lastIndexOf('user'); if (i >= 0) messages[i] = { role: 'user', content: [...images.map(x => ({ type: 'image', source: { type: 'base64', media_type: x.mime, data: x.data } })), { type: 'text', text: messages[i].content }] }; }
    model = model || this.models[0];
    const tools = webSearch ? [{ type: searchType(model), name: 'web_search', max_uses: Math.max(1, Math.min(10, Number(webSearch.maxUses) || 5)) }] : null;
    let msgs = messages.length ? messages : [{ role: 'user', content: '（开始）' }];
    const used = { input: 0, output: 0, searches: 0, cacheRead: 0, cacheWrite: 0, cacheWrite1h: 0 };
    let data, blocks = [], noCache = o.promptCache === false || cache === 'off';
    // 联网搜索时服务端可能中途停下（pause_turn），把它已经说的原样带回去让它接着做，最多接 4 次
    for (let round = 0; round < 5; round++) {
      const res = await fetchT(`${o.baseUrl.replace(/\/$/, '')}/v1/messages`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-api-key': key, 'anthropic-version': '2023-06-01', ...(o.workspaceId ? { 'anthropic-workspace-id': o.workspaceId } : {}) },
        // 选了努力度时把输出上限放宽：先想的部分也占输出上限，不放宽的话高努力度容易想到一半就被截断（只按实际用的收费）
        // 提示缓存（2026-11-26 查出来爬塔 400 多次调用一次都没读到缓存）：人设和说明那段单独标一个断点，
        // 再标在「这次新问的那条」前面一条消息上：下一次调用会把这次的问答接在后面，前面这段就按十分之一的价钱读。
        // 不标在最后一条上：爬塔每次新发的局面很长、下一次又会换成简版，写进缓存（1.25 倍价）也读不到。中转不认就去掉重发
        body: JSON.stringify({ model, max_tokens: (maxTokens || 1024) + (effort ? 16000 : 0), ...(noCache ? { system: sys } : { system: [{ type: 'text', text: sys, cache_control: { type: 'ephemeral' } }] }), messages: noCache ? msgs : cacheMark(msgs), ...(effort ? { output_config: { effort } } : {}), ...(tools ? { tools } : {}) }),
      }, tools ? IMAGE_MS : undefined);
      data = await jsonT(res);
      if (res.status === 400 && !noCache && /cache_control/.test(JSON.stringify(data.error || ''))) { noCache = true; round--; continue; }
      // 额度用完（余额不够、到了自己设的花费上限）：标上 code 'quota'，ModelHub 会换成 Claude Code 订阅接着用（用户 2026-11-26）
      if (!res.ok && [400, 402, 403, 429].includes(res.status) && /credit balance|usage limit|spend(ing)? limit|billing|insufficient|quota/i.test(String(data.error?.message || ''))) throw Object.assign(new Error(`Claude API 额度用完了（${res.status}）：${data.error?.message || ''}`), { code: 'quota' });
      if (!res.ok) throw new Error(res.status === 401 ? `Claude API 拒绝了这个 key（401）：${o.apiKeyEnv} 的 key 不对或已经作废，去 Console 的 API keys 页面看看它是不是过期、停用或被删除了` : `Claude API ${res.status}: ${data.error?.message || ''}`);
      const u = data.usage || {};
      used.input += (u.input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0); used.output += u.output_tokens || 0;
      used.cacheRead += u.cache_read_input_tokens || 0; used.cacheWrite += u.cache_creation_input_tokens || 0; used.cacheWrite1h += (u.cache_creation && u.cache_creation.ephemeral_1h_input_tokens) || 0;
      used.searches += (u.server_tool_use && u.server_tool_use.web_search_requests) || 0;
      blocks = blocks.concat(data.content || []);
      if (data.stop_reason !== 'pause_turn') break;
      msgs = [...msgs.filter((m, i) => !(i === msgs.length - 1 && m.role === 'assistant')), { role: 'assistant', content: blocks }];
    }
    if (onUsage) onUsage({ input: used.input, output: used.output, searches: used.searches, cacheRead: used.cacheRead, cacheWrite: used.cacheWrite, cacheWrite1h: used.cacheWrite1h });
    if (onSources && tools) onSources(sourcesOf(blocks), used.searches);
    // 搜索前后它可能各说几句：只要最后一次搜索结果之后的文字（JSON 在那里）
    const last = blocks.map(b => b.type).lastIndexOf('web_search_tool_result');
    const text = blocks.slice(last + 1).filter(b => b.type === 'text').map(b => b.text).join('').trim();
    // 写到一半被长度上限截断：JSON 肯定不完整，直接说清楚，别让后面报「不是有效的 JSON」
    if (data.stop_reason === 'max_tokens' && schema) throw new Error(`模型的回答太长，写到 ${data.usage?.output_tokens || maxTokens || 1024} token 被截断了，再试一次或者换个模型`);
    return text;
  },
};
