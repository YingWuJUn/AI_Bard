// 拖进来 / 粘贴进来的东西：图片、文本文件、链接。聊天窗、快速提问框和桌宠本体都用这个。
// 图片在这里先缩到长边 1600 以内（发给模型够用，也不会太大）；文本文件最多读 200KB。
// 返回 { atts: [{ kind: 'image', name, mime, data(base64) } | { kind: 'text', name, text } | { kind: 'file', name }], text: 链接或拖进来的文字 }
(() => {
  const TEXT_EXT = /\.(txt|md|markdown|json|jsonl|js|mjs|cjs|ts|tsx|jsx|py|rb|go|rs|java|kt|c|cc|cpp|h|hpp|cs|php|sh|bat|cmd|ps1|lua|sql|csv|tsv|log|html?|css|scss|xml|ya?ml|toml|ini|cfg|conf|srt|ass|vtt|tex|rst)$/i;
  const MAX_TEXT = 200 * 1024, MAX_IMG = 30 * 1024 * 1024, MAX_SIDE = 1600, MAX_FILES = 6;
  const b64 = buf => { let s = ''; const u = new Uint8Array(buf); for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000)); return btoa(s); };
  async function image(file) {
    if (file.size > MAX_IMG) throw new Error(`「${file.name}」太大了`);
    const url = URL.createObjectURL(file);
    try {
      const img = await new Promise((ok, bad) => { const i = new Image(); i.onload = () => ok(i); i.onerror = () => bad(new Error(`「${file.name}」打不开`)); i.src = url; });
      const k = Math.min(1, MAX_SIDE / Math.max(img.naturalWidth, img.naturalHeight));
      const cv = document.createElement('canvas'); cv.width = Math.max(1, Math.round(img.naturalWidth * k)); cv.height = Math.max(1, Math.round(img.naturalHeight * k));
      cv.getContext('2d').drawImage(img, 0, 0, cv.width, cv.height);
      const png = /png|gif|webp/i.test(file.type) && cv.width * cv.height <= 1200 * 1200;   // 截图、带透明的图留 PNG，照片转 JPEG
      const mime = png ? 'image/png' : 'image/jpeg', data = cv.toDataURL(mime, 0.88).split(',')[1];
      return { kind: 'image', name: file.name || '图片', mime, data };
    } finally { URL.revokeObjectURL(url); }
  }
  async function one(file) {
    if (/^image\//.test(file.type)) return image(file);
    if (TEXT_EXT.test(file.name) || /^text\//.test(file.type)) {
      const cut = file.size > MAX_TEXT, text = await file.slice(0, MAX_TEXT).text();
      return { kind: 'text', name: file.name, text: cut ? text + `\n……（文件太长，只读了前 ${Math.round(MAX_TEXT / 1024)}KB）` : text };
    }
    return { kind: 'file', name: file.name };   // 看不了的文件：只告诉她名字
  }
  async function fromFiles(files) {
    const list = [...files].slice(0, MAX_FILES), atts = [];
    for (const f of list) {
      try { atts.push(await one(f)); }
      catch (e) { if (/^image\//.test(f.type)) throw e; atts.push({ kind: 'file', name: f.name || '文件' }); }   // 读不了的（比如拖进来的是文件夹）只告诉她名字，别连累别的文件
    }
    return atts;
  }
  async function fromDataTransfer(dt) {
    const atts = dt.files && dt.files.length ? await fromFiles(dt.files) : [];
    let text = '';
    if (!atts.length) text = (dt.getData('text/uri-list') || '').split('\n').filter(l => l && !l.startsWith('#')).join('\n') || dt.getData('text/plain') || '';
    return { atts, text: text.trim().slice(0, 4000) };
  }
  // 粘贴：只处理图片和文件（文字照常粘贴到输入框）
  async function fromClipboard(e) {
    const cd = e.clipboardData;
    // Word、Excel、WPS 复制文字时会顺带一张预览图：有文字就按文字粘贴
    if (cd && (cd.getData('text/plain') || '').trim()) return null;
    const files = [...(cd && cd.items || [])].filter(i => i.kind === 'file').map(i => i.getAsFile()).filter(Boolean);
    if (!files.length) return null;
    e.preventDefault();
    return fromFiles(files.map((f, i) => (f.name && f.name !== 'image.png' ? f : new File([f], `粘贴的图片${i ? i + 1 : ''}.png`, { type: f.type }))));
  }
  const label = a => (a.kind === 'image' ? '图片：' : a.kind === 'text' ? '文件：' : '附件：') + a.name;
  window.Attach = { fromDataTransfer, fromClipboard, fromFiles, label };
})();
