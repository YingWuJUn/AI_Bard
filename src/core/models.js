// 按角色（idle / chat / judge / image）调用设置里选中的模型。
const path = require('path');
const { EventEmitter } = require('events');
const { est } = require('./memory');
const adapters = require('./adapters');
const { tags } = require('./model-catalog');
// 选模型控件里不碰页面的那一半（努力度怎么拆、怎么拼），界面和这里用同一份
const MP = require('../renderer/model-pick');
// 全部的努力度档位（各连接只支持其中几档，见 describeConnection 的 efforts）
const EFFORTS = MP.EFFORTS;
// 努力度（思考的努力程度）：只传这个连接支持的；不支持或没选就不传，用模型自己的默认
const effortsOf = (a, o) => (a.effortsFor ? a.effortsFor(o) : a.efforts) || [];
const effortOf = (a, o, e) => (e && effortsOf(a, o).includes(e) ? e : '');
const QUOTA_RETRY_MS = 60 * 60 * 1000;
const ROLE_NAMES = { chat: '语言模型', idle: '待机模型', judge: '判断模型', image: '绘图模型' };

function parseJSON(text) {
  try { return JSON.parse(text); } catch {}
  const m = text && text.match(/\{[\s\S]*\}/);
  if (m) { try { return JSON.parse(m[0]); } catch {} }
  // 前面先说了几句带花括号的话（比如 Claude Code 精简模式偶尔先写一段思路）：从后往前找能解析的那段
  if (text) { const end = text.lastIndexOf('}'); for (let i = text.lastIndexOf('{', end); i >= 0 && end > 0; i = text.lastIndexOf('{', i - 1)) { try { const v = JSON.parse(text.slice(i, end + 1)); if (v && typeof v === 'object') return v; } catch {} if (i === 0) break; } }
  // 带上原文：有的地方（比如聊天室）模型直接回了一句话，也能拿来用
  // 错误信息里不带模型原文（原文可能复述了屏幕上或聊天里的内容，错误信息会进日志、进记忆文件）；要用原文的地方读 e.raw
  throw Object.assign(new Error(`模型没有返回有效的 JSON（回了 ${String(text || '').length} 个字）`), { code: 'json', raw: String(text || '') });
}

