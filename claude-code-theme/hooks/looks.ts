// 三种风格：小克 / 酒馆 / 小克酒馆。每种都是一次 $.theme.set 的完整参数。
import type { ThemeMessageRule, ThemeSetArgs, ThemeSound, ThemeStyle } from 'claude-code'

import { tavernColors, xiaokeColors, xiaokeTavernColors } from './palettes'

export type LookId = 'xiaoke' | 'tavern' | 'xiaoke-tavern'

export const LOOK_NAMES: Record<LookId, string> = {
  xiaoke: '小克',
  tavern: '酒馆',
  'xiaoke-tavern': '小克酒馆',
}

export const DEFAULT_LOOK: LookId = 'xiaoke-tavern'

// 酒馆场景名，Backdrop 的 ui.render 钩子按这个名字画。
export const TAVERN_SCENE_NAME = 'tavern'

// ---- 声音：全部是合成的音符和噪声，没有录音文件 ----

// D 小调五声音阶的拨弦，像远处有人在弹鲁特琴。
const LUTE_NOTES = ['D4', 'F4', 'G4', 'A4', 'C5', 'D5'] as const

const cues: NonNullable<ThemeSound['cues']> = {
  send: { layers: [{ wave: 'triangle', notes: ['A4'], gain: 0.22, attack: 0.004, release: 0.35 }] },
  tool: { layers: [{ wave: 'crackle', gain: 0.08, attack: 0.002, release: 0.05 }] },
  done: {
    layers: [{ wave: 'triangle', notes: ['D4', 'F4', 'A4', 'D5'], step: 0.09, gain: 0.25, attack: 0.004, release: 0.9 }],
    reverb: 0.25,
  },
  ask: { layers: [{ wave: 'bell', notes: ['A5', 'D6'], step: 0.14, gain: 0.16, release: 0.8 }] },
  error: { layers: [{ wave: 'triangle', notes: ['D4', 'A3'], step: 0.16, gain: 0.22, release: 0.6 }] },
  compact: { layers: [{ wave: 'triangle', notes: ['F4', 'C5'], step: 0.1, gain: 0.18, release: 0.5 }] },
  click: { layers: [{ wave: 'triangle', notes: [...LUTE_NOTES], gain: 0.2, attack: 0.004, release: 0.7 }] },
}

// 酒馆的底噪：壁炉噼啪、很低的人声嗡嗡、偶尔一声拨弦。
const tavernSound: ThemeSound = {
  ambience: {
    layers: [
      { wave: 'crackle', scatter: 2.5, gain: 0.1, attack: 0.002, release: 0.08, filter: { type: 'lowpass', hz: 2800 } },
      { wave: 'brown', drone: true, gain: 0.06, filter: { type: 'lowpass', hz: 380 } },
      { wave: 'triangle', notes: [...LUTE_NOTES], scatter: 0.05, gain: 0.07, attack: 0.004, release: 1.6, pan: 0.3 },
    ],
    reverb: 0.3,
  },
  cues,
}

// 小克风格只有提示音，不放环境声。
const xiaokeSound: ThemeSound = { cues }

// ---- 消息样式 ----

// 羊皮纸卡片：四角一颗小菱形，细边框。颜色用名字，跟着深浅模式走。
function parchment(ornament: 'border-accent' | 'border-warning'): ThemeMessageRule {
  return {
    color: 'text-primary',
    backgroundColor: 'surface-1',
    padding: 18,
    shadow: { x: 0, y: 2, blur: 10, color: '#00000033' },
    fill: {
      vector: {
        viewBox: 96,
        slice: 24,
        paths: [
          { d: 'M0 0H96V96H0Z', color: 'surface-1' },
          { d: 'M4 4H92V92H4Z', strokeWidth: 1, color: ornament },
          { d: 'M4 10L10 4L16 10L10 16Z M80 10L86 4L92 10L86 16Z M4 86L10 80L16 86L10 92Z M80 86L86 80L92 86L86 92Z', color: ornament },
        ],
      },
    },
  }
}

