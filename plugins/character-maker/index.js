// 角色工坊：做新角色包（决策 #81）。
// 流程：素材（文字初稿 / 人物小志 / 经历，或 .txt .md 文件；可选一张参考图）→ AI 一问一答问清模糊的地方 →
// 生成人设、性格、记忆规则、台词（都能改、能让 AI 重写）→ 先画 3–4 张主图挑一张 → 照主图画整套表情（可单张重画或换图）→ 存成角色包。
// 做完只存成角色包，不自动换主角色、不加进 AI大家族。草稿存在插件数据文件夹，关掉窗口下次接着做。
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');
const { removeWhiteBackground, hasTransparency } = require('../../src/core/imagetools');

const MAX_Q = 8, MAIN_COUNT = 4;
const LINE_KEYS = { click: '被点了一下', idle: '待机时自言自语', drag: '被拎起来', drop: '被放下', wake: '睡醒', sleep: '要睡了', thinking: '正在想回答', error: '模型出错', sit: '提醒用户别坐太久', pat: '被摸头', poke: '被连戳好几下' };
const GREET_KEYS = { morning: '早上', noon: '中午', evening: '傍晚', night: '深夜' };
// 整套表情：第一个就是主图（平静微笑），其余照主图画
const EXPR = [
  { key: 'calm', name: '平静微笑', desc: 'gentle calm smile, standing relaxed, facing the viewer' },
  { key: 'happy', name: '开心', desc: 'very happy, big bright smile, eyes curved with joy, one hand raised' },
  { key: 'think', name: '思考', desc: 'thinking, finger on chin, eyes looking up' },
  { key: 'sleepy', name: '犯困', desc: 'sleepy, half-closed eyes, yawning, rubbing one eye' },
  { key: 'surprised', name: '惊讶', desc: 'surprised, wide eyes, small open mouth, both hands up' },
  { key: 'angry', name: '生气', desc: 'angry pout, puffed cheeks, hands on hips' },
  { key: 'proud', name: '得意', desc: 'proud smug grin, chest out, eyes half-closed' },
  { key: 'shy', name: '害羞', desc: 'shy, blushing cheeks, looking aside, hands together' },
  { key: 'teary', name: '委屈', desc: 'teary eyes, about to cry, trembling lips' },
  { key: 'puzzled', name: '疑惑', desc: 'puzzled, head tilted, one eyebrow raised' },
  { key: 'serious', name: '认真', desc: 'serious determined face, one fist clenched' },
  { key: 'laugh', name: '大笑', desc: 'laughing hard, mouth wide open, eyes closed' },
];
const STATES = { idle: 'calm', happy: 'happy', talk: 'calm', think: 'think', drag: 'surprised', sleep: 'sleepy', pat: 'shy', poke: 'angry' };
const IDLE_VARIANTS = ['think', 'puzzled', 'proud'];
const BG = 'full body, standing, centered, plain pure white background';
const STEPS = ['source', 'interview', 'text', 'main', 'sprites', 'saved'];

const now = () => Date.now();
const fresh = () => ({ step: 'source', source: { text: '', files: [], ref: null }, qa: [], question: null, text: null, mains: [], main: null, moods: {}, saved: null, created: now() });
const strArr = v => (Array.isArray(v) ? v.map(x => String(x).trim()).filter(Boolean) : String(v || '').split('\n').map(x => x.trim()).filter(Boolean));

