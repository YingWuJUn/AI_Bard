// 工作室用的 harness：Claude Code、Codex、反重力（agy）、DeepSeek Harness（dsh）。
// 我们只负责"调用"：在项目文件夹里启动它们，记忆（CLAUDE.md / AGENTS.md / GEMINI.md）和工具都用它们自己的。
// 参数模板可以在工作室设置里改（{prompt}、{model}、{effort} 会被替换；模型或努力度为空时，它和前面的开关一起去掉）。
const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawn } = require('child_process');

// 权限三档 → 各家的参数。priceModel：没填模型时按它的默认模型、用公开 API 价折算花费（订阅制也算个等值）
const HARNESSES = {
  claude: {
    name: 'Claude Code', command: 'claude', site: 'docs.claude.com/claude-code',
    args: { plan: '-p {prompt} --output-format json --permission-mode plan --model {model} --effort {effort}', edit: '-p {prompt} --output-format json --permission-mode acceptEdits --model {model} --effort {effort}', auto: '-p {prompt} --output-format json --permission-mode bypassPermissions --model {model} --effort {effort}' },
    memory: 'CLAUDE.md', verified: true, priceModel: 'claude-opus-5-5',
    models: ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5', 'claude-fable-5-1'], efforts: ['low', 'medium', 'high', 'xhigh', 'max'],
  },
  codex: {
    name: 'Codex', command: 'codex', site: 'github.com/openai/codex',
    args: { plan: 'exec --json --skip-git-repo-check --sandbox read-only --model {model} -c model_reasoning_effort={effort} {prompt}', edit: 'exec --json --skip-git-repo-check --sandbox workspace-write --model {model} -c model_reasoning_effort={effort} {prompt}', auto: 'exec --json --skip-git-repo-check --dangerously-bypass-approvals-and-sandbox --model {model} -c model_reasoning_effort={effort} {prompt}' },
    memory: 'AGENTS.md', verified: true, priceModel: 'gpt-6.1-sol',
    models: ['gpt-6.1-sol', 'gpt-6.1-terra', 'gpt-6-luna', 'gpt-6-astra'], efforts: ['low', 'medium', 'high', 'xhigh'],
  },
  agy: {
    name: '反重力（Antigravity）', command: 'agy', site: 'antigravity.google',
    args: { plan: '--mode plan --model {model} -p {prompt}', edit: '--mode accept-edits --model {model} -p {prompt}', auto: '--mode auto --dangerously-skip-permissions --model {model} -p {prompt}' },   // agy --help 的 --mode 只有 accept-edits / auto / plan
    models: ['gemini-4-argon-high', 'gemini-4-argon-medium', 'gemini-4-argon-low', 'gemini-3.8-flash', 'claude-opus-5-5'], efforts: [],   // 努力度写在模型名里（-high / -medium / -low）
    memory: 'GEMINI.md', verified: false, priceModel: 'gemini-4-argon',   // 只确认过 --mode plan -p；改文件那一档的参数没在真机上试过
  },
  dsh: {
    name: 'DeepSeek Harness', command: 'dsh', site: 'github.com/deepseek-ai/deepseek-harness',
    args: { plan: '--profile headless {prompt}', edit: '--profile headless {prompt}', auto: '--profile headless {prompt}' },
    models: [], efforts: [],   // 模型和努力度都按 dsh 自己的设置
    memory: 'AGENTS.md', verified: false, priceModel: 'deepseek-flash',   // 没有命令行开关选权限，按它自己的设置（默认 workspace-write）
  },
};

