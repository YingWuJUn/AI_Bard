// 在听标记：主进程用 executeJavaScript 调 setBadge({ mode: 'off' | 'wake' | 'rec' | 'listen' | 'work', text, speech })
window.setBadge = s => {
  const b = document.getElementById('b');
  b.className = (s.mode && s.mode !== 'off' ? 'on ' + s.mode : '') + (s.speech ? ' speech' : '');
  document.getElementById('t').textContent = s.text || '';
};
