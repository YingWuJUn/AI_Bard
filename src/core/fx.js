// 汇率：每天从 frankfurter.app（欧洲央行数据，免费、不用 key）取一次美元对人民币、欧元、日元的汇率，存在本地。
// 取不到时用上次的；从来没取到过就用一组写死的近似值，并标明"汇率可能不准"。
const fs = require('fs');
const path = require('path');

const FALLBACK = { USD: 1, CNY: 7.1, EUR: 0.86, JPY: 150 };
const SYMBOL = { USD: '$', CNY: '¥', EUR: '€', JPY: '¥' };

module.exports = function makeFx(dir) {
  const file = path.join(dir, 'fx.json');
  let data = null; try { data = JSON.parse(fs.readFileSync(file, 'utf8')); } catch {}
  const today = () => new Date().toISOString().slice(0, 10);
  let fetching = null;
  async function refresh() {
    if (data && data.day === today()) return data;
    if (fetching) return fetching;
    fetching = (async () => {
      try {
        const r = await fetch('https://api.frankfurter.app/latest?from=USD&to=CNY,EUR,JPY', { signal: AbortSignal.timeout(8000) });
        const j = /** @type {any} */ (await r.json());
        if (j && j.rates && j.rates.CNY) { data = { day: today(), date: j.date, rates: { USD: 1, ...j.rates } }; fs.writeFileSync(file, JSON.stringify(data)); }
      } catch {}
      fetching = null; return data;
    })();
    return fetching;
  }
  const rates = () => (data && data.rates) || FALLBACK;
  // 美元 → 选的币种，返回 "≈ ¥1.23" 这样的字符串
  function format(usd, cur = 'USD') {
    if (usd == null) return '';
    const v = usd * (rates()[cur] || 1), d = cur === 'JPY' ? 0 : v < 0.1 ? 4 : 2;
    return `${SYMBOL[cur] || ''}${v.toFixed(d)}`;
  }
  return { refresh, rates, format, info: () => (data ? `汇率 ${data.date}` : '汇率是近似值（还没联网取到）'), CURRENCIES: Object.keys(FALLBACK) };
};
