// 角色工坊：做新角色包（决策 #81）。也能拿现有的角色包做底子，改成一个新的角色包（决策 #94）；存包时直接选公开协议。
// 流程：素材（文字初稿 / 人物小志 / 经历，或 .txt .md 文件；可选一张参考图）→ AI 一问一答问清模糊的地方 →
// 生成人设、性格、记忆规则、台词（都能改、能让 AI 重写）→ 选画风（默认 Q 版水彩、透明背景，可自定义）→ 先画 4 张主图挑一张 →
// 确认主图后 AI 写差分（不同表情动作）的提示词，默认 8 条、数量可调，用户检查修改后再画 → 每张可单独重画或换图 → 存成角色包（决策 #88）。
// 做完只存成角色包，不自动换主角色、不加进 AI大家族。草稿存在插件数据文件夹，关掉窗口下次接着做。
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');
const { removeWhiteBackground, hasTransparency, TRANSPARENT_BG } = require('../../../src/core/imagetools');
const licenses = require('../../../src/core/licenses');

const MAX_Q = 8, MAIN_COUNT = 4;
const LINE_KEYS = { click: '被点了一下', idle: '待机时自言自语', drag: '被拎起来', drop: '被放下', wake: '睡醒', sleep: '要睡了', thinking: '正在想回答', error: '模型出错', sit: '提醒用户别坐太久', pat: '被摸头', poke: '被连戳好几下' };
const GREET_KEYS = { morning: '早上', noon: '中午', evening: '傍晚', night: '深夜' };
// 画风预设（决策 #88）：默认 Q 版 + 一点水彩，背景透明（让模型画白底，再去掉白色）。也可以自己写
const ART = {
  watercolor: { name: 'Q 版水彩（默认）', prompt: 'cute chibi Q-version character, about 2.5 heads tall, with a light touch of watercolor: soft translucent color washes, gentle paper texture inside the figure, clean thin outlines' },
  chibi: { name: 'Q 版动画', prompt: 'cute chibi Q-version character, about 2.5 heads tall, clean anime cel shading, crisp outlines' },
  anime: { name: '日系立绘', prompt: 'anime character illustration, full body standing portrait, normal proportions, clean cel shading' },
  pixel: { name: '像素', prompt: 'cute pixel art character, chibi proportions, clean crisp pixels, limited palette' },
};
const MAIN = { name: '平静微笑', desc: 'gentle calm smile, standing relaxed, facing the viewer' };
// 背景一定要透明（用户 2026-11-09 要求写死在提示词里）。模型给不了透明通道时，退一步画纯白底，再由程序去掉
const BG = TRANSPARENT_BG;
const OLD_BG = /,?\s*full body, standing, centered, plain pure white background\.?\s*$/i;
// 差分用在哪：桌宠的几种状态（存角色包时据此填 states）
const USES = { '': '不指定', happy: '开心时', think: '思考时', talk: '说话时', sleep: '睡觉', drag: '被拎起来', pat: '被摸头', poke: '被戳', idle: '待机时偶尔换' };
const STATES = ['idle', 'happy', 'talk', 'think', 'drag', 'sleep', 'pat', 'poke'];
const DEFAULT_VARIANTS = 8, MAX_VARIANTS = 30;   // 上限要比自带角色包的表情多（小克有 21 张差分），不然拿它改的时候会丢表情
// 以前版本固定的 11 个表情（旧草稿转成差分用）
const OLD_EXPR = [['happy', '开心', 'happy'], ['think', '思考', 'think'], ['sleepy', '犯困', 'sleep'], ['surprised', '惊讶', 'drag'], ['angry', '生气', 'poke'], ['proud', '得意', 'idle'], ['shy', '害羞', 'pat'], ['teary', '委屈', ''], ['puzzled', '疑惑', 'idle'], ['serious', '认真', ''], ['laugh', '大笑', '']];
const STEPS = ['source', 'interview', 'text', 'main', 'prompts', 'sprites', 'saved'];

const now = () => Date.now();
const fresh = () => ({ base: null, license: null, step: 'source', source: { text: '', files: [], ref: null }, qa: [], question: null, text: null, art: { preset: 'watercolor', custom: '' }, mains: [], main: null, variantCount: DEFAULT_VARIANTS, variants: [], saved: null, created: now() });
const strArr = v => (Array.isArray(v) ? v.map(x => String(x).trim()).filter(Boolean) : String(v || '').split('\n').map(x => x.trim()).filter(Boolean));

