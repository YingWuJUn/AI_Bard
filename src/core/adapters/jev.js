// JEV 决策模型（TypeSafe 出品）：只返回概率，便宜，当判断模型用。
// 两种接法：TypeSafe 官方 API；或者通过 Command Code（API 或 commandcode 命令行）。
const { run, which } = require('../proc');
const { getEnv, keyFields } = require('../env');

function toQuestions(questions) {
  const q = {};
  for (const [k, v] of Object.entries(questions)) q[k] = v.type === 'choice' ? { type: 'choice', instructions: v.instructions, criteria: Object.fromEntries(v.options.map(o => [o, o])) } : { type: 'noul', instructions: v.instructions };
  return q;
}
// → { name: 概率 | {选项: 概率} }
function fromAnswers(answers) {
  const ans = {};
  for (const [k, v] of Object.entries(answers || {})) ans[k] = v.noul != null ? v.noul : (v.probabilities || (v.choice ? { [v.choice]: 1 } : v));
  return ans;
}
async function post(url, key, body, onUsage) {
  const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` }, body: JSON.stringify(body), signal: AbortSignal.timeout(60000) });
  const data = /** @type {any} */ (await res.json().catch(() => ({})));
  if (res.status === 401) throw new Error('JEV 拒绝了这个 key（401），检查 key 填得对不对');
  if (!res.ok) throw new Error(`JEV ${res.status}: ${typeof data.detail === 'string' ? data.detail : JSON.stringify(data.detail || data.error || '')}`);
  reportUsage(data.usage, onUsage);
  return fromAnswers(data.answers);
}
// 服务商返回了用量就记下来，字段名有几种写法
function reportUsage(u, onUsage) {
  if (!onUsage || !u) return;
  const input = u.input_tokens ?? u.prompt_tokens, output = u.output_tokens ?? u.completion_tokens;
  if (input != null || output != null) onUsage({ input: input || 0, output: output || 0 }); else if (u.total_tokens != null) onUsage({ total: u.total_tokens });
}
const GROUP = 'JEV 判断模型';

const official = {
  id: 'jev-typesafe',
  name: 'JEV 官方 API（TypeSafe）',
  group: GROUP,
  description: 'JEV 出品方 TypeSafe 的官方接口，只回答"要不要""选哪个"的概率，非常便宜。只能当判断模型。',
  setup: [
    '登录 console.typesafe.ai，在 API Keys 页面（console.typesafe.ai/keys）创建 key。注意：TypeSafe 2026 年 9 月起暂停了新用户注册，没账号的话用下面的 Command Code 方式',
    '把 key 粘贴到下面的「Key」里（加密存在这台电脑；也可以存成环境变量 TYPESAFE_API_KEY）',
    '到「模型」页把"判断模型"选成这个连接，模型用 jev-latest',
  ],
  kinds: ['judge'],
  models: ['jev-latest', 'jev-preview'],
  fields: keyFields('TYPESAFE_API_KEY'),
  available: o => !!getEnv(o.apiKeyEnv, o.keyScope),
  /** @param {Record<string, any>} o */
  async listModels(o) {
    const key = getEnv(o.apiKeyEnv, o.keyScope); if (!key) return [];
    const res = await fetch('https://api.typesafe.ai/v1/models', { headers: { authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(10000) });
    if (!res.ok) return [];
    const data = /** @type {any} */ (await res.json());
    return (data.data || data.models || data).map?.(m => m.id || m.name || m).filter(x => typeof x === 'string') || [];
  },
  /** @param {import('../types').JudgeOptions} opts */
  async judge({ state, questions, model, options: o = {}, onUsage }) {
    const key = getEnv(o.apiKeyEnv, o.keyScope);
    if (!key) throw new Error(`还没有 key：在设置「模型」页的「连接」里粘贴，或者设环境变量 ${o.apiKeyEnv}`);
    return post('https://api.typesafe.ai/v1/systemone', key, { model: model || 'jev-latest', state, questions: toQuestions(questions) }, onUsage);
  },
};

const viaCommandCode = {
  id: 'jev',
  name: 'JEV（通过 Command Code）',
  group: GROUP,
  description: '通过 Command Code 调用 JEV，用 Command Code 的 key 或命令行登录。只能当判断模型。',
  setup: [
    '在 commandcode.ai/settings/keys 创建 key，粘贴到下面的「Key」里或存成环境变量 COMMAND_CODE_API_KEY（和 Command Code API 用同一个）',
    '"调用方式"选 API 就够了。选命令行的话要先 npm install -g command-code 再运行 commandcode login',
    '到「模型」页把"判断模型"选成这个连接',
  ],
  kinds: ['judge'],
  models: ['typesafe/jev'],
  fields: [
    { key: 'mode', label: '调用方式', type: 'select', default: 'api', options: [['api', 'API'], ['cli', 'commandcode 命令行']],
      tip: 'API：直接联网调用，只要有 key（「Key」里填的或环境变量）。\n命令行：用本机装的 commandcode，需要它已经登录，并且电脑上装了较新的 Node.js。' },
    ...keyFields('COMMAND_CODE_API_KEY').map(f => ({ ...f, showIf: { mode: 'api' } })),
  ],
  available: o => o.mode === 'cli' ? !!which('commandcode') : !!getEnv(o.apiKeyEnv, o.keyScope),
  /** @param {import('../types').JudgeOptions} opts */
  async judge({ state, questions, model, options: o = {}, onUsage }) {
    const body = { state, questions: toQuestions(questions) };
    if (o.mode === 'cli') {
      const { out } = await run('commandcode', ['-p', JSON.stringify(body), '-m', model || 'typesafe/jev', '--output-format', 'json'], { timeout: 60000 });
      const line = out.trim().split('\n').reverse().find(l => l.startsWith('{"type":"result"'));
      const res = JSON.parse(line || out);
      if (res.subtype !== 'success') throw new Error('JEV: ' + (res.error || '失败'));
      reportUsage(res.usage, onUsage);
      return fromAnswers(res.answers);
    }
    const key = getEnv(o.apiKeyEnv, o.keyScope);
    if (!key) throw new Error(`还没有 key：在设置「模型」页的「连接」里粘贴，或者设环境变量 ${o.apiKeyEnv}`);
    return post('https://api.commandcode.ai/provider/v1/systemone', key, { model: model || 'typesafe/jev', ...body }, onUsage);
  },
};

module.exports = [official, viaCommandCode];
