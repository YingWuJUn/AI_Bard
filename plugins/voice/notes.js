// 语音助手的本地文件：灵感本、实时记录、摘要、助手记录。都是纯文本 Markdown，放在用户选的文件夹里（默认插件数据目录，不同步）。
//   灵感本.md                 唤醒后说「记一下……」记进来的
//   记录/YYYY-MM-DD.md        实时记录：每句话一行，带时间
//   摘要/YYYY-MM-DD.md        定时摘要和当天总结
//   助手记录/YYYY-MM-DD.md    唤醒后交给她办的事和她的回答
const fs = require('fs');
const path = require('path');

const pad = n => String(n).padStart(2, '0');
const localDay = (d = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const hms = (d = new Date()) => `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
const hm = (d = new Date()) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;
const oneLine = s => String(s || '').replace(/\s+/g, ' ').trim();

// 唤醒后说的话是什么意思。只认几种固定说法，别的都交给她（Claude Code 或聊天模型）去理解
const P = '[，,。.:：、\\s]*';
const INTENTS = [
  { kind: 'note', re: new RegExp(`^(?:帮我|给我|请)?(?:记一下|记下来|记下|记住|记个|记一笔|记录一下|备忘一下|备忘)(?:这个|一下)?${P}([\\s\\S]*)$`) },
  { kind: 'note', re: new RegExp(`^(?:灵感|有个想法|有个点子|有个灵感)${P}([\\s\\S]*)$`) },
  { kind: 'mute', re: /^(?:别听了|不用听了|关(?:掉|闭)?麦(?:克风)?|闭麦|停止监听|关掉监听|先别听)[。.!！]?$/ },
  { kind: 'record-off', re: /^(?:停止|关掉|关闭|暂停|别再)(?:实时)?记录[。.!！]?$/ },
  { kind: 'record-on', re: /^(?:开始|打开|开启|继续)(?:实时)?记录[。.!！]?$/ },
  { kind: 'summary', re: /^(?:总结一下|帮我总结一下?|摘要一下)?(?:今天|今日)(?:我)?(?:说了什么|聊了什么|的记录|的话)?(?:总结|摘要)?(?:一下)?[。.!！?？]?$|^(?:总结|摘要)一下(?:今天)?[。.!！]?$/ },
];
function parseIntent(text) {
  const t = oneLine(text);
  for (const { kind, re } of INTENTS) {
    const m = t.match(re);
    if (!m) continue;
    if (kind === 'note') { const content = oneLine(m[1]).replace(/^[，,。.:：、]+/, ''); if (content.length >= 2) return { kind, content }; continue; }
    return { kind };
  }
  return { kind: 'ask', text: t };
}

class Store {
  constructor(dir) { this.dir = dir; }
  file(...p) { const f = path.join(this.dir, ...p); fs.mkdirSync(path.dirname(f), { recursive: true }); return f; }
  append(f, text, head) {
    const exists = fs.existsSync(f);
    fs.appendFileSync(f, (exists ? '' : head || '') + text, 'utf8');
  }
  // 实时记录：一句一行
  transcript(text, at = new Date(), { command = false } = {}) {
    const day = localDay(at), f = this.file('记录', `${day}.md`);
    this.append(f, `- ${hms(at)} ${command ? '（对她说）' : ''}${oneLine(text)}\n`, `# ${day} 的记录\n\n转写可能有错字。\n\n`);
    return f;
  }
  note(content, at = new Date()) {
    const f = this.file('灵感本.md');
    this.append(f, `- ${localDay(at)} ${hm(at)}　${oneLine(content)}\n`, '# 灵感本\n\n');
    return f;
  }
  summary(day, title, md) {
    const f = this.file('摘要', `${day}.md`);
    this.append(f, `## ${title}\n\n${String(md || '').trim()}\n\n`, `# ${day} 的摘要\n\n`);
    return f;
  }
  assistant(question, answer, at = new Date(), extra = '') {
    const day = localDay(at), f = this.file('助手记录', `${day}.md`);
    this.append(f, `## ${hm(at)}\n\n**你说**：${oneLine(question)}\n\n**她答**：${String(answer || '').trim()}\n${extra ? `\n${extra}\n` : ''}\n`, `# ${day} 的助手记录\n\n`);
    return f;
  }
  readTranscript(day) { try { return fs.readFileSync(path.join(this.dir, '记录', `${day}.md`), 'utf8'); } catch { return ''; } }
  readSummary(day) { try { return fs.readFileSync(path.join(this.dir, '摘要', `${day}.md`), 'utf8'); } catch { return ''; } }
  // 记录文件里还没摘要过的部分（按行数记进度，文件只追加不改）
  unsummarized(day, doneLines = 0) {
    const lines = this.readTranscript(day).split('\n').filter(l => l.startsWith('- '));
    return { lines: lines.slice(doneLines), total: lines.length };
  }
}

// 「自动」模式下唤醒后的话交给谁：
//   echo  提到 Echo / Alexa / 音箱：交给 Echo 插件去办
//   task  要查资料、动手做事：交给 Claude Code（慢，但能办事）
//   chat  别的都当聊天：她的聊天模型，几秒就回
const ECHO_RE = /echo|alexa|アレクサ|エコー|音箱|亚马逊|阿利克萨|爱莉克莎/i;
const TASK_START = /^(?:你)?(?:帮我|帮忙|给我|替我|麻烦你?|请你?|你去|去)(?!聊|说说|讲讲|讲个|唱)/;
const TASK_WORD = /查一下|查查|搜一下|搜索|搜搜|找一下|找找|上网|网上|打开|下载|安装|运行|文件|文件夹|网页|代码|仓库|最新|新闻|几号|几点|星期几|天气|汇率|股价|日程|邮件|提醒我|发给|发到/;
function route(text) {
  const t = oneLine(text);
  if (ECHO_RE.test(t)) return 'echo';
  if (TASK_START.test(t) || TASK_WORD.test(t)) return 'task';
  return 'chat';
}

module.exports = { parseIntent, route, Store, localDay, hms, hm, oneLine };
