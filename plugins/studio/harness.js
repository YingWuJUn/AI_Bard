// 工作室用的 harness：Claude Code、Codex、反重力（agy）、DeepSeek Harness（dsh）。
// 我们只负责"调用"：在项目文件夹里启动它们，记忆（CLAUDE.md / AGENTS.md / GEMINI.md）和工具都用它们自己的。
// 参数模板可以在工作室设置里改（{prompt}、{model}、{effort} 会被替换；模型或努力度为空时，它和前面的开关一起去掉）。
const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawn } = require('child_process');
const { launchSpec, killTree, track } = require('../../src/core/proc');

// kind：界面上标成（CLI）还是（Agent）。命令行编程工具（Claude Code、Codex、Command Code）算 CLI，自己带一整套代理流程的（Antigravity、DeepSeek Harness）算 Agent；两种都能改项目里的文件。
// 权限三档 → 各家的参数。priceModel：没填模型时按它的默认模型、用公开 API 价折算花费（订阅制也算个等值）
const HARNESSES = {
  claude: {
    name: 'Claude Code', kind: 'cli', command: 'claude', site: 'docs.claude.com/claude-code',
    args: { plan: '-p {prompt} --output-format stream-json --verbose --permission-mode plan --model {model} --effort {effort}', edit: '-p {prompt} --output-format stream-json --verbose --permission-mode acceptEdits --model {model} --effort {effort}', auto: '-p {prompt} --output-format stream-json --verbose --permission-mode bypassPermissions --model {model} --effort {effort}' },
    memory: 'CLAUDE.md', verified: true, priceModel: 'claude-opus-5-6',
    models: ['claude-opus-5-6', 'claude-sonnet-5-6', 'claude-haiku-5-5', 'claude-fable-5-2'], efforts: ['low', 'medium', 'high', 'xhigh', 'max'],
  },
  codex: {
    name: 'Codex', kind: 'cli', command: 'codex', site: 'github.com/openai/codex',
    args: { plan: 'exec --json --skip-git-repo-check --sandbox read-only --model {model} -c model_reasoning_effort={effort} {prompt}', edit: 'exec --json --skip-git-repo-check --sandbox workspace-write --model {model} -c model_reasoning_effort={effort} {prompt}', auto: 'exec --json --skip-git-repo-check --dangerously-bypass-approvals-and-sandbox --model {model} -c model_reasoning_effort={effort} {prompt}' },
    memory: 'AGENTS.md', verified: true, priceModel: 'gpt-6.2-sol',
    models: ['gpt-6.2-sol', 'gpt-6.1-terra', 'gpt-6-luna', 'gpt-6.3-astra', 'gpt-6.1-sol'], efforts: ['low', 'medium', 'high', 'xhigh'],
  },
  agy: {
    name: 'Antigravity', kind: 'agent', command: 'agy', site: 'antigravity.google',
    args: { plan: '--mode plan --model {model} -p {prompt}', edit: '--mode accept-edits --model {model} -p {prompt}', auto: '--mode auto --dangerously-skip-permissions --model {model} -p {prompt}' },   // agy --help 的 --mode 只有 accept-edits / auto / plan
    models: ['gemini-4-carbon-high', 'gemini-4-carbon-medium', 'gemini-4-carbon-low', 'gemini-4-neon-xhigh', 'gemini-4-neon-high', 'gemini-4-neon-medium', 'gemini-4-neon-low', 'gemini-helium-xhigh', 'gemini-helium-high', 'gemini-helium-medium', 'gemini-helium-low', 'gemini-4-hydrogen-xhigh', 'gemini-4-hydrogen-high', 'gemini-4-hydrogen-medium', 'gemini-4-hydrogen-low', 'claude-opus-5-5-high', 'claude-opus-5-5-medium', 'claude-opus-5-5-low', 'claude-sonnet-5-5-high', 'claude-sonnet-5-5-medium', 'claude-sonnet-5-5-low'], efforts: [], effortInName: true,   // 努力度写在模型名里（-high / -medium / -low）；界面上拆成两个框（src/renderer/model-pick.js）
    memory: 'GEMINI.md', verified: false, priceModel: 'gemini-4-carbon',   // 只确认过 --mode plan -p；改文件那一档的参数没在真机上试过
  },
  cmdcode: {
    // 2026-11-11 在用户的 Windows 上查过 commandcode 1.88.5 --help（帮助里叫 cmd，Windows 上会撞到 cmd.exe，所以用 commandcode）；
    // plan 档实测通过（-p … --output-format json，最后一行 {"type":"result","finalText",usage}）。改文件两档没在真机上跑过
    name: 'Command Code', kind: 'cli', command: 'commandcode', site: 'commandcode.ai',
    args: {
      plan: '-p {prompt} --output-format json --permission-mode plan --no-session --skip-onboarding -t --model {model} --effort {effort}',
      edit: '-p {prompt} --output-format json --permission-mode accept-edits --no-session --skip-onboarding -t --model {model} --effort {effort}',
      auto: '-p {prompt} --output-format json --permission-mode yolo --no-session --skip-onboarding -t --model {model} --effort {effort}',
    },
    // 努力度：2026-11-11 在用户电脑上实测，commandcode 只认 off / low / high / max（xhigh 会报 Unknown effort）
    models: ['deepseek/deepseek-v4.1-flash', 'deepseek/deepseek-v4.1-flash-fast', 'deepseek/deepseek-v4-pro'], efforts: ['off', 'low', 'high', 'max'], effortMap: { minimal: 'off', medium: 'high', xhigh: 'max' },
    memory: 'AGENTS.md', verified: false, priceModel: 'deepseek-v4.1-flash',
  },
  dsh: {
    name: 'DeepSeek Harness', kind: 'agent', command: 'dsh', site: 'github.com/deepseek-ai/deepseek-harness',
    args: { plan: '--profile headless {prompt}', edit: '--profile headless {prompt}', auto: '--profile headless {prompt}' },
    models: [], efforts: [],   // 模型和努力度都按 dsh 自己的设置
    // 没有命令行开关选权限：三档跑起来一样，实际权限按 dsh 自己的设置（默认 workspace-write，能改文件）。
    // 所以这里做不到「只出方案」；noReadOnly 让工作室在只读档位用到它时明说
    memory: 'AGENTS.md', verified: false, priceModel: 'deepseek-flash', noReadOnly: true,
  },
};

