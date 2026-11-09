#!/usr/bin/env node
// 测试用的假模型：从标准输入读提示词，按 schema 输出 JSON。聊天室的提示词会生成像样的发言。
let s = '';
process.stdin.on('data', d => (s += d));
process.stdin.on('end', () => {
  const me = (s.match(/轮到你（([^）]+)）说了/) || [])[1] || '我';
  const n = (s.match(/\n[^\n：]+：/g) || []).length;
  if (s.includes('"end"')) {
    const mustEnd = s.includes('必须收尾'), canEnd = s.includes('可以收尾'), open = s.includes('先开个场') || s.includes('自己出一个');
    const lines = ['我觉得周末去公园野餐挺好的，带上三明治！', '可是天气预报说周六要下雨诶', '那就周日去嘛，顺便放风筝', '我负责做饭团，鹦鹉负责搬垫子', '野餐垫要大一点，不然坐不下', '要不要带上桌游？', '好主意，我想玩谁是卧底', '那就这么定了，周日上午十点出发'];
    const end = mustEnd || (canEnd && n > 9);
    console.log(JSON.stringify({
      say: open ? `大家好，我是${me}。今天聊聊周末去哪玩吧！` : end ? '那今天就聊到这里，周日公园见！' : lines[n % lines.length],
      mood: '', end, summary: end ? '大家决定周日上午去公园野餐、放风筝、玩桌游。' : '', topic: open && s.includes('自己出一个') ? '周末去哪玩' : '', next: '',
    }));
    return;
  }
  // 插件审查：给一份像样的低风险报告
  if (s.includes('插件安全审查员')) {
    console.log(JSON.stringify({ summary: '在右键菜单里加一项打招呼', does: ['右键菜单加「打个招呼」'], uses: ['pets'], undeclared: [], suspicious: [], risk: 'low', reason: '只用了声明的能力，没有可疑写法' }));
    return;
  }
  // 其他调用：按 required 字段随便填
  const m = s.match(/JSON Schema[^{]*(\{[\s\S]*\})\s*$/);
  let schema = {}; try { schema = JSON.parse(m[1]); } catch {}
  const out = {};
  for (const [k, v] of Object.entries(schema.properties || {})) out[k] = v.type === 'boolean' ? false : v.type === 'number' ? 0.1 : v.type === 'array' ? [] : v.type === 'object' ? {} : '嗯';
  console.log(schema.properties ? JSON.stringify(out) : '你好呀');
});
