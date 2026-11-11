// 朗读插件的放声音窗口（看不见）：系统语音用 speechSynthesis，在线语音直接放音频
(() => {
  const call = (m, a) => window.pet.plugin.call('tts', m, a).catch(() => {});
  const ss = window.speechSynthesis;
  let audio = null;
  const report = () => { try { call('voices', ss.getVoices().map(v => ({ name: v.name, lang: v.lang, local: v.localService }))); } catch {} };
  if (ss) { report(); ss.onvoiceschanged = report; }
  function pickVoice(name) {
    const vs = ss.getVoices();
    return vs.find(v => v.name === name) || vs.find(v => /^zh/i.test(v.lang)) || null;
  }
  window.pet.on('plugin:stop', () => { try { ss && ss.cancel(); } catch {} if (audio) { audio.pause(); audio = null; } call('ended'); });
  window.pet.on('plugin:speak', d => {
    try {
      if (d.audio) {
        audio = new Audio(`data:${d.audio.mime};base64,${d.audio.data}`);
        audio.volume = Math.min(1, Math.max(0, d.volume ?? 1));
        audio.onended = () => call('ended');
        audio.onerror = () => call('error', '放不出声音（音频格式不对？）');
        audio.play().catch(e => call('error', e.message));
        return;
      }
      if (!ss) return call('error', '这台电脑没有系统语音');
      const u = new SpeechSynthesisUtterance(d.text);
      const v = pickVoice(d.voice); if (v) { u.voice = v; u.lang = v.lang; } else u.lang = 'zh-CN';
      u.rate = Math.min(3, Math.max(0.3, d.rate || 1)); u.volume = Math.min(1, Math.max(0, d.volume ?? 1));
      u.onend = () => call('ended'); u.onerror = e => call('error', '系统语音出错：' + (e.error || ''));
      ss.cancel(); ss.speak(u);
    } catch (e) { call('error', e.message); }
  });
})();