function splitArgs(s) { return (s || '').match(/"[^"]*"|\S+/g)?.map(a => a.replace(/^"|"$/g, '')) || []; }
function buildArgs(template, prompt, model, effort = '') {
  const out = [], vals = { model, effort };
  for (const t of splitArgs(template)) {
    const k = ['model', 'effort'].find(k => t.includes(`{${k}}`));
    // 没填值：{model}、key={effort} 这种是前一个开关的值，连同开关一起去掉；--model={model} 这种写法只去掉它自己，不能误删前一个开关（Carbon #15）
    if (k) { if (!vals[k]) { if (!t.startsWith('-') && out.length && out.at(-1).startsWith('-')) out.pop(); continue; } out.push(t.replace(`{${k}}`, vals[k])); continue; }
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
      // stream-json：边干边出事件（不然大任务要等做完才有输出，会被当成卡住停掉）；结果在最后那行 type=result。老的 json 格式也是一行 result
      const lines = out.trim().split('\n').filter(Boolean);
      let j = null; for (let i = lines.length - 1; i >= 0 && !j; i--) { try { const x = JSON.parse(lines[i]); if (x && x.type === 'result') j = x; } catch {} }
      if (!j) j = JSON.parse(lines.at(-1));
      r.text = String(j.result ?? '');
      const u = j.usage || {};
      r.usage = { input: (u.input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0), output: u.output_tokens || 0 };
      if (typeof j.total_cost_usd === 'number') r.costUsd = j.total_cost_usd;
      r.denials = (j.permission_denials || []).map(d => d.tool_name + (d.tool_input && d.tool_input.command ? `：${d.tool_input.command}` : ''));
      r.denialsRaw = (j.permission_denials || []).map(d => ({ tool: String(d.tool_name || ''), command: d.tool_input && typeof d.tool_input.command === 'string' ? d.tool_input.command : '' }));
      if (j.is_error) r.error = r.text || j.subtype || '出错了';
    } catch {}
  } else if (id === 'codex') {
    let last = '', total = null;
    for (const line of out.split('\n')) {
      let j; try { j = JSON.parse(line); } catch { continue; }
      const item = j.item || j.msg || {};
      if ((item.type === 'agent_message' || item.type === 'assistant_message') && (item.text || item.message)) last = item.text || item.message;
      // total_token_usage 是累计数，取最后一个就行，不能每次都加（Carbon #15）；单轮的 usage 才累加
      if (j.info && j.info.total_token_usage) total = j.info.total_token_usage;
      else if (j.usage && (j.usage.input_tokens || j.usage.output_tokens)) { r.usage.input += j.usage.input_tokens || 0; r.usage.output += j.usage.output_tokens || 0; }
      if (j.type === 'error' || j.type === 'turn.failed') r.error = (j.message || (j.error && j.error.message) || '出错了');
    }
    if (total && (total.input_tokens || total.output_tokens)) r.usage = { input: total.input_tokens || 0, output: total.output_tokens || 0 };
    if (last) r.text = last;
  } else if (id === 'cmdcode') {
    // 逐行的事件流，最后一行 {"type":"result","subtype":"success","finalText","usage":{inputTokens,outputTokens,cacheReadTokens,cacheWriteTokens}}
    for (const line of out.split('\n')) {
      let j; try { j = JSON.parse(line); } catch { continue; }
      if (j.type === 'result') {
        if (typeof j.finalText === 'string') r.text = j.finalText;
        const u = j.usage || {};
        r.usage = { input: (u.inputTokens || 0) + (u.cacheReadTokens || 0) + (u.cacheWriteTokens || 0), output: u.outputTokens || 0 };
        if (j.subtype && j.subtype !== 'success') r.error = j.finalText || j.error || j.subtype;
      } else if (j.type === 'error') r.error = j.message || (j.error && j.error.message) || '出错了';
    }
  }
  // 拿不到用量的（agy、dsh），按字数粗估
  if (!r.usage.input && !r.usage.output) r.usage = { input: 0, output: Math.ceil(r.text.length / 1.5), estimated: true };
  return r;
}

