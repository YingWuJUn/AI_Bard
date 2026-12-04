// 爬塔和星露谷共用：「她出手用哪个模型」「找思路 / 请教用哪个连接」这几份设置怎么存、怎么显示、调用时怎么算。
// 游戏的后台（Node）和设置窗口（页面里 <script>，要先载入 src/renderer/model-pick.js）都用这一份，免得两边、两个游戏各算各的。
//
// 出手的模型存成三样（沿用以前的格式，旧设置不用迁移）：
//   model   'chat' | 'idle'：跟她的语言模型还是待机模型
//   play    { adapter, model }：单独选的连接和模型；adapter 为空就是跟她自己的
//   effort  这件事单独用的努力度；空 = 不另外设
(function (root, factory) {
  const MP = root ? root.ModelPick : require('../../src/renderer/model-pick');
  const api = factory(MP);
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.PlayModel = api;
})(typeof window !== 'undefined' ? window : null, function (MP) {
  const EFFORTS = MP.EFFORTS;
  const text = (x, n = 80) => String(x || '').trim().slice(0, n);
  const cleanEffort = e => (EFFORTS.includes(e) ? e : '');
  // 页面发来的设置先洗一遍再存
  const cleanPlay = x => ({ adapter: text((x || {}).adapter), model: text((x || {}).model) });
  const cleanUse = x => ({ ...cleanPlay(x), effort: cleanEffort((x || {}).effort) });

  // ---------- 后台 ----------
  // 她现在实际跟的是哪个角色的模型：选的那个没设就用另一个
  const roleOf = (cfg, hub) => (cfg.model === 'idle' ? (hub.isSet('idle') ? 'idle' : 'chat') : (hub.isSet('chat') ? 'chat' : 'idle'));
  // 这一步调用模型时要不要换连接、模型或努力度：返回 { use } 或 {}（照她平常的模型调用）。
  // extra：这一步另外指定的努力度（爬塔普通小怪战那一档），有就盖过 cfg.effort
  function effortUseOf(cfg, p, extra) {
    const hub = p && p.models;
    if (!hub || !hub.effortUse) return {};
    const own = cfg.play && cfg.play.adapter ? cfg.play : null, from = own || roleOf(cfg, hub);
    let effort = extra || cfg.effort || '';
    // 这一步另外指定的那档在现在的模型上用不了（设好以后换了模型）：退回平常那档。不然它用不上、还把平常那档盖掉了
    if (extra && extra !== cfg.effort && hub.connection && hub.cfg) {
      const c = own || (hub.isSet(from) ? hub.cfg(from) : null), conn = c && c.adapter ? hub.connection(c.adapter) : null;
      if (conn && !MP.effortsOfValue([{ ...conn, id: c.adapter }], { adapter: c.adapter, model: c.model || '' }).includes(extra)) effort = cfg.effort || '';
    }
    const use = hub.effortUse(from, effort);
    return use ? { use } : {};
  }
  // 「跟她的语言模型 / 待机模型」现在各是哪个连接、哪个模型（设置窗口按它列能选的努力度）
  function follows(hub) {
    const of = want => { if (!hub || !hub.isSet) return null; const r = roleOf({ model: want }, hub); if (!hub.isSet(r)) return null; const c = hub.cfg(r); return { adapter: c.adapter, model: c.model || '' }; };
    return { chat: of('chat'), idle: of('idle') };
  }
  // 找思路、请教用哪个连接：want.adapter 是 'off' 不用；明确选了的就用它，它不在了返回 null（不悄悄换成别的连接、再把原来的模型名发过去）；
  // 没选才用 auto(list) 自动挑。返回 { conn, gone }
  function pickConn(list, want, auto) {
    const w = want || {};
    if (w.adapter === 'off') return { conn: null, gone: false };
    if (w.adapter) { const conn = (list || []).find(c => c.id === w.adapter) || null; return { conn, gone: !conn }; }
    return { conn: auto(list || []) || null, gone: false };
  }
  // 旧设置里有「自动选连接、但另外指定了模型」的写法，设置窗口里显示不出来也改不了：
  // 设置窗口显示时把它算到现在自动选中的那个连接上（看得见、改得了、能清掉）。只在窗口里这样显示，存的还是「自动」：
  // 你在窗口里点了保存才写下来；不然以后加了更优先的连接，自动选还是会跟过去。返回显示用的值，不用换返回 null
  function pinAuto(want, conn) {
    const w = want || {};
    return !w.adapter && w.model && conn ? { adapter: conn.id, model: w.model, effort: cleanEffort(w.effort) } : null;
  }

  // ---------- 设置窗口 ----------
  // 存的设置 → 选模型控件的值
  function toPick(cfg, conns) {
    const pl = cfg.play || {}, conn = (conns || []).find(x => x.id === pl.adapter);
    if (!pl.adapter) return { adapter: cfg.model === 'idle' ? 'idle' : 'chat', model: '', effort: cfg.effort || '' };
    // 努力度写在模型名里的连接（反重力）：单独设的那档已经换进名字里了，控件上显示的就是实际用的名字
    if (conn && conn.effortInName) return { adapter: pl.adapter, model: MP.applyEffort(conn, pl.model, cfg.effort).model, effort: '' };
    return { adapter: pl.adapter, model: pl.model || '', effort: cfg.effort || '' };
  }
  // 选模型控件的值 → 存的设置 { model, play, effort }
  function fromPick(pv, conns, cfg) {
    if (pv.adapter === 'chat' || pv.adapter === 'idle') return { model: pv.adapter, play: { adapter: '', model: '' }, effort: pv.effort || '' };
    const conn = (conns || []).find(x => x.id === pv.adapter);
    // 只有努力度写在模型名里的连接才从名字里读档位；普通连接叫 xxx-high 的模型，名字就是名字
    return { model: cfg.model === 'idle' ? 'idle' : 'chat', play: { adapter: pv.adapter, model: pv.model || '' }, effort: conn && conn.effortInName ? MP.toView(conn, pv).effort : pv.effort || '' };
  }
  // 控件上选的这个值，实际是哪个连接、哪个模型（假选项换成它跟的那个）
  const target = (pv, follow) => (pv.adapter === 'chat' || pv.adapter === 'idle' ? (follow || {})[pv.adapter] || null : pv);
  // 这个值还能单独换哪几档努力度（「普通小怪战」那个下拉框用）
  const effortsOf = (pv, conns, follow) => MP.effortsOfValue(conns, target(pv, follow));

  return { EFFORTS, cleanEffort, cleanPlay, cleanUse, roleOf, effortUseOf, follows, pickConn, pinAuto, toPick, fromPick, target, effortsOf };
});
