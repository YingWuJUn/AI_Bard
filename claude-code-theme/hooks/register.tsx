// 小克酒馆主题：会话开始时把选中的风格交给桌面 App / 手机 App 画。
// 终端不画这些（终端的配色在 themes/*.json，用 /theme 选）。
import type { EngineInterface, Register } from 'claude-code'

import { DEFAULT_LOOK, LOOK_NAMES, LOOKS, TAVERN_SCENE_NAME, parseLook } from './looks'
import type { LookId } from './looks'
import { TAVERN_SCENE } from './scene'


const USAGE = [
  '用法：/xiaoke-theme <风格>',
  '  小克      橙色和棕色，淡淡的音符底纹，只有提示音',
  '  酒馆      木板墙、灯笼和拱窗（浅色是白天，深色是夜里），壁炉和鲁特琴的环境声',
  '  小克酒馆  酒馆的背景和声音，配小克的颜色（默认）',
  '  关        去掉主题，换回 App 自己的样子',
].join('\n')

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({ name: 'xiaoke-theme', description: '切换小克 / 酒馆 / 小克酒馆主题，或者关掉' })
    const saved = (await $.store.get('look')) as LookId | 'off' | undefined
    if (saved !== 'off') {
      await apply($, saved !== undefined && saved in LOOKS ? saved : DEFAULT_LOOK)
    }

    return next(e)
  })

  on('command.run', { command: 'xiaoke-theme' }, async ($, e) => {
    const choice = parseLook(e.args)
    if (choice === undefined) {
      const saved = ((await $.store.get('look')) as LookId | 'off' | undefined) ?? DEFAULT_LOOK
      const now = saved === 'off' ? '关' : LOOK_NAMES[saved]

      const lastError = (await $.store.get('lastError')) as string | undefined
      const warn = lastError === undefined ? '' : `\n\n上次完整版没被接受，退回了只有配色和背景：${lastError}`

      return { text: `现在是：${now}\n\n${USAGE}${warn}` }
    }
    await $.store.set('look', choice)
    if (choice === 'off') {
      await $.theme.clear()

      return { text: '主题已关闭。想换回来就用 /xiaoke-theme 小克酒馆。' }
    }
    const note = await apply($, choice)

    return { text: `已换成「${LOOK_NAMES[choice]}」。${note}` }
  })

  on('ui.render', { component: 'Backdrop' }, ($, e, next) => {
    if ((e.surface !== 'desktop' && e.surface !== 'mobile') || e.props.scene !== TAVERN_SCENE_NAME) {
      return next(e)
    }
    const { Svg } = $.ui.resolve(e)

    return <Svg source={TAVERN_SCENE} alt="酒馆的木墙、灯笼和拱窗" />
  })
}

// 先试完整版（配色 + 背景 + 消息样式 + 音效）；旧版 App 不认 style / sound 时退回只有配色和背景。
async function apply($: EngineInterface, look: LookId): Promise<string> {
  const { full, plain, problems } = LOOKS[look]
  const unpainted = problems.find(line => line.startsWith("Desktop won't paint"))
  if (unpainted !== undefined) {
    $.ui.log(unpainted)
  }
  let set
  try {
    set = await $.theme.set(full)
    await $.store.delete('lastError')
  } catch (error) {
    const why = String(error)
    $.ui.log(`主题的消息样式或音效没被接受，只用配色和背景：${why}`)
    await $.store.set('lastError', why)
    set = await $.theme.set(plain)

    return set.isDrawn ? '（这个版本的 App 不认消息样式或音效，只换了配色和背景。）' : '（这个界面不画主题：终端请用 /theme 选「小克」或「酒馆」配色。）'
  }

  return set.isDrawn ? '' : '（这个界面不画主题：终端请用 /theme 选「小克」或「酒馆」配色。）'
}