const MAX_MS = 2 * 3600e3;            // 一次调用最长两小时，再长多半是卡住了
const STALL_MS = 20 * 60e3;          // 20 分钟一点输出都没有：多半在等登录、确认或者网络卡死了
const MAX_OUT = 64 * 1024 * 1024;     // 输出上限

// Claude Code 被拦下的操作 → --allowedTools 的写法（同意哪几个就只放行哪几个）
function allowedTools(denials) {
  const out = new Set();
  for (const d of denials || []) {
    if (!d || !d.tool || !/^[\w.:-]+$/.test(d.tool)) continue;
    // 命令里有括号的写不进 Bash(...) 的规则里，这种就不单独放行（会再被拦下、再问一次）
    if (d.tool === 'Bash') { if (d.command && !/[()\n\r]/.test(d.command)) out.add(`Bash(${d.command})`); }
    else out.add(d.tool);
  }
  return [...out];
}

// 在 cwd 里跑一次。返回 { ok, text, usage, costUsd, denials, error, ms }；可以用 signal 中途停
// allow：用户刚同意的那几个被拦下的操作（[{ tool, command }]）。只有 Claude Code 能做到只放行这几个
function run(id, { prompt, model, effort, permission = 'edit', cwd, overrides = {}, signal, onLine, allow, maxMs = MAX_MS }) {
  const h = HARNESSES[id]; if (!h) return Promise.reject(new Error('不认识的 harness：' + id));
  const o = overrides[id] || {};
  const cmd = o.command || h.command, file = which(cmd);
  if (!file) return Promise.reject(new Error(`没找到 ${h.name}（命令 ${cmd}）。先装好、登录好，或者在工作室设置里填完整路径`));
  // 以前存下的、这个工具不认的努力度（比如 Command Code 的 xhigh）：换成最接近的
  if (effort && h.effortMap && h.effortMap[effort] && !(h.efforts || []).includes(effort)) effort = h.effortMap[effort];
  const args = buildArgs((o.args && o.args[permission]) || h.args[permission], prompt, model || o.model || '', effort || '');
  if (id === 'claude' && allow && allow.length) { const tools = allowedTools(allow); if (tools.length) args.push('--allowedTools', ...tools); }
  return new Promise((resolve, reject) => {
    if (signal && signal.aborted) return reject(new Error('已停止'));
    const t0 = Date.now();
    // .cmd / .bat 不再用 shell: true（cmd.exe 会把提示词里的 %变量% 换成真实的值）：统一走 proc.launchSpec
    const spec = launchSpec(file, args);
    const child = track(spawn(spec.file, spec.args, { cwd, windowsHide: true, detached: process.platform !== 'win32', env: { ...process.env, ...(o.env || {}), ...(spec.env || {}) }, ...spec.options }));
    let out = '', err = '', stopped = null;
    const kill = why => { if (!stopped) stopped = why; killTree(child); };
    const onAbort = () => kill('已停止');
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
    const timer = setTimeout(() => kill(`${h.name} 跑了超过 ${Math.round(maxMs / 60000)} 分钟还没结束，已经停掉`), maxMs);
    let stall = null;
    const poke = () => { clearTimeout(stall); stall = setTimeout(() => kill(`${h.name} 已经 ${Math.round(STALL_MS / 60000)} 分钟没有任何输出，可能在等登录、确认或者网络卡住了，已经停掉`), STALL_MS); };
    poke();
    const grow = () => { poke(); if (out.length + err.length > MAX_OUT) kill(`${h.name} 的输出太多，已经停掉`); };
    // onLine 要整行：一行可能分几次到，攒到换行再交出去
    let tail = '';
    child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8');   // 按流解码：一个汉字的字节分两次到也不会变成乱码
    child.stdout.on('data', d => { out += d; grow(); if (!onLine) return; tail += d; const ls = tail.split('\n'); tail = ls.pop(); if (tail.length > 1e6) tail = ''; for (const l of ls) if (l.trim()) { try { onLine(l); } catch {} } });
    child.stderr.on('data', d => { err += d; grow(); });
    const end = () => { clearTimeout(timer); clearTimeout(stall); if (signal) signal.removeEventListener('abort', onAbort); };
    child.on('error', e => { end(); reject(e); });
    child.stdin.on('error', () => {});
    child.stdin.end();
    child.on('close', code => {
      end();
      if (onLine && tail.trim()) { try { onLine(tail); } catch {} }   // 最后一行没换行就结束了：也交出去
      tail = '';
      const r = parseOutput(id, out); r.ms = Date.now() - t0;
      if (stopped || (signal && signal.aborted)) return reject(new Error(stopped || '已停止'));
      if (code !== 0 && !r.text) return reject(new Error(`${h.name} 退出码 ${code}：${(err || out).slice(-400)}`));
      // 有输出但退出码不是 0：也算失败（输出留着给人看，用量照样记）
      if (code !== 0 && !r.error) r.error = `${h.name} 退出码 ${code}：${(err.trim() || r.text).slice(-400)}`;
      r.stderr = err.slice(-4000); r.ok = !r.error; resolve(r);
    });
  });
}

