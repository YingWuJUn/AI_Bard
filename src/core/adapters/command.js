// 命令行工具适配器：Claude Code、Gemini CLI、opencode、Command Code，以及完全自定义的命令。
// args 用空格分隔，{prompt} 和 {model} 会被替换；模型为空时，{model} 和它前面的开关一起去掉。
const { run, which } = require('../proc');

function splitArgs(s) { return (s || '').match(/"[^"]*"|\S+/g)?.map(a => a.replace(/^"|"$/g, '')) || []; }

function buildArgs(template, prompt, model, promptVia) {
  const out = [];
  for (const t of splitArgs(template)) {
    if (t.includes('{model}')) { if (!model) { if (out.length && out.at(-1).startsWith('-')) out.pop(); continue; } out.push(t.replace('{model}', model)); continue; }
    if (t === '{prompt}') { if (promptVia === 'arg') out.push(prompt); continue; }
    out.push(t);
  }
  return out;
}

const CMD_TIP = '终端里启动这个工具时敲的名字。一般不用改；装在别处时可以填完整路径，比如 C:\\tools\\claude.exe。';
const ARGS_TIP = '启动时跟在命令后面的参数，用空格隔开。\n{prompt} 会换成发给模型的话，{model} 会换成「模型」页选的模型名。\n一般不用改。';

function makeCli({ id, name, description, setup, command, args, promptVia = 'arg', models = [], env }) {
  return {
    id, name, description, setup, group: '命令行工具（用账号登录）', kinds: ['llm'], models,
    fields: [{ key: 'command', label: '命令', default: command, tip: CMD_TIP }, { key: 'args', label: '参数', default: args, tip: ARGS_TIP }],
    available: o => !!which(o.command || command),
    async chat({ system, messages, schema, model, options: o }) {
      const prompt = [system, ...messages.map(m => `${m.role === 'user' ? '用户' : '你'}：${m.content}`),
        schema ? `只输出一个符合这个 JSON Schema 的 JSON 对象，不要其他文字：${JSON.stringify(schema)}` : ''].join('\n\n');
      const { out } = await run(o.command || command, buildArgs(o.args || args, prompt, model, promptVia), { input: promptVia === 'stdin' ? prompt : null, timeout: 180000, env });
      return out.trim();
    },
  };
}

const presets = [
  makeCli({ id: 'cli-claude', name: 'Claude Code', description: 'Anthropic 的 claude 命令行，用 Claude 订阅（Pro/Max）登录，不需要 API key。',
    setup: ['安装：终端运行 npm install -g @anthropic-ai/claude-code', '登录：终端运行 claude，按提示用 Claude 账号登录，然后输入 /exit 退出', '回到这里点"测试连接"'],
    command: 'claude', args: '-p {prompt} --model {model}', models: ['sonnet', 'haiku', 'opus'] }),
  makeCli({ id: 'cli-gemini', name: 'Gemini CLI', description: 'Google 的 gemini 命令行。免费个人账号已经不能用（要 Gemini API key 或付费账号），也还不支持 Gemini 4 Argon；想用 Gemini 4 请添加「反重力（Antigravity）」连接。',
    setup: ['安装：终端运行 npm install -g @google/gemini-cli', '免费的个人 Google 账号登录已经停用（会报 IneligibleTierError / free-tier）。去 aistudio.google.com 创建 API key，存成环境变量 GEMINI_API_KEY，它会自动使用', '其实有了 key，直接添加"Gemini API"连接更简单，效果一样；想用 Gemini 4 Argon 请改用「反重力（Antigravity）」连接', '回到这里点"测试连接"'],
    // 2026-11-09 按 gemini-cli 仓库 packages/core/src/config/models.ts 核对；auto / pro / flash / flash-lite 是它自己的别名
    command: 'gemini', args: '-m {model} -p {prompt}', models: ['auto', 'pro', 'flash', 'flash-lite', 'gemini-3.1-pro-preview', 'gemini-3.8-flash', 'gemini-3.5-flash', 'gemini-3.5-flash-lite', 'gemini-2.5-pro'],
    env: { GEMINI_CLI_TRUST_WORKSPACE: 'true' } }),   // 不然非交互运行会报 "not running in a trusted directory"
  makeCli({ id: 'cli-agy', name: '反重力（Antigravity）', description: 'Google 的反重力命令行 agy，用 Google 账号（含免费和 Google One）登录，不需要 API key。能用 Gemini 4 Argon。',
    setup: ['安装反重力（antigravity.google），装好后命令行工具是 agy（Windows 在 %LOCALAPPDATA%\\agy\\bin，会自动找到）', '登录：终端运行 agy，按提示用 Google 账号登录', '终端运行 agy models 可以看你的账号能用哪些模型', '回到这里点"测试连接"'],
    // --mode plan 只回答、不改文件
    command: 'agy', args: '--mode plan --model {model} -p {prompt}', models: ['gemini-4-argon-high', 'gemini-4-argon-medium', 'gemini-4-argon-low', 'gemini-3.8-flash'] }),
];
const custom = {
  ...makeCli({ id: 'command', name: '自定义命令', description: '接任何"给它一段话、它打印回答"的命令行工具。',
    setup: ['先确认这个工具在终端里能用：比如 mytool "你好" 会打印回答', '"命令"填 mytool，"参数"按它的用法写，用 {prompt} 表示要发的话', '模型名在「模型」页手动填，会替换参数里的 {model}', '点"测试连接"'],
    command: '', args: '{prompt}' }),
  fields: [
    { key: 'command', label: '命令', placeholder: '比如 mytool', tip: '终端里启动这个工具时敲的名字，或者完整路径。' },
    { key: 'args', label: '参数', default: '{prompt}', tip: ARGS_TIP + '\n例子：chat --model {model} --text {prompt}' },
    { key: 'promptVia', label: '提示词怎么传', type: 'select', options: [['arg', '放在参数里'], ['stdin', '从标准输入传']], default: 'arg',
      tip: '大多数工具是"放在参数里"。如果工具是从键盘输入读问题的（比如 echo 你好 | mytool），选"从标准输入传"。' },
    { key: 'imageArgs', label: '画图参数（可选）', placeholder: '比如 draw.py --prompt {prompt} --out {out} --ref {ref}',
      tip: '这个命令也能画图时才填。{prompt} 换成画面描述，{out} 换成要存的 PNG 路径，{ref} 换成参考图路径（没有参考图时连同前面的开关一起去掉）。命令把图存到 {out} 就算画好。' },
  ],
};
custom.chat = async function ({ system, messages, schema, model, options: o }) {
  if (!o.command) throw new Error('自定义命令还没填命令');
  const prompt = [system, ...messages.map(m => `${m.role === 'user' ? '用户' : '你'}：${m.content}`), schema ? `只输出一个符合这个 JSON Schema 的 JSON 对象：${JSON.stringify(schema)}` : ''].join('\n\n');
  const { out } = await run(o.command, buildArgs(o.args, prompt, model, o.promptVia), { input: o.promptVia === 'stdin' ? prompt : null, timeout: 180000 });
  return out.trim();
};
// 自定义命令画图：填了「画图参数」才能用
custom.kinds = ['llm', 'image'];
custom.generateImage = async function ({ prompt, refImages = [], outPath, options: o }) {
  if (!o.command) throw new Error('自定义命令还没填命令');
  if (!String(o.imageArgs || '').trim()) throw new Error('这个自定义命令没填「画图参数」，不能画图');
  const out = [];
  for (const t of splitArgs(o.imageArgs)) {
    if (t.includes('{ref}')) { if (!refImages.length) { if (out.length && out.at(-1).startsWith('-')) out.pop(); continue; } out.push(t.replace('{ref}', refImages[0])); continue; }
    out.push(t.replace('{prompt}', prompt).replace('{out}', outPath));
  }
  await run(o.command, out, { timeout: 400000 });
  if (!require('fs').existsSync(outPath)) throw new Error('命令跑完了，但没有生成图片文件');
  return outPath;
};
custom.group = '其他';
custom.available = o => !!(o.command && which(o.command));

module.exports = [...presets, custom];