module.exports = function activate(api) {
  const dir = path.join(api.dataDir, 'draft'), file = path.join(api.dataDir, 'draft.json');
  fs.mkdirSync(dir, { recursive: true });
  let D = fresh(); try { D = { ...D, ...JSON.parse(fs.readFileSync(file, 'utf8')) }; } catch {}
  // 旧草稿：固定表情 → 差分；表情那一步之后多了「差分提示词」
  if (D.moods && !D.variants.length) {
    D.variants = OLD_EXPR.filter(([k]) => D.moods[k] && D.moods[k].file).map(([k, name, use]) => ({ key: k, name, use, prompt: name, ...D.moods[k] }));
    delete D.moods;
  }
  if (D.text && D.text.style) D.text.style = D.text.style.replace(OLD_BG, '');
  let busy = null, progress = null, abort = false, error = '';
  // 记住上次填的作者名，下次做新角色时自动填上
  const prefsFile = path.join(api.dataDir, 'prefs.json');
  let prefs = {}; try { prefs = JSON.parse(fs.readFileSync(prefsFile, 'utf8')) || {}; } catch {}
  const savePrefs = () => { try { fs.writeFileSync(prefsFile, JSON.stringify(prefs, null, 1)); } catch {} };
  const save = () => { const t = file + '.tmp'; fs.writeFileSync(t, JSON.stringify(D, null, 1)); fs.renameSync(t, file); };
  const url = f => { if (!f) return null; const p = path.join(dir, f); return fs.existsSync(p) ? pathToFileURL(p).href + '?v=' + (fs.statSync(p).mtimeMs | 0) : null; };
  const reached = s => STEPS.indexOf(D.step) >= STEPS.indexOf(s);

  function view() {
    return {
      draft: { ...D, refUrl: url(D.source.ref), mainUrls: D.mains.map(f => ({ file: f, url: url(f) })), mainUrl: url(D.main),
        variants: D.variants.map(v => ({ ...v, url: url(v.file) })) },
      busy, progress, error, art: Object.fromEntries(Object.entries(ART).map(([k, a]) => [k, a.name])), artPrompt: artText(), uses: USES, mainName: MAIN.name, maxVariants: MAX_VARIANTS,
      lineKeys: LINE_KEYS, greetKeys: GREET_KEYS, maxQ: MAX_Q, mainCount: MAIN_COUNT,
      ready: { chat: api.models.isSet('chat'), image: api.models.isSet('image') }, workshop: api.workshop.enabled(),
      packs: (() => { try { return api.pets.packs.list().map(p => ({ id: p.id, name: p.name, licenseName: p.licenseName, builtin: p.builtin })); } catch { return []; } })(),
      license: licenseView(),
    };
  }
  const push = () => { const w = api.window('maker'); if (w.isOpen) w.send('maker', view()); };
  // 跑一件要花时间的事：同一时间只做一件，做完（或出错）把状态推给窗口
  async function job(name, fn) {
    if (busy) throw new Error('上一件事还没做完');
    busy = name; abort = false; error = ''; progress = null; push();
    try { const r = await fn(); return { ok: true, ...(r || {}) }; }
    catch (e) { error = e.message || String(e); api.log('出错', error); return { ok: false, error }; }
    finally { busy = null; progress = null; save(); push(); }
  }

  // ---------- 文字 ----------
  const refImage = () => {
    if (!D.source.ref) return null;
    const p = path.join(dir, D.source.ref), ext = path.extname(p).slice(1).toLowerCase();
    try { return { mime: ext === 'jpg' || ext === 'jpeg' ? 'image/jpeg' : ext === 'webp' ? 'image/webp' : 'image/png', data: fs.readFileSync(p).toString('base64') }; } catch { return null; }
  };
  // 调语言模型；有参考图时附上，连接不能看图就不带图再试一次
  async function llm({ system, content, schema, label, maxTokens = 2000 }) {
    const img = refImage(), base = { system, messages: [{ role: 'user', content }], schema, maxTokens, label: label || '角色工坊' };
    if (img) {
      try { return await api.models.llm('chat', { ...base, images: [img] }); }
      catch (e) { if (!/看图|vision|image/i.test(e.message || '')) throw e; }
      return api.models.llm('chat', { ...base, messages: [{ role: 'user', content: content + '\n\n（用户还给了一张参考图，但现在的语言模型看不了图。外观以文字素材为准，不清楚的可以问。）' }] });
    }
    return api.models.llm('chat', base);
  }
  const material = () => [
    D.source.text.trim() ? `【用户给的素材】\n${D.source.text.trim().slice(0, 30000)}` : '【用户给的素材】\n（没写文字）',
    D.source.ref ? '【参考图】附在消息里，外观以图为准。' : '',
    D.qa.length ? '【已经问过的】\n' + D.qa.map((x, i) => `${i + 1}. 问：${x.q}\n   答：${x.a}`).join('\n') : '',
  ].filter(Boolean).join('\n\n');

  const Q_SCHEMA = { type: 'object', properties: { done: { type: 'boolean' }, question: { type: 'string' }, options: { type: 'array', items: { type: 'string' } } }, required: ['done', 'question', 'options'] };
  async function nextQuestion() {
    if (D.qa.length >= MAX_Q) { D.question = null; return; }
    const r = await llm({ label: '角色工坊 · 问答', schema: Q_SCHEMA,
      system: `你在角色工坊里帮用户做一个桌宠角色。用户先给了素材，你要找出做这个角色还缺的或模糊的关键点，一次只问一个问题。
关键点：名字和别人怎么称呼她、外观（有参考图就以图为准，不用再问）、身份和来历、和用户是什么关系、性格、说话方式（句子长短、口头禅、语气词）、喜欢和讨厌的东西、绝对不做的事。
已经清楚的不要再问；用户说"你来定"的就不再追问。问题要短、口语化、用中文。再给 2 到 4 个简短的参考答案（用户可以点，也可以自己写）。
关键点都够了就 done=true，question 留空。最多问 ${MAX_Q} 个，现在已经问了 ${D.qa.length} 个。`,
      content: material() });
    if (!r || r.done || !String(r.question || '').trim()) { D.question = null; return; }
    D.question = { q: String(r.question).trim(), options: strArr(r.options).slice(0, 4) };
  }

  const exampleOf = (id, f, n) => { try { return fs.readFileSync(path.join(__dirname, '..', '..', '..', 'characters', id, f), 'utf8').slice(0, n); } catch { return ''; } };
  const LINES_SCHEMA = { type: 'object', properties: { ...Object.fromEntries(Object.keys(LINE_KEYS).map(k => [k, { type: 'array', items: { type: 'string' } }])), greet: { type: 'object', properties: Object.fromEntries(Object.keys(GREET_KEYS).map(k => [k, { type: 'array', items: { type: 'string' } }])) }, hourly: { type: 'string' } }, required: [...Object.keys(LINE_KEYS), 'greet', 'hourly'] };
  const TEXT_SCHEMA = { type: 'object', properties: { id: { type: 'string' }, name: { type: 'string' }, description: { type: 'string' }, identity: { type: 'string' }, personality: { type: 'string' }, memoryRules: { type: 'string' }, style: { type: 'string' }, lines: LINES_SCHEMA }, required: ['id', 'name', 'description', 'identity', 'personality', 'memoryRules', 'style', 'lines'] };
  const FORMAT = () => `角色包的几部分：
- identity（人设，Markdown）：先天设定，以后永远不改：名字、身份来历、外观、和用户的关系、底线（不编造事实、不做的事）。开头一行写"# <名字>的人设（先天设定，永远不变）"。
- personality（初始性格，Markdown）：后天培养、以后可以随相处变化的部分：性格、说话方式（句子长短、语气词、口头禅、黑名单）、桌宠习惯、两三段"语气参考"对话。开头写"# <名字>的初始性格（后天培养，可以随相处慢慢变化）"。
- memoryRules（记忆规则，Markdown）：照下面例子的结构写，"什么算重要"按这个角色调整。
- lines（预设台词）：${Object.entries(LINE_KEYS).map(([k, v]) => `${k}=${v}`).join('，')}，每类 3–6 句；greet 分 ${Object.entries(GREET_KEYS).map(([k, v]) => `${k}=${v}`).join('、')}，每个 2 句；hourly 是整点报时，一句话，用 {h} 表示几点。台词都要是她的口吻，短，像聊天软件里发消息。
- style（英文外观描述，给绘图模型用）：只写她的完整外观（发型发色、眼睛、服装、配饰、身上的特征），一段英文。不要写画风、背景和姿势，这些另外加。
- id：英文小写字母、数字和连字符，像 my-char；name：她的名字；description：一句话介绍。

格式参考（只参考结构和写法，不要照抄内容）：
==== 人设例子 ====
${exampleOf('xiaoke', 'identity.md', 1600)}
==== 性格例子 ====
${exampleOf('xiaoke', 'personality.md', 1800)}
==== 记忆规则例子 ====
${exampleOf('dafeiyu', 'memory-rules.md', 1800)}`;

  function cleanText(r) {
    const lines = {};
    for (const k of Object.keys(LINE_KEYS)) lines[k] = strArr(r.lines && r.lines[k]);
    lines.greet = Object.fromEntries(Object.keys(GREET_KEYS).map(k => [k, strArr(r.lines && r.lines.greet && r.lines.greet[k])]));
    lines.hourly = String((r.lines && r.lines.hourly) || '{h} 点了');
    const style = String(r.style || '').trim().replace(OLD_BG, '').replace(/[.\s]+$/, '');
    return { id: String(r.id || ''), name: String(r.name || '').trim() || '新角色', description: String(r.description || '').trim(), identity: String(r.identity || '').trim(), personality: String(r.personality || '').trim(), memoryRules: String(r.memoryRules || '').trim(), style, lines };
  }

  // ---------- 画图 ----------
  const needImage = () => { if (!api.models.isSet('image')) throw new Error('还没设置绘图模型：右键她 → 设置 →「模型」里选一个能画图的连接'); };
  // 画一张：白底的去掉背景，存成 name.png。refs 是参考图的绝对路径
  async function draw(name, prompt, refs) {
    const raw = path.join(dir, `${name}-raw.png`), out = path.join(dir, `${name}.png`);
    await api.models.image({ prompt, refImages: refs, outPath: raw });
    if (hasTransparency(raw)) fs.renameSync(raw, out); else { removeWhiteBackground(raw, out); fs.rmSync(raw, { force: true }); }
    for (const f of fs.readdirSync(dir)) if (f.startsWith(name + '-raw')) fs.rmSync(path.join(dir, f), { force: true });
    return path.basename(out);
  }
  const stamp = () => now().toString(36);
  // preset 'pack'：从现有角色包改来的，沿用原包写好的画风（原包的 style 里已经带着画风）
  function artText() { const a = D.art || {}; if (a.preset === 'pack' && D.base) return ''; return a.preset === 'custom' ? String(a.custom || '').trim() || ART.watercolor.prompt : (ART[a.preset] || ART.watercolor).prompt; }
  const look = () => [artText(), `Character: ${D.text.style}`, BG].filter(Boolean).join('. ') + '.';
  const mainPrompt = () => `${look()} Expression and pose: ${MAIN.desc}.${D.source.ref ? ' Draw this exact character from the reference image, same design and colors.' : ''}`;
  const variantPrompt = v => `${look()} Expression and pose: ${v.prompt || v.name}. Keep exactly the same character design, outfit, colors and art style as the reference image.`;
  const rmFile = f => { if (f) fs.rmSync(path.join(dir, f), { force: true }); };
  // 用户自己的图：复制进草稿，白底的照样去背景
  function importImage(src, name) {
    const ext = path.extname(src).toLowerCase(), tmp = path.join(dir, `${name}-raw${ext || '.png'}`), out = path.join(dir, `${name}.png`);
    fs.copyFileSync(src, tmp);
    try { if (hasTransparency(tmp)) fs.copyFileSync(tmp, out); else removeWhiteBackground(tmp, out); } finally { fs.rmSync(tmp, { force: true }); }
    return path.basename(out);
  }
  async function drawVariant(v) {
    v.status = 'doing'; v.error = ''; push();
    try { const f = await draw(`${v.key}-${stamp()}`, variantPrompt(v), [path.join(dir, D.main)]); rmFile(v.file); v.file = f; v.status = 'done'; v.own = false; }
    catch (err) { v.status = 'failed'; v.error = err.message; throw err; }
    finally { save(); push(); }
  }
  const variant = key => { const v = D.variants.find(x => x.key === key); if (!v) throw new Error('没有这张差分'); return v; };

  // 差分提示词：AI 按角色写 n 条，用户检查修改后再画
  const V_SCHEMA = { type: 'object', properties: { variants: { type: 'array', items: { type: 'object', properties: { name: { type: 'string' }, prompt: { type: 'string' }, use: { type: 'string', enum: Object.keys(USES) } }, required: ['name', 'prompt', 'use'] } } }, required: ['variants'] };
  async function writeVariants(n) {
    const r = await llm({ label: '角色工坊 · 差分提示词', schema: V_SCHEMA, maxTokens: 6000,
      system: `你在角色工坊里给桌宠角色「${D.text.name}」写差分的提示词。主图是「${MAIN.name}」（${MAIN.desc}），差分就是照着主图画的同一个角色、不同表情和动作。
要 ${n} 个差分，每个：
- name：中文短名字（两三个字，比如 开心、犯困、害羞），不要和「${MAIN.name}」重复，彼此也不要重复
- prompt：英文，只写表情、动作、手势和小道具（比如 big bright smile, one hand waving），一两句话。不要写画风、外观和背景
- use：桌宠什么时候用这张：${Object.entries(USES).filter(([k]) => k).map(([k, v]) => `${k}=${v}`).join('，')}，都不合适就留空字符串
先覆盖 happy、think、sleep、drag（吃惊）、pat（害羞）、poke（生气或委屈）这几种（数量不够就挑最常用的），剩下的按她的性格挑最有她特色的表情。`,
      content: `【她的人设】\n${D.text.identity.slice(0, 3000)}\n\n【她的性格】\n${D.text.personality.slice(0, 3000)}` });
    const seen = new Set([MAIN.name]), out = [];
    for (const x of (r && r.variants) || []) {
      const name = String(x.name || '').trim().slice(0, 12); if (!name || seen.has(name)) continue; seen.add(name);
      out.push({ key: `v${stamp()}${out.length}`, name, prompt: String(x.prompt || '').trim(), use: USES[x.use] ? x.use : '', status: 'todo' });
      if (out.length >= n) break;
    }
    if (!out.length) throw new Error('模型没写出差分提示词，再试一次');
    for (const v of D.variants) rmFile(v.file);
    D.variants = out;
  }

  // ---------- 存成角色包 ----------
  function uniqueId(raw) {
    let id = String(raw || '').toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 32);
    if (!/^[a-z0-9]/.test(id)) id = 'char-' + stamp();
    const taken = new Set(api.pets.characters().map(c => c.id)), base = id;
    for (let i = 2; taken.has(id) || fs.existsSync(path.join(api.charactersDir, id)); i++) id = `${base}-${i}`;
    return id;
  }
  function writePack() {
    const T = D.text, id = uniqueId(T.id), dest = path.join(api.charactersDir, id), sp = path.join(dest, 'sprites');
    fs.mkdirSync(sp, { recursive: true });
    const moods = {}, done = [];
    const mainName0 = D.base ? D.base.mainName || MAIN.name : MAIN.name;
    fs.copyFileSync(path.join(dir, D.main), path.join(sp, '01_main.png')); moods[mainName0] = 'sprites/01_main.png';
    for (const v of D.variants) {
      if (!v.file || !fs.existsSync(path.join(dir, v.file)) || moods[v.name]) continue;
      const to = `${String(done.length + 2).padStart(2, '0')}_${v.key.replace(/[^\w-]/g, '')}.png`;
      fs.copyFileSync(path.join(dir, v.file), path.join(sp, to));
      moods[v.name] = `sprites/${to}`; done.push(v);
    }
    // 状态用哪张：差分上选的「用在」优先；从现有包改来的，没选的状态沿用原包的设定（那张图还在的话）
    const B = D.base, mainName = B ? B.mainName || MAIN.name : MAIN.name;
    const pick = s => (done.find(v => v.use === s) || (B && B.states && moods[B.states[s]] ? { name: B.states[s] } : { name: mainName })).name;
    const idleV = done.filter(v => v.use === 'idle').map(v => v.name);
    const L = licenseView(), lic = L.chosen;
    const meta = {
      id, name: T.name, version: '1.0.0', author: L.author, description: T.description, license: lic,
      identity: 'identity.md', personality: 'personality.md', memoryRules: 'memory-rules.md', lines: 'lines.json',
      reference: moods[mainName], style: look().replace(/\.$/, ''), moods,
      states: { ...Object.fromEntries(STATES.map(s => [s, s === 'idle' ? mainName : pick(s)])), idleVariants: idleV.length ? idleV : (B && B.idleVariants || []).filter(n => moods[n]) },
      madeWith: '角色工坊',
      ...(B ? { basedOn: { id: B.id, name: B.name, author: B.author, ...(B.credits ? { credits: B.credits } : {}), license: B.license || '' } } : {}),
    };
    fs.writeFileSync(path.join(dest, 'character.json'), JSON.stringify(meta, null, 2));
    fs.writeFileSync(path.join(dest, 'identity.md'), T.identity.trim() + '\n');
    fs.writeFileSync(path.join(dest, 'personality.md'), T.personality.trim() + '\n');
    fs.writeFileSync(path.join(dest, 'memory-rules.md'), T.memoryRules.trim() + '\n');
    fs.writeFileSync(path.join(dest, 'lines.json'), JSON.stringify({ ...((D.base && D.base.extraLines) || {}), ...T.lines }, null, 2));
    fs.writeFileSync(path.join(dest, 'LICENSE.md'), licenses.licenseText({ id: lic, name: T.name, author: L.author, custom: L.custom, basedOn: B ? meta.basedOn : null }));
    return { id, dir: dest, missing: D.variants.filter(v => !done.includes(v)).map(v => v.name) };
  }

  // ---------- 给窗口用的方法 ----------
  const open = () => { api.openWindow({ id: 'maker', page: 'maker.html', title: '角色工坊', width: 980, height: 760, minWidth: 560, minHeight: 520 }); };
  api.handle('open', () => { open(); return true; });
  api.handle('state', () => view());
  api.handle('reset', () => { if (busy) throw new Error('正在忙，先停下'); fs.rmSync(dir, { recursive: true, force: true }); fs.mkdirSync(dir, { recursive: true }); D = fresh(); error = ''; save(); push(); return view(); });
  api.handle('goto', step => { if (STEPS.includes(step) && reached(step)) { D.view = step; save(); push(); } return view(); });
  api.handle('setSource', ({ text } = {}) => { D.source.text = String(text ?? D.source.text).slice(0, 60000); save(); return view(); });
  // 加一个文字文件：窗口里拖进来的直接给内容，点按钮选的在这里读
  api.handle('addFile', async ({ name, content } = {}) => {
    if (content == null) {
      const p = await api.pickFile({ title: '选性格初稿 / 人物小志 / 经历', filters: [{ name: '文字文件', extensions: ['txt', 'md'] }] });
      if (!p) return view();
      if (fs.statSync(p).size > 400000) throw new Error('文件太大了（超过 400K），挑要紧的部分贴进来吧');
      name = path.basename(p); content = fs.readFileSync(p, 'utf8');
    }
    if (!/\.(txt|md)$/i.test(String(name || ''))) throw new Error('只能用 .txt 或 .md 文件');
    content = String(content).replace(/^﻿/, '').trim();
    D.source.text = [D.source.text.trim(), `【${name}】\n${content}`].filter(Boolean).join('\n\n').slice(0, 60000);
    D.source.files = [...new Set([...(D.source.files || []), name])];
    save(); return view();
  });
  // 参考图：点按钮选，或者窗口里拖进来（给 base64）
  api.handle('setRef', async ({ name, data } = {}) => {
    let src = null;
    if (data == null) { src = await api.pickFile({ title: '选一张参考图', filters: [{ name: '图片', extensions: ['png', 'jpg', 'jpeg', 'webp'] }] }); if (!src) return view(); name = path.basename(src); }
    const ext = (path.extname(String(name || '')).toLowerCase() || '.png');
    if (!['.png', '.jpg', '.jpeg', '.webp'].includes(ext)) throw new Error('参考图只能是 png、jpg 或 webp');
    rmFile(D.source.ref);
    const to = `ref-${stamp()}${ext}`;
    if (src) fs.copyFileSync(src, path.join(dir, to)); else fs.writeFileSync(path.join(dir, to), Buffer.from(String(data), 'base64'));
    D.source.ref = to; save(); return view();
  });
  api.handle('clearRef', () => { rmFile(D.source.ref); D.source.ref = null; save(); return view(); });

  api.handle('startInterview', () => job('ask', async () => {
    if (!D.source.text.trim() && !D.source.ref) throw new Error('先写几句素材，或者给一张参考图');
    if (!api.models.isSet('chat')) throw new Error('还没设置语言模型：右键她 → 设置 →「模型」');
    D.step = 'interview'; D.view = 'interview'; D.qa = []; D.question = null;
    await nextQuestion();
  }));
  api.handle('answer', ({ answer, skip } = {}) => job('ask', async () => {
    if (!D.question) return;
    const a = skip ? '（跳过，你来定）' : String(answer || '').trim();
    if (!a) throw new Error('写一下你的回答，或者点「跳过」');
    D.qa.push({ q: D.question.q, a }); D.question = null; save(); push();
    await nextQuestion();
  }));
  api.handle('generate', () => job('text', async () => {
    if (!api.models.isSet('chat')) throw new Error('还没设置语言模型');
    const r = await llm({ label: '角色工坊 · 写角色', schema: TEXT_SCHEMA, maxTokens: 16000,
      system: `你在角色工坊里根据用户的素材和问答，写一个桌宠角色包的文字部分。用户的原话优先，素材里没说、问答里也说"你来定"的，按角色气质合理补上，但不要编造和素材矛盾的东西。全部用中文写（style 用英文）。\n\n${FORMAT()}`,
      content: material() });
    D.text = cleanText(r || {}); D.question = null;
    D.step = STEPS.indexOf(D.step) < 2 ? 'text' : D.step; D.view = 'text';
  }));
  api.handle('setText', ({ field, value } = {}) => {
    if (!D.text) return view();
    if (field === 'lines') { const L = value || {}; D.text.lines = cleanText({ lines: L, style: D.text.style }).lines; }
    else if (['name', 'description', 'identity', 'personality', 'memoryRules', 'style', 'id'].includes(field)) D.text[field] = String(value ?? '');
    save(); return view();
  });
  api.handle('rewrite', ({ field, hint } = {}) => job('rewrite:' + field, async () => {
    if (!D.text) return;
    const isLines = field === 'lines';
    const schema = isLines ? { type: 'object', properties: { lines: LINES_SCHEMA }, required: ['lines'] } : { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] };
    const names = { identity: '人设', personality: '初始性格', memoryRules: '记忆规则', lines: '预设台词', style: '画风描述（英文）', description: '一句话介绍' };
    if (!names[field]) throw new Error('这一部分不能重写');
    const cur = isLines ? JSON.stringify(D.text.lines, null, 1) : D.text[field];
    const r = await llm({ label: '角色工坊 · 重写', schema, maxTokens: 12000,
      system: `你在角色工坊里改写桌宠角色「${D.text.name}」的「${names[field]}」。按用户的要求改，其他部分保持一致，不要和人设矛盾。\n\n${FORMAT()}`,
      content: `${material()}\n\n【这个角色的人设】\n${D.text.identity.slice(0, 4000)}\n\n【现在的${names[field]}】\n${cur}\n\n【用户的要求】\n${String(hint || '').trim() || '整体再写好一点'}` });
    if (isLines) D.text.lines = cleanText({ lines: r && r.lines, style: D.text.style }).lines;
    else { const t = String((r && r.text) || '').trim(); if (!t) throw new Error('模型没给出新内容'); D.text[field] = field === 'style' ? cleanText({ style: t }).style : t; }
  }));

  api.handle('drawMains', () => job('mains', async () => {
    if (!D.text) throw new Error('先生成文字部分');
    needImage();
    D.step = STEPS.indexOf(D.step) < 3 ? 'main' : D.step; D.view = 'main';
    const refs = D.source.ref ? [path.join(dir, D.source.ref)] : [];
    for (const f of D.mains) if (f !== D.main) rmFile(f);
    D.mains = D.main ? [D.main] : [];
    for (let i = 0; i < MAIN_COUNT; i++) {
      if (abort) break;
      progress = { done: i, total: MAIN_COUNT }; push();
      D.mains.push(await draw(`main-${stamp()}`, mainPrompt(), refs)); save(); push();
    }
  }));
  api.handle('pickMain', ({ file } = {}) => { if (D.mains.includes(file)) { D.main = file; save(); } return view(); });
  api.handle('ownMain', async () => {
    const p = await api.pickFile({ title: '选你自己的主图（透明 PNG 最好，白底也行）', filters: [{ name: '图片', extensions: ['png', 'jpg', 'jpeg', 'webp'] }] });
    if (!p) return view();
    const f = importImage(p, `main-${stamp()}`); D.mains.push(f); D.main = f;
    D.step = STEPS.indexOf(D.step) < 3 ? 'main' : D.step; D.view = 'main'; save(); return view();
  });
  // 画风：预设或自己写
  api.handle('setArt', ({ preset, custom } = {}) => {
    D.art = { ...(D.art || {}) };
    if (preset && (ART[preset] || preset === 'custom' || (preset === 'pack' && D.base))) D.art.preset = preset;
    if (custom != null) D.art.custom = String(custom).slice(0, 2000);
    save(); return view();
  });
  // 确认主图 → AI 写差分提示词（n 条），进「差分提示词」那一步给用户检查
  api.handle('writeVariants', ({ count } = {}) => job('prompts', async () => {
    if (!D.main) throw new Error('先挑一张主图');
    if (!api.models.isSet('chat')) throw new Error('还没设置语言模型');
    const n = Math.max(1, Math.min(MAX_VARIANTS, Math.round(+count || D.variantCount || DEFAULT_VARIANTS)));
    D.variantCount = n;
    await writeVariants(n);
    D.step = STEPS.indexOf(D.step) < 4 ? 'prompts' : D.step; D.view = 'prompts';
  }));
  api.handle('setCount', ({ count } = {}) => { D.variantCount = Math.max(1, Math.min(MAX_VARIANTS, Math.round(+count) || DEFAULT_VARIANTS)); save(); return view(); });
  api.handle('setVariant', ({ key, field, value } = {}) => {
    const v = variant(key);
    if (field === 'name') { const n = String(value || '').trim().slice(0, 12); if (n && n !== MAIN.name) v.name = n; }
    else if (field === 'prompt') v.prompt = String(value || '').slice(0, 1000);
    else if (field === 'use') v.use = USES[value] != null ? value : '';
    save(); return view();
  });
  api.handle('addVariant', () => {
    if (D.variants.length >= MAX_VARIANTS) throw new Error(`最多 ${MAX_VARIANTS} 张`);
    let i = D.variants.length + 1; while (D.variants.some(v => v.name === `差分${i}`)) i++;
    D.variants.push({ key: `v${stamp()}`, name: `差分${i}`, prompt: '', use: '', status: 'todo' }); save(); return view();
  });
  api.handle('removeVariant', ({ key } = {}) => { const v = variant(key); rmFile(v.file); D.variants = D.variants.filter(x => x !== v); save(); return view(); });
  // 照主图画差分（只画还没画好的；all: true 时全部重画）
  api.handle('drawSet', ({ all = false } = {}) => job('set', async () => {
    if (!D.main) throw new Error('先挑一张主图');
    if (!D.variants.length) throw new Error('还没有差分提示词');
    const empty = D.variants.find(v => !String(v.prompt || '').trim()); if (empty) throw new Error(`「${empty.name}」的提示词是空的`);
    needImage();
    D.step = STEPS.indexOf(D.step) < 5 ? 'sprites' : D.step; D.view = 'sprites';
    const todo = D.variants.filter(v => all || v.status !== 'done');
    let failed = 0;
    for (let i = 0; i < todo.length; i++) {
      if (abort) break;
      progress = { done: i, total: todo.length, name: todo[i].name }; push();
      try { await drawVariant(todo[i]); } catch { failed++; }
    }
    for (const v of D.variants) if (v.status === 'doing') v.status = 'todo';
    if (failed) throw new Error(`有 ${failed} 张没画成，可以单独重画`);
  }));
  api.handle('redraw', ({ key } = {}) => job('mood:' + key, async () => {
    const v = variant(key);
    if (!D.main) throw new Error('先挑一张主图');
    needImage(); await drawVariant(v);
  }));
  api.handle('ownMood', async ({ key } = {}) => {
    const v = variant(key);
    const p = await api.pickFile({ title: `选「${v.name}」用的图`, filters: [{ name: '图片', extensions: ['png', 'jpg', 'jpeg', 'webp'] }] });
    if (!p) return view();
    rmFile(v.file); v.file = importImage(p, `${key}-${stamp()}`); v.status = 'done'; v.own = true; v.error = '';
    save(); return view();
  });
  // ---------- 从现有角色包改（决策 #94） ----------
  // 把包里的文字和立绘拷进草稿：主图 = 包的参考图（没有就用待机那张），其余表情都变成「已画好」的差分，可以单张重画
  function remix(id) {
    if (busy) throw new Error('正在忙，先停下');
    const P = api.pets.packs.read(String(id || ''));
    fs.rmSync(dir, { recursive: true, force: true }); fs.mkdirSync(dir, { recursive: true });
    D = fresh(); error = '';
    const names = Object.keys(P.moods);
    const mainName = P.moods[P.reference] ? P.reference : P.moods[P.states.idle] ? P.states.idle : names[0];
    if (!mainName) throw new Error('这个角色包没有立绘');
    const copyIn = (src, name) => { const to = `${name}.png`; if (/\.png$/i.test(src)) fs.copyFileSync(src, path.join(dir, to)); else return importImage(src, name); return to; };
    D.main = copyIn(P.moods[mainName], `main-${stamp()}`); D.mains = [D.main];
    // 参考图也用这张：「再画一批主图」时照着原来的样子画
    D.source.ref = `ref-${stamp()}.png`; fs.copyFileSync(path.join(dir, D.main), path.join(dir, D.source.ref));
    const useOf = n => STATES.find(s => s !== 'idle' && P.states[s] === n) || ((P.states.idleVariants || []).includes(n) ? 'idle' : '');
    D.variants = names.filter(n => n !== mainName).map((n, i) => {   // 原包有多少张就拷多少张，不按上限截（上限只管新画的）
      const key = `p${stamp()}${i}`;
      return { key, name: n.slice(0, 12), prompt: '', use: useOf(n), status: 'done', own: true, fromPack: true, file: copyIn(P.moods[n], `${key}-${stamp()}`) };
    });
    D.variantCount = Math.max(1, D.variants.length);
    const known = new Set([...Object.keys(LINE_KEYS), 'greet', 'hourly']);
    D.base = { id: P.id, name: P.name, author: P.author, credits: P.credits || '', license: P.license, mainName: mainName.slice(0, 12), states: P.states, idleVariants: P.states.idleVariants || [],
      extraLines: Object.fromEntries(Object.entries(P.lines || {}).filter(([k]) => !known.has(k) && k !== '__proto__')) };
    D.text = { ...cleanText({ ...P, lines: P.lines }), id: P.id, name: P.name };
    D.text.style = String(P.style || '').replace(/,?\s*full body, standing, centered, plain pure white background\.?/i, '').replace(/[.\s]+$/, '');
    D.art = { preset: 'pack', custom: '' };
    D.source.text = `（从角色包「${P.name}」改来的）`;
    const allowed = licenses.allowedFor(P.license).allowed;
    D.license = { id: allowed.includes(P.license) ? P.license : allowed[0], author: prefs.author || '', custom: '' };
    D.step = 'sprites'; D.view = 'text';
    save(); push(); return view();
  }
  api.handle('remix', ({ id } = {}) => remix(id));
  // 从 AI大家族的角色包管理里点「微调成新角色」：先打开窗口再载入
  api.handle('remixOpen', ({ id } = {}) => { const r = remix(id); open(); return r; });
  // 差分提示词是空的（从现有包改来的那些）：让 AI 按表情名字补上，方便重画
  const FILL_SCHEMA = { type: 'object', properties: { prompts: { type: 'array', items: { type: 'object', properties: { name: { type: 'string' }, prompt: { type: 'string' } }, required: ['name', 'prompt'] } } }, required: ['prompts'] };
  api.handle('fillPrompts', () => job('prompts', async () => {
    if (!D.text) throw new Error('先生成文字部分');
    if (!api.models.isSet('chat')) throw new Error('还没设置语言模型');
    const empty = D.variants.filter(v => !String(v.prompt || '').trim()); if (!empty.length) return;
    const r = await llm({ label: '角色工坊 · 补提示词', schema: FILL_SCHEMA, maxTokens: 4000,
      system: `你在角色工坊里给桌宠角色「${D.text.name}」的表情差分写英文提示词。每个差分已经有中文名字，照名字写：只写表情、动作、手势和小道具，一两句英文，不写画风、外观和背景。每个名字都要写，name 原样返回。`,
      content: `【她的性格】\n${String(D.text.personality || '').slice(0, 2000)}\n\n【要写的差分】\n${empty.map(v => v.name).join('\n')}` });
    const got = new Map(((r && r.prompts) || []).map(x => [String(x.name || '').trim(), String(x.prompt || '').trim()]));
    for (const v of empty) if (got.get(v.name)) v.prompt = got.get(v.name).slice(0, 1000);
  }));
  // ---------- 公开协议 ----------
  function licenseView() {
    const B = D.base, rule = licenses.allowedFor(B ? B.license : null);
    const cur = D.license || {}, chosen = rule.allowed.includes(cur.id) || (cur.id === 'custom' && !B) ? cur.id : (rule.allowed.includes(licenses.DEFAULT) ? licenses.DEFAULT : rule.allowed[0]);
    const options = [...rule.allowed.map(id => ({ id, label: licenses.label(id), points: licenses.LICENSES[id].points, url: licenses.LICENSES[id].url || '' })), ...(B ? [] : [{ id: 'custom', label: '自己写', points: [], url: '' }])];
    return { chosen, author: String(cur.author ?? prefs.author ?? ''), custom: String(cur.custom || ''), options, note: rule.note, base: B ? { name: B.name, license: licenses.label(B.license) } : null };
  }
  api.handle('setLicense', ({ id, author, custom } = {}) => {
    D.license = { ...licenseView(), ...(D.license || {}) };
    if (id != null) D.license.id = String(id);
    if (author != null) { D.license.author = String(author).slice(0, 80); prefs.author = D.license.author; savePrefs(); }
    if (custom != null) D.license.custom = String(custom).slice(0, 4000);
    D.license = { id: D.license.id, author: D.license.author, custom: D.license.custom };
    save(); return view();
  });
  api.handle('stop', () => { abort = true; return true; });
  api.handle('save', () => {
    if (busy) throw new Error('正在忙，等一下');
    if (!D.text || !D.main) throw new Error('文字和主图都好了才能存');
    if (!String(D.text.identity).trim()) throw new Error('人设是空的');
    const r = writePack();
    D.saved = { ...r, at: now() }; D.step = 'saved'; D.view = 'saved'; save();
    api.refreshSettings(); push();
    return view();
  });
  api.handle('openSaved', () => { if (D.saved) api.openPath(D.saved.dir); return true; });
  // 投稿到工坊（决策 #82，设置里填了投稿页才有这个按钮）
  api.handle('submit', () => D.saved && D.text ? api.workshop.submit({ kind: 'character', id: D.saved.id, name: D.text.name, description: D.text.description, version: '1.0.0', file: D.saved.dir }) : false);

  api.addMenuItem({ label: '做新角色（角色工坊）', mainOnly: true, place: 'quick', order: 1, click: open });
};
