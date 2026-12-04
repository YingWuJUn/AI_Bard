// 角色工坊窗口
(() => {
  const call = (m, a) => window.pet.plugin.call('character-maker', m, a);
  const $ = id => document.getElementById(id);
  function h(tag, attrs = {}, ...kids) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v == null || v === false) continue;
      if (k.startsWith('on')) el.addEventListener(k.slice(2), v); else if (k === 'value') el.value = v; else el.setAttribute(k, v === true ? '' : v);
    }
    for (const c of kids.flat(3)) if (c != null && c !== false) el.append(c instanceof Node ? c : document.createTextNode(String(c)));
    return el;
  }
  // 说明收进感叹号，鼠标挪上去才显示（用户 2026-11-25）
  const I = t => h('span', { class: 'i', tabindex: '0', 'data-tip': t }, '!');
  const btn = (cls, label, fn, attrs = {}) => h('button', { type: 'button', class: cls, onclick: fn, ...attrs }, label);
  const STEPS = [['source', '1 素材'], ['interview', '2 问答'], ['text', '3 文字'], ['main', '4 主图'], ['prompts', '5 差分提示词'], ['sprites', '6 差分'], ['saved', '7 完成']];
  const ORDER = STEPS.map(s => s[0]);
  const BUSY = { ask: 'AI 在想下一个问题…', text: 'AI 在写人设、性格、记忆规则和台词…', mains: '在画主图…', prompts: 'AI 在写差分的提示词…', set: '在画差分…' };
  const TEXT_TABS = [['identity', '人设'], ['personality', '初始性格'], ['memoryRules', '记忆规则'], ['lines', '台词'], ['style', '外观（英文）']];
  let S = null, tab = 'identity', localErr = '', pending = false;

  // 调一个方法；出错就显示在页面上
  async function act(m, a) {
    localErr = '';
    try { const r = await call(m, a); if (r && r.draft) S = r; else if (r && r.ok === false && r.error) localErr = r.error; }
    catch (e) { localErr = String(e.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''); }
    if (!S || !S.busy) S = await call('state');
    render();
  }
  const editing = () => { const a = document.activeElement; return a && $('main').contains(a) && /^(TEXTAREA|INPUT)$/.test(a.tagName); };

  // 每一步是干什么的：显示在步骤条末尾的「!」里
  const INTRO = {
    source: () => '先给素材：性格初稿、人物小志、经历都行，也可以只给一张参考图。\n下一步 AI 会一个一个地问你没说清楚的地方，然后写出人设、性格、记忆规则和台词，再画主图和整套表情。\n做好的角色存成角色包，要用时去设置里换。',
    interview: () => `AI 一次问一个没说清楚的地方，最多 ${S.maxQ} 个。\n不想答的点「跳过」，它会自己定；觉得够了随时点「直接生成」。`,
    main: D => `挑一张当主图，差分都照它画。${D.source.ref ? '这批是照你的参考图画的。' : ''}\n都不满意就再画一批、换个画风，或者用你自己的图。`,
    prompts: D => `这是 AI 写的 ${D.variants.length} 张差分的提示词，都照主图「${S.mainName}」画。\n名字就是表情名（她聊天时会用），提示词用英文写表情和动作；「用在」决定桌宠什么时候换成这张。\n改好了再画。`,
    sprites: () => '每张都能单独重画，或者换成你自己的图。\n想改提示词就回「差分提示词」那一步改，再点重画。',
  };

  function render() {
    if (!S) return;
    if (editing()) { pending = true; return; }   // 正在打字时先不重画，离开输入框再画
    pending = false;
    const D = S.draft, view = D.view && ORDER.indexOf(D.view) <= ORDER.indexOf(D.step) ? D.view : D.step;
    $('title').textContent = D.text && D.text.name && view !== 'source' ? `角色工坊 · ${D.text.name}` : '角色工坊';
    $('reset').disabled = !!S.busy;
    $('steps').replaceChildren(...STEPS.map(([k, n]) => h('li', {}, btn('', n, () => act('goto', k), { 'aria-current': k === view ? 'step' : null, disabled: ORDER.indexOf(k) > ORDER.indexOf(D.step) || !!S.busy || (D.step === 'saved' && k !== 'saved') }))),
      ...(INTRO[view] ? [h('li', { id: 'stepInfo', style: 'display:flex;align-items:center' }, I(INTRO[view](D)))] : []));
    const body = ({ source, interview, text, main, prompts, sprites, saved })[view](D);
    const top = [];
    if (S.busy) {
      const p = S.progress, name = S.busy.startsWith('rewrite') ? 'AI 在重写…' : S.busy.startsWith('mood:') ? '在重画这一张…' : BUSY[S.busy] || '在忙…';
      top.push(h('div', { class: 'busy', role: 'status' }, h('span', { class: 'spin' }), h('span', { class: 'grow' }, name, p ? ` 第 ${p.done + 1} / ${p.total} 张${p.name ? `（${p.name}）` : ''}` : ''),
        ['mains', 'set'].includes(S.busy) ? btn('secondary', '画完这张就停', () => call('stop')) : null));
    }
    const err = localErr || S.error;
    if (err) top.push(h('div', { class: 'err', role: 'alert' }, err));
    $('main').replaceChildren(...[...top, ...body].flat(3).filter(x => x != null && x !== false));
  }

  // ---------- 1 素材 ----------
  function source(D) {
    const r = S.ready, ta = h('textarea', { id: 'srcText', 'aria-label': '素材', placeholder: '写下她的性格初稿、人物小志或者经历，多少都行。\n比如：她叫阿梨，是住在旧书店里的猫娘，说话慢吞吞的，喜欢下雨天……\n\n也可以把 .txt / .md 文件拖进来，或者只给一张参考图。', value: D.source.text,
      onchange: e => act('setSource', { text: e.target.value }) });
    const zone = h('div', { class: 'drop' }, ta);
    zone.addEventListener('dragover', e => { e.preventDefault(); zone.classList.add('over'); });
    zone.addEventListener('dragleave', () => zone.classList.remove('over'));
    zone.addEventListener('drop', async e => {
      e.preventDefault(); zone.classList.remove('over');
      await call('setSource', { text: ta.value });
      for (const f of e.dataTransfer.files) {
        if (/\.(txt|md)$/i.test(f.name)) await act('addFile', { name: f.name, content: await f.text() });
        else if (/\.(png|jpe?g|webp)$/i.test(f.name)) { const b = new Uint8Array(await f.arrayBuffer()); let s = ''; for (let i = 0; i < b.length; i += 32768) s += String.fromCharCode(...b.subarray(i, i + 32768)); await act('setRef', { name: f.name, data: btoa(s) }); }
        else { localErr = `「${f.name}」用不了：文字只认 .txt / .md，图片只认 png / jpg / webp`; render(); }
      }
    });
    const keep = async () => { await call('setSource', { text: $('srcText') ? $('srcText').value : D.source.text }); };
    return [
      h('section', { class: 'card' }, h('h2', {}, '文字素材'), zone,
        h('div', { class: 'row' }, btn('secondary', '选 .txt / .md 文件', async () => { await keep(); act('addFile', {}); }), D.source.files.length ? h('div', { class: 'chips' }, D.source.files.map(f => h('span', { class: 'chip' }, f))) : null)),
      h('section', { class: 'card' }, h('h2', {}, '参考图（可选）', I('有参考图的话 AI 会照着它画，外观也以它为准。')),
        h('div', { class: 'ref' }, D.refUrl ? h('img', { src: D.refUrl, alt: '参考图' }) : h('div', { class: 'muted' }, '没有参考图'),
          h('div', { class: 'row' }, btn('secondary', D.refUrl ? '换一张' : '选一张图', async () => { await keep(); act('setRef', {}); }), D.refUrl ? btn('quiet', '去掉', async () => { await keep(); act('clearRef'); }) : null))),
      remixCard(),
      r.chat ? null : h('div', { class: 'warn' }, '还没设置语言模型：右键她 → 设置 →「模型」先选一个。'),
      h('div', { class: 'row' },
        btn('primary', '下一步：AI 问几个问题', async () => { await keep(); act('startInterview'); }, { id: 'startInterview', disabled: !!S.busy || !r.chat }),
        btn('quiet', '不用问了，直接生成', async () => { await keep(); act('generate'); }, { id: 'skipInterview', disabled: !!S.busy || !r.chat })),
    ];
  }

  // 从已有的角色包改：选一个包当底子，文字和立绘都拷过来，改完存成新的角色包（原包不动）
  function remixCard() {
    if (!S.packs || !S.packs.length) return null;
    const sel = h('select', { id: 'remixPack', 'aria-label': '拿哪个角色包做底子' }, S.packs.map(p => h('option', { value: p.id }, `${p.name}（${p.id}）· ${p.licenseName}`)));
    return h('section', { class: 'card' }, h('h2', {}, '或者：从已有的角色改', I('拿一个现有的角色包做底子：人设、性格、台词和全部表情都拷过来，你可以改文字、让 AI 重写、单张重画表情差分，最后存成一个新的角色包。原来的包不会被改动。')),
      h('div', { class: 'row' }, sel, btn('secondary', '用她做底子', async () => {
        const D = S.draft;
        if (D.step !== 'saved' && (D.source.text || D.text) && !confirm('会清掉现在的草稿，用这个角色包重新开始。继续？')) return;
        tab = 'identity'; act('remix', { id: sel.value });
      }, { id: 'remix', disabled: !!S.busy })));
  }

  // ---------- 2 问答 ----------
  function interview(D) {
    const done = D.qa.map((x, i) => h('div', {}, h('div', { class: 'q' }, `${i + 1}. ${x.q}`), h('div', { class: 'a' }, x.a)));
    const out = [];
    if (done.length) out.push(h('section', { class: 'card qa' }, h('h2', {}, '已经问过的'), done));
    if (D.question) {
      const ans = h('textarea', { id: 'answer', rows: 3, 'aria-label': '你的回答', placeholder: '写你的回答，或者点上面的参考答案' });
      out.push(h('section', { class: 'card question' }, h('div', { class: 'q', id: 'question' }, D.question.q),
        D.question.options.length ? h('div', { class: 'row' }, D.question.options.map(o => btn('secondary opt', o, () => act('answer', { answer: o }), { disabled: !!S.busy }))) : null,
        ans, h('div', { class: 'row' }, btn('primary', '回答', () => act('answer', { answer: ans.value }), { id: 'sendAnswer', disabled: !!S.busy }), btn('quiet', '跳过这个问题', () => act('answer', { skip: true }), { id: 'skipQ', disabled: !!S.busy }))));
    } else if (!S.busy) out.push(h('section', { class: 'card' }, h('div', {}, D.qa.length ? '问完了，可以生成了。' : 'AI 觉得素材已经够清楚了，可以直接生成。')));
    out.push(h('div', { class: 'row' }, btn(D.question ? 'secondary' : 'primary', D.text ? '重新生成文字部分' : '直接生成', () => act('generate'), { id: 'generate', disabled: !!S.busy })));
    if (D.text) out.push(h('div', { class: 'muted' }, '已经生成过了，重新生成会覆盖「文字」那一步里的修改。'));   // ui-note: warn
    return out;
  }

  // ---------- 3 文字 ----------
  function text(D) {
    const T = D.text; if (!T) return [h('div', { class: 'muted' }, '还没生成')];
    const set = (field, value) => act('setText', { field, value });
    let editor;
    if (tab === 'lines') {
      const L = T.lines, areas = {};
      const collect = () => { const o = {}; for (const k of Object.keys(S.lineKeys)) o[k] = areas[k].value.split('\n'); o.greet = Object.fromEntries(Object.keys(S.greetKeys).map(k => [k, areas['greet.' + k].value.split('\n')])); o.hourly = areas.hourly.value; return o; };
      const ta = (k, label, val) => h('label', {}, label, areas[k] = h('textarea', { 'aria-label': label, value: (val || []).join('\n'), onchange: () => set('lines', collect()) }));
      editor = h('div', { class: 'lines' }, Object.entries(S.lineKeys).map(([k, n]) => ta(k, `${n}（${k}）`, L[k])), Object.entries(S.greetKeys).map(([k, n]) => ta('greet.' + k, `${n}打招呼`, L.greet[k])),
        h('label', {}, '整点报时（{h} 是几点）', areas.hourly = h('input', { value: L.hourly, 'aria-label': '整点报时', onchange: () => set('lines', collect()) })));
    } else editor = h('textarea', { class: 'edit', id: 'editText', 'aria-label': TEXT_TABS.find(t => t[0] === tab)[1], value: T[tab], onchange: e => set(tab, e.target.value) });
    const hint = h('input', { class: 'grow', id: 'hint', placeholder: '想怎么改？比如：说话再毒舌一点 / 加一个怕打雷的设定', 'aria-label': '改写要求' });
    return [
      D.base ? h('div', { class: 'note', id: 'remixNote' }, `这是从角色包「${D.base.name}」改来的。改好的会存成一个新的角色包，原包不动。记得改个名字，不然列表里会有两个「${D.base.name}」。`) : null,   // ui-note: warn
      h('section', { class: 'card' },
        h('div', { class: 'row' }, h('label', { class: 'muted' }, '名字'), h('input', { id: 'name', value: T.name, 'aria-label': '名字', onchange: e => set('name', e.target.value) }),
          h('label', { class: 'muted' }, '文件夹名（英文）'), h('input', { value: T.id, 'aria-label': '文件夹名', onchange: e => set('id', e.target.value) })),
        h('div', { class: 'row' }, h('label', { class: 'muted' }, '一句话介绍'), h('input', { class: 'grow', value: T.description, 'aria-label': '一句话介绍', onchange: e => set('description', e.target.value) }))),
      h('section', { class: 'card' },
        h('div', { class: 'tabs', role: 'tablist' }, TEXT_TABS.map(([k, n]) => btn('secondary', n, () => { tab = k; render(); }, { role: 'tab', 'aria-selected': String(k === tab) })), I(({ identity: '先天设定，以后永远不会被改。', personality: '后天培养的部分，以后她审视自身时可能申请修改，你批准才会变。', memoryRules: '记什么、不记什么。', lines: '每行一句。没接 AI 或者模型出错时她就说这些。', style: '给绘图模型看的外观描述（发型、眼睛、衣服、配饰），英文效果更好。画风在下一步选。' })[tab])),
        editor,
        h('div', { class: 'row' }, hint, btn('secondary', '让 AI 按要求重写这一部分', () => act('rewrite', { field: tab, hint: hint.value }), { id: 'rewrite', disabled: !!S.busy }))),
      artCard(D),
      S.ready.image ? null : h('div', { class: 'warn' }, '还没设置绘图模型：右键她 → 设置 →「模型」里选一个能画图的连接，再回来画图。也可以先「用我自己的图」。'),
      h('div', { class: 'row' }, btn('primary', `下一步：画 ${S.mainCount} 张主图让你挑（调用绘图模型 ${S.mainCount} 次）`, () => act('drawMains'), { id: 'drawMains', disabled: !!S.busy || !S.ready.image }),
        btn('quiet', '用我自己的图当主图', () => act('ownMain'), { disabled: !!S.busy })),
    ];
  }

  // ---------- 4 主图 ----------
  function main(D) {
    const pics = D.mainUrls.map(m => h('button', { type: 'button', class: 'pic', 'aria-pressed': String(m.file === D.main), 'aria-label': '选这张当主图', onclick: () => act('pickMain', { file: m.file }), disabled: !!S.busy }, h('img', { src: m.url, alt: '' }), m.file === D.main ? '✓ 主图' : '选这张'));
    const count = h('input', { type: 'number', class: 'num', id: 'count', min: 1, max: S.maxVariants, value: D.variantCount, 'aria-label': '差分数量', onchange: e => act('setCount', { count: e.target.value }) });
    return [
      pics.length ? h('div', { class: 'grid', id: 'mains' }, pics) : h('div', { class: 'muted' }, '还没有主图'),
      h('div', { class: 'row' }, btn('secondary', `再画一批（${S.mainCount} 次）`, () => act('drawMains'), { disabled: !!S.busy || !S.ready.image }), btn('quiet', '用我自己的图', () => act('ownMain'), { disabled: !!S.busy })),
      artCard(D),
      h('section', { class: 'card' }, h('h2', {}, '确认主图'),
        h('div', { class: 'row' }, h('label', { for: 'count' }, '要几张差分'), count, h('span', { class: 'muted' }, `张（1–${S.maxVariants}）`), I('AI 会按她的性格写好每张差分的提示词（表情、动作），你检查改好了再画。')),
        h('div', { class: 'row' }, btn('primary', D.variants.length ? '重新写差分提示词' : '确认主图，写差分提示词', async () => { await act('setCount', { count: count.value }); act('writeVariants', { count: count.value }); }, { id: 'confirmMain', disabled: !!S.busy || !D.main || !S.ready.chat }),
          D.variants.length ? btn('quiet', '去看差分提示词', () => act('goto', 'prompts')) : null)),
    ];
  }

  // 画风：预设或自己写（主图和差分都用它）
  function artCard(D) {
    const a = D.art || {}, sel = h('select', { id: 'artPreset', 'aria-label': '画风', onchange: e => act('setArt', { preset: e.target.value }) },
      D.base ? h('option', { value: 'pack', selected: a.preset === 'pack' ? true : null }, '沿用原角色包的画风') : null, Object.entries(S.art).map(([k, n]) => h('option', { value: k, selected: a.preset === k ? true : null }, n)), h('option', { value: 'custom', selected: a.preset === 'custom' ? true : null }, '自己写…'));
    return h('section', { class: 'card' }, h('h2', {}, '画风', I('主图和差分都用这个画风。背景都会做成透明的。')),
      h('div', { class: 'row' }, sel),
      a.preset === 'custom' ? h('textarea', { id: 'artCustom', rows: 3, 'aria-label': '自己写画风', placeholder: '用英文写效果更好，比如：thick oil painting, chibi, warm colors', value: a.custom || '', onchange: e => act('setArt', { custom: e.target.value }) })
        : h('div', { class: 'help' }, a.preset === 'pack' && D.base ? '画风已经写在「外观（英文）」里了，重画时照原包的样子画。' : S.artPrompt));   // ui-note: status
  }

  // ---------- 5 差分提示词 ----------
  function prompts(D) {
    const cards = D.variants.map((v, i) => h('div', { class: 'card vp', 'data-key': v.key },
      h('div', { class: 'row' }, h('b', {}, `${i + 1}.`), h('input', { value: v.name, 'aria-label': `第 ${i + 1} 张的名字`, onchange: e => act('setVariant', { key: v.key, field: 'name', value: e.target.value }) }),
        h('select', { 'aria-label': `第 ${i + 1} 张什么时候用`, onchange: e => act('setVariant', { key: v.key, field: 'use', value: e.target.value }) }, Object.entries(S.uses).map(([k, n]) => h('option', { value: k, selected: v.use === k ? true : null }, k ? `用在：${n}` : n))),
        h('span', { class: 'grow' }), v.status === 'done' ? h('span', { class: 'muted' }, '已画') : null, btn('quiet', '删掉', () => act('removeVariant', { key: v.key }), { disabled: !!S.busy })),
      h('textarea', { class: 'prompt', rows: 2, 'aria-label': `第 ${i + 1} 张的提示词`, placeholder: '英文写表情和动作，比如 big bright smile, one hand waving', value: v.prompt, onchange: e => act('setVariant', { key: v.key, field: 'prompt', value: e.target.value }) })));
    const todo = D.variants.filter(v => v.status !== 'done').length;
    return [
      h('div', { id: 'prompts', style: 'display:grid;gap:10px' }, cards),
      D.variants.some(v => !String(v.prompt || '').trim()) ? h('div', { class: 'row' }, h('span', { class: 'muted grow' }, '有几张还没有提示词（重画时只按名字画）。'),   // ui-note: status
        btn('secondary', '让 AI 补上空着的提示词', () => act('fillPrompts'), { id: 'fillPrompts', disabled: !!S.busy || !S.ready.chat })) : null,
      h('div', { class: 'row' }, btn('secondary', '加一张', () => act('addVariant'), { id: 'addVariant', disabled: !!S.busy || D.variants.length >= S.maxVariants }), btn('quiet', '回主图，重新写提示词', () => act('goto', 'main'), { disabled: !!S.busy })),
      S.ready.image ? null : h('div', { class: 'warn' }, '还没设置绘图模型：右键她 → 设置 →「模型」里选一个能画图的连接。'),
      h('div', { class: 'row' }, btn('primary', todo ? `确认，开始画（调用绘图模型 ${todo} 次）` : '都画好了，去看差分', () => todo ? act('drawSet', {}) : act('goto', 'sprites'), { id: 'drawSet', disabled: !!S.busy || !D.variants.length || (todo && !S.ready.image) })),
    ];
  }

  // ---------- 6 差分 ----------
  function sprites(D) {
    const todo = D.variants.filter(v => v.status !== 'done').length;
    const cards = [h('div', { class: 'pic' }, D.mainUrl ? h('img', { src: D.mainUrl, alt: S.mainName }) : h('div', { class: 'ph' }, '没有主图'), h('b', {}, `${S.mainName}（主图）`), btn('quiet', '换主图', () => act('goto', 'main'), { disabled: !!S.busy }))]
      .concat(D.variants.map(v => h('div', { class: 'pic', 'data-key': v.key }, v.url && v.status !== 'doing' ? h('img', { src: v.url, alt: v.name }) : h('div', { class: 'ph' }, v.status === 'doing' ? '在画…' : v.status === 'failed' ? '没画成' : '还没画'),
        h('b', { title: v.prompt }, v.name), v.use ? h('small', { class: 'muted' }, `用在：${S.uses[v.use]}`) : null, v.status === 'failed' ? h('div', { class: 'err', title: v.error || '' }, (v.error || '').slice(0, 40)) : null,
        h('div', { class: 'row', style: 'justify-content:center' }, btn('secondary redraw', '重画', () => act('redraw', { key: v.key }), { disabled: !!S.busy || !S.ready.image }), btn('quiet', '换成我的图', () => act('ownMood', { key: v.key }), { disabled: !!S.busy })))));
    return [
      h('div', { class: 'grid', id: 'sprites' }, cards),
      h('div', { class: 'row' }, todo ? btn('secondary', `画还没画好的（${todo} 次）`, () => act('drawSet', {}), { disabled: !!S.busy || !S.ready.image }) : null,
        btn('quiet', `全部重画（${D.variants.length} 次）`, () => act('drawSet', { all: true }), { disabled: !!S.busy || !S.ready.image || !D.variants.length }), btn('quiet', '改提示词', () => act('goto', 'prompts'), { disabled: !!S.busy })),
      todo ? h('div', { class: 'warn' }, `还有 ${todo} 张没画好。现在存的话，没画的就先不放进角色包。`) : null,
      licenseCard(),
      h('div', { class: 'row' }, btn('primary', '存成角色包', () => act('save'), { id: 'save', disabled: !!S.busy || !D.main })),
    ];
  }

  // 公开协议：存包时写进 character.json 和 LICENSE.md。改编别人的包时只列能选的
  function licenseCard() {
    const L = S.license, cur = L.options.find(o => o.id === L.chosen) || L.options[0];
    const sel = h('select', { id: 'license', 'aria-label': '协议', onchange: e => act('setLicense', { id: e.target.value }) }, L.options.map(o => h('option', { value: o.id, selected: o.id === L.chosen ? true : null }, o.label)));
    return h('section', { class: 'card' }, h('h2', {}, '公开协议', I('别人拿到这个角色包能怎么用。会写进角色包的 LICENSE.md，分享、投稿时一起带走。')),
      h('div', { class: 'row' }, h('label', { class: 'muted', for: 'author' }, '作者'), h('input', { id: 'author', value: L.author, placeholder: '署名，比如你的网名', onchange: e => act('setLicense', { author: e.target.value }) }),
        h('label', { class: 'muted', for: 'license' }, '协议'), sel),
      L.note ? h('div', { class: 'warn' }, L.note) : null,
      cur && cur.points.length ? h('ul', { class: 'help', style: 'margin:0;padding-left:1.2em' }, cur.points.map(p => h('li', {}, p))) : null,
      cur && cur.id === 'custom' ? h('textarea', { id: 'licenseCustom', rows: 3, 'aria-label': '自己写授权说明', placeholder: '比如：可以自己用、可以截图分享，不要改了再发布', value: L.custom, onchange: e => act('setLicense', { custom: e.target.value }) }) : null);
  }

  // ---------- 7 完成 ----------
  function saved(D) {
    const s = D.saved || {};
    return [h('section', { class: 'card' }, h('h2', { id: 'savedTitle' }, `「${D.text.name}」做好了`),
      h('p', { style: 'margin:0' }, `已经存成角色包「${s.id}」。想用她：右键桌宠 → 设置 →「角色与记忆」里换角色包；或者在「AI大家族」里新建一个桌宠，角色包选她。`),
      h('div', { class: 'muted' }, `协议：${(S.license.options.find(o => o.id === S.license.chosen) || {}).label || ''}（写在角色包的 LICENSE.md 里）`),   // ui-note: status
      s.missing && s.missing.length ? h('div', { class: 'muted' }, `这几张没画，没放进角色包：${s.missing.join('、')}。用到的地方先用主图代替。`) : null,   // ui-note: warn
      h('div', { class: 'row' }, btn('secondary', '打开角色包文件夹', () => call('openSaved')), S.workshop ? btn('secondary', '投稿到工坊', () => call('submit'), { id: 'submit' }) : null,
        S.workshop ? I('投稿会打开工坊的投稿页（标题和介绍已经填好）和角色包文件夹。\n把角色包打成 zip 拖进投稿页提交，审核通过后别人就能下载。') : null, btn('quiet', '再做一个新角色', resetAll)))];
  }

  async function resetAll() {
    const D = S && S.draft;
    if (D && D.step !== 'saved' && (D.source.text || D.text) && !confirm('清掉现在的草稿，从头做一个新角色？')) return;
    tab = 'identity'; act('reset');
  }
  $('reset').onclick = resetAll;
  document.addEventListener('focusout', () => setTimeout(() => { if (pending) render(); }, 0));
  window.pet.on('plugin:maker', s => { S = s; render(); });
  call('state').then(s => { S = s; render(); });
})();
