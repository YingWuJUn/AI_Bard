// 带时限的网络请求：服务端一直不回的话，到时间就放弃并说清楚，不让聊天、看应用、画图一直卡在"忙"。
// 时限包含读完回复正文的时间。调用方自己带了 signal（比如用户点了停止）时两个都认。
const CHAT_MS = 180e3, IMAGE_MS = 300e3;
async function fetchT(url, opts = {}, ms = CHAT_MS) {
  const t = AbortSignal.timeout(ms);
  const signal = opts.signal ? AbortSignal.any([opts.signal, t]) : t;
  try { return await fetch(url, { ...opts, signal }); }
  catch (e) {
    if (t.aborted) throw Object.assign(new Error(`等了 ${Math.round(ms / 1000)} 秒对方还没回复，先不等了。可能是网络不通或者服务繁忙，过一会儿再试`), { code: 'timeout' });
    throw e;
  }
}
// 读回复正文时超时也给同样的说法
async function jsonT(res, fallback) {
  try { return await res.json(); }
  catch (e) {
    if (e && (e.name === 'TimeoutError' || e.name === 'AbortError')) throw Object.assign(new Error('回复传到一半断了或者太慢，先不等了，过一会儿再试'), { code: 'timeout' });
    if (fallback !== undefined) return fallback;
    throw e;
  }
}
module.exports = { fetchT, jsonT, CHAT_MS, IMAGE_MS };
