#!/usr/bin/env node
// 测试用的假模型：从标准输入读提示词，按 schema 输出 JSON。聊天室的提示词会生成像样的发言。
let s = '';
process.stdin.on('data', d => (s += d));
process.stdin.on('end', () => {
  const me = (s.match(/轮到你（([^）]+)）说了/) || [])[1] || '我';
  const n = (s.match(/\n[^\n：]+：/g) || []).length;
  // 跑团：KP 准备模组、车卡、KP 描述（第一轮让调查员检定）、调查员行动
  if (s.includes('克苏鲁的呼唤')) {
    const out = o => console.log(JSON.stringify(o));
    if (s.includes('"secret"')) return out({ title: '雾港灯塔', intro: '1925 年秋，你们收到一封没有署名的信：雾港的灯塔看守失踪了三天，灯却每晚照常亮起。', secret: '看守被深潜者拖进了海里，灯是深潜者点的。线索：看守的日记、酒馆的老渔夫、地下室的湿脚印。' });
    if (s.includes('"occupation"')) return out({ occupation: '作家', age: 27, background: '写怪谈小说，总想亲眼见一次真正的怪事。', skills: ['图书馆使用', '神秘学', '侦查'], interests: ['聆听', '心理学'] });
    if (s.includes('"narration"')) {
      const n = (s.match(/【KP】/g) || []).length, names = [...s.matchAll(/^- ([^（\n]+)（/gm)].map(m => m[1]);
      const end = s.includes('必须结束');
      return out({ narration: end ? '灯塔的灯终于熄了。海面上有什么东西沉了下去。' : n === 0 ? '雾从海面漫上来，灯塔的铁门半开着，门缝里透出一股咸腥味。楼梯上有一串湿漉漉的脚印，一直通往地下室。' : '地下室的水面泛起涟漪，一只长着鳞片的手扒住了台阶。',
        mood: '', checks: n === 0 ? names.map((w, i) => ({ who: w, skill: i ? '聆听' : '侦查', difficulty: i ? '困难' : '普通', bonus: 0, reason: i ? '听地下室的动静' : '看脚印' })) : [],
        sanity: n === 1 ? names.map(w => ({ who: w, loss: '1/1d6', reason: '看到鳞片手' })) : [], damage: [], ask: [], memo: '', end, epilogue: end ? '调查员们逃出了灯塔，看守再也没有回来。' : '' });
    }
    if (s.includes('"roll"')) { const me = (s.match(/轮到你（([^）]+)）了/) || [])[1] || '我'; return out({ say: `（${me}蹲下来看脚印）这脚印……有蹼？`, mood: '', roll: { skill: '侦查', difficulty: '普通', reason: '看脚印' } }); }
  }
  if (s.includes('"end"')) {
    const mustEnd = s.includes('必须收尾'), canEnd = s.includes('可以收尾'), open = s.includes('先开个场') || s.includes('自己出一个');
    const lines = ['我觉得周末去公园野餐挺好的，带上三明治！', '可是天气预报说周六要下雨诶', '那就周日去嘛，顺便放风筝', '我负责做饭团，鹦鹉负责搬垫子', '野餐垫要大一点，不然坐不下', '要不要带上桌游？', '好主意，我想玩谁是卧底', '那就这么定了，周日上午十点出发'];
    const end = mustEnd || (canEnd && n > 9);
    // --plain：模仿不按 JSON 回、直接说一句话的模型（比如经 Command Code 接的 DeepSeek）
    if (process.argv.includes('--plain')) { console.log(`${me}：大白饭啊，这还用问，西瓜只能排饭后（）`); return; }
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
  // 角色工坊：先问两个问题，再写角色；重写时在原文后面标一句
  if (s.includes('角色工坊')) {
    const L = k => [`${k}一`, `${k}二`, `${k}三`];
    const lines = { click: L('点我'), idle: L('发呆'), drag: L('拎我'), drop: L('放下'), wake: L('醒了'), sleep: L('睡了'), thinking: L('想想'), error: L('坏了'), sit: L('起来走走'), pat: L('摸头'), poke: L('别戳'), greet: { morning: ['早'], noon: ['午安'], evening: ['晚上好'], night: ['快睡'] }, hourly: '{h} 点啦' };
    if (s.includes('一次只问一个问题')) {
      const asked = (s.match(/\n\d+\. 问：/g) || []).length;
      console.log(JSON.stringify(asked < 2 ? { done: false, question: asked ? '她平时说话是什么样的？' : '她叫什么名字？', options: asked ? ['慢吞吞', '很毒舌'] : ['阿梨', '小雨'] } : { done: true, question: '', options: [] }));
    } else if (s.includes('【要写的差分】')) {
      const names = s.split('【要写的差分】')[1].split('\n').map(x => x.trim()).filter(x => x && !x.startsWith('{') && !/JSON|Schema|schema/.test(x)).slice(0, 40);
      console.log(JSON.stringify({ prompts: names.map((name, i) => ({ name, prompt: `filled pose ${i + 1}` })) }));
    } else if (s.includes('写差分的提示词')) {
      const n = +((s.match(/要 (\d+) 个差分/) || [])[1] || 8), uses = ['happy', 'think', 'sleep', 'drag', 'pat', 'poke', 'idle', ''];
      const names = ['开心', '思考', '犯困', '吃惊', '害羞', '生气', '得意', '发呆', '大笑', '委屈'];
      console.log(JSON.stringify({ variants: Array.from({ length: n + 1 }, (_, i) => ({ name: i === n ? '开心' : names[i % names.length] + (i >= names.length ? i : ''), prompt: `pose ${i + 1}`, use: uses[i] || '' })) }));
    } else if (s.includes('写一个桌宠角色包的文字部分')) {
      const name = (s.match(/答：(阿梨|小雨)/) || [])[1] || '无名';
      console.log(JSON.stringify({ id: 'Ali Cat!', name, description: `${name}是住在旧书店里的猫娘`, identity: `# ${name}的人设（先天设定，永远不变）\n- 住在旧书店`, personality: `# ${name}的初始性格\n- 慢吞吞`, memoryRules: `# ${name}的记忆规则\n- 记重要的事`, style: 'soft anime chibi illustration, a cat girl with pear-colored hair', lines }));
    } else if (s.includes('"lines"')) console.log(JSON.stringify({ lines: { ...lines, click: ['重写过的点我'] } }));
    else console.log(JSON.stringify({ text: '# 重写过的\n按要求改好了' }));
    return;
  }
  // 聊天时带了文件：回一句看到了什么（e2e-features 检查附件有没有送到模型）
  if (s.includes('【文件：')) {
    const name = (s.match(/【文件：([^】]+)】/) || [])[1], first = ((s.split('【文件：')[1] || '').split('\n')[1] || '').trim();
    console.log(JSON.stringify({ say: [`看到文件了：${name}，第一行是「${first}」`], mood: '', new_mood_desc: '', settings: [], remember: [], forget: '' }));
    return;
  }
  // 其他调用：按 required 字段随便填
  const m = s.match(/JSON Schema[^{]*(\{[\s\S]*\})\s*$/);
  let schema = {}; try { schema = JSON.parse(m[1]); } catch {}
  const out = {};
  for (const [k, v] of Object.entries(schema.properties || {})) out[k] = v.type === 'boolean' ? false : v.type === 'number' ? 0.1 : v.type === 'array' ? [] : v.type === 'object' ? {} : '嗯';
  // 聊天：不要让她"忘掉"什么、不要新表情（填了"嗯"会被当成要忘掉"嗯"）
  if ('forget' in out) { out.forget = ''; out.new_mood_desc = ''; out.say = ['嗯，' + (Date.now() % 1000)]; }
  console.log(schema.properties ? JSON.stringify(out) : '你好呀');
});
