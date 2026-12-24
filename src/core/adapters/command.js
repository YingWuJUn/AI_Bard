// 命令行工具适配器：Claude Code、Gemini CLI、opencode、Command Code，以及完全自定义的命令。
// args 用空格分隔，{prompt}、{model}、{effort} 会被替换；模型或努力度为空时，它和前面的开关一起去掉。
const fs = require('fs');
const os = require('os');
const path = require('path');
const proc = require('../proc');
const { run, which, tooLong, viaBatch } = proc;
const acp = require('../acp');

const IMG_RE = /\.(png|jpe?g|webp)$/i;
// 找 dirs 里（往下 depth 层）比 since 新的图片，最新的在前
function newImages(dirs, since, depth = 1) {
  const out = [];
  const walk = (d, n) => { let es = []; try { es = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of es) { const p = path.join(d, e.name);
      if (e.isDirectory()) { if (n > 0 && !e.name.startsWith('.')) walk(p, n - 1); }
      else if (IMG_RE.test(e.name)) { try { const t = fs.statSync(p).mtimeMs; if (t >= since) out.push({ p, t }); } catch {} } } };
  for (const d of dirs) walk(d, depth);
  return out.sort((a, b) => b.t - a.t).map(x => x.p);
}
// 存成 PNG（模型可能给 jpg / webp）
function saveAsPng(src, outPath) {
  if (/\.png$/i.test(src)) { fs.copyFileSync(src, outPath); return outPath; }
  const { nativeImage } = require('electron');
  const img = nativeImage.createFromPath(src); if (img.isEmpty()) throw new Error('生成的图片读不出来');
  fs.writeFileSync(outPath, img.toPNG()); return outPath;
}
const sleep = ms => new Promise(r => setTimeout(r, ms));
// 命令行 AI 聊天时待的文件夹：一个专门的空文件夹。这些工具能读「当前文件夹」里的文件，提示词里又可能有别人写的内容
// （文件、网页、弹幕），不能让它们在程序文件夹或用户的项目里跑
const jail = () => { const d = path.join(os.tmpdir(), 'xiaoke-pet-cli'); try { fs.mkdirSync(d, { recursive: true }); } catch {} return d; };
const jsonAsk = schema => `只输出一个符合这个 JSON Schema 的 JSON 对象，不要其他文字：${JSON.stringify(schema)}`;
// 系统提示太长、放不进命令行时写进一个临时文件，用 --system-prompt-file 交给它，跑完就删。
// 不放进上面那个空文件夹（命令行 AI 在那里跑，不该看到别的文件）。里面是人设和记忆，所以：
// 每次调用自己建一个只有本人能进的文件夹（mkdtemp，名字随机、已经有就失败），别的账号没法先占好位置等着换文件；
// 文件夹名里带进程号，程序被强行结束时留下的，下次启动扫掉（sweepSystemTemp）
const SYS_TMP = 'xiaoke-pet-sys-';
function tempSystemFile(text) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `${SYS_TMP}${process.pid}-`));
  const file = path.join(dir, 'system.txt');
  // 写到一半出错（盘满了）也不留半份：连文件夹一起删
  try { fs.writeFileSync(file, text, { mode: 0o600, flag: 'wx' }); } catch (e) { dropSystemTemp(dir); throw e; }
  return { dir, file };
}
const dropSystemTemp = dir => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch {} };
// 扫掉以前留下的：那个进程已经不在了，或者放了一小时以上（一次调用最长 6 分钟；进程号可能被别的程序重新用上）
function sweepSystemTemp(root = os.tmpdir(), now = Date.now()) {
  let n = 0, names = [];
  try { names = fs.readdirSync(root); } catch { return 0; }
  for (const name of names) {
    const m = name.startsWith(SYS_TMP) && /^(\d+)-/.exec(name.slice(SYS_TMP.length));
    if (!m || Number(m[1]) === process.pid) continue;
    const dir = path.join(root, name);
    try {
      const st = fs.lstatSync(dir);
      if (!st.isDirectory()) continue;
      let alive = true; try { process.kill(Number(m[1]), 0); } catch (e) { alive = e.code === 'EPERM'; }
      if (alive && now - st.mtimeMs < 3600e3) continue;
      fs.rmSync(dir, { recursive: true, force: true }); n++;
    } catch {}
  }
  return n;
}
const sweepSoon = setTimeout(() => { try { sweepSystemTemp(); } catch {} }, 5000); if (sweepSoon.unref) sweepSoon.unref();

