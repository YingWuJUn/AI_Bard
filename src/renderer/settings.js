(() => {
  const S = window.pet.settings, main = document.getElementById('main');
  const ALL_PAGES = [
    ['models', '模型', 'model'], ['conn', '连接', 'plug'], ['gen', '自动生成', 'spark'],
    ['char', '角色与记忆', 'heart'], ['look', '她的图片', 'brush'], ['growth', '成长', 'sprout'], ['desk', '桌面', 'desk'], ['plugins', '插件', 'puzzle'],
  ];
  const ROLES = [
    ['chat', '语言模型', '双击她聊天时用的模型，决定她说话的水平。用得不算频繁，可以选好一点的。', ['llm']],
    ['idle', '待机模型', '她自己打招呼、隔一会儿自言自语、整理聊天摘要时用。调用频繁，选便宜、快的。', ['llm']],
    ['judge', '判断模型', '只做是非题和选择题：现在适不适合主动说话、现有表情对不对得上情绪、台词审核。JEV 只返回概率，最省。不选的话用待机模型代替（待机模型也没选时用语言模型）。', ['judge', 'llm']],
    ['image', '绘图模型', '现有表情都对不上时，参考角色立绘画一张新差分；手动生成也用它。', ['image']],
  ];
  const EXTRA_PAGES = ['models', 'gen', 'char', 'look', 'growth', 'desk'];  // AI大家族的其他角色只有这几页，其余和主角色共用
  let PAGES = ALL_PAGES, page = 'models', D = null;
  const FOLLOW = '__follow__';
  // 插件加的设置页：插件脚本里调用 window.registerSettingsPage(id, render)
  const pluginRender = {}, loadedScripts = new Set();
  window.registerSettingsPage = (id, render) => { pluginRender[id] = render; if (page === id) draw(); };
  function syncPages() {
    if (!D.scope.isMain) PAGES = ALL_PAGES.filter(([id]) => EXTRA_PAGES.includes(id));
    else PAGES = [...ALL_PAGES, ...D.pluginPages.map(p => [p.id, p.title, p.icon])];
    for (const p of D.pluginPages) if (!loadedScripts.has(p.url)) { loadedScripts.add(p.url); document.body.append(h('script', { src: p.url })); }
    if (!PAGES.some(([id]) => id === page)) page = 'models';
  }
  function pluginPage(id) {
    const meta = D.pluginPages.find(p => p.id === id), render = pluginRender[id];
    if (!render) return [h('h1', {}, meta ? meta.title : id), h('p', { class: 'help' }, '正在加载插件页面…')];
    const ctx = { h, btn, field, info, icon, data: D, redraw: () => draw(true), call: (method, args) => window.pet.plugin.call(meta.plugin, method, args) };
    try {
      const out = render(ctx);
      if (out && typeof out.then === 'function') { const box = h('div', {}, h('p', { class: 'help' }, '加载中…')); out.then(nodes => box.replaceChildren(...[nodes].flat(2).filter(Boolean))).catch(e => box.replaceChildren(h('p', { class: 'help' }, '插件页面出错：' + e.message))); return box; }
      return out;
    } catch (e) { return [h('h1', {}, meta.title), h('p', { class: 'help' }, '插件页面出错：' + e.message)]; }
  }

  // ---------- 小工具 ----------
  const h = (tag, attrs = {}, ...kids) => {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v == null || v === false) continue;
      if (k.startsWith('on')) e[k] = v; else if (k === 'html') e.innerHTML = v; else if (['value', 'checked', 'disabled', 'selected', 'hidden'].includes(k)) e[k] = v; else e.setAttribute(k, v === true ? '' : v);
    }
    for (const c of kids.flat(Infinity)) if (c != null && c !== false) e.append(c.nodeType ? c : String(c));
    return e;
  };
  const icon = (n, label) => h('span', { html: ICON(n), style: 'display:inline-flex', ...(label ? {} : { 'aria-hidden': 'true' }) });
  const btn = (cls, label, onclick, ic, extra = {}) => h('button', { class: cls, onclick, type: 'button', ...extra }, ic ? icon(ic) : null, label);
  // 说明：感叹号，鼠标挪上去（或用 Tab 选中）才显示（用户 2026-11-25，和爬塔界面一样）
  const info = text => h('span', { class: 'i', tabindex: '0', role: 'note', 'data-tip': text, 'aria-label': '说明：' + text }, '!');
  const set = async patch => { await S.set(patch); };
  // 说明文字一律收进标签旁的感叹号（用户 2026-11-25）：help 和 tip 合在一起，鼠标挪上去才显示
  const field = (label, control, help, tip) => { const t = [tip, help].filter(x => typeof x === 'string' && x).join('\n'); return h('div', {}, h('div', { class: 'field' }, h('label', { class: 'k' }, label, t ? info(t) : null), h('div', { class: 'controls' }, control)), help && typeof help !== 'string' ? h('div', { class: 'help', style: 'margin-left:162px' }, help) : null); };
  // 页面标题旁的说明：h1 后面紧跟的 <p class="lead"> 收进标题的感叹号（插件页也一样）
  const leadsToInfo = root => { for (const p of [...root.querySelectorAll('p.lead')]) { const t = p.previousElementSibling; if (!t || !/^H[12]$/.test(t.tagName) || p.querySelector('button,a,input,select')) continue; t.append(info(p.textContent.trim())); p.remove(); } };
  const check = (path, val, label, tip) => h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: !!val, onchange: e => set({ [path]: e.target.checked }) }), label, tip ? info(tip) : null);
  const num = (path, val, attrs = {}) => h('input', { type: 'number', class: 'num', value: val, ...attrs, onchange: e => set({ [path]: Number(e.target.value) }) });
  // 以 K（千）为单位显示和填写，存的还是原数
  const numK = (path, val, attrs = {}) => h('input', { type: 'number', class: 'num', value: Math.round(val / 100) / 10, ...attrs, onchange: e => set({ [path]: Math.round(Number(e.target.value) * 1000) }) });

  // ---------- 连接选项（给模型下拉用） ----------