// 每次调用模型后发出 'usage' 事件：{ t, role, provider, providerName, type, model, input, output, total, estimated, cacheRead, cacheWrite }
// input 含缓存读写的部分；cacheRead / cacheWrite 是其中从缓存读的、写进缓存的（服务商告诉我们的才有）
// 服务商返回了用量就用真实数字；没返回的（自定义命令等）按字数估算，estimated 为 true。
class ModelHub extends EventEmitter {
  constructor(settings, workDir) { super(); this.settings = settings; this.workDir = workDir; this.quotaOut = {}; }
  track(role, a, c, provider, inputText) {
    let got = null;
    const onUsage = u => { got = u; };
    const tr = { onUsage, extraInput: 0 };
    tr.done = (outText, failed) => {
      const u = got || (failed ? { input: 0, output: 0, estimated: true } : { input: est(inputText) + tr.extraInput, output: est(outText), estimated: true });
      const input = u.input || 0, output = u.output || 0, total = u.total || input + output;
      this.emit('usage', { t: Date.now(), role, provider: provider.id, providerName: provider.name, type: a.id, model: c.model || '', input, output, total, estimated: !!u.estimated, onlyTotal: !!(u.total && !u.input && !u.output), failed: !!failed, cacheRead: u.cacheRead || 0, cacheWrite: u.cacheWrite || 0, ...(typeof u.cacheWrite1h === 'number' ? { cacheWrite1h: u.cacheWrite1h } : {}) });
    };
    return tr;
  }
  cfg(role) { return this.settings.get('models')[role] || { adapter: '', model: '' }; }
  isSet(role) { const c = this.cfg(role); return !!(c.adapter && (this.settings.get('providers') || []).some(p => p.id === c.adapter)); }
  // id 是用户在「连接」里添加的连接
  resolve(id) {
    const p = (this.settings.get('providers') || []).find(x => x.id === id);
    if (!p) throw Object.assign(new Error(id ? `找不到连接 ${id}，到设置里重新选一下` : '还没选模型'), { code: 'unset' });
    const a = adapters.get(p.type);
    if (!a) throw new Error(`连接「${p.name}」的类型 ${p.type} 已经不存在了`);
    return { a, options: { ...adapters.defaults(a), ...p.options }, provider: p };
  }
  // 这个用途现在用的连接是不是「只出文字」的：API 连接、Ollama、不加载工具的 Claude Code。
  // Codex、反重力、自定义命令这类自己能读这台电脑上的文件，别的电脑写的提示词不能直接交给它们（联机工作室接活前要看这个）。
  // Claude API 额度用完会换成 Claude Code 连接，那个连接也要是只出文字的才算
  textOnly(role) {
    try {
      const { a, options } = this.adapter(role), ok = (x, o) => (typeof x.textOnly === 'function' ? x.textOnly(o) === true : x.textOnly === true);
      if (!ok(a, options)) return false;
      const sub = this.subFor(a); return !sub || ok(sub.a, sub.options);
    } catch { return false; }
  }
  adapter(role) {
    const c = this.cfg(role);
    if (!this.isSet(role)) throw Object.assign(new Error(`还没设置${ROLE_NAMES[role] || role}`), { code: 'unset', role });
    return { c, ...this.resolve(c.adapter) };
  }
  // 某个连接能用的模型：类型自带的 + 服务商实时列表（能拉到的话）
  async listModels(id) {
    const { a, options } = this.resolve(id);
    const base = a.modelsFor ? a.modelsFor(options) : (a.models || []);
    let live = [], failed = false;
    if (a.listModels) { try { live = await a.listModels(options); } catch { failed = true; } }
    live = live.filter(m => !base.includes(m));
    // tags：每个模型是最新的（latest）、旧的（old）还是认不出是哪家的（other），设置页按「显示旧模型」开关过滤
    // failed：实时列表这次没拉到（界面不把它当成「拉到了、是空的」记下来）
    return { suggested: base, live, tags: tags([...base, ...live]), ...(failed ? { failed: true } : {}) };
  }
  // images: [{ mime, data(base64) }] 附在最后一条用户消息上（看图）；use: { adapter, model } 临时换成指定的连接和模型；label：用量统计里记成什么用途
  // allowDisk：看图时允许连接把图片临时存成文件（Codex 命令行只能这样看图）；默认不允许
  // webSearch: { maxUses }：让模型先联网搜（只有支持的连接：Claude Code、Gemini API、Claude API）；onSources(list, searches) 拿到搜到的网页
  /** @param {string} role @param {import('./types').LlmOptions} opts */
  async llm(role, { system, messages = [], schema, images, use, label, allowDisk = false, maxTokens, webSearch, onSources, session, cache }) {
    let a, c, options, provider;
    if (use && use.adapter) { ({ a, options, provider } = this.resolve(use.adapter)); c = { adapter: use.adapter, model: use.model || '', effort: use.effort || '' }; }
    else ({ a, c, options, provider } = this.adapter(role));
    if (!a.chat) throw new Error(`${a.name} 不能用来聊天`);
    if (webSearch && !a.webSearch) throw new Error(`「${provider.name}」不能联网搜索，换一个 Claude Code、Gemini API 或 Claude API 连接`);
    if (images && images.length && !a.vision) throw new Error(`${provider.name} 不能看图，换一个支持看图的连接`);
    if (images && images.length && a.visionViaFile && !allowDisk) throw Object.assign(new Error(`「${provider.name}」看图要先把截图存成临时文件，你没允许，所以没看。可以在「生活方式」里允许，或者换一个能直接传图的连接`), { code: 'disk' });
    // Claude API 额度用完以后这一小时都直接走 Claude Code 订阅，过了一小时再试一次 API（可能已经充值了）
    const out = this.quotaOut[provider.id], sub = !(images && images.length) && this.subFor(a);
    if (out && sub && Date.now() - out < QUOTA_RETRY_MS) ({ a, options, provider } = sub);
    const call = async (a, options, provider) => {
      const tr = this.track(label || role, a, c, provider, system + messages.map(m => m.content).join('') + (schema ? JSON.stringify(schema) : ''));
      if (images && images.length) tr.extraInput = images.length * 1500;
      let text;
      try { text = await a.chat({ system, messages, schema, images, maxTokens, ...(webSearch ? { webSearch, onSources } : {}), model: c.model, effort: effortOf(a, options, c.effort), options, workDir: path.join(this.workDir, role), onUsage: tr.onUsage, ...(session ? { session } : {}), ...(cache ? { cache } : {}) }); }
      catch (e) { tr.done('', true); throw e; }
      tr.done(text);
      return text;
    };
    let text;
    try { text = await call(a, options, provider); }
    catch (e) {
      if (e.code !== 'quota' || !sub || a === sub.a) throw e;
      this.quotaOut[provider.id] = Date.now();
      this.emit('fallback', { t: Date.now(), from: provider.name, to: sub.provider.name, why: e.message });
      text = await call(sub.a, sub.options, sub.provider);
    }
    if (out && (!sub || a !== sub.a)) delete this.quotaOut[provider.id];   // 又能用 API 了
    return schema ? parseJSON(text) : text;
  }
  // Claude API 额度用完时换用的 Claude Code 连接（用户 2026-11-26「用完 api 额度后直接切换成订阅的额度」）；设置 quotaFallback: false 关掉
  subFor(a) {
    if (a.id !== 'claude-api' || this.settings.get('quotaFallback') === false) return null;
    const p = (this.settings.get('providers') || []).find(x => x.type === 'cli-claude');
    if (!p) return null;
    try { const r = this.resolve(p.id); return r.a.chat && (!r.a.available || r.a.available(r.options)) ? r : null; } catch { return null; }
  }
  // 给选模型控件（src/renderer/model-pick.js）看的连接列表：每个连接能选哪些模型、哪几档努力度。
  // 设置页和所有插件窗口都从这里拿，保证各处列出来的一样。filter(适配器) 返回 false 的不列
  connections(filter) {
    return (this.settings.get('providers') || []).map(p => ({ p, a: adapters.get(p.type) })).filter(x => x.a && (!filter || filter(x.a)))
      .map(({ p, a }) => describeConnection(p, a));
  }
  // 一个连接的说明；连接已经不在了是 null
  connection(id) {
    const p = (this.settings.get('providers') || []).find(x => x.id === id), a = p && adapters.get(p.type);
    return a ? describeConnection(p, a) : null;
  }
  // 插件窗口里的选模型控件要的另外两样，和设置页一致：哪些模型算旧的、要不要列旧模型
  pickInfo(conns) {
    return { tags: tags((conns || this.connections()).flatMap(c => [...(c.models || []), ...(c.imageModels || [])])), showOld: !!this.settings.get('showOldModels') };
  }
  // 同一个连接和模型、这件事单独换一档努力度（爬塔、星露谷…）：算出真正发出去的 use。
  //   from：{ adapter, model } 指定的连接；或者角色名（'chat' / 'idle'，跟她自己的模型）
  //   连接不支持这一档就不传；努力度写在模型名里的连接（反重力）换名字后面那档，目录里没有这个组合就不动
  // 角色没设、或者跟她的模型又没单独选努力度：返回 null（调用方照平常的方式调用）
  effortUse(from, effort) {
    const c = typeof from === 'string' ? (this.isSet(from) ? this.cfg(from) : null) : from;
    if (!c || !c.adapter) return null;
    if (typeof from === 'string' && !effort) return null;
    const conn = this.connection(c.adapter);
    if (!conn) return { adapter: c.adapter, model: c.model || '' };   // 连接不在了：照原样交给 llm()，由它报「找不到连接」
    const r = MP.applyEffort(conn, c.model, effort);
    return { adapter: c.adapter, model: r.model, ...(r.effort ? { effort: r.effort } : {}) };
  }
  // 能联网搜索的连接（爬塔「找思路」用）
  searchConnections() { return this.connections(a => a.webSearch && a.chat); }
  // 能聊天的所有连接（插件单独选连接时用，比如爬塔单独用一个模型）
  chatConnections() { return this.connections(a => a.chat); }
  // 没设判断模型时用待机模型代替，待机模型也没设才用语言模型（用户 2026-11-11：判断很频繁，别默认用贵的）
  judgeRole() { return this.isSet('judge') ? 'judge' : this.isSet('idle') ? 'idle' : 'chat'; }
  canJudge() { return this.isSet('judge') || this.isSet('idle') || this.isSet('chat'); }
  // questions: { name: { type: 'noul', instructions } | { type: 'choice', instructions, options: [] } }
  // strong：这次用主力模型（语言模型）来判断，比如插件安全复核、导出前的隐私检查，用户选了更准的（用户 2026-11-11）
  async judge(state, questions, { strong = false } = {}) {
    const role = strong && this.isSet('chat') ? 'chat' : this.judgeRole();
    const { a, c, options, provider } = this.adapter(role);
    if (a.judge) {
      const tr = this.track('judge', a, c, provider, (typeof state === 'string' ? state : JSON.stringify(state)) + JSON.stringify(questions));
      const r = await a.judge({ state, questions, model: c.model, options, onUsage: tr.onUsage });
      tr.done(JSON.stringify(r)); return r;
    }
    // 用普通语言模型做判断：让它直接给概率
    const props = {}; const req = [];
    for (const [k, v] of Object.entries(questions)) {
      props[k] = v.type === 'choice' ? { type: 'string', enum: v.options } : { type: 'number' };
      req.push(k);
    }
    const schema = { type: 'object', properties: props, required: req, additionalProperties: false };
    const system = '你是判断器。根据情况回答每个问题。是非题给 0 到 1 之间的概率（1 表示肯定是），选择题给出最合适的选项。\n' +
      Object.entries(questions).map(([k, v]) => `${k}：${v.instructions}`).join('\n');
    const r = await this.llm(role, { system, messages: [{ role: 'user', content: typeof state === 'string' ? state : JSON.stringify(state) }], schema });
    const out = {};
    for (const [k, v] of Object.entries(questions)) out[k] = v.type === 'choice' ? { [r[k]]: 1 } : Number(r[k]);
    return out;
  }
  async image({ prompt, refImages, outPath }) {
    const { a, c, options, provider } = this.adapter('image');
    if (!a.generateImage) throw new Error(`${a.name} 不能画图`);
    const tr = this.track('image', a, c, provider, prompt);
    const out = await a.generateImage({ prompt, refImages, outPath, model: c.model, options, workDir: path.join(this.workDir, 'image'), onUsage: tr.onUsage });
    tr.done(''); return out;
  }
  async test(role) {
    if (role === 'judge' && !this.isSet('judge')) throw new Error(`还没设置判断模型（现在用${this.isSet('idle') ? '待机' : '语言'}模型代替）`);
    if (role === 'judge') return JSON.stringify(await this.judge('用户刚说了"早上好"。', { ok: { type: 'noul', instructions: '这是一句问候吗？' } }));
    if (role === 'image') { const { a } = this.adapter('image'); return a.generateImage ? `${a.name} 支持画图（测试画图会消耗额度，请用聊天触发）` : `${a.name} 不支持画图`; }
    return await this.llm(role, { system: '用一句很短的中文打个招呼。', messages: [{ role: 'user', content: '你好' }] });
  }
}