module.exports = function activate(api) {
  const dir = path.join(api.dataDir, 'draft'), file = path.join(api.dataDir, 'draft.json');
  fs.mkdirSync(dir, { recursive: true });
  let D = fresh(); try { D = { ...D, ...JSON.parse(fs.readFileSync(file, 'utf8')) }; } catch {}
  let busy = null, progress = null, abort = false, error = '';
  const save = () => { const t = file + '.tmp'; fs.writeFileSync(t, JSON.stringify(D, null, 1)); fs.renameSync(t, file); };
  const url = f => { if (!f) return null; const p = path.join(dir, f); return fs.existsSync(p) ? pathToFileURL(p).href + '?v=' + (fs.statSync(p).mtimeMs | 0) : null; };
  const reached = s => STEPS.indexOf(D.step) >= STEPS.indexOf(s);

  function view() {
    return {
      draft: { ...D, refUrl: url(D.source.ref), mainUrls: D.mains.map(f => ({ file: f, url: url(f) })), mainUrl: url(D.main),
        moodUrls: Object.fromEntries(EXPR.map(e => { const m = D.moods[e.key] || {}; return [e.key, { ...m, url: url(m.file) }]; })) },
      busy, progress, error, expr: EXPR, lineKeys: LINE_KEYS, greetKeys: GREET_KEYS, maxQ: MAX_Q, mainCount: MAIN_COUNT,
      ready: { chat: api.models.isSet('chat'), image: api.models.isSet('image') }, workshop: api.workshop.enabled(),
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
  async function llm({ system, content, schema, label }) {
    const img = refImage(), base = { system, messages: [{ role: 'user', content }], schema, label: label || '角色工坊' };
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

  const exampleOf = (id, f, n) => { try { return fs.readFileSync(path.join(__dirname, '..', '..', 'characters', id, f), 'utf8').slice(0, n); } catch { return ''; } };
  const LINES_SCHEMA = { type: 'object', properties: { ...Object.fromEntries(Object.keys(LINE_KEYS).map(k => [k, { type: 'array', items: { type: 'string' } }])), greet: { type: 'object', properties: Object.fromEntries(Object.keys(GREET_KEYS).map(k => [k, { type: 'array', items: { type: 'string' } }])) }, hourly: { type: 'string' } }, required: [...Object.keys(LINE_KEYS), 'greet', 'hourly'] };
  const TEXT_SCHEMA = { type: 'object', properties: { id: { type: 'string' }, name: { type: 'string' }, description: { type: 'string' }, identity: { type: 'string' }, personality: { type: 'string' }, memoryRules: { type: 'string' }, style: { type: 'string' }, lines: LINES_SCHEMA }, required: ['id', 'name', 'description', 'identity', 'personality', 'memoryRules', 'style', 'lines'] };
  const FORMAT = () => `角色包的几部分：
- identity（人设，Markdown）：先天设定，以后永远不改：名字、身份来历、外观、和用户的关系、底线（不编造事实、不做的事）。开头一行写"# <名字>的人设（先天设定，永远不变）"。
- personality（初始性格，Markdown）：后天培养、以后可以随相处变化的部分：性格、说话方式（句子长短、语气词、口头禅、黑名单）、桌宠习惯、两三段"语气参考"对话。开头写"# <名字>的初始性格（后天培养，可以随相处慢慢变化）"。
- memoryRules（记忆规则，Markdown）：照下面例子的结构写，"什么算重要"按这个角色调整。
- lines（预设台词）：${Object.entries(LINE_KEYS).map(([k, v]) => `${k}=${v}`).join('，')}，每类 3–6 句；greet 分 ${Object.entries(GREET_KEYS).map(([k, v]) => `${k}=${v}`).join('、')}，每个 2 句；hourly 是整点报时，一句话，用 {h} 表示几点。台词都要是她的口吻，短，像聊天软件里发消息。
- style（英文画风描述，给绘图模型用）：画风 + 她的完整外观（发型发色、眼睛、服装、配饰、身上的特征），一段英文。素材没说画风就用 soft anime chibi illustration (Q-version, about 2.5 heads tall)。结尾必须是 "${BG}"。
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
    let style = String(r.style || '').trim();
    if (!/white background/i.test(style)) style = (style ? style.replace(/[.\s]+$/, '') + ', ' : '') + BG;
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
  const mainPrompt = () => `${D.text.style}. Expression and pose: ${EXPR[0].desc}.${D.source.ref ? ' Draw this exact character from the reference image, same design and colors.' : ''}`;
  const moodPrompt = e => `${D.text.style}. Expression and pose: ${e.desc}. Keep the same character design as the reference image.`;
  const rmFile = f => { if (f) fs.rmSync(path.join(dir, f), { force: true }); };
  // 用户自己的图：复制进草稿，白底的照样去背景
  function importImage(src, name) {
    const ext = path.extname(src).toLowerCase(), tmp = path.join(dir, `${name}-raw${ext || '.png'}`), out = path.join(dir, `${name}.png`);
    fs.copyFileSync(src, tmp);
    try { if (hasTransparency(tmp)) fs.copyFileSync(tmp, out); else removeWhiteBackground(tmp, out); } finally { fs.rmSync(tmp, { force: true }); }
    return path.basename(out);
  }
  async function drawMood(e) {
    const m = D.moods[e.key] = { ...(D.moods[e.key] || {}), status: 'doing', error: '' }; push();
    try { const f = await draw(`${e.key}-${stamp()}`, moodPrompt(e), [path.join(dir, D.main)]); rmFile(m.file); m.file = f; m.status = 'done'; m.own = false; }
    catch (err) { m.status = 'failed'; m.error = err.message; throw err; }
    finally { save(); push(); }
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
    const moods = {}, got = new Set();
    EXPR.forEach((e, i) => {
      const f = e.key === 'calm' ? D.main : (D.moods[e.key] || {}).file;
      if (!f || !fs.existsSync(path.join(dir, f))) return;
      const to = `${String(i + 1).padStart(2, '0')}_${e.key}.png`;
      fs.copyFileSync(path.join(dir, f), path.join(sp, to));
      moods[e.name] = `sprites/${to}`; got.add(e.key);
    });
    const nameOf = k => EXPR.find(e => e.key === (got.has(k) ? k : 'calm')).name;
    const meta = {
      id, name: T.name, version: '1.0.0', author: '', description: T.description,
      identity: 'identity.md', personality: 'personality.md', memoryRules: 'memory-rules.md', lines: 'lines.json',
      reference: moods[EXPR[0].name], style: T.style, moods,
      states: { ...Object.fromEntries(Object.entries(STATES).map(([s, k]) => [s, nameOf(k)])), idleVariants: [...new Set(IDLE_VARIANTS.filter(k => got.has(k)).map(nameOf))] },
      madeWith: '角色工坊',
    };
    fs.writeFileSync(path.join(dest, 'character.json'), JSON.stringify(meta, null, 2));
    fs.writeFileSync(path.join(dest, 'identity.md'), T.identity.trim() + '\n');
    fs.writeFileSync(path.join(dest, 'personality.md'), T.personality.trim() + '\n');
    fs.writeFileSync(path.join(dest, 'memory-rules.md'), T.memoryRules.trim() + '\n');
    fs.writeFileSync(path.join(dest, 'lines.json'), JSON.stringify(T.lines, null, 2));
    return { id, dir: dest, missing: EXPR.filter(e => !got.has(e.key)).map(e => e.name) };
  }

  // ---------- 给窗口用的方法 ----------
  const open = () => { api.openWindow({ id: 'maker', page: 'maker.html', title: '角色工坊', width: 980, height: 760, minWidth: 560, minHeight: 520 }); };
  api.handle('open', () => { open(); return true; });
  api.handle('state', () => view());
  api.handle('reset', () => { if (busy) throw new Error('正在忙，先停下'); fs.rmSync(dir, { recursive: true, force: true }); fs.mkdirSync(dir, { recursive: true }); D = fresh(); error = ''; save(); push(); return view(); });
  api.handle('goto', step => { if (STEPS.includes(step) && reached(step)) { D.view = step; save(); } return view(); });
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
    const r = await llm({ label: '角色工坊 · 写角色', schema: TEXT_SCHEMA,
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
    const r = await llm({ label: '角色工坊 · 重写', schema,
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
  // 照主图画整套表情（只画还没画好的；all: true 时全部重画）
  api.handle('drawSet', ({ all = false } = {}) => job('set', async () => {
    if (!D.main) throw new Error('先挑一张主图');
    needImage();
    D.step = STEPS.indexOf(D.step) < 4 ? 'sprites' : D.step; D.view = 'sprites';
    const todo = EXPR.slice(1).filter(e => all || (D.moods[e.key] || {}).status !== 'done');
    let failed = 0;
    for (let i = 0; i < todo.length; i++) {
      if (abort) break;
      progress = { done: i, total: todo.length, name: todo[i].name }; push();
      try { await drawMood(todo[i]); } catch { failed++; }
    }
    for (const e of EXPR.slice(1)) if ((D.moods[e.key] || {}).status === 'doing') D.moods[e.key].status = 'todo';
    if (failed) throw new Error(`有 ${failed} 张没画成，可以单独重画`);
  }));
  api.handle('redraw', ({ key } = {}) => job('mood:' + key, async () => {
    const e = EXPR.find(x => x.key === key); if (!e || e.key === 'calm') throw new Error('没有这个表情');
    if (!D.main) throw new Error('先挑一张主图');
    needImage(); await drawMood(e);
  }));
  api.handle('ownMood', async ({ key } = {}) => {
    const e = EXPR.find(x => x.key === key); if (!e || e.key === 'calm') throw new Error('没有这个表情');
    const p = await api.pickFile({ title: `选「${e.name}」用的图`, filters: [{ name: '图片', extensions: ['png', 'jpg', 'jpeg', 'webp'] }] });
    if (!p) return view();
    const m = D.moods[key] = D.moods[key] || {}; rmFile(m.file);
    m.file = importImage(p, `${key}-${stamp()}`); m.status = 'done'; m.own = true; m.error = '';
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

  api.addMenuItem({ label: '做新角色（角色工坊）', mainOnly: true, click: open });
};
