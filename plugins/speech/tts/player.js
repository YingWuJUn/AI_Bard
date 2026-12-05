// 朗读插件的放声音窗口（看不见）：系统语音用 speechSynthesis，在线语音直接放音频
(() => {
  const call = (m, a) => window.pet.plugin.call('tts', m, a).catch(() => {});
  const ss = window.speechSynthesis;
  let audio = null;
  const report = () => { try { call('voices', ss ? ss.getVoices().map(v => ({ name: v.name, lang: v.lang, local: v.localService })) : []); } catch {} };
  report(); if (ss) ss.onvoiceschanged = report;   // 没有系统语音也报一次，主进程才知道窗口好了
  // 声音设备（蓝牙音箱连上 / 断开时列表会变）
  const md = navigator.mediaDevices;
  const outputs = async () => { try { return md ? (await md.enumerateDevices()).filter(d => d.kind === 'audiooutput' && d.deviceId !== 'default' && d.deviceId !== 'communications') : []; } catch { return []; } };
  const reportOutputs = async () => call('outputs', (await outputs()).map(d => d.label).filter(Boolean));
  reportOutputs(); if (md) md.ondevicechange = reportOutputs;
  window.pet.on('plugin:outputs', reportOutputs);
  async function route(el, name) {
    if (!name || !el.setSinkId) return;
    const d = (await outputs()).find(x => x.label === name);
    if (!d) { call('outputMissing', name); return; }
    try { await el.setSinkId(d.deviceId); } catch { call('outputMissing', name); }
  }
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
        const el = audio;
        route(el, d.output).finally(() => { if (audio === el && cur === n) el.play().catch(e => fail(e.message)); });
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