function splitArgs(s) { return (s || '').match(/"[^"]*"|\S+/g)?.map(a => a.replace(/^"|"$/g, '')) || []; }

function buildArgs(template, prompt, model, promptVia, effort = '') {
  const out = [], vals = { model, effort };
  for (const t of splitArgs(template)) {
    const k = ['model', 'effort'].find(k => t.includes(`{${k}}`));
    if (k) { if (!vals[k]) { if (out.length && out.at(-1).startsWith('-')) out.pop(); continue; } out.push(t.replace(`{${k}}`, vals[k])); continue; }
    // 提示词里有别人写的内容：以 - 开头的话会被命令行工具当成开关（比如 --dangerously-skip-permissions），前面垫一个空格就只是一段话
    if (t === '{prompt}') { if (promptVia === 'arg') out.push(/^\s*-/.test(prompt) ? ' ' + prompt : prompt); continue; }
    out.push(t);
  }
  return out;
}

const CMD_TIP = '终端里启动这个工具时敲的名字。一般不用改；装在别处时可以填完整路径，比如 C:\\tools\\claude.exe。';
const ARGS_TIP = '启动时跟在命令后面的参数，用空格隔开。\n{prompt} 会换成发给模型的话，{model} 会换成「模型」页选的模型名，{effort} 会换成「模型」页选的努力度（写了它，「模型」页才有努力度可选）。\n一般不用改。';
// 努力度（思考的努力程度）：从低到高
const ALL_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];

