// 朗读插件的放声音窗口（看不见）：系统语音用 speechSynthesis，在线语音直接放音频
(() => {
  const call = (m, a) => window.pet.plugin.call('tts', m, a).catch(() => {});
  const ss = window.speechSynthesis;
  let audio = null;
  const report = () => { try { call('voices', ss ? ss.getVoices().map(v => ({ name: v.name, lang: v.lang, local: v.localService })) : []); } catch {} };
  report(); if (ss) ss.onvoiceschanged = report;   // 没有系统语音也报一次，主进程才知道窗口好了
  function pickVoice(name) {
    const vs = ss.getVoices();
    return vs.find(v => v.name === name) || vs.find(v => /^zh/i.test(v.lang)) || null;
  }
  let cur = null;   // 正在读的那一句的 seq；换句子之前先把旧的回调摘掉，免得旧的「读完了 / 被打断」算到新的头上
  const quiet = () => { if (audio) { audio.onended = audio.onerror = null; audio.pause(); audio = null; } if (ss) { try { ss.cancel(); } catch {} } };
  window.pet.on('plugin:stop', () => { const n = cur; cur = null; quiet(); call('ended', n); });
  window.pet.on('plugin:speak', d => {
    const n = d.seq;
    const done = () => { if (cur === n) { cur = null; call('ended', n); } };
    const fail = msg => { if (cur === n) { cur = null; call('error', { seq: n, msg }); } };
    try {
      quiet(); cur = n;
      if (d.audio) {
        audio = new Audio(`data:${d.audio.mime};base64,${d.audio.data}`);
        audio.volume = Math.min(1, Math.max(0, d.volume ?? 1));
        audio.onended = done;
        audio.onerror = () => fail('放不出声音（音频格式不对？）');
        audio.play().catch(e => fail(e.message));
        return;
      }
      if (!ss) return fail('这台电脑没有系统语音');
      const u = new SpeechSynthesisUtterance(d.text);
      const v = pickVoice(d.voice); if (v) { u.voice = v; u.lang = v.lang; } else u.lang = 'zh-CN';
      u.rate = Math.min(3, Math.max(0.3, d.rate || 1)); u.volume = Math.min(1, Math.max(0, d.volume ?? 1));
      u.onend = done; u.onerror = e => fail('系统语音出错：' + (e.error || ''));
      ss.speak(u);
    } catch (e) { fail(e.message); }
  });
})();
