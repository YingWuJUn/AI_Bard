// 导入模组：.zip（里面可以有 Word .docx、PDF、.txt、.md、网页、图片）或者单个文件，统一转成一份 Markdown，图片当作「资料图」（地图、手稿）另存。
// 只用 Node 自带的东西和 pdfjs-dist（读 PDF 的文字）；不联网、不运行模组里的任何东西。
const fs = require('fs');
const path = require('path');
const zip = require('../../../src/core/zip');

const TEXT = ['.md', '.markdown', '.txt'];
const HTML = ['.html', '.htm'];
const IMAGE = ['.png', '.jpg', '.jpeg', '.gif', '.webp'];
const LIMITS = { file: 60 * 1024 * 1024, chars: 2e6, pdfPages: 600, images: 60 };

// 文本文件的编码：有 BOM 按 BOM，能按 UTF-8 读就 UTF-8，不然按 GB18030（Windows 上中文 txt 常见的 GBK）
function decode(buf) {
  if (buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) return buf.slice(3).toString('utf8');
  if (buf[0] === 0xff && buf[1] === 0xfe) return new TextDecoder('utf-16le').decode(buf.slice(2));
  if (buf[0] === 0xfe && buf[1] === 0xff) return new TextDecoder('utf-16be').decode(buf.slice(2));
  try { return new TextDecoder('utf-8', { fatal: true }).decode(buf); } catch {}
  try { return new TextDecoder('gb18030').decode(buf); } catch { return buf.toString('latin1'); }
}
const unxml = s => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n)).replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16))).replace(/&amp;/g, '&');