const tavernStyle: ThemeStyle = {
  Heading: { fontFamily: ['serif'], fontWeight: 'bold' },
  // 用户的话写在一块深色木牌上，金色描边。
  UserMessage: {
    backgroundColor: '#5a3420',
    color: '#f8e8d0',
    borderColor: '#c99a2e',
    borderWidth: 1,
    radius: 10,
    paddingX: 16,
    paddingY: 10,
    shadow: { x: 0, y: 2, blur: 8, color: '#00000040' },
  },
  AssistantMessage: parchment('border-warning'),
  ToolUse: { color: 'text-secondary', backgroundColor: 'surface-1', radius: 6, paddingX: 8 },
}

const xiaokeTavernStyle: ThemeStyle = {
  Heading: { fontFamily: ['serif'], fontWeight: 'bold' },
  // 用户的话是小克斗篷的棕色，描一圈头发的橙色。
  UserMessage: {
    backgroundColor: '#5c2c1e',
    color: '#fbeadc',
    borderColor: '#e07040',
    borderWidth: 1,
    radius: 14,
    paddingX: 16,
    paddingY: 10,
    shadow: { x: 0, y: 2, blur: 8, color: '#00000040' },
  },
  AssistantMessage: parchment('border-accent'),
  ToolUse: { color: 'text-secondary', backgroundColor: 'surface-1', radius: 6, paddingX: 8 },
}

const xiaokeStyle: ThemeStyle = {
  Heading: { fontFamily: ['serif'], fontWeight: 'bold' },
  UserMessage: {
    backgroundColor: 'bg-accent',
    color: 'text-primary',
    borderColor: 'border-accent',
    borderWidth: 1,
    radius: 16,
    paddingX: 16,
    paddingY: 10,
  },
  ToolUse: { radius: 6 },
}

// 小克风格的底纹：很淡的八分音符，平铺。
const NOTE = 'M22 8 V36 A7 6 0 1 1 18 31 V12 L36 16 V22 L22 18 Z'

export const LOOKS: Record<LookId, { full: ThemeSetArgs; plain: ThemeSetArgs; problems: string[] }> = {
  xiaoke: {
    full: {
      colors: xiaokeColors.theme,
      backdrop: { vector: { viewBox: 64, size: [120, 120], repeat: true, paths: [{ d: NOTE, color: 'surface-2' }] } },
      style: xiaokeStyle,
      sound: xiaokeSound,
    },
    plain: { colors: xiaokeColors.theme },
    problems: xiaokeColors.problems,
  },
  tavern: {
    full: {
      colors: tavernColors.theme,
      backdrop: { scene: TAVERN_SCENE_NAME },
      style: tavernStyle,
      sound: tavernSound,
    },
    plain: { colors: tavernColors.theme, backdrop: { scene: TAVERN_SCENE_NAME } },
    problems: tavernColors.problems,
  },
  'xiaoke-tavern': {
    full: {
      colors: xiaokeTavernColors.theme,
      backdrop: { scene: TAVERN_SCENE_NAME },
      style: xiaokeTavernStyle,
      sound: tavernSound,
    },
    plain: { colors: xiaokeTavernColors.theme, backdrop: { scene: TAVERN_SCENE_NAME } },
    problems: xiaokeTavernColors.problems,
  },
}

export function parseLook(text: string): LookId | 'off' | undefined {
  const t = text.trim().toLowerCase()
  if (t === '') return undefined
  if (['off', '关', '关闭', 'none', '默认'].includes(t)) return 'off'
  if (['xiaoke-tavern', '小克酒馆', 'both', '合'].includes(t)) return 'xiaoke-tavern'
  if (['tavern', '酒馆'].includes(t)) return 'tavern'
  if (['xiaoke', '小克'].includes(t)) return 'xiaoke'

  return undefined
}
