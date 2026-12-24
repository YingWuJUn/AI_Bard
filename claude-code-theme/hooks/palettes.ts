// 桌面 App / 手机 App 的配色。颜色取自小克 v12 立绘和直播间酒馆背景（日 / 夜）。
import { makeColors } from './make-colors.js'

// 小克：橙色头发、琥珀色眼睛、红帽檐、棕色贝雷帽和斗篷、奶白衬衫、金色饰扣。
export const xiaokeColors = makeColors({
  label: '小克',
  id: 'xiaoke',
  roles: {
    accent: '#d9602e', // 头发橙
    danger: '#b5302a', // 帽檐红
    success: '#5f8a34', // 帽上的叶子绿
    warning: '#c98a1c', // 金饰
    pro: '#8a4f9a', // 药瓶紫
  },
  light: {
    gray: {
      anchors: {
        'surface-0': '#f3e6da',
        'surface-1': '#f8eee5',
        'surface-2': '#fcf6f0',
        'surface-3': '#fcf6f0',
        'text-primary': '#33190f',
        'text-secondary': '#5a3527',
        'text-muted': '#76503f',
      },
    },
  },
  dark: {
    gray: {
      anchors: {
        'surface-0': '#1f120d',
        'surface-1': '#281812',
        'surface-2': '#301e16',
        'surface-3': '#362219',
        'text-primary': '#f7e9de',
        'text-secondary': '#dcc3b2',
        'text-muted': '#b89a87',
      },
    },
  },
})

// 酒馆：白天是阳光照进来的木头和石墙，夜里是灯笼照着的木板。
export const tavernColors = makeColors({
  label: '酒馆',
  id: 'tavern',
  roles: {
    accent: '#c99a2e', // 灯笼金
    danger: '#b23a2a', // 红地毯
    success: '#5a8a2e', // 常春藤
    warning: '#c8641e', // 炉火铜
    pro: '#2f7d86', // 青色挂旗
  },
  light: {
    gray: {
      anchors: {
        'surface-0': '#eddcc2',
        'surface-1': '#f3e6d1',
        'surface-2': '#f9f0e2',
        'surface-3': '#f9f0e2',
        'text-primary': '#2b180c',
        'text-secondary': '#523523',
        'text-muted': '#6e4f37',
      },
    },
  },
  dark: {
    gray: {
      anchors: {
        'surface-0': '#1c110a',
        'surface-1': '#25170e',
        'surface-2': '#2d1d12',
        'surface-3': '#332115',
        'text-primary': '#f4e5cb',
        'text-secondary': '#d8c2a0',
        'text-muted': '#b59d7c',
      },
    },
  },
})

// 小克酒馆：酒馆的背景和音效，配小克的颜色。
export const xiaokeTavernColors = makeColors({
  label: '小克酒馆',
  id: 'xiaoke-tavern',
  roles: {
    accent: '#d9602e',
    danger: '#b5302a',
    success: '#5a8a2e',
    warning: '#c99a2e',
    pro: '#2f7d86',
  },
  light: {
    gray: {
      anchors: {
        'surface-0': '#efdfcc',
        'surface-1': '#f5e9da',
        'surface-2': '#fbf3ea',
        'surface-3': '#fbf3ea',
        'text-primary': '#30180d',
        'text-secondary': '#563425',
        'text-muted': '#724e3b',
      },
    },
  },
  dark: {
    gray: {
      anchors: {
        'surface-0': '#1e110b',
        'surface-1': '#27170f',
        'surface-2': '#2f1d14',
        'surface-3': '#352218',
        'text-primary': '#f6e7d6',
        'text-secondary': '#dbc2aa',
        'text-muted': '#b89a83',
      },
    },
  },
})
