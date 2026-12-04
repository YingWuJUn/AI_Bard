// Codex CLI 适配器：走 ChatGPT 订阅登录，不需要 API key。能聊天、判断、画图。
const fs = require('fs');
const path = require('path');
const { run, which } = require('../proc');

// codex exec 结束时会打印 "tokens used\n12,345"（只有总数）
function reportCodex(r, onUsage) {
  const m = String((r && (r.err + '\n' + r.out)) || '').match(/tokens used\s*\n?\s*([\d,]+)/i);
  if (onUsage && m) onUsage({ total: Number(m[1].replace(/,/g, '')) });
}
module.exports = {
  id: 'codex-cli',
  name: 'Codex CLI',
  group: '命令行工具（用账号登录）',
  description: 'OpenAI 的 codex 命令行，用 ChatGPT 订阅登录，不需要 API key。能聊天也能画图。',
  setup: [
    '安装：打开终端运行 npm install -g @openai/codex（需要先装 Node.js）',
    '登录：在终端运行 codex login，浏览器里用 ChatGPT 账号登录',
    '回到这里点"测试连接"。画图要 ChatGPT Plus 及以上的订阅',
  ],
  kinds: ['llm', 'image'], vision: true,
  visionViaFile: true,   // codex 只能用 -i 文件看图：截图要先存成临时文件，看完马上删
  fields: [],
  models: ['gpt-6.1-terra', 'gpt-6-luna', 'gpt-6.2-sol', 'gpt-6.2-astra', 'gpt-6.1-sol'],   // 2026-11-25 按 OpenAI 模型页核对：6.2 Sol / 6.2 Astra 是新一代
  available: () => !!which('codex'),
  efforts: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'],   // 努力度：codex 的 model_reasoning_effort（max、ultra 只有 gpt-6.1-sol、gpt-6.2-sol 这类新模型有，2026-11 的 codex 0.163 列表）

  async chat({ system, messages, schema, images, model, effort, workDir, onUsage }) {
    fs.mkdirSync(workDir, { recursive: true });
    // 上次程序被强制关掉时可能没删掉的临时图片，先清掉
    try { for (const f of fs.readdirSync(workDir)) if (/^img-/.test(f) && Date.now() - fs.statSync(path.join(workDir, f)).mtimeMs > 600e3) fs.rmSync(path.join(workDir, f), { force: true }); } catch {}
    const id = Date.now() + '-' + Math.random().toString(36).slice(2, 7);
    const outFile = path.join(workDir, `out-${id}.txt`);
    const args = ['exec', '--skip-git-repo-check', '--sandbox', 'read-only', '-o', outFile];
    if (model) args.push('-m', model);
    if (effort) args.push('-c', `model_reasoning_effort=${effort}`);
    const imgFiles = (images || []).map((x, i) => { const f = path.join(workDir, `img-${id}-${i}.${x.mime.includes('jpeg') ? 'jpg' : 'png'}`); fs.writeFileSync(f, Buffer.from(x.data, 'base64')); args.push('-i', f); return f; });
    let sf = null;
    if (schema) { sf = path.join(workDir, `schema-${id}.json`); fs.writeFileSync(sf, JSON.stringify(schema)); args.push('--output-schema', sf); }
    args.push('-');
    const prompt = [
      '你现在不是编程助手。不要读写文件、不要运行命令，只按下面的设定直接回复。',
      '=== 设定 ===', system,
      '=== 对话 ===', ...messages.map(m => `${m.role === 'user' ? '用户' : '你'}：${m.content}`),
      schema ? '=== 只输出符合 JSON Schema 的 JSON ===' : '',
    ].join('\n');
    try {
      const r = await run('codex', args, { input: prompt, cwd: workDir, timeout: 180000 });
      reportCodex(r, onUsage);
      return fs.readFileSync(outFile, 'utf8').trim();
    } finally { for (const f of [outFile, sf, ...imgFiles].filter(Boolean)) try { fs.rmSync(f, { force: true }); } catch {} }
  },

  async generateImage({ prompt, refImages = [], outPath, model, workDir, onUsage }) {
    fs.mkdirSync(workDir, { recursive: true });
    const name = path.basename(outPath);
    const args = ['exec', '--skip-git-repo-check', '--sandbox', 'workspace-write'];
    if (model) args.push('-m', model);
    for (const r of refImages) args.push('-i', r);
    args.push('-');
    const text = `Use your image generation tool to create ONE image. ${refImages.length ? 'Use the attached image as the exact character reference: same face, hair, outfit, colors and art style. ' : ''}${prompt}\nAfter it is generated, copy the PNG into the current working directory as ${name}. Do nothing else.`;
    reportCodex(await run('codex', args, { input: text, cwd: workDir, timeout: 400000 }), onUsage);
    const produced = path.join(workDir, name);
    if (!fs.existsSync(produced)) throw new Error('Codex 没有生成图片文件');
    fs.renameSync(produced, outPath);
    return outPath;
  },
};
