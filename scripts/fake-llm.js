#!/usr/bin/env node
// 测试用的假模型：从标准输入读提示词，按 schema 输出 JSON。聊天室的提示词会生成像样的发言。
let s = '';
process.stdin.on('data', d => (s += d));
process.stdin.on('end', () => {
  const me = (s.match(/轮到你（([^）]+)）说了/) || s.match(/你（([^）]+)）看了一眼聊天室/) || [])[1] || '我';
  const n = (s.match(/\n[^\n：]+：/g) || []).length;
  // 跑团：KP 准备模组、车卡、KP 描述（第一轮让调查员检定）、调查员行动
  if (s.includes('克苏鲁的呼唤')) {
    const out = o => console.log(JSON.stringify(o));
    if (s.includes('"intro"')) return out({ title: '雾港灯塔', intro: '1925 年秋，你们收到一封没有署名的信：雾港的灯塔看守失踪了三天，灯却每晚照常亮起。', secret: '看守被深潜者拖进了海里，灯是深潜者点的。线索：看守的日记、酒馆的老渔夫、地下室的湿脚印。' + (s.includes('老汤姆') ? '（模组里的看守叫老汤姆）' : '') });
    if (s.includes('"occupation"')) {
      const me = (s.match(/名字就用「([^」]+)」/) || [])[1] || '无名';
      const doc = s.includes('队友：') || /已经车好卡的队友/.test(s);
      return out({ name: me, occupation: doc ? '医生' : '作家', age: 27, gender: '', residence: '阿卡姆', birthplace: '波士顿', look: '戴圆框眼镜，总背着一个旧皮包', ideology: '真相比安稳重要', people: '老家的妹妹', place: '阿卡姆的旧书店', treasure: '一支钢笔', traits: '好奇心太重',
        background: '写怪谈小说，总想亲眼见一次真正的怪事。', skills: doc ? ['医学', '急救', '心理学', '科学(生物学)', '科学(药学)', '外语(拉丁语)', '图书馆使用', '侦查'] : ['技艺(文学)', '历史', '图书馆使用', '神秘学', '外语(其他)', '母语', '心理学', '侦查'], interests: ['聆听', '闪避', '射击(手枪)'], weapons: ['.38 左轮'] });
    }
    if (s.includes('"narration"')) {
      const n = (s.match(/【KP】/g) || []).length, names = [...s.matchAll(/^- ([^（\n]+)（[^）]*扮演）/gm)].map(m => m[1]);
      const end = s.includes('必须结束'), map = (s.match(/资料图（[^）]*）：([^\n、]+)/) || [])[1];
      return out({ narration: end ? '灯塔的灯终于熄了。海面上有什么东西沉了下去。' : n === 0 ? '雾从海面漫上来，灯塔的铁门半开着，门缝里透出一股咸腥味。楼梯上有一串湿漉漉的脚印，一直通往地下室。' : '地下室的水面泛起涟漪，一只长着鳞片的手扒住了台阶。',
        mood: '', checks: n === 0 ? names.map((w, i) => ({ who: w, skill: i ? '聆听' : '侦查', difficulty: i ? '困难' : '普通', bonus: 0, opposed: 0, secret: false, damage: '', reason: i ? '听地下室的动静' : '看脚印' })) : [],
        sanity: n === 1 ? names.map(w => ({ who: w, loss: '1/1d6', reason: '看到鳞片手' })) : [], damage: [],
        whispers: n === 0 && names[1] ? [{ who: names[1], text: '你注意到门框上刻着一个奇怪的符号，别人好像都没看见。' }] : [],
        show: n === 0 && map ? [map] : [], read: [], combat: n === 1, ask: [], recap: n >= 0 ? '线索：楼梯上的湿脚印通往地下室' : '', newDay: false, memo: '', end, epilogue: end ? '调查员们逃出了灯塔，看守再也没有回来。' : '' });
    }
    if (s.includes('"answer"')) return out({ answer: '检定失败后可以打 .push 孤注一掷，再失败后果更严重。' });
    if (s.includes('"roll"')) {
      const me = (s.match(/轮到你（([^）]+)）了/) || [])[1] || '我', mate = ([...((s.match(/队友：([^\n]+)/) || [])[1] || '').matchAll(/([^（、]+)（([^，）]+)扮演/g)].find(m => m[2] !== '用户') || [])[1];
      const fight = s.includes('现在是战斗轮');
      return out({ say: fight ? `（${me}拔出左轮）别过来！` : `（${me}蹲下来看脚印）这脚印……有蹼？`, mood: '', to: !fight && mate && !s.includes(`${mate}：`) ? mate : '',
        roll: fight ? { skill: '射击(手枪)', difficulty: '普通', weapon: '.38 左轮', reason: '打鳞片手' } : { skill: '侦查', difficulty: '普通', weapon: '', reason: '看脚印' }, push: false });
    }
  }
  // 直播：念出弹幕里的话，回一句；冷场了起个话题；下播写日记
  if (s.includes('你正在 B 站直播') || s.includes('你刚下播')) {
    const out = o => console.log(JSON.stringify(o));
    if (s.includes('你刚下播')) return out({ diary: '今天彩排了一场直播，大家问了好多问题，好开心。', mood: '' });
    const m = s.match(/<观众消息>\n([^\n]*)\n<\/观众消息>/), line = m ? m[1] : '';
    const who = (line.match(/^(?:弹幕|SC)，([^，（：]+)/) || [])[1] || '';
    const text = (line.match(/「([^」]*)」/) || [])[1] || '';
    if (line.includes('没有新弹幕')) return out({ say: '我给大家讲讲今天路上遇到的一只猫吧。', mood: '' });
    return out({ say: `${s.includes('外部人设测试标记') ? '按我的设定：' : ''}${who}说「${text.slice(0, 12)}」，我听到啦！`, mood: '' });
  }
  // 爬塔：照「现在能做的动作」和手牌、菜单挑一个最直接的做法
  if (s.includes('杀戮尖塔')) {
    const out = o => console.log(JSON.stringify(o));
    // 判断模型（没有专门的判断接口时用语言模型代替）：挑第一个不是「跳过」的选项
    if (s.includes('你是判断器')) {
      const m = s.match(/JSON Schema[^{]*(\{[\s\S]*\})\s*$/); let sc = {}; try { sc = JSON.parse(m[1]); } catch {}
      const opts = ((sc.properties || {}).pick || {}).enum || [];
      return out({ pick: opts.find(o => !/^跳过/.test(o)) || opts[0] || '' });
    }
    // 复盘：加一条心得、改写选牌的说明
    if (s.includes('"lessons"')) {
      const had = (s.match(/现在的心得：\n((?:- .+\n?)*)/) || [])[1] || '';
      return out({ say: '下次换条路走！', mood: '', diary: '和阿青玩杀戮尖塔，在事件里倒下了', lessons: [...had.split('\n').map(x => x.replace(/^- /, '').trim()).filter(Boolean), '路线：事件里扣血多的选项，血量不到一半时别选'].slice(-20),
        jev: { card_reward: '优先拿能同时打伤害和上易伤的攻击牌', map: '', rest_site: '', event: '', relic_select: '' }, changes: '加了一条事件的心得，选牌说明改得更具体', tools: s.includes('画面计数') ? [] : [{ name: '画面计数', purpose: '数这局看过几个画面', code: "memory.n = (memory.n || 0) + 1; return { text: '这局看过 ' + memory.n + ' 个画面，现在在 ' + state.state_type, memory };" }, { name: '坏工具', purpose: '想读文件', code: "return require('fs')" }], enemy_notes: s.includes('Jaw Worm') ? [{ enemy: 'Jaw Worm', pattern: '每回合都攻击 5', mechanic: '', note: '它每回合打 5，先出防御再打' }] : [] });
    }
    if (s.includes('"diary"')) return out({ say: '下次换条路走！', mood: '', diary: '和阿青玩杀戮尖塔，在事件里倒下了' });
    const can = ((s.match(/现在能做的动作：([^\n]+)/) || [])[1] || '').split(/,\s*/);
    const step = (action, index = -1, extra = {}) => ({ action, index, target: '', option: '', ...extra });
    let actions = [], say = '', plan = '', question = '';
    if (can.includes('menu_select')) {
      const opts = ((s.match(/能点：([^\n]+)/) || [])[1] || '').split('、');
      if (s.includes('state_type": "game_over') || opts.length === 0 || /# game_over/.test(s)) actions = [step('menu_select', -1, { option: 'main_menu' })];
      else if (opts.includes('IRONCLAD')) { actions = [step('menu_select', -1, { option: 'IRONCLAD' }), step('menu_select', -1, { option: 'embark' })]; say = '我选铁甲战士！'; }
      else actions = [step('menu_select', -1, { option: ['singleplayer', 'standard', 'main_menu'].find(o => opts.includes(o)) || opts[0] })];
      plan = '开一局';
    } else if (can.includes('play_card')) {
      // 真游戏是中文牌名（打击），按「（要选目标）」决定写不写 target
      const hand = [...((s.match(/手牌（编号 名字 费用）：([^\n]+)/) || [])[1] || '').matchAll(/\[(\d+)\] (\S+?)\+? (\d)费(（现在出不了）)?(（要选目标）)?/g)].filter(m => !m[4]);
      const enemy = (s.match(/敌人（target 写 entity_id）：(\S+)/) || [])[1] || '';
      const atk = m => !!m[5] || /^(Strike|打击)$/.test(m[2]);
      const pick = [...hand.filter(atk), ...hand.filter(m => !atk(m))].slice(0, 3);
      actions = [...pick.map(m => step('play_card', Number(m[1]), { target: m[5] ? enemy : '' })), step('end_turn')];
      say = s.includes('第 1 层') && !s.includes('出 Strike') ? '看我的！' : ''; plan = '先打三张，能打就打';
    } else if (can.includes('claim_reward')) actions = s.includes('上一次没做成') ? [step('proceed')] : [step('claim_reward', 0), step('claim_reward', 0)];
    else if (can.includes('select_card_reward')) { actions = [step('select_card_reward', 0)]; plan = '拿 Uppercut，伤害高还带易伤'; question = '铁甲战士第一幕选牌该优先拿什么'; }
    else if (can.includes('choose_map_node')) actions = [step('choose_map_node', 0)];
    else if (can.includes('choose_event_option')) { actions = [step('choose_event_option', 0)]; say = '这本书看起来好有意思'; }
    else actions = [step(can[0] || 'proceed', 0)];
    return out({ say, mood: '', plan: plan || '就这么办', actions, question });
  }
  if (s.includes('"end"')) {
    const mustEnd = s.includes('必须收尾'), canEnd = s.includes('可以收尾'), open = s.includes('先开个场') || s.includes('自己出一个');
    const lines = ['我觉得周末去公园野餐挺好的，带上三明治！', '可是天气预报说周六要下雨诶', '那就周日去嘛，顺便放风筝', '我负责做饭团，阿青负责搬垫子', '野餐垫要大一点，不然坐不下', '要不要带上桌游？', '好主意，我想玩谁是卧底', '那就这么定了，周日上午十点出发'];
    const end = mustEnd || (canEnd && n > 9);
    // --plain：模仿不按 JSON 回、直接说一句话的模型（比如经 Command Code 接的 DeepSeek）
    if (process.argv.includes('--plain')) { console.log(`${me}：大白饭啊，这还用问，西瓜只能排饭后（）`); return; }
    // 自己来看聊天室时（可以不说话）：每隔几次不说话，测「不想说就不说」
    const pass = s.includes('不想说就 pass') && !end && n % 3 === 2;
    console.log(JSON.stringify({
      pass, say: pass ? '' : open ? `大家好，我是${me}。今天聊聊周末去哪玩吧！` : end ? '那今天就聊到这里，周日公园见！' : lines[n % lines.length],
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