const connOpen = new Set();   // 「连接」页哪些连接展开着（id，或 '!' + id 表示手动收起）
  const fitConns = kinds => D.providers.filter(p => p.kinds.some(x => kinds.includes(x)));
  const modelCache = {}, tagCache = {};  // 连接 id → 服务商实时模型列表；模型名 → latest / old / other
  const CUSTOM = '__custom__';
  // 旧模型：认得出是哪家、又不是那家最新一代的（core/model-catalog.js）。默认藏起来，「显示旧模型」打开才列
  const tagOf = m => tagCache[m] || (D.modelTags || {})[m] || 'other';
  const showOld = () => !!D.settings.showOldModels;
  const visibleModels = ms => (showOld() ? ms : ms.filter(m => tagOf(m) !== 'old'));
  const firstModel = ms => visibleModels(ms)[0] || ms[0] || '';

  function modelPicker(role, name, cfg, conn) {
    const wrap = h('div', { class: 'model-pick' });
    const setModel = v => set({ [`models.${role}.model`]: v });
    const input = h('input', { value: cfg.model || '', placeholder: '输入模型名，回车保存', 'aria-label': name + '的模型名（自己填）', hidden: true, onchange: e => setModel(e.target.value.trim()) });
    const sel = h('select', { 'aria-label': name + '的模型', disabled: !conn });
    const fill = live => {
      // 绘图模型：列这个连接的画图模型；服务商实时列表里只留名字像画图模型的
      const isImg = role === 'image' && conn && conn.imageModels && conn.imageModels.length;
      const allSug = conn ? (isImg ? conn.imageModels : conn.models) : [], allLive = (live || []).filter(m => !allSug.includes(m) && (!isImg || /image|dall-e|imagen/i.test(m)));
      const sug = visibleModels(allSug), latest = allLive.filter(m => tagOf(m) === 'latest'), other = allLive.filter(m => tagOf(m) === 'other'), old = allLive.filter(m => tagOf(m) === 'old').concat(allSug.filter(m => tagOf(m) === 'old'));
      const known = [...sug, ...latest, ...other, ...(showOld() ? old.filter(m => !sug.includes(m)) : [])];
      const opt = m => h('option', { value: m, selected: m === cfg.model }, m);
      const hiddenOld = showOld() ? 0 : old.filter(m => m !== cfg.model).length;
      sel.replaceChildren(
        !conn ? h('option', { value: '' }, '先选左边的连接') : null,
        conn && !cfg.model ? h('option', { value: '', selected: true }, '默认模型') : null,
        cfg.model && !known.includes(cfg.model) ? h('option', { value: cfg.model, selected: true }, cfg.model + (tagOf(cfg.model) === 'old' ? '（旧模型）' : '')) : null,
        sug.length ? h('optgroup', { label: '常用' }, sug.map(opt)) : null,
        latest.length ? h('optgroup', { label: `服务商提供的 · 各家最新（${latest.length}）` }, latest.map(opt)) : null,
        other.length ? h('optgroup', { label: `服务商提供的 · 其他（${other.length}）` }, other.map(opt)) : null,
        showOld() && old.filter(m => !sug.includes(m)).length ? h('optgroup', { label: `旧模型（${old.filter(m => !sug.includes(m)).length}）` }, old.filter(m => !sug.includes(m)).map(opt)) : null,
        hiddenOld ? h('option', { value: '', disabled: true }, `还有 ${hiddenOld} 个旧模型没列出来（上面打开「显示旧模型」）`) : null,
        conn ? h('option', { value: CUSTOM }, '自己填…') : null);
    };
    sel.onchange = e => { if (e.target.value === CUSTOM) { sel.hidden = true; input.hidden = false; input.value = cfg.model || ''; input.focus(); } else setModel(e.target.value); };
    input.onkeydown = e => { if (e.key === 'Escape') { input.hidden = true; sel.hidden = false; fill(modelCache[conn.id]); } };
    fill(conn && modelCache[conn.id]);
    if (conn && !modelCache[conn.id]) S.listModels(conn.id).then(r => { Object.assign(tagCache, r.tags || {}); modelCache[conn.id] = r.live || []; if (r.live && r.live.length) fill(modelCache[conn.id]); });
    wrap.append(sel, input);
    return wrap;
  }

  // 插件安全复核、导出前的隐私检查：判断模型（或代替它的待机模型）不是主力模型时，先问一句用哪个（用户 2026-11-11）。
  // 返回 true 用主力模型、false 用判断模型、null 取消；不用问时直接 false
  function askStrong(what) {
    const m = D.settings.models, has = r => !!(m[r] && m[r].adapter && D.providers.some(p => p.id === m[r].adapter));
    const by = has('judge') ? 'judge' : has('idle') ? 'idle' : null;
    if (!by || !has('chat')) return Promise.resolve(false);
    const nm = r => { const p = D.providers.find(x => x.id === m[r].adapter); return `${p ? p.name : ''}${m[r].model ? ' / ' + m[r].model : ''}`; };
    const byName = by === 'judge' ? '判断模型' : '待机模型（没选判断模型时代替它）';
    return new Promise(res => {
      const dlg = h('dialog', { class: 'modal' }); document.body.append(dlg);
      const done = v => { res(v); dlg.close(); };
      dlg.append(h('h2', { style: 'margin-top:0' }, '用主力模型复核吗？'),
        h('p', { class: 'help' }, `${what}默认用${byName}：${nm(by)}。`),
        h('p', { class: 'help' }, `换成主力模型（语言模型：${nm('chat')}）更准，漏掉的少，但会多花一些 token。`),
        h('div', { class: 'controls', style: 'margin-top:14px;justify-content:flex-end' },
          btn('quiet', '取消', () => done(null)), btn('secondary', '用' + (by === 'judge' ? '判断模型' : '待机模型'), () => done(false)), btn('primary', '用主力模型', () => done(true))));
      dlg.addEventListener('cancel', () => res(null));
      dlg.addEventListener('close', () => dlg.remove());
      dlg.showModal();
    });
  }

  // ---------- 导出角色包 ----------
  async function openExport() {
    const strong = await askStrong('导出前检查台词和表情里有没有你的个人信息，');
    if (strong === null) return;
    const dlg = h('dialog', { class: 'modal' }); document.body.append(dlg);
    dlg.append(h('h2', { style: 'margin-top:0' }, '导出角色包'), h('p', { class: 'help' }, '正在检查她攒的台词和画的表情里有没有你的称呼或生活细节…'));
    dlg.showModal();
    const { items, error } = await S.exportScan(strong);
    // 没检查成的（没接模型、模型出错）当成可能有个人信息：默认不勾，让用户自己看过再勾
    const boxes = items.map(x => ({ x, el: h('input', { type: 'checkbox', checked: x.personal === false }) }));
    const label = x => (x.kind === 'mood' ? `表情：${x.name}` : x.kind === 'patch' ? `性格变化：${x.text}` : x.text);
    const tag = x => (x.personal ? h('small', { class: 'badge warn' }, '含个人信息') : x.personal == null ? h('small', { class: 'badge' }, '没检查') : null);
    const ver = h('select', { 'aria-label': '性格版本' }, h('option', { value: 'current' }, '成长后的性格（初始性格 + 下面勾选的性格变化）'), h('option', { value: 'initial' }, '初始性格'));
    const out = h('div', { class: 'help', 'aria-live': 'polite' });
    dlg.replaceChildren(h('h2', { style: 'margin-top:0' }, '导出角色包'),
      h('p', { class: 'help' }, '会带上：人设、初始性格、记忆规则、原版立绘和台词（只带角色包自己用到的文件）。不会带上任何记忆和聊天记录。下面是她自己攒的内容和相处中的性格变化，标着"含个人信息"和"没检查"的默认不勾选。'),
      error ? h('p', { class: 'help', style: 'color:var(--warn,#b45309)' }, `${error}，所以下面都没勾。请自己看一遍，确认没有你的称呼和生活细节再勾选。`) : null,
      field('性格', ver),
      boxes.length ? h('div', { class: 'export-list' }, boxes.map(({ x, el }) => h('label', { class: 'check' }, el, label(x), tag(x)))) : h('div', { class: 'help' }, '她还没有攒台词、画表情，也没有性格变化。'),
      h('div', { class: 'controls', style: 'margin-top:14px;justify-content:flex-end' }, btn('secondary', '取消', () => dlg.close()),
        btn('primary', '选择位置并导出', async e => { const b = e.currentTarget; b.disabled = true; out.textContent = '导出中…'; let r = null; try { r = await S.exportRun(boxes.filter(b => b.el.checked).map(b => b.x.id), ver.value); out.textContent = r ? `已导出到 ${r.zip || r.dir}` : '取消了'; } catch (err) { out.textContent = '没导出成：' + String(err.message || err).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''); } if (r && (D.settings.workshop || {}).submitUrl) out.append(' ', btn('secondary', '投稿到工坊', () => S.workshopSubmit({ kind: 'character', id: D.settings.character, name: (D.characters.find(c => c.id === D.settings.character) || {}).name || D.current.name, file: r.zip || r.dir }), 'export')); b.disabled = false; }, 'export')), out);
    dlg.addEventListener('close', () => dlg.remove());
  }

  // 一键套用预设：按已经添加的连接给四个位置各挑一个模型（用户 2026-11-11）
  function presetBox() {
    const ps = (D.presets || []).filter(p => p.models.chat);
    if (!ps.length) return null;
    const keepImage = !!(D.settings.models.image && D.settings.models.image.adapter);  // 绘图已经选了的，套用时不改
    const desc = m => [['chat', '聊天'], ['idle', '待机'], ['judge', '判断'], ['image', '绘图']].filter(([r]) => m[r] && !(r === 'image' && keepImage)).map(([r, n]) => {
      const c = D.providers.find(p => p.id === m[r].adapter); return `${n}：${c ? c.name : '?'}${m[r].model ? ' / ' + m[r].model : ''}`;
    });
    return h('details', { class: 'presets more' }, h('summary', { class: 'presets-head' }, '一键套用预设', info('按你添加过的连接自动挑模型。只认得常用模型的档次，认不出的按中档算。绘图模型已经选了的不会改。套用后觉得不对，可以点左下角「撤销上一次修改」。')),
      h('div', { class: 'preset-cards' }, ps.map(p => h('button', { type: 'button', class: 'preset', onclick: async () => { D = await S.preset(p.key); draw(); } },
        h('b', {}, p.label), h('small', {}, p.desc), h('span', { class: 'pv' }, desc(p.models).join('\n'))))));
  }

  // 档位（思考的努力程度）：连接支持才显示。空 = 模型自己的默认（用户 2026-11-11）
  const EFF = { low: '低', medium: '中', high: '高', xhigh: '很高', max: '最高' };
  function effortPicker(role, name, cfg, conn) {
    const es = (conn && conn.efforts) || [];
    if (role === 'image' || !es.length) return null;
    const cur = es.includes(cfg.effort) ? cfg.effort : '';
    return h('select', { class: 'effort-pick', 'aria-label': name + '的档位', 'data-tip': '档位越高想得越久、回答越仔细，也越慢、越费 token（想的部分按输出算钱）。「默认」就是模型自己的默认档位。', onchange: e => set({ [`models.${role}.effort`]: e.target.value }) },
      h('option', { value: '', selected: !cur }, '默认档位'), es.map(x => h('option', { value: x, selected: x === cur }, `${EFF[x] || x}（${x}）`)));
  }

  // 各家最新模型 +「显示旧模型」开关（用户 2026-11-11：OpenCode 这类聚合站一拉几十上百个模型，新旧混在一起）
  function latestBox() {
    const c = D.modelCatalog; if (!c) return null;
    return h('div', { class: 'latest-models' },
      check('showOldModels', D.settings.showOldModels, '显示旧模型', '默认只列 Claude、GPT、Gemini、DeepSeek 各家最新一代的模型，旧的藏起来。认不出是哪家的模型（比如 Llama、Qwen、本机模型）一直都会列出来。已经选了的旧模型不受影响，照样能用。'),
      h('details', {}, h('summary', {}, `各家最新模型（${c.checked} 核对）`),
        h('ul', {}, c.families.map(f => h('li', {}, h('b', {}, f.name + '：'), f.latest.join('、'))))));
  }

  // ---------- 各页 ----------
  const pages = {
    models() {
      const list = h('div', { class: 'list' });
      for (const [role, name, tip, kinds] of ROLES) {
        const cfg = D.settings.models[role], conns = fitConns(kinds), extra = !D.scope.isMain, follows = extra && D.scope.follows[role];
        const conn = conns.find(o => o.id === cfg.adapter);
        const mainCfg = D.scope.mainModels[role], mainConn = D.providers.find(p => p.id === mainCfg.adapter);
        const judgeBy = (D.settings.models.idle && D.settings.models.idle.adapter) ? '待机模型' : '语言模型';  // 判断模型没选时实际用的
        const followLabel = `跟随${D.scope.mainName}（${mainConn ? mainConn.name + (mainCfg.model ? ' / ' + mainCfg.model : '') : role === 'judge' ? '用' + judgeBy : '未选择'}）`;
        const out = h('div', { class: 'result', 'aria-live': 'polite' });
        let ctl;
        if (!conns.length && !extra) {
          ctl = h('div', { class: 'none' }, h('span', { class: 'muted' }, role === 'judge' ? `没有判断用的连接，现在用${judgeBy}代替` : '还没有能做这件事的连接'),
            btn('secondary', '去添加', () => { page = 'conn'; drawNav(); draw(); }, 'plus'));
        } else {
          const sel = h('select', { 'aria-label': name + '的连接', onchange: e => { const v = e.target.value; if (v === FOLLOW) return set({ [`models.${role}`]: null }); const o = conns.find(x => x.id === v); set({ [`models.${role}`]: o ? { adapter: o.id, model: firstModel(role === 'image' && o.imageModels && o.imageModels.length ? o.imageModels : o.models) } : { adapter: '', model: '' } }); } },
            extra ? h('option', { value: FOLLOW, selected: follows }, followLabel) : null,
            h('option', { value: '', selected: !follows && !conn }, role === 'judge' ? `未选择（用${judgeBy}）` : '未选择'),
            conns.map(o => h('option', { value: o.id, selected: !follows && o.id === cfg.adapter }, `${o.name}${o.available ? '' : ' · 还不能用'}`)));
          const test = btn('secondary', '测试', async e => { const b = e.currentTarget; b.disabled = true; out.className = 'result'; out.textContent = '测试中…'; const r = await S.test(role); out.textContent = r.text; out.className = 'result ' + (r.ok ? 'ok' : 'bad'); b.disabled = false; }, 'play', { disabled: !conn });
          ctl = [sel, follows ? h('span', { class: 'muted' }, '改成别的连接就能单独选模型') : h('div', { class: 'model-eff' }, modelPicker(role, name, cfg, conn), effortPicker(role, name, cfg, conn)), test];
        }
        list.append(h('div', { class: 'item' }, h('div', { class: 'role' + (conns.length ? '' : ' empty-role') }, h('div', { class: 'name' }, name, info(tip)), ctl, out)));
      }
      return [h('h1', {}, '模型'), h('p', { class: 'lead' }, D.scope.isMain ? '四件事分别用哪个模型。左边选「连接」里添加过的服务，右边选这个服务的模型。' : `${D.scope.name}用的模型。选「跟随${D.scope.mainName}」就和主角色一样，主角色换了她也跟着换；也可以单独选。连接在主程序设置里添加。`),
        h('div', { class: 'hint', 'data-merge': '' }, icon('info'), h('div', {}, '左边只列出你添加过、能做这件事的连接。右边的「常用」是推荐的模型；能联网查到时，还会列出服务商提供的模型（只列各家最新的，旧模型要打开下面的开关）。列表里没有的，选最后一项「自己填…」。')),
        latestBox(), presetBox(), list];
    },

    conn() {
      // 直接填 key：存进系统加密（只在这台电脑），填过的只显示「已保存」，看不到原文
      const keyRow = k => {
        const msg = h('span', { class: 'help', style: 'margin:0', 'aria-live': 'polite' });
        const fail = e => { msg.style.color = 'var(--err)'; msg.textContent = String(e.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''); };
        if (k.stored) return field('Key', [h('span', { class: 'status ok' }, '已保存在这台电脑（加密）'),
          btn('quiet', '换一个', () => { k.stored = false; draw(); }),
          btn('quiet danger', '删除', async () => { if (!confirm(`删除这台电脑上保存的 ${k.name}？删除后会改用环境变量里的（如果有）。`)) return; try { D = await S.removeKey(k.name); draw(); } catch (e) { fail(e); } }), msg], null,
          `存的是 ${k.name} 的值，用系统自带的加密（Windows DPAPI / Mac 钥匙串）。不同步到别的电脑、不跟着导出，换电脑要重新填。和环境变量重名时用这里的。`);
        if (!D.keysAvailable) return field('Key', h('span', { class: 'help', style: 'margin:0' }, '这台电脑上没法加密保存 key，请用环境变量（见上面的说明）。'));
        const inp = h('input', { type: 'password', autocomplete: 'off', spellcheck: false, placeholder: '粘贴 key（只存在这台电脑，加密保存）', 'aria-label': `${k.name} 的值`, style: 'flex:1;min-width:200px' });
        const save = async () => { if (!inp.value.trim()) return inp.focus(); try { D = await S.setKey(k.name, inp.value); inp.value = ''; draw(); } catch (e) { fail(e); } };
        inp.onkeydown = e => { if (e.key === 'Enter') save(); };
        return field('Key', [inp, btn('secondary', '保存', save), msg], null, '不想设环境变量的话直接粘贴在这里。程序用系统自带的加密存在这台电脑上，不同步、不导出，界面上也不会再显示出来。');
      };
      const groups = {}; for (const t of D.types) (groups[t.group] = groups[t.group] || []).push(t);
      const menu = h('div', { class: 'menu', hidden: true, role: 'menu' },
        Object.entries(groups).map(([g, ts]) => [h('div', { class: 'grp' }, g), ts.map(t => h('button', { type: 'button', role: 'menuitem', onclick: async () => { menu.hidden = true; D = await S.addProvider(t.id); draw(); } }, t.name, h('small', {}, t.description)))]));
      const add = h('div', { class: 'adder' }, btn('primary', '添加连接', e => { e.stopPropagation(); menu.hidden = !menu.hidden; if (!menu.hidden) menu.querySelector('button').focus(); }, 'plus', { 'aria-haspopup': 'menu' }), menu,
        info('不知道选哪个？\n有 ChatGPT 订阅：选 Codex CLI（不用 key，还能画图）。\n有 Claude 订阅：选 Claude Code。\n有某家的 API key：选对应的 API。\n想免费、在自己电脑上跑：选 Ollama。\n判断模型想省钱：加一个 JEV（有 TypeSafe 的 key 用官方 API，没有就通过 Command Code）。'),
        D.scope.isMain ? btn('quiet', '新手向导', () => window.pet.welcome.open(), 'spark', { 'data-tip': '自动找你电脑上已有的 AI 工具和 key，点一下就接上' }) : null);
      document.addEventListener('click', () => (menu.hidden = true), { once: true });
      menu.addEventListener('keydown', e => { if (e.key === 'Escape') menu.hidden = true; });

      const list = h('div', { class: 'list' });
      if (!D.providers.length) list.append(h('div', { class: 'empty' }, h('b', {}, '还没有添加连接'), '点上面的「添加连接」选一种。有 ChatGPT 订阅就选 Codex CLI；有 API key 就选对应的 API；想免费在本机跑就选 Ollama。添加后按里面的「怎么用」一步步做。'));
      for (const p of D.providers) {
        const t = D.types.find(x => x.id === p.type) || { fields: [], setup: [], name: p.typeName };
        const statusText = p.available ? (t.cli ? '已安装' : t.id === 'ollama' ? '' : '找到 key') : t.cli ? '没找到这个命令，先安装' : p.envMissing.length ? `还没有 key（${p.envMissing.join('、')}）` : t.fields ? '还不能用' : '类型已不存在';
        const status = statusText ? h('span', { class: 'status ' + (p.available ? 'ok' : 'bad'), 'data-tip': t.cli && p.available ? '找到了命令。有没有登录要点"测试连接"才知道。' : null }, statusText) : null;
        const out = h('div', { class: 'help', 'aria-live': 'polite' });
        const opts = p.options || {};
        const visible = f => !f.showIf || Object.entries(f.showIf).every(([k, v]) => (opts[k] ?? (t.fields.find(x => x.key === k) || {}).default) === v);
        const steps = (t.setup || []).length ? h('details', { class: 'steps', open: !p.available }, h('summary', {}, '怎么用'), h('ol', {}, t.setup.map(x => h('li', {}, x)))) : null;
        const body = h('div', { class: 'conn-body' }, steps, (t.fields || []).filter(visible).map(f => {
          const val = opts[f.key] ?? '';
          const label = f.label + (t.fields.length ? '' : '');
          const ctl = f.type === 'select'
            ? h('select', { 'aria-label': f.label, onchange: async e => { D = await S.updateProvider(p.id, { options: { [f.key]: e.target.value } }); draw(); } }, f.options.map(([v, l]) => h('option', { value: v, selected: v === (val || f.default) }, l)))
            : h('input', { value: val, placeholder: f.placeholder || '', 'aria-label': f.label, style: 'width:100%', onchange: async e => { D = await S.updateProvider(p.id, { options: { [f.key]: e.target.value.trim() } }); draw(); } });
          return field(label, ctl, f.help, f.tip);
        }), (p.keys || []).map(k => keyRow(k)), !(t.fields || []).length ? h('div', { class: 'help' }, '这种连接没有要填的东西，装好、登录好就能用。') : null,
          h('div', { class: 'controls', style: 'margin-top:12px' }, btn('secondary', '测试连接', async e => { const b = e.currentTarget; b.disabled = true; out.style.color = ''; out.textContent = '测试中…（命令行工具第一次可能要十几秒）'; const r = await S.testProvider(p.id); out.textContent = r.text; out.style.color = r.ok ? 'var(--ok)' : 'var(--err)'; b.disabled = false; }, 'play'),
            info('发一句"你好"看能不能收到回答。会消耗一点点额度。判断模型会回答一道是非题。')), out);
        list.append(h('div', { class: 'item' },
          h('div', { class: 'conn-head' },
            h('div', { class: 'title' }, h('input', { value: p.name, 'aria-label': '连接名称', 'data-tip': '名字可以随便改，只是方便你认', onchange: async e => { D = await S.updateProvider(p.id, { name: e.target.value.trim() || t.name }); draw(); } }), h('div', { class: 'type' }, t.name)),
            status, btn('quiet danger', '', async () => { if (confirm(`删除连接「${p.name}」？用到它的模型会变成"未选择"。`)) { D = await S.removeProvider(p.id); draw(); } }, 'trash', { 'aria-label': '删除连接', 'data-tip': '删除这个连接' })),
          // 细节收起来（用户 2026-11-25）：还不能用的默认展开；展开状态在重画时保留
          h('details', { class: 'conn-fold', open: connOpen.has(p.id) || (!connOpen.has('!' + p.id) && !p.available), ontoggle: e => { connOpen.delete(p.id); connOpen.delete('!' + p.id); connOpen.add((e.target.open ? '' : '!') + p.id); } }, h('summary', {}, '设置和测试'), body)));
      }
      return [h('h1', {}, '连接'), h('p', { class: 'lead' }, '她能用的 AI 服务和命令行工具，全部要自己添加。API key 可以直接填在连接里（加密存在这台电脑，不同步），也可以放在环境变量里。'), add, h('h2', {}, '我添加的'), list];
    },

    gen() {
      const s = D.settings, name = h('input', { placeholder: '比如：吃西瓜', 'aria-label': '表情名' }), desc = h('input', { placeholder: '英文描述神态动作，可以不填', 'aria-label': '描述', style: 'flex:1' }), msg = h('span', { class: 'help', 'aria-live': 'polite', style: 'margin:0' });
      // 她画的表情（和待审核的）也能重画：可以写要求，透明背景，照参考图画；画好的盖掉这一张
      const errText = e => String((e && e.message) || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
      const gallery = (items, pending) => { const gmsg = h('div', { class: 'help', role: 'status', 'aria-live': 'polite' });
      const redo = async (label, fn, b) => { if (b) b.disabled = true; gmsg.style.color = ''; gmsg.textContent = label; try { D = await fn(); gmsg.textContent = ''; draw(); } catch (e) { gmsg.style.color = 'var(--err)'; gmsg.textContent = errText(e); if (b) b.disabled = false; } };
      return [gmsg, h('div', { class: 'gallery' }, items.map(m => {
        const hint = h('input', { placeholder: '想怎么改（可不填）', 'aria-label': `重画「${m.name}」的要求`, style: 'width:100%;height:28px;font-size:12px' });
        return h('figure', { class: 'shot', style: 'margin:0', 'data-name': m.name }, h('img', { src: m.url, alt: m.name }), h('figcaption', {}, m.name), hint,
          h('div', { class: 'acts' }, btn('secondary redraw', '重画', e => redo(`在重画「${m.name}」，大约一分钟…`, () => S.mood.redraw(m.name, hint.value, pending), e.currentTarget), null, { 'data-tip': '用绘图模型照她的参考图重画这一张（透明背景），写了要求就按要求改' }),
            pending ? null : btn('quiet', '换成我的图', () => redo('', () => S.mood.replace(m.name)))),
          h('div', { class: 'acts' }, pending ? btn('primary', '通过', async () => { D = await S.approve(m.name); draw(); }) : null, btn('quiet danger', '删除', async () => { D = await S.removeMood(m.name, pending); draw(); })));
      }))]; };
      const lines = Object.entries(D.learnedLines || {}).flatMap(([c, arr]) => (arr || []).map(t => [c, t]));
      return [h('h1', {}, '自动生成'), h('p', { class: 'lead' }, '她觉得现有的表情或台词对不上情绪时，会自己画新差分、攒新台词。' + (D.scope.isMain ? '' : `这里的开关和次数只管${D.scope.name}自己；台词审核和主角色共用。`)),
        h('div', { class: 'list' },
          h('div', { class: 'item' }, check('autoGen.images', s.autoGen.images, '表情对不上时自己画新差分'),
            h('div', { class: 'field', style: 'margin-top:10px' }, h('label', { class: 'k' }, '每天最多'), h('div', { class: 'controls' }, num('autoGen.imagesPerDay', s.autoGen.imagesPerDay, { min: 0, max: 50 }), h('span', { class: 'muted' }, `张，今天已画 ${D.imagesToday} 张`))),
            h('div', { style: 'margin-top:10px' }, check('autoGen.reviewImages', s.autoGen.reviewImages, '新图先放进待审核，我点通过才用', '关掉时新图画好就直接能用，觉得不好可以在下面删掉。'))),
          h('div', { class: 'item' }, check('autoGen.lines', s.autoGen.lines, '允许她自己攒新台词')),
          h('div', { class: 'item' }, h('div', { class: 'k muted', style: 'margin-bottom:8px;display:flex;align-items:center;gap:4px' }, '台词审核', info('开启后，AI 说的每句话先让判断模型过一遍，没通过就换个话题。会多一次判断调用。')),
            check('moderation.politics', s.moderation.politics, '政治审核'), check('moderation.r18', s.moderation.r18, 'R18 审核'))),
        h('h2', {}, '手动画一张'),
        h('div', { class: 'list' }, h('div', { class: 'item' }, h('div', { class: 'controls' }, name, desc, btn('primary', '生成', async e => {
          if (!name.value.trim()) { name.focus(); return; }
          e.currentTarget.disabled = true; msg.textContent = '画图中，大约一分钟…';
          const btnEl = e.currentTarget, r = await S.genMood(name.value.trim(), desc.value.trim() || name.value.trim());
          if (r && r.ok) { D = await S.get(); draw(); } else { msg.textContent = '没画成：' + ((r && r.error) || '绘图模型不可用'); btnEl.disabled = false; }
        }, 'spark')), msg)),
        D.pendingMoods.length ? [h('h2', {}, `待审核（${D.pendingMoods.length}）`), h('div', { class: 'list' }, gallery(D.pendingMoods, true))] : null,
        h('h2', {}, '她画的表情'),
        h('div', { class: 'list' }, D.learnedMoods.length ? gallery(D.learnedMoods, false) : h('div', { class: 'empty' }, '还没有。聊天时她的情绪对不上现有表情，就会自己画一张。')),
        h('h2', {}, '她攒的台词'),
        h('div', { class: 'list' }, lines.length ? h('ul', { class: 'lines' }, lines.map(([c, t]) => h('li', {}, h('span', {}, t), btn('quiet danger', '删除', async () => { D = await S.removeLine(c, t); draw(); })))) : h('div', { class: 'empty' }, '还没有。她主动说的话里觉得以后还能用的，会存到这里。')),
        h('div', { style: 'margin-top:14px' }, btn('secondary', '打开图片文件夹', () => window.pet.openFolder('learned'), 'folder'))];
    },

    // 她的图片：看所有表情，随时换图、重画、恢复原图，改每个状态用哪张
    look() {
      const STATE = { idle: '待机', happy: '开心', talk: '说话', think: '思考', drag: '被拎起来', sleep: '睡觉', pat: '被摸头', poke: '被戳' };
      const KIND = { pack: '角色包原图', changed: '改过', own: '后来加的' };
      const msg = h('div', { class: 'help', role: 'status', 'aria-live': 'polite' });
      const errText = e => String(e.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
      const run = async (label, fn) => { msg.style.color = ''; msg.textContent = label; try { D = await fn(); draw(); } catch (e) { msg.style.color = 'var(--err)'; msg.textContent = errText(e); } };
      const names = D.moodGallery.map(m => m.name);
      const cards = D.moodGallery.map(m => {
        const hint = h('input', { placeholder: '想怎么改（可不填）', 'aria-label': `重画「${m.name}」的要求`, style: 'width:100%;height:28px;font-size:12px' });
        return h('figure', { class: 'shot look', style: 'margin:0', 'data-name': m.name }, h('img', { src: m.url, alt: m.name }),
          h('figcaption', {}, h('b', {}, m.name), h('small', { class: 'muted', style: 'display:block' }, [KIND[m.kind], ...m.states.map(s => STATE[s] || s)].filter(Boolean).join(' · '))),
          hint,
          h('div', { class: 'acts' }, btn('secondary', '换成我的图', () => run('', () => S.mood.replace(m.name))),
            btn('quiet', '重画', e => { e.currentTarget.disabled = true; run(`在重画「${m.name}」，大约一分钟…`, () => S.mood.redraw(m.name, hint.value)); }, null, { 'data-tip': '用绘图模型照她的参考图重画这一张（透明背景）' })),
          m.kind === 'changed' ? h('div', { class: 'acts' }, btn('quiet', '恢复原图', () => run('', () => S.mood.restore(m.name)))) : m.kind === 'own' ? h('div', { class: 'acts' }, btn('quiet danger', '删除', () => { if (confirm(`删掉「${m.name}」？`)) run('', () => S.removeMood(m.name, false)); })) : null);
      });
      const states = h('div', { class: 'states-grid' }, Object.entries(STATE).map(([k, n]) => h('label', { class: 'k' }, n, h('select', { 'aria-label': `${n}时用哪张`, onchange: e => run('', () => S.mood.state(k, e.target.value)) },
        names.map(x => h('option', { value: x, selected: D.moodStates[k] === x ? true : null }, x)), D.moodStates[k] && !names.includes(D.moodStates[k]) ? h('option', { value: '', selected: true }, '（没有这张，用待机的）') : null))));
      const newName = h('input', { placeholder: '新表情的名字，比如：吃西瓜', 'aria-label': '新表情的名字', style: 'flex:1' });
      return [h('h1', {}, '她的图片'), h('p', { class: 'lead' }, `${D.current.name}现在用的所有表情。可以随时换成你自己的图，或者让绘图模型重画（透明背景）。改过的图存在她自己的文件夹里，角色包本身不动，点「恢复原图」就回去了。` + (D.sharedPack && D.sharedPack.length ? `（${D.sharedPack.join('、')}也用这个角色包，这里改了她们也会跟着变。）` : '')),
        msg,
        h('div', { class: 'list' }, h('div', { class: 'gallery', id: 'lookGallery' }, cards)),
        h('h2', {}, '加一张'),
        h('div', { class: 'list' }, h('div', { class: 'item' }, h('div', { class: 'controls' }, newName, btn('secondary', '选一张图', () => run('', () => S.mood.add(newName.value)), 'plus'),
          btn('quiet', '让她画', e => { if (!newName.value.trim()) return newName.focus(); e.currentTarget.disabled = true; run('画图中，大约一分钟…', () => S.mood.redraw(newName.value)); }, 'spark')),
          h('div', { class: 'help' }, '名字就是表情名，她聊天时会按情绪挑。'))),
        h('h2', {}, '什么时候用哪张'),
        h('div', { class: 'list' }, h('div', { class: 'item' }, states))];
    },

    char() {
      const M = D.memoryInfo, cfg = D.settings.memory, SECS = ['关于你', '我们之间的事', '我自己的经历', '你交代的规则'];
      const fmtT = t => t ? new Date(t).toLocaleString('zh-CN', { hour12: false }) : '还没有';
      const k = n => n >= 1000 ? (n / 1000).toFixed(n >= 10000 ? 0 : 1) + 'K' : String(n);
      // 重点记忆
      const coreList = h('div', { class: 'list' });
      for (const sec of SECS) {
        const items = M.core.filter(c => c.section === sec);
        coreList.append(h('div', { class: 'item' }, h('div', { class: 'k muted', style: 'margin-bottom:6px' }, sec),
          items.length ? h('ul', { class: 'lines' }, items.map(c => {
            const view = h('span', {}, c.text, ' ', h('small', { class: 'badge ' + (c.by === 'user' ? 'user' : '') }, c.by === 'user' ? '你写的' : '她记的'));
            const li = h('li', {}, view, h('span', { class: 'acts' },
              btn('quiet', '', () => {
                const inp = h('input', { value: c.text, 'aria-label': '修改记忆', style: 'flex:1' });
                const save = async () => { if (inp.value.trim()) { D = await S.memory.edit(c.id, inp.value.trim()); draw(); } };
                inp.onkeydown = e => { if (e.key === 'Enter') save(); if (e.key === 'Escape') draw(); };
                li.replaceChildren(inp, btn('primary', '保存', save), btn('quiet', '取消', () => draw()));
                inp.focus();
              }, 'edit', { 'aria-label': '修改', 'data-tip': '修改（改过以后算作你写的，她不会再动）' }),
              btn('quiet danger', '', async () => { if (confirm('删除这条记忆？')) { D = await S.memory.remove(c.id); draw(); } }, 'trash', { 'aria-label': '删除', 'data-tip': '删除' })));
            return li;
          })) : h('div', { class: 'help', style: 'margin:0' }, '还没有')));
      }
      const secSel = h('select', { 'aria-label': '栏目' }, SECS.map(x => h('option', { value: x }, x)));
      const newText = h('input', { placeholder: '想让她记住的事', 'aria-label': '新记忆', style: 'flex:1' });
      const addRow = h('div', { class: 'item' }, h('div', { class: 'controls' }, secSel, newText, btn('secondary', '添加', async () => { if (!newText.value.trim()) return newText.focus(); D = await S.memory.add(secSel.value, newText.value.trim()); draw(); }, 'plus')));
      coreList.append(addRow);

      // 日记和审视
      const pct = Math.min(100, Math.round(M.diaryTokens / cfg.reviewAt * 100));
      const revMsg = h('span', { class: 'help', style: 'margin:0', 'aria-live': 'polite' }, M.reviewing ? '正在审视…' : '');
      const diary = h('div', { class: 'item' },
        h('div', { class: 'field' }, h('label', { class: 'k' }, '新日记', info('还没审视过的聊天原文。攒到阈值时她会自动"审视自身"：挑出重要的放进重点记忆，其余的压进压缩记忆，然后把日记移进归档。')),
          h('div', { class: 'controls' }, h('div', { class: 'meter', role: 'progressbar', 'aria-valuenow': pct, 'aria-valuemin': 0, 'aria-valuemax': 100 }, h('span', { style: `width:${pct}%` })), h('span', { class: 'muted' }, `${k(M.diaryTokens)} / ${k(cfg.reviewAt)} token`))),
        h('div', { class: 'field' }, h('label', { class: 'k' }, '上次审视'), h('div', { class: 'controls' }, h('span', {}, fmtT(M.lastReview)),
          btn('secondary', '现在审视', async e => { const b = e.currentTarget; b.disabled = true; revMsg.textContent = '正在审视，可能要一两分钟…'; const r = await S.memory.review(); revMsg.textContent = r.ok ? `审视完了：新增 ${r.brief.added}、修改 ${r.brief.updated}、删除 ${r.brief.removed}、降级 ${r.brief.demoted}，性格申请 ${r.brief.requests} 条` : '没审视成：' + r.text; b.disabled = false; D = await S.get(); }, 'sprout', { disabled: M.reviewing }), revMsg)),
        h('div', { class: 'field' }, h('label', { class: 'k' }, '审视阈值', info('日记攒到这么多 token 就自动审视一次。数字越大审视越少，但每次读得更多。用 Sonnet 级别的模型，100K 大约花 0.2 美元。聊天改这个要先确认。')),
          h('div', { class: 'controls' }, numK('memory.reviewAt', cfg.reviewAt, { min: 10, step: 10, 'aria-label': '审视阈值（K token）' }), h('span', { class: 'muted' }, 'K token'), check('memory.autoReview', cfg.autoReview, '自动审视'))),
        h('div', { class: 'field' }, h('label', { class: 'k' }, '重点记忆上限', info('重点记忆每次聊天都会发给模型，所以设了上限。快满时她会把不再重要的降级到压缩记忆。')),
          h('div', { class: 'controls' }, numK('memory.coreCap', cfg.coreCap, { min: 2, step: 1, 'aria-label': '重点记忆上限（K token）' }), h('span', { class: 'muted' }, `K token，现在约 ${k(M.coreTokens)}`))),
        h('div', { class: 'field' }, h('label', { class: 'k' }, '压缩记忆大小', info('每次审视时，把不太重要的内容压成大约这么长的一段。也会每次聊天都带上，越大越费。')),
          h('div', { class: 'controls' }, numK('memory.compressedSize', cfg.compressedSize, { min: 1, step: 1, 'aria-label': '压缩记忆大小（K token）' }), h('span', { class: 'muted' }, `K token，现在约 ${k(M.compressedTokens)}`))),
        h('div', { class: 'field' }, h('label', { class: 'k' }, '旧日记', info('审视过的日记会留在本机归档里，可以翻看和搜索，不会发给模型。填 0 表示永远保留。')),
          h('div', { class: 'controls' }, '自动删除', num('memory.archiveDays', cfg.archiveDays, { min: 0 }), h('span', { class: 'muted' }, '天以前的（0 = 不删）'))));

      // 眼前的对话：最近的几十条，可以一条条删
      const recentList = h('div', { class: 'archive' });
      const showRecent = () => recentList.replaceChildren(...(M.recent && M.recent.length ? [...M.recent].reverse().map(m => msgRow(m)) : [h('div', { class: 'help' }, '还没有')]));
      const recentBox = h('div', { class: 'list' }, h('div', { class: 'item' }, h('details', {}, h('summary', {}, `看看最近的 ${M.recent ? M.recent.length : 0} 条`), recentList)));
      // 压缩记忆：可以手动改
      const compArea = h('textarea', { 'aria-label': '压缩记忆', style: 'width:100%;min-height:90px;resize:vertical;font:inherit' }); compArea.value = M.compressed || '';
      const compMsg = h('span', { class: 'help', style: 'margin:0', 'aria-live': 'polite' });
      const compBox = h('div', {}, compArea, h('div', { class: 'controls', style: 'margin-top:6px' }, btn('secondary', '保存修改', async () => { D = await S.memory.setCompressed(compArea.value); compMsg.textContent = '存好了'; }), compMsg));

      // 插件记忆：爬塔、直播、跑团这些插件替她记下的经历，一个插件一块，默认收起
      const plugMem = h('div', { class: 'list' }, (M.plugins || []).length ? M.plugins.map(n => h('div', { class: 'item' }, h('details', {},
        h('summary', {}, h('b', {}, n.title), ' ', h('small', { class: 'muted' }, `${n.sections.reduce((k, x) => k + x.items.length, 0)} 条 · ${fmtT(n.t)}`)),
        n.brief ? h('p', { class: 'help', style: 'margin:8px 0 0' }, '聊天时带上：' + n.brief) : null,
        ...n.sections.map(sec => h('div', { style: 'margin-top:8px' }, h('div', { class: 'k muted' }, sec.title),
          h('ul', { class: 'lines' }, sec.items.map(x => h('li', {}, h('span', {}, x), h('span', { class: 'acts' },
            btn('quiet danger', '', async () => { if (confirm('删掉这一条？')) { D = await S.memory.removePluginItem(n.id, sec.title, x); draw(); } }, 'trash', { 'aria-label': '删掉这条', 'data-tip': '删掉这条' }))))))),
        h('div', { class: 'controls', style: 'margin-top:8px' }, btn('quiet danger', '清掉这个插件的记忆', async () => { if (confirm(`清掉「${n.title}」记下的全部内容？插件下次整理时会重新写入它自己还留着的部分（比如爬塔心得）。`)) { D = await S.memory.removePlugin(n.id); draw(); } }, 'trash'))))) : h('div', { class: 'empty' }, '还没有。玩过爬塔、开过直播或跑过团以后，那边的心得、日记和结局会记到这里。'));

      // 归档浏览
      const arcOut = h('div', { class: 'archive' });
      const q = h('input', { placeholder: '搜索日记', 'aria-label': '搜索日记', style: 'flex:1' });
      // 每一句都能删：从眼前的对话、日记和归档里一起删掉（她就不会再读到）
      const who = m => m.role === 'user' ? '你' : m.role === 'observe' ? `${D.current.name}看到（${m.app}）` : m.role === 'peer' ? m.name : m.to ? `${D.current.name} → ${m.to}` : D.current.name;
      const delBtn = (m, after) => btn('quiet danger', '', async e => { if (!confirm('删掉这句话？她以后就不会再读到它。')) return; e.currentTarget.closest('.msg').remove(); D = await S.memory.removeEntry(m.t, m.content); if (after) after(); }, 'trash', { 'aria-label': '删掉这句', 'data-tip': '删掉这句（对话、日记、归档里都删）', style: 'height:24px;padding:0 6px;margin-left:auto' });
      const msgRow = (m, after) => h('div', { class: 'msg ' + m.role, style: 'display:flex;gap:8px;align-items:flex-start' }, h('div', { style: 'flex:1;min-width:0' }, h('small', {}, (m.day ? m.day + ' ' : '') + new Date(m.t).toLocaleTimeString('zh-CN', { hour12: false })), h('span', {}, `${who(m)}：${m.content}`)), m.t ? delBtn(m, after) : null);
      const showMsgs = msgs => arcOut.replaceChildren(...(msgs.length ? msgs.map(m => msgRow(m)) : [h('div', { class: 'help' }, '没有找到')]));
      const daySel = h('select', { 'aria-label': '按日期看', onchange: async e => { if (e.target.value) showMsgs(await S.memory.archive(e.target.value)); } }, h('option', { value: '' }, '按日期看'));
      S.memory.archive().then(days => days.forEach(d => daySel.append(h('option', { value: d }, d))));
      const arc = h('div', { class: 'item' }, h('div', { class: 'controls' }, daySel, q, btn('secondary', '搜索', async () => showMsgs(await S.memory.archive(null, q.value.trim())), 'search')), arcOut);
      q.onkeydown = e => { if (e.key === 'Enter') e.target.nextSibling.click(); };
      showRecent();

      return [h('h1', {}, '角色与记忆'), h('p', { class: 'lead' }, (D.scope.isMain ? '' : `这是${D.scope.name}自己的记忆，和其他角色分开存放，所以就算用同一个角色包，她也是另一个人。`) + '换角色包、导出角色包，或者看看、改改她记住的事。记忆的文件存在这台电脑上（开了「同步」的话也在你配对的电脑上）；聊天和整理记忆时，相关内容会发给你接的 AI 服务。导出角色包时默认不带记忆。'),
        h('div', { class: 'list' }, h('div', { class: 'item' }, field('角色包', [h('select', { 'aria-label': '角色包', onchange: e => set({ character: e.target.value }) }, D.characters.map(c => h('option', { value: c.id, selected: c.id === D.settings.character }, `${c.name}（${c.id}）`))),
          btn('secondary', '做新角色', () => window.pet.plugin.call('character-maker', 'open').catch(() => alert('「角色工坊」插件没有加载，去「插件」页看看是不是停用了')), 'spark'), btn('secondary', '导出角色包', openExport, 'export'), btn('quiet', '打开角色包文件夹', () => window.pet.openFolder('characters'), 'folder')], null, '角色包里有人设、初始性格、立绘、台词和记忆规则。「做新角色」打开角色工坊：给一段性格初稿或人物小志（或一张参考图），AI 问几个问题、写好人设和台词、画好表情，存成新的角色包。自己做的包放进角色包文件夹也会出现在列表里。导出时不含任何记忆。'))),
        h('h2', {}, '重点记忆', info('最重要的事，每次聊天都会带上。她自己记的条目，审视时有 80% 以上把握才会改，改动在「成长」页能看到也能撤销；你写的条目她不会动。')), coreList,
        h('h2', {}, '眼前的对话', info('最近的 40 条，每次聊天都会带上。删掉的句子她就不会再读到（日记里也一起删）。聊天窗里也能「撤回」最后一轮。')), recentBox,
        h('h2', {}, '压缩记忆', info('不太重要但可能用得上的事，压成一段，每次聊天都会带上。下次审视时她会在这个基础上重写；你改过的内容她会接着用。')),
        h('div', { class: 'list' }, h('div', { class: 'item' }, compBox, h('div', { class: 'help' }, `约 ${k(M.compressedTokens)} token，上限约 ${k(cfg.compressedSize)}`))),
        h('h2', {}, '插件记忆', info('她在插件里的经历：爬塔的心得和每局结果、直播日记、跑团的结局等，由各个插件整理好放在她自己的记忆里。聊天时每个插件只带一两句；你提到「爬塔」「直播」「跑团」这些词时，那个插件的整页都会带上。爬塔心得的原本在爬塔窗口里改。')), plugMem,
        h('h2', {}, '日记', info('所有聊过的原话：还没审视的在「新日记」里，审视过的在归档里。可以按日期看、搜索，每一句都能删。')), h('div', { class: 'list' }, diary, arc),
        h('div', { class: 'controls', style: 'margin-top:14px' }, btn('quiet danger', '清空全部记忆', async () => { if (confirm('清空重点记忆、压缩记忆、日记和归档？性格变化保留。清空后不能恢复。')) { D = await S.clearMemory(); draw(); } }, 'trash'))];
    },

    growth() {
      const G = D.growth, fmtT = t => new Date(t).toLocaleString('zh-CN', { hour12: false });
      const pend = G.patches.filter(p => p.status === 'pending'), appr = G.patches.filter(p => p.status === 'approved');
      const pct = p => p != null ? `把握 ${Math.round(p * 100)}%` : '';
      const reqs = h('div', { class: 'list' }, pend.length ? pend.map(p => {
        const to = h('textarea', { rows: 2, style: 'width:100%', 'aria-label': '改成' }, p.to); to.value = p.to;
        return h('div', { class: 'item' },
          h('div', { class: 'k muted' }, `${fmtT(p.t)} · ${pct(p.p)}`),
          h('div', { class: 'change' }, h('div', {}, h('small', {}, '原来'), p.from || '（新增的特点）'), h('div', {}, h('small', {}, '想改成'), to)),
          h('div', { class: 'help' }, '理由：' + (p.reason || '')),
          (p.evidence || []).length ? h('div', { class: 'help' }, '证据：' + p.evidence.map(x => `「${x}」`).join(' ')) : null,
          h('div', { class: 'controls', style: 'margin-top:10px' },
            btn('primary', '批准', async () => { D = await S.growth.decide(p.id, 'approved', to.value.trim()); draw(); }, 'check'),
            btn('secondary', '拒绝', async () => { D = await S.growth.decide(p.id, 'rejected'); draw(); })));
      }) : h('div', { class: 'empty' }, '没有待审核的申请。她审视自身时如果觉得自己的性格确实变了，会在这里提出来。'));
      const patches = h('div', { class: 'list' }, appr.length ? [h('ul', { class: 'lines' }, appr.map(p => h('li', {}, h('span', {}, `${p.from || '（新增）'} → ${p.to}`), btn('quiet danger', '撤销', async () => { D = await S.growth.decide(p.id, 'reverted'); draw(); }, 'undo')))),
        h('div', { class: 'item' }, btn('secondary', '恢复初始性格', async () => { if (confirm('撤销所有已批准的性格变化，回到角色包里的初始性格？')) { D = await S.growth.restore(); draw(); } }, 'undo'))] : h('div', { class: 'empty' }, '还没有。现在用的是角色包里的初始性格。'));
      const opName = { add: '新增', update: '修改', remove: '删除', demote: '降级' };
      const changes = h('div', { class: 'list' }, G.changes.length ? h('ul', { class: 'lines' }, G.changes.map(c => h('li', { class: c.undone ? 'undone' : '' },
        h('span', {}, h('small', { class: 'muted' }, `${fmtT(c.t)} · ${opName[c.op]}${c.p != null ? ' · ' + pct(c.p) : ''}`), h('br'), c.op === 'update' ? `${c.before.text} → ${c.after.text}` : (c.after || c.before).text, c.reason ? h('small', { class: 'muted' }, `（${c.reason}）`) : null),
        c.undone ? h('small', { class: 'muted' }, '已撤销') : btn('quiet', '撤销', async () => { D = await S.memory.undo(c.id); draw(); }, 'undo')))) : h('div', { class: 'empty' }, '还没有。'));
      const reviews = h('div', { class: 'list' }, G.reviews.length ? h('ul', { class: 'lines' }, G.reviews.map(b => h('li', {}, h('span', {},
        h('small', { class: 'muted' }, `${fmtT(b.t)}${b.manual ? ' · 手动' : ''}`), h('br'),
        b.error ? `没完成：${b.error}` : `读了约 ${Math.round(b.diaryTokens / 1000)}K token 日记（${b.chunks} 段）；重点记忆新增 ${b.added}、修改 ${b.updated}、删除 ${b.removed}、降级 ${b.demoted}，把握不够没改 ${b.skipped}；性格申请 ${b.requests}；压缩记忆约 ${Math.round((b.compressedTokens || 0) / 1000)}K；本次大约发送 ${Math.round(b.approxTokens / 1000)}K token`)))) : h('div', { class: 'empty' }, '还没有审视过。'));
      return [h('h1', {}, '成长'), h('p', { class: 'lead' }, '她的人设不会变，性格会在相处中慢慢变化，但每一处变化都要你批准。'),
        h('h2', {}, `性格修改申请${pend.length ? `（${pend.length}）` : ''}`, info('她审视自身时，判断模型认为有 90% 以上把握是持久变化的，才会提出来。可以改一下措辞再批准。拒绝过的不会再提。')), reqs,
        h('h2', {}, '已经确认的性格变化', info('这些会叠加在初始性格后面。和人设冲突时以人设为准。')), patches,
        h('h2', {}, '重点记忆修改记录', info('她在审视时自己改的重点记忆，每条都能撤销。')), changes,
        h('h2', {}, '审视简报'), reviews];
    },

    desk() {
      // 快捷键输入框：按下组合键就记下来（Electron 的写法），已被别的程序占用时提示
      const hotkeyField = (name, label, tip) => {
        const st = D.quiet && D.quiet.hotkeys && D.quiet.hotkeys[name], cur = (D.settings.hotkeys || {})[name] || '';
        const show = acc => acc.replace(/CommandOrControl|Control|Ctrl/g, D.mac ? '⌃' : 'Ctrl').replace(/Command|Cmd|Super|Meta/g, '⌘').replace(/Option|Alt/g, D.mac ? '⌥' : 'Alt').replace(/\+/g, D.mac ? '' : ' + ');
        const inp = h('input', { value: cur ? show(cur) : '（不用）', readonly: true, 'aria-label': label + '的快捷键', style: 'width:200px;cursor:pointer' });
        inp.onkeydown = async e => {
          e.preventDefault();
          if (['Backspace', 'Delete'].includes(e.key)) { await set({ [`hotkeys.${name}`]: '' }); D = await S.get(); return draw(); }
          if (['Control', 'Shift', 'Alt', 'Meta'].includes(e.key)) return;
          const mods = [e.ctrlKey && 'Control', e.metaKey && (D.mac ? 'Command' : 'Super'), e.altKey && 'Alt', e.shiftKey && 'Shift'].filter(Boolean);
          const code = e.code || '', key = /^Key[A-Z]$/.test(code) ? code.slice(3) : /^Digit\d$/.test(code) ? code.slice(5) : /^F\d{1,2}$/.test(code) ? code : code === 'Space' ? 'Space' : null;
          if (!key) return;
          if (!mods.length && !/^F\d/.test(key)) { inp.value = '要带 Ctrl / Alt / Shift'; return; }
          await set({ [`hotkeys.${name}`]: [...mods, key].join('+') }); D = await S.get(); draw();
        };
        const bad = st && cur && st.ok === false;
        return h('div', {}, field(label, [inp, bad ? h('span', { class: 'status bad' }, st.error || '没注册上') : cur && st && st.ok ? h('span', { class: 'status ok' }, '能用') : null], null, tip));
      };
      const s = D.settings;
      if (!D.scope.isMain) return [h('h1', {}, '桌面'), h('p', { class: 'lead' }, `${D.scope.name}在桌面上的大小。整点报时、久坐提醒只由${D.scope.mainName}负责；主动搭话的间隔等其他设置和主角色共用，在主程序设置里改。`),
        h('div', { class: 'list' }, h('div', { class: 'item' }, field('大小', h('select', { 'aria-label': '大小', onchange: e => set({ scale: Number(e.target.value) }) }, [['0.75', '小'], ['1', '中'], ['1.35', '大']].map(([v, n]) => h('option', { value: v, selected: Number(v) === s.scale }, n))))))];
      return [h('h1', {}, '桌面'), h('p', { class: 'lead' }, '她在桌面上的样子和作息。'),
        h('div', { class: 'list' },
          h('div', { class: 'item' }, field('大小', h('select', { onchange: e => set({ scale: Number(e.target.value) }) }, [['0.75', '小'], ['1', '中'], ['1.35', '大']].map(([v, n]) => h('option', { value: v, selected: Number(v) === s.scale }, n))))),
          h('div', { class: 'item' }, check('alwaysOnTop', s.alwaysOnTop, '总在最前'), check('hourlyChime', s.hourlyChime, '整点报时（8 点以后）'), check('sitReminder', s.sitReminder, '久坐提醒', '连续用电脑 45 分钟提醒一次，离开 5 分钟以上重新计时。')),
          h('div', { class: 'item' }, check('proactive.enabled', s.proactive.enabled, '主动搭话'),
            h('div', { class: 'field', style: 'margin-top:10px' }, h('label', { class: 'k' }, '间隔'), h('div', { class: 'controls' }, num('proactive.minMinutes', s.proactive.minMinutes, { min: 1 }), '到', num('proactive.maxMinutes', s.proactive.maxMinutes, { min: 1 }), '分钟')),
            h('div', { style: 'margin-top:10px' }, check('proactive.useModel', s.proactive.useModel, '用 AI 想要说的话', '开启时先问判断模型现在适不适合开口，再让待机模型想一句；关掉就只从预设台词里挑。')))),
        h('details', { class: 'more', style: 'margin-top:20px' }, h('summary', {}, '免打扰和快捷键', info('免打扰时她们全部藏起来，后台也不再主动调用模型（不自言自语、不闲聊、不看应用、不走动、不朗读）。你自己打开的聊天窗和快速提问照常能用。')),
        h('div', { class: 'list' },
          h('div', { class: 'item' }, check('dnd.autoFullscreen', (s.dnd || {}).autoFullscreen, '全屏的时候自动免打扰', '玩全屏游戏、放幻灯片、全屏看视频、投屏时自动藏起来，退出全屏几秒后自己回来。'),
            D.quiet && D.quiet.on ? h('div', { class: 'help' }, `现在是免打扰（${D.quiet.why === 'fullscreen' ? '全屏中' : '你手动开的'}）。点托盘 / 菜单栏图标，或者再按一次快捷键回来。`) : null),
          h('div', { class: 'item' }, hotkeyField('hide', '藏起来 / 回来', '老板键：按一下全部藏起来并进入免打扰，再按一下回来。'), hotkeyField('quick', '快速提问', '在屏幕上方弹出一个输入框，问完按 Esc 收起。也能把图片、文件拖进去。'),
            h('div', { class: 'help' }, '怎么设快捷键', info('点输入框，按下想用的组合键（要带 Ctrl / Alt / Shift' + (D.mac ? ' / ⌘' : '') + ' 里的至少一个）。按退格键清空就是不用这个快捷键。')))))];
    },

    plugins() {
      const RISK = { low: '低风险', medium: '中风险', high: '高风险' }, perm = k => (D.permNames && D.permNames[k]) || k;
      const toggle = async (p, on, box) => {
        let r = await S.togglePlugin(p.id, on);
        if (r && r.needConfirm) {
          if (!confirm(`「${p.name || p.id}」被判为高风险：${(p.review.report && p.review.report.reason) || ''}\n\n它运行起来能动你的文件、key 和 AI 连接。真的要信任吗？`) || !confirm('再确认一次：信任这个高风险插件？')) { box.checked = false; return; }
          r = await S.togglePlugin(p.id, on, true);
        }
        if (r && r.ok === false) { box.checked = false; alert(r.error); return; }
        D = await S.get(); draw();
      };
      const report = p => {
        const rv = p.review || {}, rep = rv.report;
        if (p.builtin || !rep) return null;
        const list = (title, items) => items && items.length ? h('div', { style: 'margin-top:6px' }, h('b', {}, title), h('ul', { style: 'margin:2px 0 0 18px;padding:0' }, items.map(x => h('li', {}, x)))) : null;
        return h('div', { class: 'help', style: 'margin:8px 0 0 24px;padding:10px 12px;border:1px solid var(--line);border-radius:8px' },
          h('div', {}, h('span', { class: 'badge' + (rep.risk === 'low' ? ' user' : ' warn') }, RISK[rep.risk] || rep.risk), ' ', rep.summary || '', rv.state === 'stale' ? h('span', { class: 'badge warn' }, '文件改过，报告已过期') : null),
          rep.reason ? h('div', { style: 'margin-top:6px' }, rep.reason) : null,
          list('没法审的原因', rep.problems),
          list('它会做的事', rep.does),
          list('声明的权限', (rep.declared || []).map(perm)),
          list('没声明却用到的', (rep.undeclared || []).map(perm)),
          list('可疑的地方', [...(rep.suspicious || []).map(x => `${x.file}：${x.why}`), ...(rep.staticNotes || []).map(x => `${x.file} 第 ${x.line} 行：${x.why}`)]),
          h('div', { class: 'muted', style: 'margin-top:6px' }, `审查于 ${new Date(rep.at).toLocaleString()}` + (rep.judgeDanger != null ? ` · ${rep.judgeStrong ? '主力模型' : '判断模型'}复核给的危险概率 ${Math.round(rep.judgeDanger * 100)}%` : ' · 没能复核')));
      };
      const reviewBtn = p => {
        if (p.builtin) return null;
        const st = (p.review || {}).state;
        return btn('secondary', st === 'none' ? '让 AI 审查' : '重新审查', async e => {
          const el = e.currentTarget;
          const strong = await askStrong('AI 审完插件代码后，还会单独复核一遍有没有危险行为，这一步');
          if (strong === null) return;
          el.disabled = true; el.textContent = '审查中…（会花一点 token）';
          const r = await S.reviewPlugin(p.id, strong);
          if (!r.ok) { alert(r.error); el.disabled = false; el.textContent = '让 AI 审查'; return; }
          D = r.data; draw();
        }, 'search', { style: 'margin:8px 0 0 24px' });
      };
      const canCheck = p => p.builtin || ['reviewed', 'trusted'].includes((p.review || {}).state);
      const ext = !!(D.settings.plugins || {}).allowExternal;
      const WARN = '外部插件和这个程序本身权限一样大：能读写你电脑上的文件、联网、运行命令、读到环境变量里的 API key。\n\n插件声明的权限只管它通过插件接口做的事，程序关不住它直接做别的；AI 审查是帮你读一遍代码，也可能看漏。\n\n只装你信得过的人写的插件。确定打开吗？';
      const extSwitch = h('div', { class: 'item', style: 'display:flex;align-items:center;gap:4px' }, h('label', { class: 'check' }, h('input', { type: 'checkbox', id: 'allowExternal', checked: ext, onchange: e => { if (e.target.checked && !confirm(WARN)) { e.target.checked = false; return; } set({ 'plugins.allowExternal': e.target.checked }); } }), h('b', {}, '允许运行外部插件（别人写的）')),
        info('默认关着。外部插件跑起来和程序本身权限一样大，没有沙箱能关住它，所以要你自己打开这个总开关；关着的时候，下面标着「外部」的插件一个都不会运行。自带的插件不受影响。重启后生效。'));
      return [h('h1', {}, '插件'), h('p', { class: 'lead' }, '插件能给她加菜单项、新的 AI 连接和各种小功能。改动重启后生效。'),
        h('div', { class: 'list', style: 'margin-bottom:14px' }, extSwitch),
        h('div', { class: 'list' }, D.plugins.length ? D.plugins.map(p => h('div', { class: 'item' },
          h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: p.enabled, disabled: !p.enabled && (!canCheck(p) || (!p.builtin && !ext)), onchange: e => toggle(p, e.target.checked, e.target) }),
            h('b', {}, p.name || p.id), h('span', { class: 'muted' }, p.version || ''), p.builtin ? null : h('span', { class: 'badge' }, '外部')),
          h('div', { class: 'help', style: 'margin-left:24px' }, `${p.description || ''} · ${p.status}`),
          report(p), reviewBtn(p)))
          : h('div', { class: 'empty' }, '没有插件。')),
        h('div', { class: 'controls', style: 'margin-top:14px' }, btn('secondary', '打开插件文件夹', () => window.pet.openFolder('plugins'), 'folder'),
          info('别人写的插件要先打开上面的总开关，再让 AI 读一遍代码、写出报告，你看过点信任才会运行；插件文件一改就要重新审。审查只是帮你看代码，不是保证，只装你信得过的。'))];
    },
  };

  // ---------- 框架 ----------
  const nav = document.getElementById('nav');
  function drawNav() {
    nav.replaceChildren(...PAGES.map(([id, label, ic]) => h('button', { type: 'button', 'aria-current': id === page ? 'page' : null, onclick: () => { page = id; drawNav(); draw(); main.scrollTop = 0; } }, icon(ic), label)));
  }
  document.getElementById('foot').append(
    btn('quiet', '撤销上一次修改', async () => { await S.undo(); }, 'undo'),
    btn('quiet', '打开数据文件夹', () => window.pet.openFolder('data'), 'folder'),
    btn('quiet', '换位置…', () => dataPlaceDialog(), 'desk', { id: 'dataPlace', 'data-tip': '把数据文件夹（记忆、设置、角色包、缓存）换到别的盘' }));

  // 数据文件夹换位置：选文件夹 → 说清楚会怎么做（搬过去 / 改用那里已有的）→ 确定后重启
  async function dataPlaceDialog() {
    const loc = await window.pet.dataDir.state(), dlg = h('dialog', { class: 'modal' }), body = h('div');
    const clean = e => String((e && e.message) || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
    let plan = null, err = '';
    const pick = async which => { err = ''; try { plan = await window.pet.dataDir.pick(which) || plan; } catch (e) { err = clean(e); } paint(); };
    const paint = () => body.replaceChildren(
      h('p', { class: 'help' }, '现在放在：', h('br'), h('b', { style: 'overflow-wrap:anywhere' }, loc.dir)),
      loc.env ? h('p', { class: 'help' }, '启动时用 XIAOKE_PET_DATA 指定了数据文件夹，这里不能改。') : null,
      plan ? h('p', { class: 'help' }, h('b', {}, plan.mode === 'use' ? '改用：' : '搬到：'), h('span', { style: 'overflow-wrap:anywhere' }, plan.dir), h('br'), plan.note, h('br'), '确定后程序会重新启动一次。搬的时候先完整复制、核对，都对了才删掉原来的。') : null,
      err ? h('p', { class: 'help', style: 'color:var(--err)' }, err) : null,
      h('div', { class: 'controls', style: 'margin-top:14px;justify-content:flex-end' },
        loc.env ? null : btn('secondary', '选文件夹…', () => pick(), 'folder'),
        loc.env || !loc.custom ? null : btn('quiet', '改回默认位置', () => pick('default')),
        btn('secondary', '取消', () => dlg.close()),
        plan ? btn('primary', '确定，重新启动', async e => { e.currentTarget.disabled = true; try { await window.pet.dataDir.apply(plan); } catch (x) { err = clean(x); plan = null; paint(); } }) : null));
    dlg.append(h('h2', { style: 'margin-top:0' }, '数据放在哪'), h('p', { class: 'help' }, '聊天记录、记忆、设置、角色包、插件数据和程序缓存都在这一个文件夹里。'), body);
    paint(); document.body.append(dlg); dlg.addEventListener('close', () => dlg.remove()); dlg.showModal();
  }

  async function draw(refetch) {
    if (refetch || !D) { D = await S.get(); syncPages(); if (D.page && !draw.paged) { page = D.page; draw.paged = true; } drawNav(); }
    document.getElementById('who-name').textContent = D.current.name;
    document.title = D.scope.isMain ? '设置' : `设置 · ${D.scope.name}`;  // 不然几个 AI 的设置窗在任务栏里都叫「设置」
    if (D.current.avatar) document.getElementById('avatar').style.backgroundImage = `url("${D.current.avatar}")`;
    const scroll = main.scrollTop, active = document.activeElement && document.activeElement.getAttribute('aria-label');
    main.replaceChildren(...[pages[page] ? pages[page]() : pluginPage(page)].flat(2).filter(Boolean));
    leadsToInfo(main);
    for (const x of [...main.querySelectorAll('[data-merge]')]) { const t = main.querySelector('h1'); if (!t) continue; const i = t.querySelector('.i'); if (i) { i.dataset.tip += '\n\n' + x.textContent.trim(); i.setAttribute('aria-label', '说明：' + i.dataset.tip); } else t.append(info(x.textContent.trim())); x.remove(); }
    main.scrollTop = scroll;
    if (active) { const el = main.querySelector(`[aria-label="${CSS.escape(active)}"]`); if (el) el.focus(); }
  }
  window.pet.on('settings:page', p => { page = p; drawNav(); draw(true); });
  let t; window.pet.on('settings:changed', () => { clearTimeout(t); t = setTimeout(() => draw(true), 250); });
  draw(true);
})();
