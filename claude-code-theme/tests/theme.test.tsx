import { expect, mock, test } from 'claude-code/testing'

const RUN = { origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 80 } } as const

const BACKDROP = {
  plugin: 'xiaoke-tavern-theme',
  component: 'Backdrop',
  props: { scene: 'tavern', plugin: 'xiaoke-tavern-theme', glass: false },
} as const

test('每种风格都能被接受，酒馆背景能画出来', async ($, on) => {
  const sets: unknown[] = []
  mock.store(on)
  on('command.register', (_, e) => ({ value: { command: e.name } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('theme.set', (_, e) => {
    sets.push(e)

    return { value: { isDrawn: true, requestId: 'theme' } }
  })
  on('theme.clear', () => ({ value: { isDrawn: false, reason: 'cleared' } }))

  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  expect(sets.length).toBe(1)

  for (const name of ['小克', '酒馆', '小克酒馆']) {
    const out = await $.command.run({ ...RUN, command: 'xiaoke-theme', args: name })
    expect(out.text).toContain('已换成')
  }
  expect(sets.length).toBe(4)
  const off = await $.command.run({ ...RUN, command: 'xiaoke-theme', args: '关' })
  expect(off.text).toContain('关闭')
  const help = await $.command.run({ ...RUN, command: 'xiaoke-theme', args: '' })
  expect(help.text).toContain('用法')

  for (const surface of ['desktop', 'mobile'] as const) {
    const ui = await $.ui.mount({ ...BACKDROP, surface })
    expect(await ui.find({ type: 'Svg' })).toBeDefined()
    await ui.unmount()
  }
})