function splitArgs(s) { return (s || '').match(/"[^"]*"|\S+/g)?.map(a => a.replace(/^"|"$/g, '')) || []; }
function buildArgs(template, prompt, model, effort = '') {
  const out = [], vals = { model, effort };
  for (const t of splitArgs(template)) {
    const k = ['model', 'effort'].find(k => t.includes(`{${k}}`));
    if (k) { if (!vals[k]) { if (out.length && out.at(-1).startsWith('-')) out.pop(); continue; } out.push(t.replace(`{${k}}`, vals[k])); continue; }
    out.push(t === '{prompt}' ? prompt : t);
  }
  return out;
}

function which(cmd) {
  if (!cmd) return null;
  if (path.isAbsolute(cmd)) return fs.existsSync(cmd) ? cmd : null;
  const exts = process.platform === 'win32' ? ['.exe', '.cmd', '.bat', ''] : [''];
  const dirs = (process.env.PATH || '').split(path.delimiter);
  if (process.platform === 'win32' && cmd === 'agy' && process.env.LOCALAPPDATA) dirs.push(path.join(process.env.LOCALAPPDATA, 'agy', 'bin'));
  for (const d of dirs) for (const e of exts) { const p = path.join(d, cmd + e); try { if (fs.statSync(p).isFile()) return p; } catch {} }
  return null;
}

// 解析各家的输出：{ text, usage: { input, output }, costUsd, denials: [] }
function parseOutput(id, out) {
  const r = { text: out.trim(), usage: { input: 0, output: 0 }, costUsd: null, denials: [] };
  if (id === 'claude') {
    try {
      const j = JSON.parse(out.trim().split('\n').filter(Boolean).at(-1));
      r.text = String(j.result ?? '');
      const u = j.usage || {};
      r.usage = { input: (u.input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0), output: u.output_tokens || 0 };
      if (typeof j.total_cost_usd === 'number') r.costUsd = j.total_cost_usd;
      r.denials = (j.permission_denials || []).map(d => d.tool_name + (d.tool_input && d.tool_input.command ? `：${d.tool_input.command}` : ''));
      if (j.is_error) r.error = r.text || j.subtype || '出错了';
    } catch {}
  } else if (id === 'codex') {
    let last = '';
    for (const line of out.split('\n')) {
      let j; try { j = JSON.parse(line); } catch { continue; }
      const item = j.item || j.msg || {};
      if ((item.type === 'agent_message' || item.type === 'assistant_message') && (item.text || item.message)) last = item.text || item.message;
      const u = j.usage || (j.info && j.info.total_token_usage) || null;
      if (u && (u.input_tokens || u.output_tokens)) { r.usage.input += u.input_tokens || 0; r.usage.output += u.output_tokens || 0; }
      if (j.type === 'error' || j.type === 'turn.failed') r.error = (j.message || (j.error && j.error.message) || '出错了');
    }
    if (last) r.text = last;
  }
  // 拿不到用量的（agy、dsh），按字数粗估
  if (!r.usage.input && !r.usage.output) r.usage = { input: 0, output: Math.ceil(r.text.length / 1.5), estimated: true };
  return r;
}

// 在 cwd 里跑一次。返回 { ok, text, usage, costUsd, denials, error, ms }；可以用 signal 中途停
function run(id, { prompt, model, effort, permission = 'edit', cwd, overrides = {}, signal, onLine }) {
  const h = HARNESSES[id]; if (!h) return Promise.reject(new Error('不认识的 harness：' + id));
  const o = overrides[id] || {};
  const cmd = o.command || h.command, file = which(cmd);
  if (!file) return Promise.reject(new Error(`没找到 ${h.name}（命令 ${cmd}）。先装好、登录好，或者在工作室设置里填完整路径`));
  const args = buildArgs((o.args && o.args[permission]) || h.args[permission], prompt, model || o.model || '', effort || '');
  return new Promise((resolve, reject) => {
    const t0 = Date.now();
    let bin = file, argv = args, shell = false;
    if (/\.(cmd|bat)$/i.test(file)) { shell = true; argv = args.map(a => `"${String(a).replace(/"/g, '""')}"`); bin = `"${file}"`; }
    const child = spawn(bin, argv, { cwd, shell, windowsHide: true, env: { ...process.env, ...(o.env || {}) } });
    let out = '', err = '';
    const kill = () => { try { if (process.platform === 'win32') spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true }); else child.kill('SIGTERM'); } catch {} };
    if (signal) { if (signal.aborted) kill(); signal.addEventListener('abort', kill, { once: true }); }
    child.stdout.on('data', d => { out += d; if (onLine) for (const l of String(d).split('\n')) if (l.trim()) onLine(l); });
    child.stderr.on('data', d => { err += d; });
    child.on('error', e => reject(e));
    child.stdin.end();
    child.on('close', code => {
      const r = parseOutput(id, out); r.ms = Date.now() - t0;
      if (signal && signal.aborted) return reject(new Error('已停止'));
      if (code !== 0 && !r.text) return reject(new Error(`${h.name} 退出码 ${code}：${(err || out).slice(-400)}`));
      // 有输出但退出码不是 0：也算失败（输出留着给人看，用量照样记）
      if (code !== 0 && !r.error) r.error = `${h.name} 退出码 ${code}：${(err.trim() || r.text).slice(-400)}`;
      r.stderr = err.slice(-4000); r.ok = !r.error; resolve(r);
    });
  });
}

const detect = overrides => Object.fromEntries(Object.entries(HARNESSES).map(([id, h]) => [id, { name: h.name, found: !!which((overrides[id] || {}).command || h.command), verified: h.verified, memory: h.memory, models: h.models || [], efforts: h.efforts || [] }]));

module.exports = { HARNESSES, run, detect, which, parseOutput, buildArgs, home: os.homedir };