// 图片文件名：只要文件名本身，去掉不能用的字符，最长 80 个字（保留扩展名）
function imgName(n) {
  const b = path.basename(String(n).replace(/\\/g, '/')).replace(/[\\/:*?"<>|\x00-\x1f]/g, '_'), ext = path.extname(b).slice(0, 10);
  return b.length <= 80 ? b : b.slice(0, 80 - ext.length) + ext;
}
// ---------- Word（.docx）：段落、标题、列表、表格，图片另存 ----------
function docx(buf) {
  const files = zip.read(buf, { file: LIMITS.file });
  const get = n => { const f = files.find(x => x.name === n); return f ? f.data.toString('utf8') : ''; };
  const doc = get('word/document.xml'); if (!doc) throw new Error('这个 Word 文件读不出来（不是 .docx？老的 .doc 要先在 Word 里另存为 .docx）');
  // 样式 id → 标题级别（中文 Word 的标题样式 id 常常就是 "1" "2"，要看样式名）
  const level = {};
  for (const m of get('word/styles.xml').matchAll(/<w:style\b[^>]*w:styleId="([^"]+)"[^>]*>([\s\S]*?)<\/w:style>/g)) {
    const name = ((m[2].match(/<w:name w:val="([^"]+)"/) || [])[1] || '').toLowerCase();
    const n = name.match(/^(?:heading|标题)\s*(\d)$/); if (n) level[m[1]] = +n[1]; else if (name === 'title' || name === '标题') level[m[1]] = 1;
  }
  // 图片关系：rId → word/media/xxx.png（正文里在图片出现的位置插一个〔资料图 xxx.png〕，KP 知道图在哪一段）
  const rels = {};
  for (const m of get('word/_rels/document.xml.rels').matchAll(/<Relationship\b[^>]*>/g)) {
    const id = (m[0].match(/\bId="([^"]+)"/) || [])[1], target = (m[0].match(/\bTarget="([^"]+)"/) || [])[1];
    if (id && target && /(^|\/)media\//.test(target)) rels[id] = imgName(target);
  }
  const pics = p => [...p.matchAll(/r:(?:embed|id)="([^"]+)"/g)].map(m => rels[m[1]]).filter(Boolean);
  const para = p => {
    const style = (p.match(/<w:pStyle w:val="([^"]+)"/) || [])[1];
    let lv = style ? level[style] || (/^heading(\d)$/i.test(style) ? +style.slice(7) : 0) : 0;
    const outline = p.match(/<w:outlineLvl w:val="(\d)"/); if (!lv && outline) lv = +outline[1] + 1;
    const text = unxml([...p.matchAll(/<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>|<w:tab\/>|<w:br\/>/g)].map(m => (m[0].startsWith('<w:tab') ? '\t' : m[0].startsWith('<w:br') ? '\n' : m[1])).join('')).trim();
    const imgs = [...new Set(pics(p))].map(n => `〔资料图 ${n}〕`).join(' ');
    if (!text) return imgs;
    if (imgs) return `${lv ? `${'#'.repeat(Math.min(6, lv))} ` : ''}${text} ${imgs}`;
    if (lv) return `${'#'.repeat(Math.min(6, lv))} ${text}`;
    if (/<w:numPr>/.test(p)) return `- ${text}`;
    return text;
  };
  const body = (doc.match(/<w:body>([\s\S]*)<\/w:body>/) || [, doc])[1];
  const out = [];
  // 表格和段落按出现顺序处理
  for (const m of body.matchAll(/<w:tbl>[\s\S]*?<\/w:tbl>|<w:p[ >][\s\S]*?<\/w:p>|<w:p\/>/g)) {
    const x = m[0];
    if (x.startsWith('<w:tbl>')) {
      const rows = [...x.matchAll(/<w:tr[ >][\s\S]*?<\/w:tr>/g)].map(r => [...r[0].matchAll(/<w:tc>[\s\S]*?<\/w:tc>/g)].map(c => [...c[0].matchAll(/<w:p[ >][\s\S]*?<\/w:p>/g)].map(p => para(p[0])).filter(Boolean).join(' ').replace(/\|/g, '／')));
      if (!rows.length) continue;
      const w = Math.max(...rows.map(r => r.length));
      const line = r => `| ${Array.from({ length: w }, (_, i) => r[i] || '').join(' | ')} |`;
      out.push([line(rows[0]), `|${' --- |'.repeat(w)}`, ...rows.slice(1).map(line)].join('\n'));
    } else { const t = para(x); if (t) out.push(t); }
  }
  const images = files.filter(f => /^word\/media\//.test(f.name) && IMAGE.includes(path.extname(f.name).toLowerCase())).map(f => ({ name: imgName(f.name), data: f.data }));
  return { md: out.join('\n\n'), images };
}

// ---------- PDF：用 pdfjs-dist 按页取文字（扫描版 PDF 没有文字层，取不出来） ----------
async function pdf(buf) {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const root = path.dirname(require.resolve('pdfjs-dist/package.json'));
  const task = pdfjs.getDocument({
    data: new Uint8Array(buf), isEvalSupported: false, disableFontFace: true, useSystemFonts: false, verbosity: 0,
    // pdfjs 要求这两个地址以 / 结尾（Windows 的 \ 会报 Invalid factory url）；Node 读文件时 / 和 \ 都认
    cMapUrl: path.join(root, 'cmaps') + '/', cMapPacked: true, standardFontDataUrl: path.join(root, 'standard_fonts') + '/',
  });
  const doc = await task.promise;
  try {
    const pages = [], n = Math.min(doc.numPages, LIMITS.pdfPages);
    for (let i = 1; i <= n; i++) {
      const page = await doc.getPage(i);
      const tc = await page.getTextContent();
      let line = '', lastY = null; const lines = [];
      for (const it of tc.items) {
        if (typeof it.str !== 'string') continue;
        const y = it.transform ? Math.round(it.transform[5]) : null;
        if (lastY != null && y != null && Math.abs(y - lastY) > 2 && line) { lines.push(line); line = ''; }
        line += it.str; lastY = y;
        if (it.hasEOL) { lines.push(line); line = ''; lastY = null; }
      }
      if (line) lines.push(line);
      // 连续的短行拼回段落：上一行没有句末标点就接上（中文 PDF 常常一行断一次）
      const paras = []; let cur = '';
      for (const l of lines.map(x => x.trim())) {
        if (!l) { if (cur) paras.push(cur); cur = ''; continue; }
        cur = cur ? (/[。！？…」』”：:.!?)）]$/.test(cur) ? `${cur}\n${l}` : /[A-Za-z]$/.test(cur) ? `${cur} ${l}` : cur + l) : l;
      }
      if (cur) paras.push(cur);
      pages.push(`<!-- 第 ${i} 页 -->\n${paras.join('\n')}`);
      page.cleanup();
    }
    let md = pages.join('\n\n');
    if (doc.numPages > n) md += `\n\n（PDF 一共 ${doc.numPages} 页，只读了前 ${n} 页）`;
    if (md.replace(/<!--[^>]*-->|\s/g, '').length < 20 * n) md += '\n\n（这个 PDF 几乎没有文字层，可能是扫描版：要先用 OCR 转成文字）';
    return { md, images: [] };
  } finally { await task.destroy(); }
}

function html(buf) {
  const s = decode(buf).replace(/<(script|style)[\s\S]*?<\/\1>/gi, '');
  const md = unxml(s.replace(/<h([1-6])[^>]*>([\s\S]*?)<\/h\1>/gi, (_, n, t) => `\n\n${'#'.repeat(+n)} ${t.replace(/<[^>]+>/g, '').trim()}\n\n`)
    .replace(/<li[^>]*>/gi, '\n- ').replace(/<br\s*\/?>/gi, '\n').replace(/<\/(p|div|tr|table|ul|ol)>/gi, '\n\n').replace(/<\/t[dh]>/gi, ' | ').replace(/<[^>]+>/g, ''))
    .replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  return { md, images: [] };
}

// 一个文件转成 Markdown。返回 { md, images, skipped }
async function convertOne(name, buf) {
  const ext = path.extname(name).toLowerCase();
  if (TEXT.includes(ext)) return { md: decode(buf), images: [] };
  if (ext === '.docx') return docx(buf);
  if (ext === '.pdf') return pdf(buf);
  if (HTML.includes(ext)) return html(buf);
  if (IMAGE.includes(ext)) return { md: '', images: [{ name: imgName(name), data: buf }] };
  if (ext === '.doc') return { skipped: '老的 .doc 格式读不了，在 Word 里另存为 .docx 再导入' };
  return { skipped: '不认识的格式' };
}

// 导入一个文件（.zip 或单个文件）。返回 { title, md, images: [{ name, data }], notes: [] }
async function importModule(file) {
  const st = fs.statSync(file); if (st.size > LIMITS.file * 2) throw new Error('文件太大了（超过 120MB）');
  const buf = fs.readFileSync(file), base = path.basename(file), ext = path.extname(base).toLowerCase();
  let entries;
  if (ext === '.zip') {
    entries = zip.read(buf, { file: LIMITS.file, total: 300 * 1024 * 1024 })
      .map(f => ({ name: f.name.replace(/\\/g, '/'), data: f.data }))
      .filter(f => !/(^|\/)(__MACOSX|\.)/.test(f.name) && !/(^|\/)\.\.(\/|$)/.test(f.name))
      .sort((a, b) => a.name.localeCompare(b.name, 'zh-CN', { numeric: true }));
    if (!entries.length) throw new Error('zip 里是空的');
  } else entries = [{ name: base, data: buf }];
  const parts = [], images = [], notes = [];
  for (const e of entries) {
    let r;
    try { r = await convertOne(e.name, e.data); } catch (err) { notes.push(`${e.name}：没读出来（${err.message}）`); continue; }
    if (r.skipped) { notes.push(`${e.name}：${r.skipped}`); continue; }
    let md = (r.md || '').trim();
    for (const im of r.images || []) {
      if (images.length >= LIMITS.images) { notes.push(`图片太多，只留了前 ${LIMITS.images} 张`); break; }
      let n = imgName(im.name); while (images.some(x => x.name === n)) n = imgName(`_${n}`);
      // 重名改了名字：正文里的〔资料图〕标记也跟着改
      if (n !== im.name) md = md.split(`〔资料图 ${im.name}〕`).join(`〔资料图 ${n}〕`);
      images.push({ name: n, data: im.data });
    }
    if (md) parts.push(entries.length > 1 ? `# 〔${e.name}〕\n\n${md}` : md);
  }
  let md = parts.join('\n\n');
  if (md.length > LIMITS.chars) { md = md.slice(0, LIMITS.chars); notes.push(`文字太多，只留了前 ${LIMITS.chars} 字`); }
  if (!md.trim() && !images.length) throw new Error(`没读到能用的内容${notes.length ? '：' + notes.join('；') : ''}`);
  if (images.length) md += `\n\n# 〔资料图〕\n\n${images.map(i => `- ${i.name}`).join('\n')}`;
  return { title: base.replace(/\.[^.]+$/, ''), md, images, notes };
}

// 把 Markdown 按标题切成小节，KP 只看目录和需要的小节（长模组不用每次全文塞给模型）
function sections(md) {
  const out = []; let cur = { title: '（开头）', level: 0, text: '' };
  for (const line of md.split('\n')) {
    const h = line.match(/^(#{1,4})\s+(.+)$/);
    if (h) { if (cur.text.trim() || cur.level) out.push(cur); cur = { title: h[2].trim().slice(0, 60), level: h[1].length, text: '' }; }
    else cur.text += line + '\n';
  }
  if (cur.text.trim() || cur.level) out.push(cur);
  // 没有标题的长文：按大约 3000 字切成「第 n 段」
  if (out.length <= 1 && md.length > 6000) {
    const chunks = []; let s = md;
    while (s.length) { let cut = Math.min(s.length, 3000); const nl = s.lastIndexOf('\n', cut); if (nl > 1500 && cut < s.length) cut = nl; chunks.push(s.slice(0, cut)); s = s.slice(cut); }
    return chunks.map((t, i) => ({ id: i + 1, title: `第 ${i + 1} 段：${t.trim().slice(0, 20).replace(/\s+/g, ' ')}…`, level: 1, text: t }));
  }
  return out.map((x, i) => ({ id: i + 1, ...x }));
}

module.exports = { importModule, sections, decode, docx, pdf, html };