// 把 harness 输出的一行变成给人看的进度（工作室里点开某个 AI 看到的「实时进度」）。
// 返回 [{ kind, text }]：say = 它说的话，tool = 它在用的工具（运行命令、改文件），note = 别的提示；没什么可说的返回 []
const clip = (s, n = 400) => { s = String(s ?? '').replace(/\s+\n/g, '\n').trim(); return s.length > n ? s.slice(0, n) + '…' : s; };
const TOOL_WORD = { Bash: '运行', Read: '读', Edit: '改', MultiEdit: '改', Write: '写', NotebookEdit: '改', Grep: '搜', Glob: '找文件', WebFetch: '看网页', WebSearch: '搜网上', Task: '派子任务', Agent: '派子任务', TodoWrite: '更新待办' };
function toolLine(name, input = {}) {
  const what = input.command || input.file_path || input.path || input.pattern || input.url || input.query || input.description || '';
  return { kind: 'tool', text: clip(`${TOOL_WORD[name] || name}${what ? ' ' + String(what).split('\n')[0] : ''}`, 200) };
}
function progress(id, line) {
  const out = [];
  let j = null; try { j = JSON.parse(line); } catch {}
  if (!j || typeof j !== 'object') {
    // 不是 JSON 的（Antigravity、DeepSeek Harness 直接出文字）：原样当成它说的话；JSON 家的半截行不显示
    if (id !== 'claude' && id !== 'codex' && id !== 'cmdcode' && line.trim()) out.push({ kind: 'say', text: clip(line) });
    return out;
  }
  if (id === 'claude') {
    const content = j.message && Array.isArray(j.message.content) ? j.message.content : [];
    if (j.type === 'assistant') for (const c of content) {
      if (c.type === 'text' && String(c.text || '').trim()) out.push({ kind: 'say', text: clip(c.text) });
      else if (c.type === 'tool_use') out.push(toolLine(c.name, c.input));
    }
    if (j.type === 'user') for (const c of content) if (c.type === 'tool_result' && c.is_error) out.push({ kind: 'note', text: clip('这一步没成：' + (typeof c.content === 'string' ? c.content : (c.content || []).map(x => x.text || '').join(' ')), 200) });
  } else if (id === 'codex') {
    const item = j.item || j.msg || {};
    const text = item.text || item.message || '';
    if ((item.type === 'agent_message' || item.type === 'assistant_message') && text && j.type !== 'item.started') out.push({ kind: 'say', text: clip(text) });
    else if (item.type === 'command_execution' && item.command && j.type !== 'item.completed') out.push({ kind: 'tool', text: clip('运行 ' + String(item.command).split('\n')[0], 200) });
    else if (item.type === 'file_change' && j.type !== 'item.started') for (const c of (item.changes || []).slice(0, 6)) out.push({ kind: 'tool', text: clip(`改 ${c.path || ''}`, 200) });
    else if (item.type === 'web_search' && item.query && j.type !== 'item.completed') out.push({ kind: 'tool', text: clip('搜网上 ' + item.query, 200) });
    if (j.type === 'error' || j.type === 'turn.failed') out.push({ kind: 'note', text: clip('出错：' + (j.message || (j.error && j.error.message) || ''), 200) });
  } else if (id === 'cmdcode') {
    if (j.type === 'assistant' && typeof j.text === 'string' && j.text.trim()) out.push({ kind: 'say', text: clip(j.text) });
    else if (j.type === 'tool_use' || j.type === 'tool_call') out.push(toolLine(j.name || j.tool || '工具', j.input || j.args || {}));
    else if (j.type === 'error') out.push({ kind: 'note', text: clip('出错：' + (j.message || ''), 200) });
  }
  return out;
}

const detect = overrides => Object.fromEntries(Object.entries(HARNESSES).map(([id, h]) => [id, { name: h.name, found: !!which((overrides[id] || {}).command || h.command), verified: h.verified, noReadOnly: !!h.noReadOnly, memory: h.memory, kind: h.kind === 'agent' ? 'agent' : 'cli', models: h.models || [], efforts: h.efforts || [], effortInName: !!h.effortInName }]));

module.exports = { HARNESSES, run, detect, which, parseOutput, buildArgs, allowedTools, progress, home: os.homedir };