// 连接能不能用（命令行工具要到 PATH 里一个个文件夹找）：结果留 20 秒。
// 游戏窗口每秒推几次状态、每次都带着连接列表，不能每次都去翻一遍磁盘；设置页打开时传 fresh 重新查
const AVAIL_TTL = 20000, availCache = new Map();
function availableOf(p, a, o, fresh) {
  if (!a.available) return true;
  const key = p.id + '\n' + a.id + '\n' + JSON.stringify(o), hit = availCache.get(key);
  if (hit && !fresh && Date.now() - hit.t < AVAIL_TTL) return hit.ok;
  let ok = false; try { ok = !!a.available(o); } catch {}
  if (availCache.size > 200) availCache.clear();
  availCache.set(key, { ok, t: Date.now() });
  return ok;
}

// 一个连接在界面上要用到的全部信息。available 算不出来（比如找命令时出错）就当还不能用
// effortInName：努力度写在模型名里（反重力）。连接自己的参数模板里单独写了 {effort} 的不算（那是分开传的，努力度照普通连接存）
function describeConnection(p, a, { fresh = false } = {}) {
  const o = { ...adapters.defaults(a), ...p.options };
  const efforts = effortsOf(a, o);
  return {
    id: p.id, name: p.name, type: p.type, kinds: a.kinds || [], vision: !!a.vision, visionViaFile: !!a.visionViaFile,
    models: (a.modelsFor ? a.modelsFor(o) : a.models) || [], imageModels: (a.imageModelsFor ? a.imageModelsFor(o) : a.imageModels) || [],
    efforts, effortInName: !!a.effortInName && !efforts.length, available: availableOf(p, a, o, fresh),
    modelNames: require('./model-catalog').aliasNames((a.modelsFor ? a.modelsFor(o) : a.models) || []),
  };
}

const bestChoice = obj => Object.entries(obj || {}).sort((a, b) => b[1] - a[1])[0] || [null, 0];
module.exports = { ModelHub, parseJSON, bestChoice, effortsOf, describeConnection, EFFORTS };
