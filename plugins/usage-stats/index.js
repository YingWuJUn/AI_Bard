// 用量统计：监听程序的 usage 事件，按月存成 <插件数据>/usage-YYYY-MM.jsonl，只存在本机。
const fs = require('fs');
const path = require('path');

const ROLE = { chat: '聊天', idle: '待机', judge: '判断', image: '画图', vision: '看图', studio: '工作室' };
// 按本地时间分月（和「今天」的算法一致）
const month = t => { const d = new Date(t); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`; };

module.exports = function activate(api) {
  fs.mkdirSync(api.dataDir, { recursive: true });
  const fileOf = m => path.join(api.dataDir, `usage-${m}.jsonl`);
  const files = () => fs.readdirSync(api.dataDir).filter(f => /^usage-\d{4}-\d{2}\.jsonl$/.test(f)).sort();
  // 读过的月份留在内存里，新记录直接追加，不用每次打开设置都重新解析
  const cache = new Map();
  const read = f => {
    if (!cache.has(f)) cache.set(f, fs.readFileSync(path.join(api.dataDir, f), 'utf8').split('\n').filter(Boolean).map(l => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean));
    return cache.get(f);
  };

  // 设置：花费显示成什么币种
  const cfgFile = path.join(api.dataDir, 'config.json');
  let cfg = { currency: 'CNY' }; try { cfg = { ...cfg, ...JSON.parse(fs.readFileSync(cfgFile, 'utf8')) }; } catch {}
  // 一条记录按公开 API 价值多少美元；不知道单价返回 null。只有总数的（Codex 命令行）全按输入价算
  const usdOf = r => r.failed ? 0 : r.onlyTotal ? api.costOf(r.model, r.total || 0, 0, r.t) : api.costOf(r.model, r.input || 0, r.output || 0, r.t, { read: r.cacheRead, write: r.cacheWrite, write1h: r.cacheWrite1h });

  api.on('usage', u => {
    const row = { t: u.t, pet: u.pet, petName: u.petName, role: u.role, provider: u.provider, providerName: u.providerName, type: u.type, model: u.model, input: u.input, output: u.output, total: u.total, estimated: u.estimated, onlyTotal: u.onlyTotal, failed: u.failed, ...(u.cacheRead || u.cacheWrite ? { cacheRead: u.cacheRead || 0, cacheWrite: u.cacheWrite || 0 } : {}), ...(u.cacheWrite && typeof u.cacheWrite1h === 'number' ? { cacheWrite1h: u.cacheWrite1h } : {}) };
    try { const m = month(u.t); fs.appendFileSync(fileOf(m), JSON.stringify(row) + '\n'); const c = cache.get(`usage-${m}.jsonl`); if (c) c.push(row); } catch (e) { api.log('写入失败', e.message); }
  });

  // 汇总：period = today | 7d | 30d | all
  api.handle('summary', ({ period = 'today' } = {}) => {
    const now = new Date(), start = period === 'today' ? new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
      : period === '7d' ? Date.now() - 7 * 86400e3 : period === '30d' ? Date.now() - 30 * 86400e3 : 0;
    const startMonth = start ? month(start) : '0000-00';
    const rows = files().filter(f => f.slice(6, 13) >= startMonth).flatMap(read).filter(r => r.t >= start);
    const groups = { provider: {}, model: {}, role: {}, pet: {}, day: {} };
    const add = (g, key, label, r, c) => {
      const x = g[key] = g[key] || { key, label, calls: 0, failed: 0, input: 0, output: 0, total: 0, estimated: 0, onlyTotal: 0, usd: 0, unpriced: 0 };
      if (c == null) x.unpriced++; else x.usd += c;
      x.calls++; if (r.failed) x.failed++; x.cacheRead = (x.cacheRead || 0) + (r.cacheRead || 0); x.input += r.input || 0; x.output += r.output || 0; x.total += r.total || 0;
      if (r.estimated && !r.failed) x.estimated++; if (r.onlyTotal) x.onlyTotal++;
    };
    const all = { calls: 0, failed: 0, input: 0, output: 0, total: 0, estimated: 0, onlyTotal: 0, usd: 0, unpriced: 0 };
    for (const r of rows) {
      const c = usdOf(r);   // 每条只算一次价钱，五个分组共用
      add(groups.provider, r.provider, r.providerName || r.provider, r, c);
      add(groups.model, `${r.provider}|${r.model}`, `${r.model || '默认模型'}（${r.providerName || r.provider}）`, r, c); Object.assign(groups.model[`${r.provider}|${r.model}`], { model: r.model || '', providerName: r.providerName || r.provider });
      add(groups.role, r.role, ROLE[r.role] || r.role, r, c);
      add(groups.pet, r.pet, r.petName || r.pet, r, c);
      const d = new Date(r.t), day = `${d.getMonth() + 1}/${d.getDate()}`; add(groups.day, new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime(), day, r, c);
      if (c == null) all.unpriced++; else all.usd += c;
      all.calls++; if (r.failed) all.failed++; all.cacheRead = (all.cacheRead || 0) + (r.cacheRead || 0); all.input += r.input || 0; all.output += r.output || 0; all.total += r.total || 0; if (r.estimated && !r.failed) all.estimated++; if (r.onlyTotal) all.onlyTotal++;
    }
    const sorted = g => Object.values(g).sort((a, b) => b.total - a.total);
    const cur = cfg.currency, money = o => { o.cost = o.calls > o.unpriced ? api.fx.format(o.usd, cur) + (o.unpriced ? '+' : '') : ''; return o; };
    for (const g of Object.values(groups)) Object.values(g).forEach(money); money(all);
    const prices = api.prices.list(), used = [...new Set(Object.values(groups.model).map(m => m.model).filter(Boolean))];
    const priceRows = used.map(m => { const n = api.prices.norm(m), p = prices.filter(x => n === x.model || n.startsWith(x.model)).sort((a, b) => b.model.length - a.model.length)[0]; return { model: m, price: p ? p.price : null, matched: p && p.model !== n ? p.model : '', vendor: (p && p.vendor) || api.prices.vendorOf(m), checked: p && !p.user ? p.checked : '', source: !p ? '' : !p.user ? p.source : p.builtin ? '你填的（覆盖了内置价）' : '你自己加的', user: !!(p && p.user), custom: !!(p && p.user && !p.builtin) }; });
    // 你自己加的单价（这段时间没用到的也列出来，方便改和删）
    const shown = new Set(priceRows.map(r => r.matched || api.prices.norm(r.model)));
    for (const p of prices) if (p.user && !shown.has(p.model)) priceRows.push({ model: p.model, price: p.price, matched: '', vendor: p.vendor || '', checked: '', source: p.builtin ? '你填的（覆盖了内置价）' : '你自己加的', user: true, custom: !p.builtin });
    return { period, currency: cur, currencies: api.fx.CURRENCIES, fxInfo: api.fx.info(), priceRows, prices, all, provider: sorted(groups.provider), model: sorted(groups.model), role: sorted(groups.role), pet: sorted(groups.pet), day: Object.values(groups.day).sort((a, b) => a.key - b.key), months: files().length };
  });
  api.handle('setCurrency', ({ currency }) => { if (api.fx.CURRENCIES.includes(currency)) { cfg.currency = currency; fs.writeFileSync(cfgFile, JSON.stringify(cfg)); } return true; });
  api.handle('setPrice', ({ model, price }) => api.prices.set(model, price));
  api.on('ready', () => api.fx.refresh());
  api.handle('clear', () => { for (const f of files()) fs.rmSync(path.join(api.dataDir, f), { force: true }); cache.clear(); return true; });
  api.handle('openFolder', () => { require('electron').shell.openPath(api.dataDir); return true; });

  api.addSettingsPage({ id: 'usage', title: '用量统计', icon: 'chart', script: 'page.js' });
};