// efforts：这个工具支持的努力度；effortArgs：参数模板里没写 {effort} 时，怎么把努力度加到命令后面（以前添加的连接存的是旧模板）
// webSearchArgs：联网搜索时加在命令后面的参数（Claude Code 打开它自带的 WebSearch / WebFetch 工具）；有它才算能联网搜
// lean：精简模式（只有 Claude Code）。它每次默认带上自己的整套系统提示、所有工具说明、你装的 MCP 服务和 ~/.claude 里的记忆，
//   回一个字也要 4 万 token（用户 2026-11-14 在 Mac 上实测：爬塔一步 32K）。精简后用我们自己的系统提示（--system-prompt），
//   不加载工具（--tools ""，联网时只加载 WebSearch、WebFetch）和 MCP 服务（--strict-mcp-config），在临时文件夹里跑（不读项目里的 CLAUDE.md），同样的话只要几百 token。
// acpCmd：这个工具有常驻的 ACP 服务（反重力的 agy acp）。参数没改过时，进程一直开着、每次新开一段对话问，省掉每次启动的几秒；
//   ACP 出错就退回每次启动一遍命令行，5 分钟后再试 ACP
// effortInName：努力度写在模型名里（反重力的 gemini-4-carbon-high）。界面上拆成「模型」和「努力度」两个框，存的还是完整的模型名（src/renderer/model-pick.js）
/** @param {import('../types').CliSpec} spec */
function makeCli({ id, name, description, setup, command, args, promptVia = 'arg', stdinPrompt, cacheEnv, models = [], env, imageModels, generateImage, efforts = [], effortArgs, webSearchArgs, lean, acpCmd, effortInName = false, listArgs }) {
  let acpOffUntil = 0;
  return {
    id, name, description, setup, group: '命令行工具（用账号登录）', kinds: generateImage ? ['llm', 'image'] : ['llm'], models,
    ...(generateImage ? { imageModels, generateImage } : {}),
    ...(webSearchArgs ? { webSearch: true } : {}),
    ...(effortInName ? { effortInName: true } : {}),
    // 只出文字：精简模式下不加载任何工具，别人写的提示词交给它也碰不到这台电脑。别的命令行工具自己能读文件，不算
    // 命令被换成别的程序（包了一层的脚本之类）就不算：那个程序拿到提示词后会做什么，这里保证不了
    ...(lean ? { textOnly: o => { const cmd = String((o && o.command) || command); return cmd.split(/[\\/]/).pop().replace(/\.(exe|cmd|bat)$/i, '').toLowerCase() === command && !/--system-prompt|--tools\b/.test((o && o.args) || args); } } : {}),
    // listArgs：这个工具能自己报出账号可用的模型（agy models）：每行开头是模型名。选模型时列在「服务商提供的」里，自带的列表过时了也能选到新模型
    ...(listArgs ? { async listModels(o) { const r = await run(o.command || command, listArgs, { timeout: 20000 }); return [...new Set(String(r.out || '').split(/\r?\n/).map(l => l.split(/\s/)[0]).filter(m => /^[a-z][\w.-]{2,79}$/i.test(m)))]; } } : {}),
    fields: [{ key: 'command', label: '命令', default: command, tip: CMD_TIP }, { key: 'args', label: '参数', default: args, tip: ARGS_TIP }],
    available: o => !!which(o.command || command),
    effortsFor: o => (efforts.length ? efforts : String(o.args || args || '').includes('{effort}') ? ALL_EFFORTS : []),
    // session（只有精简模式的 Claude Code）：{ id, onId }。有 id 就接着那段对话（--resume），只发最后一句，前面的都在它的缓存里；
    //   没 id 就开新对话，回来后用 onId 告诉调用方新对话的 id（爬塔每层一段对话，用户 2026-11-14）
    async chat({ system, messages, schema, model, effort, options: o, webSearch, onSources, onUsage, session, cache }) {
      const web = !!(webSearch && webSearchArgs);
      const tpl0 = o.args || args, slim = !!lean && !/--system-prompt|--tools\b/.test(tpl0);
      const resume = slim && !web && session && session.id ? String(session.id) : '';
      const said = resume ? messages.slice(-1) : messages;
      const prompt = [slim ? '' : system, ...said.map(m => resume ? m.content : `${m.role === 'user' ? '用户' : '你'}：${m.content}`),
        web ? `先用 WebSearch 联网搜索（最多 ${Math.max(1, Math.min(10, Number(webSearch.maxUses) || 5))} 次），需要时用 WebFetch 打开网页细看，再回答。JSON 里另外加一个 "sources" 字段：用到的网页 [{"title": "...", "url": "https://..."}]。` : '',
        schema && !slim ? jsonAsk(schema) : ''].filter(Boolean).join('\n\n');
      if (acpCmd && !web && !slim && (o.args || args) === args && o.acp !== false && Date.now() > acpOffUntil) {
        try {
          const r = await acp.chat({ cmd: o.command || command, cwd: jail(), env, model, prompt, timeout: 180000 });
          const u = r.usage || {};
          if (onUsage && (u.inputTokens || u.outputTokens)) onUsage({ input: (u.inputTokens || 0) + (u.cachedReadTokens || 0), output: (u.outputTokens || 0), cacheRead: u.cachedReadTokens || 0, cacheWrite: u.cachedWriteTokens || 0 });
          return r.text.trim();
        } catch (e) {
          if (/模型拒绝/.test(e.message)) throw e;
          acpOffUntil = Date.now() + 5 * 60e3;
          console.warn(`[${name}] 常驻模式出错，先改回每次启动命令行：${e.message}`);
        }
      }
      const tpl = o.args || args, cmd = o.command || command;
      const sys = slim ? [system, schema ? jsonAsk(schema) + '\n直接输出 JSON，前后不要写分析、思路或任何别的字。' : ''].filter(Boolean).join('\n\n') : '';
      const build = (pv, file) => {
        const a = buildArgs(tpl, prompt, model, pv, effort);
        if (effort && !tpl.includes('{effort}') && effortArgs) a.push(...effortArgs(effort));
        if (web) a.push(...webSearchArgs);
        // 精简模式要 JSON 格式的结果：里面有真实的用量（含缓存读写）和对话 id
        if (slim) a.push(...lean({ system: sys, web, file }), '--output-format', 'json');
        return a;
      };
      // 放不进命令行（拖了长文件进来聊天）：提示词改从标准输入传（第 1 档）；系统提示还是太长就写进临时文件（第 2 档）
      // stdinPrompt(参数模板)：这个工具在这种参数下，没给提示词时会去读标准输入
      const extra = resume ? ['--resume', resume] : [];
      // 场景给的缓存时长只在用户自己没设这个环境变量时才用
      const hint = (cacheEnv && cacheEnv[cache]) || null, hintOn = !!hint && Object.keys(hint).every(k => process.env[k] === undefined && !(env && k in env));
      const runEnv = hintOn ? { ...env, ...hint } : env;
      const top = promptVia === 'arg' && stdinPrompt && stdinPrompt(tpl) ? (slim && sys ? 2 : 1) : 0;
      let level = 0, tmp = null, argv = [];
      const setLevel = n => { level = n; if (n >= 2 && !tmp) tmp = tempSystemFile(sys); argv = build(n >= 1 ? 'stdin' : promptVia, n >= 2 ? tmp.file : ''); };
      const go = async () => {
        for (;;) {
          try {
            const { out } = await run(cmd, [...argv, ...extra], { input: level >= 1 || promptVia === 'stdin' ? prompt : null, timeout: web ? 360000 : 180000, env: runEnv, cwd: jail() });
            if (!slim) return { text: out };
            let d = null; try { d = JSON.parse(String(out).trim().split('\n').filter(Boolean).pop()); } catch {}
            if (!d || typeof d !== 'object' || !('result' in d || 'usage' in d)) return { text: out };
            return { text: String(d.result == null ? '' : d.result), d };
          } catch (e) {
            // 估计放得下、真启动时还是太长（估计只是估计）：往上升一档再来
            if (!tooLong(e) || level >= top) throw e;
            setLevel(level + 1);
          }
        }
      };
      let r;
      try {
        setLevel(0);
        // 经 cmd.exe 启动的批处理会把参数里的换行变成空格（代码、列表就乱了）：多行的提示词能走标准输入就走
        if (top >= 1 && /[\r\n]/.test(prompt) && viaBatch(cmd)) setLevel(1);
        while (level < top && !proc.fits(cmd, [...argv, ...extra], runEnv)) setLevel(level + 1);
        r = await go();
      }
      catch (e) { if (!resume) throw e; r = null; }
      finally { if (tmp) dropSystemTemp(tmp.dir); }
      // 接不上那段对话（被清掉了之类）：开新的，把前面的话都带上
      if (resume && (!r || (r.d && r.d.is_error))) { session.id = ''; return this.chat({ system, messages, schema, model, effort, options: o, webSearch, onSources, onUsage, session, cache }); }
      if (r.d && r.d.is_error) throw new Error(`Claude Code 出错了：${String(r.d.result || r.d.subtype || '').slice(0, 200)}`);
      if (r.d) {
        const u = r.d.usage || {}, cr = u.cache_read_input_tokens || 0, cw = u.cache_creation_input_tokens || 0;
        // 写缓存分 1 小时的（2 倍价，Claude Code 默认）和 5 分钟的（1.25 倍）：分开记，算钱才准
        // 它没给分项时：这次是我们让它只留 5 分钟的，就按 5 分钟记；别的情况按它的默认（1 小时）
        const c1h = u.cache_creation && typeof u.cache_creation.ephemeral_1h_input_tokens === 'number' ? u.cache_creation.ephemeral_1h_input_tokens : hintOn && cache === '5m' ? 0 : cw;
        if (onUsage) onUsage({ input: (u.input_tokens || 0) + cr + cw, output: u.output_tokens || 0, cacheRead: cr, cacheWrite: cw, cacheWrite1h: c1h });
        if (session && !web && r.d.session_id) { session.id = String(r.d.session_id); if (session.onId) session.onId(session.id); }
      }
      const out = r.text;
      if (web && onSources) {
        let list = [];
        try { const m = out.match(/\{[\s\S]*\}/); list = (JSON.parse(m[0]).sources || []); } catch {}
        onSources((Array.isArray(list) ? list : []).filter(x => x && /^https?:\/\//.test(String(x.url))).slice(0, 12).map(x => ({ url: String(x.url), title: String(x.title || x.url).slice(0, 120) })), 0);
      }
      return out.trim();
    },
  };
}

const presets = [
  makeCli({ id: 'cli-claude', name: 'Claude Code', description: 'Anthropic 的 claude 命令行，用 Claude 订阅（Pro/Max）登录，不需要 API key。',
    setup: ['安装：终端运行 npm install -g @anthropic-ai/claude-code', '登录：终端运行 claude，按提示用 Claude 账号登录，然后输入 /exit 退出', '回到这里点"测试连接"'],
    command: 'claude', args: '-p {prompt} --model {model}',
    // -p（--print）后面不跟提示词时，它从标准输入读
    stdinPrompt: tpl => splitArgs(tpl).some(a => a === '-p' || a === '--print'),
    // 提示缓存默认留 1 小时（写入按 2 倍价）。cache '5m'：只留 5 分钟（1.25 倍），几秒、一分钟一步的游戏和聊天室用；'off'：不写缓存
    cacheEnv: { '5m': { FORCE_PROMPT_CACHING_5M: '1' }, off: { DISABLE_PROMPT_CACHING: '1' } },
    // 联网：只放行 Claude Code 自带的 WebSearch 和 WebFetch（不放行读写文件、运行命令），用的是 Claude 订阅的额度
    webSearchArgs: ['--allowedTools', 'WebSearch,WebFetch'], models: ['sonnet', 'haiku', 'opus'],
    efforts: ALL_EFFORTS, effortArgs: e => ['--effort', e],
    lean: ({ system, web, file }) => [...(file ? ['--system-prompt-file', file] : system ? ['--system-prompt', system] : []), '--tools', web ? 'WebSearch,WebFetch' : '', '--strict-mcp-config'] }),
  makeCli({ id: 'cli-gemini', name: 'Gemini CLI', description: 'Google 的 gemini 命令行。免费个人账号已经不能用（要 Gemini API key 或付费账号）；想用 Google 账号登录、不填 key，请添加「Antigravity」连接。',
    setup: ['安装：终端运行 npm install -g @google/gemini-cli', '免费的个人 Google 账号登录已经停用（会报 IneligibleTierError / free-tier）。去 aistudio.google.com 创建 API key，存成环境变量 GEMINI_API_KEY，它会自动使用', '其实有了 key，直接添加"Gemini API"连接更简单，效果一样；想用 Google 账号登录、不填 key，请改用「Antigravity」连接', '回到这里点"测试连接"'],
    // 2026-11-09 按 gemini-cli 仓库 packages/core/src/config/models.ts 核对；auto / pro / flash / flash-lite 是它自己的别名
    command: 'gemini', args: '-m {model} -p {prompt}', models: ['auto', 'pro', 'flash', 'flash-lite', 'gemini-4-carbon', 'gemini-3.1-pro-preview', 'gemini-3.8-flash', 'gemini-3.5-flash-lite'],   // 2026-11-25：gemini-2.5-pro 已弃用（12-01 起转到 3.8 Flash）
    env: { GEMINI_CLI_TRUST_WORKSPACE: 'true' },   // 不然非交互运行会报 "not running in a trusted directory"
    // 画图靠官方的 nanobanana 扩展（gemini extensions install https://github.com/gemini-cli-extensions/nanobanana），要 NANOBANANA_API_KEY 或 GEMINI_API_KEY。
    // 模型通过 NANOBANANA_MODEL 传。还没在真机上试过。
    imageModels: ['gemini-3.1-flash-image', 'gemini-3-pro-image'],
    /** @param {import('../types').CliImageOptions} opts */
    async generateImage({ prompt, refImages = [], outPath, model, options: o = {}, workDir }) {
      fs.mkdirSync(workDir, { recursive: true });
      const since = Date.now() - 1000;
      const text = `Use the nanobanana extension to ${refImages.length ? `edit the reference image ${refImages.map(r => JSON.stringify(r)).join(', ')} (keep the exact same character: face, hair, outfit, colors and art style) into` : 'generate'} ONE image: ${prompt}\nDo not do anything else.`;
      const env = { GEMINI_CLI_TRUST_WORKSPACE: 'true', ...(model && /image/i.test(model) ? { NANOBANANA_MODEL: model } : {}) };
      const r = await run(o.command || 'gemini', ['--yolo', ...(refImages.length ? ['--include-directories', path.dirname(refImages[0])] : []), '-p', text], { cwd: workDir, timeout: 400000, env });
      const img = newImages([workDir], since, 2)[0];
      if (!img) throw new Error('Gemini CLI 没有生成图片（需要先装 nanobanana 扩展）' + (r.err ? '：' + String(r.err).trim().split('\n').slice(-3).join(' ') : ''));
      saveAsPng(img, outPath); try { fs.rmSync(img, { force: true }); } catch {}
      return outPath;
    } }),
  makeCli({ id: 'cli-agy', name: 'Antigravity', description: 'Google 的 Antigravity 命令行 agy，用 Google 账号（含免费和 Google One）登录，不需要 API key。能用 Gemini 4 Carbon、Neon，Gemini Helium，也能用 Claude Opus / Sonnet。',
    setup: ['安装 Antigravity（antigravity.google），装好后命令行工具是 agy（Windows 在 %LOCALAPPDATA%\\agy\\bin，会自动找到）', '登录：终端运行 agy，按提示用 Google 账号登录', '终端运行 agy models 可以看你的账号能用哪些模型', '回到这里点"测试连接"'],
    // --mode plan 只回答、不改文件
    command: 'agy', args: '--mode plan --model {model} -p {prompt}', acpCmd: true, effortInName: true, listArgs: ['models'],
    models: ['gemini-4-carbon-high', 'gemini-4-carbon-medium', 'gemini-4-carbon-low', 'gemini-4-neon-xhigh', 'gemini-4-neon-high', 'gemini-4-neon-medium', 'gemini-4-neon-low', 'gemini-helium-xhigh', 'gemini-helium-high', 'gemini-helium-medium', 'gemini-helium-low', 'gemini-4-hydrogen-xhigh', 'gemini-4-hydrogen-high', 'gemini-4-hydrogen-medium', 'gemini-4-hydrogen-low', 'claude-opus-5-5-high', 'claude-opus-5-5-medium', 'claude-opus-5-5-low', 'claude-sonnet-5-5-high', 'claude-sonnet-5-5-medium', 'claude-sonnet-5-5-low'],   // 2026-12-24 用户电脑上 agy models 的结果，Claude 还停在 5.5（另有两个不分努力度的 gemini-pro-orchestrator*，不常用，实时列表里能选到）
    // 画图：agy 自带 generate_image 工具（交给 image-generator 子代理）。图存在 ~/.gemini/antigravity-cli/brain/<对话 id>/ 里，
    // 从 stream-json 里拿对话 id 去那里取。--mode auto --sandbox：不用确认、终端受限；提示词里让它别跑命令。2026-11-09 在 Windows 上试画成功。
    // 「模型」选的是调度画图的模型（画图本身由反重力决定用哪个），用便宜快的就行。
    imageModels: ['gemini-4-hydrogen-low', 'gemini-4-hydrogen-medium'],
    /** @param {import('../types').CliImageOptions} opts */
    async generateImage({ prompt, refImages = [], outPath, model, options: o = {}, workDir }) {
      fs.mkdirSync(workDir, { recursive: true });
      const since = Date.now() - 1000;
      const text = `Use your image generation tool to create exactly ONE image. ${refImages.length ? `Use the image file ${refImages.map(r => JSON.stringify(r)).join(', ')} as the exact character reference: same face, hair, outfit, colors and art style. ` : ''}${prompt}\nDo not run any commands and do not copy or move files. Wait until the image has been generated, then reply with its full file path.`;
      const args = ['--mode', 'auto', '--sandbox', '--output-format', 'stream-json'];
      if (model) args.push('--model', model);
      for (const r of refImages) args.push('--add-dir', path.dirname(r));
      args.push('-p', text);
      const r = await run(o.command || 'agy', args, { cwd: workDir, timeout: 400000 });
      const ids = [...new Set([...String(r.out || '').matchAll(/"conversation_id":"([0-9a-f-]{36})"/g)].map(m => m[1]))];
      const brain = path.join(os.homedir(), '.gemini', 'antigravity-cli', 'brain');
      const dirs = [...ids.map(id => path.join(brain, id)), workDir];
      let img = null;
      for (let i = 0; i < 60 && !img; i++) { img = newImages(dirs, since)[0]; if (!img) await sleep(3000); }   // 子代理可能比主对话晚一点写完
      if (!img) throw new Error('Antigravity 没有生成图片' + (/denied|permission/i.test(r.out || '') ? '（被权限拦下了）' : ''));
      return saveAsPng(img, outPath);
    } }),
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
custom.chat = async function ({ system, messages, schema, model, effort, options: o }) {
  if (!o.command) throw new Error('自定义命令还没填命令');
  const prompt = [system, ...messages.map(m => `${m.role === 'user' ? '用户' : '你'}：${m.content}`), schema ? `只输出一个符合这个 JSON Schema 的 JSON 对象：${JSON.stringify(schema)}` : ''].join('\n\n');
  const { out } = await run(o.command, buildArgs(o.args, prompt, model, o.promptVia, effort), { input: o.promptVia === 'stdin' ? prompt : null, timeout: 180000 });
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
// 测试要用：挂在数组上的两个名字（不可枚举，遍历连接类型时碰不到）
Object.defineProperties(module.exports, { sweepSystemTemp: { value: sweepSystemTemp }, tempSystemFile: { value: tempSystemFile } });
