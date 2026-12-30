import { check } from '../input.mjs'
export const defaultKinds = [
  'AI 热点解读',
  '开源项目推荐',
  '工具教程与实测',
  '爆款拆解',
  '经验分享',
  '作品展示',
  '剧情与故事',
  '其他',
]
export const defaultFeed = 'https://aiho.net/feed/news.xml'
export const aspectRatios = { vertical: 9 / 16, horizontal: 16 / 9, square: 1 }
export function wrongRatio({ local, width, height }, ratio) {
  return !local && width > 0 && height > 0 && Math.abs(width / height - aspectRatios[ratio]) > 0.01
}
export const ratios = [
  ['vertical', '竖屏 9∶16'],
  ['source', '跟随原片'],
  ['horizontal', '横屏 16∶9'],
  ['square', '方形 1∶1'],
]
export const languages = [
  ['zh', '中文'],
  ['auto', '自动识别'],
  ['en', '英语'],
  ['ja', '日语'],
  ['ko', '韩语'],
  ['es', '西班牙语'],
  ['fr', '法语'],
  ['de', '德语'],
]
export const currencies = { CNY: '¥', USD: 'US$', EUR: '€', HKD: 'HK$', GBP: '£' }
export function defaults(preset) {
  const legacy = preset === 'molicat'
  return {
    codex: legacy,
    port: 41730,
    kinds: [...defaultKinds],
    feed: legacy ? defaultFeed : '',
    budget: 10,
    currency: 'CNY',
    windows: ['24h', '48h', '72h'],
    ratio: 'vertical',
    language: 'zh',
    titleLimit: legacy ? 20 : 0,
    tagCount: legacy ? 5 : 0,
    lineLimit: legacy ? 14 : 0,
    stillWarn: legacy ? 45 : 0,
    stillHigh: legacy ? 60 : 0,
    watchWords: legacy ? ['拍片', '扣1', '扣2', '未实测', '评论区见', '链接在评论区'] : [],
    vocabulary: [],
    size: 100,
    color: '#6cfaff',
    enhancement: legacy,
    repair: legacy,
    plateAsset: '',
    studioWords: legacy,
  }
}
export function validFeed(raw) {
  if (raw === '') return true
  if (typeof raw !== 'string' || raw.length > 600 || /[?#]/.test(raw)) return false
  try {
    const url = new URL(raw)
    return (
      url.protocol === 'https:' &&
      !url.port &&
      !url.username &&
      !url.password &&
      /^[a-z0-9][a-z0-9.-]*\.[a-z]{2,}$/i.test(url.hostname) &&
      !url.hostname.endsWith('.local')
    )
  } catch {
    return false
  }
}
export const settingRanges = {
  port: [1024, 65535],
  titleLimit: [0, 200],
  tagCount: [0, 50],
  lineLimit: [0, 100],
  stillWarn: [0, 100],
  stillHigh: [0, 100],
  size: [60, 135],
}
export function validateSettings(value) {
  const schema = defaults()
  check(value && Object.keys(value).every((k) => Object.hasOwn(schema, k)), '设置项无效')
  for (const k of Object.keys(schema)) check(typeof value[k] === typeof schema[k], '请补全创作设置')
  for (const [key, [min, max]] of Object.entries(settingRanges)) {
    check(
      Number.isInteger(value[key]) && value[key] >= min && value[key] <= max,
      '请核对端口、字号或规则范围',
    )
  }
  check(
    !value.stillHigh || !value.stillWarn || value.stillHigh >= value.stillWarn,
    '重点复查阈值不能低于提醒阈值',
  )
  check(
    /^\d{1,7}(\.\d{1,2})?$/.test(String(value.budget)) && Object.hasOwn(currencies, value.currency),
    '预算或币种无效',
  )
  check(
    ratios.some(([id]) => id === value.ratio) && languages.some(([id]) => id === value.language),
    '画幅或语言无效',
  )
  for (const key of ['kinds', 'windows', 'watchWords', 'vocabulary']) {
    const list = value[key]
    check(
      Array.isArray(list) &&
        list.length <= 50 &&
        new Set(list).size === list.length &&
        list.every(
          (x) =>
            typeof x === 'string' &&
            x.trim() === x &&
            x.length &&
            x.length <= 48 &&
            !/[\x00-\x1f]/.test(x),
        ),
      '请检查栏目、窗口或词表，每项最多 48 字且不可重复',
    )
  }
  check(
    value.kinds.length &&
      value.windows.length &&
      value.windows.every((x) => /^[1-9]\d{0,3}h$/.test(x)),
    '请至少填写一个栏目和一个以小时为单位的观察窗口',
  )
  check(/^#[0-9a-f]{6}$/i.test(value.color), '字幕颜色无效')
  check(!value.plateAsset || /^[\w-]{1,128}$/.test(value.plateAsset), '请选择当前账号内的参考图')
  check(validFeed(value.feed), '订阅源需为无凭据、无查询参数的公开 HTTPS 地址')
  return value
}
