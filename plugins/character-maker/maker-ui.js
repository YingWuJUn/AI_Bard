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
  const btn = (cls, label, fn, attrs = {}) => h('button', { type: 'button', class: cls, onclick: fn, ...attrs }, label);
  const STEPS = [['source', '1 素材'], ['interview', '2 问答'], ['text', '3 文字'], ['main', '4 主图'], ['sprites', '5 表情'], ['saved', '6 完成']];
  const ORDER = STEPS.map(s => s[0]);
  const BUSY = { ask: 'AI 在想下一个问题…', text: 'AI 在写人设、性格、记忆规则和台词…', mains: '在画主图…', set: '在画整套表情…' };
  const TEXT_TABS = [['identity', '人设'], ['personality', '初始性格'], ['memoryRules', '记忆规则'], ['lines', '台词'], ['style', '画风（英文）']];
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

  function render() {
    if (!S) return;
    if (editing()) { pending = true; return; }   // 正在打字时先不重画，离开输入框再画
    pending = false;
    const D = S.draft, view = D.view && ORDER.indexOf(D.view) <= ORDER.indexOf(D.step) ? D.view : D.step;
    $('title').textContent = D.text && D.text.name && view !== 'source' ? `角色工坊 · ${D.text.name}` : '角色工坊';
    $('reset').disabled = !!S.busy;
    $('steps').replaceChildren(...STEPS.map(([k, n]) => h('li', {}, btn('', n, () => act('goto', k), { 'aria-current': k === view ? 'step' : null, disabled: ORDER.indexOf(k) > ORDER.indexOf(D.step) || !!S.busy || (D.step === 'saved' && k !== 'saved') }))));
    const body = ({ source, interview, text, main, sprites, saved })[view](D);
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
      h('p', { class: 'muted', style: 'margin:0' }, '先给素材：性格初稿、人物小志、经历都行，也可以只给一张参考图。下一步 AI 会一个一个地问你没说清楚的地方，然后写出人设、性格、记忆规则和台词，再画主图和整套表情。做好的角色存成角色包，要用时去设置里换。'),
      h('section', { class: 'card' }, h('h2', {}, '文字素材'), zone,
        h('div', { class: 'row' }, btn('secondary', '选 .txt / .md 文件', async () => { await keep(); act('addFile', {}); }), D.source.files.length ? h('div', { class: 'chips' }, D.source.files.map(f => h('span', { class: 'chip' }, f))) : null)),
      h('section', { class: 'card' }, h('h2', {}, '参考图（可选）'),
        h('div', { class: 'ref' }, D.refUrl ? h('img', { src: D.refUrl, alt: '参考图' }) : h('div', { class: 'muted' }, '没有参考图。有的话 AI 会照着它画，外观也以它为准。'),
          h('div', { class: 'row' }, btn('secondary', D.refUrl ? '换一张' : '选一张图', async () => { await keep(); act('setRef', {}); }), D.refUrl ? btn('quiet', '去掉', async () => { await keep(); act('clearRef'); }) : null))),
      r.chat ? null : h('div', { class: 'warn' }, '还没设置语言模型：右键她 → 设置 →「模型」先选一个。'),
      h('div', { class: 'row' },
        btn('primary', '下一步：AI 问几个问题', async () => { await keep(); act('startInterview'); }, { id: 'startInterview', disabled: !!S.busy || !r.chat }),
        btn('quiet', '不用问了，直接生成', async () => { await keep(); act('generate'); }, { id: 'skipInterview', disabled: !!S.busy || !r.chat })),
    ];
  }

  // ---------- 2 问答 ----------
  function interview(D) {
    const done = D.qa.map((x, i) => h('div', {}, h('div', { class: 'q' }, `${i + 1}. ${x.q}`), h('div', { class: 'a' }, x.a)));
    const out = [h('p', { class: 'muted', style: 'margin:0' }, `AI 一次问一个没说清楚的地方，最多 ${S.maxQ} 个。不想答的点「跳过」，它会自己定；觉得够了随时点「直接生成」。`)];
    if (done.length) out.push(h('section', { class: 'card qa' }, h('h2', {}, '已经问过的'), done));
    if (D.question) {
      const ans = h('textarea', { id: 'answer', rows: 3, 'aria-label': '你的回答', placeholder: '写你的回答，或者点上面的参考答案' });
      out.push(h('section', { class: 'card question' }, h('div', { class: 'q', id: 'question' }, D.question.q),
        D.question.options.length ? h('div', { class: 'row' }, D.question.options.map(o => btn('secondary opt', o, () => act('answer', { answer: o }), { disabled: !!S.busy }))) : null,
        ans, h('div', { class: 'row' }, btn('primary', '回答', () => act('answer', { answer: ans.value }), { id: 'sendAnswer', disabled: !!S.busy }), btn('quiet', '跳过这个问题', () => act('answer', { skip: true }), { id: 'skipQ', disabled: !!S.busy }))));
    } else if (!S.busy) out.push(h('section', { class: 'card' }, h('div', {}, D.qa.length ? '问完了，可以生成了。' : 'AI 觉得素材已经够清楚了，可以直接生成。')));
    out.push(h('div', { class: 'row' }, btn(D.question ? 'secondary' : 'primary', D.text ? '重新生成文字部分' : '直接生成', () => act('generate'), { id: 'generate', disabled: !!S.busy })));
    if (D.text) out.push(h('div', { class: 'muted' }, '已经生成过了，重新生成会覆盖「文字」那一步里的修改。'));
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
      h('section', { class: 'card' },
        h('div', { class: 'row' }, h('label', { class: 'muted' }, '名字'), h('input', { id: 'name', value: T.name, 'aria-label': '名字', onchange: e => set('name', e.target.value) }),
          h('label', { class: 'muted' }, '文件夹名（英文）'), h('input', { value: T.id, 'aria-label': '文件夹名', onchange: e => set('id', e.target.value) })),
        h('div', { class: 'row' }, h('label', { class: 'muted' }, '一句话介绍'), h('input', { class: 'grow', value: T.description, 'aria-label': '一句话介绍', onchange: e => set('description', e.target.value) }))),
      h('section', { class: 'card' },
        h('div', { class: 'tabs', role: 'tablist' }, TEXT_TABS.map(([k, n]) => btn('secondary', n, () => { tab = k; render(); }, { role: 'tab', 'aria-selected': String(k === tab) }))),
        h('div', { class: 'help' }, ({ identity: '先天设定，以后永远不会被改。', personality: '后天培养的部分，以后她审视自身时可能申请修改，你批准才会变。', memoryRules: '记什么、不记什么。', lines: '每行一句。没接 AI 或者模型出错时她就说这些。', style: '给绘图模型看的画风和外观描述，英文效果更好。改了它，后面画的图会跟着变。' })[tab]),
        editor,
        h('div', { class: 'row' }, hint, btn('secondary', '让 AI 按要求重写这一部分', () => act('rewrite', { field: tab, hint: hint.value }), { id: 'rewrite', disabled: !!S.busy }))),
      S.ready.image ? null : h('div', { class: 'warn' }, '还没设置绘图模型：右键她 → 设置 →「模型」里选一个能画图的连接，再回来画图。也可以先「用我自己的图」。'),
      h('div', { class: 'row' }, btn('primary', `下一步：画 ${S.mainCount} 张主图让你挑（调用绘图模型 ${S.mainCount} 次）`, () => act('drawMains'), { id: 'drawMains', disabled: !!S.busy || !S.ready.image }),
        btn('quiet', '用我自己的图当主图', () => act('ownMain'), { disabled: !!S.busy })),
    ];
  }

  // ---------- 4 主图 ----------
  function main(D) {
    const pics = D.mainUrls.map(m => h('button', { type: 'button', class: 'pic', 'aria-pressed': String(m.file === D.main), 'aria-label': '选这张当主图', onclick: () => act('pickMain', { file: m.file }), disabled: !!S.busy }, h('img', { src: m.url, alt: '' }), m.file === D.main ? '✓ 主图' : '选这张'));
    const left = S.expr.length - 1, todo = S.expr.slice(1).filter(e => (D.moodUrls[e.key] || {}).status !== 'done').length;
    return [
      h('p', { class: 'muted', style: 'margin:0' }, `挑一张当主图，整套表情都照它画。${D.source.ref ? '这批是照你的参考图画的。' : ''}都不满意就再画一批，或者用你自己的图。`),
      pics.length ? h('div', { class: 'grid', id: 'mains' }, pics) : h('div', { class: 'muted' }, '还没有主图'),
      h('div', { class: 'row' }, btn('secondary', `再画一批（${S.mainCount} 次）`, () => act('drawMains'), { disabled: !!S.busy || !S.ready.image }), btn('quiet', '用我自己的图', () => act('ownMain'), { disabled: !!S.busy })),
      h('div', { class: 'row' }, btn('primary', todo === left ? `照这张画整套表情（调用绘图模型 ${left} 次）` : `接着画还没画好的表情（${todo} 次）`, () => act('drawSet', {}), { id: 'drawSet', disabled: !!S.busy || !D.main || !S.ready.image }),
        D.step === 'sprites' || D.step === 'saved' ? btn('quiet', '去看表情', () => act('goto', 'sprites')) : null),
    ];
  }

  // ---------- 5 表情 ----------
  function sprites(D) {
    const todo = S.expr.slice(1).filter(e => (D.moodUrls[e.key] || {}).status !== 'done').length;
    const cards = S.expr.map((e, i) => {
      if (i === 0) return h('div', { class: 'pic' }, D.mainUrl ? h('img', { src: D.mainUrl, alt: e.name }) : h('div', { class: 'ph' }, '没有主图'), h('b', {}, `${e.name}（主图）`), btn('quiet', '换主图', () => act('goto', 'main'), { disabled: !!S.busy }));
      const m = D.moodUrls[e.key] || {};
      return h('div', { class: 'pic', 'data-key': e.key }, m.url && m.status !== 'doing' ? h('img', { src: m.url, alt: e.name }) : h('div', { class: 'ph' }, m.status === 'doing' ? '在画…' : m.status === 'failed' ? '没画成' : '还没画'),
        h('b', {}, e.name), m.status === 'failed' ? h('div', { class: 'err', title: m.error || '' }, (m.error || '').slice(0, 40)) : null,
        h('div', { class: 'row', style: 'justify-content:center' }, btn('secondary redraw', '重画', () => act('redraw', { key: e.key }), { disabled: !!S.busy || !S.ready.image }), btn('quiet', '换成我的图', () => act('ownMood', { key: e.key }), { disabled: !!S.busy })));
    });
    return [
      h('p', { class: 'muted', style: 'margin:0' }, '每张都能单独重画，或者换成你自己的图。换了主图的话，可以「全部重画」让表情跟上。'),
      h('div', { class: 'grid', id: 'sprites' }, cards),
      h('div', { class: 'row' }, todo ? btn('secondary', `画还没画好的（${todo} 次）`, () => act('drawSet', {}), { disabled: !!S.busy || !S.ready.image }) : null,
        btn('quiet', `全部重画（${S.expr.length - 1} 次）`, () => act('drawSet', { all: true }), { disabled: !!S.busy || !S.ready.image })),
      todo ? h('div', { class: 'warn' }, `还有 ${todo} 张没画好。现在存的话，缺的表情先用主图顶上。`) : null,
      h('div', { class: 'row' }, btn('primary', '存成角色包', () => act('save'), { id: 'save', disabled: !!S.busy || !D.main })),
    ];
  }

  // ---------- 6 完成 ----------
  function saved(D) {
    const s = D.saved || {};
    return [h('section', { class: 'card' }, h('h2', { id: 'savedTitle' }, `「${D.text.name}」做好了`),
      h('p', { style: 'margin:0' }, `已经存成角色包「${s.id}」。想用她：右键桌宠 → 设置 →「角色与记忆」里换角色包；或者在「AI大家族」里新建一个桌宠，角色包选她。`),
      s.missing && s.missing.length ? h('div', { class: 'muted' }, `这几张没画，先用主图代替：${s.missing.join('、')}。以后她也会在聊天时按需要自己画新表情。`) : null,
      h('div', { class: 'row' }, btn('secondary', '打开角色包文件夹', () => call('openSaved')), S.workshop ? btn('secondary', '投稿到工坊', () => call('submit'), { id: 'submit' }) : null, btn('quiet', '再做一个新角色', resetAll)),
      S.workshop ? h('div', { class: 'muted' }, '投稿会打开工坊的投稿页（标题和介绍已经填好）和角色包文件夹。把角色包打成 zip 拖进投稿页提交，审核通过后别人就能下载。') : null)];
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
