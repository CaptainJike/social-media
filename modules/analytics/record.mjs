import { metricFields } from '../topics/records.mjs'
import { check, fail } from '../input.mjs'
export function recordMetrics({ find, edit, changes }, a, episode, str, created, id, windows) {
  const url = str(a.url, 500, true)
  check(/^https?:\/\/[^\s]+$/i.test(url), '请输入作品链接')
  const old = a.id == null ? null : edit('metrics')
  check(a.id == null || old?.episode === episode, '复盘记录不属于该项目，请核对账号和项目')
  if (old && a.expectedUpdated !== undefined && a.expectedUpdated !== old.updated)
    fail('复盘记录已更新，请先复制输入再刷新', 409)
  const other = find('metrics', 'episode=? AND window=? AND url=?', episode, a.window, url)
  if (other && other.id !== old?.id)
    fail(
      '该链接和窗口已有记录（' +
        (other.platform || '平台未填') +
        ' · ' +
        (other.plays ?? '—') +
        ' 播放）。请核对后更新原记录。',
      409,
    )
  check((old && old.window === a.window) || windows.includes(a.window), '观察窗口无效')
  const row = { episode, window: a.window, url, updated: created }
  for (const [k, label, unit] of metricFields) {
    const value = a[k] === undefined ? old?.[k] : a[k]
    if (value == null || value === '') {
      row[k] = null
      continue
    }
    const n = Number(value)
    const numeric = typeof value === 'number' || typeof value === 'string'
    if (!unit)
      check(
        numeric && /^\d+$/.test(String(value)) && Number.isSafeInteger(n),
        label + '应为非负安全整数',
      )
    else {
      check(
        numeric && /^\d+(?:\.\d{1,2})?$/.test(String(value)) && n <= Number.MAX_SAFE_INTEGER,
        label + '应为非负数，最多两位小数',
      )
      if (unit === '%') check(n <= 100, label + '应在 0 到 100 之间')
    }
    row[k] = n
  }
  row.platform = str(a.platform ?? old?.platform, 60)
  for (const side of ['start', 'end']) {
    const k = side + 'Total',
      date = side + 'At'
    const value = a[k] === undefined ? old?.[k] : a[k],
      time = a[date] === undefined ? old?.[date] : a[date]
    row[k] = value == null || value === '' ? null : Number(value)
    check(
      row[k] === null || (/^\d{1,12}$/.test(String(value)) && Number.isSafeInteger(row[k])),
      '粉丝总数应为非负整数',
    )
    check(!time || (typeof time === 'string' && Number.isFinite(Date.parse(time))), '采集时刻无效')
    check(row[k] === null || time, '填写粉丝总数时请记录采集时刻')
    row[date] = time ? new Date(time).toISOString() : null
  }
  if (row.startAt && row.endAt) check(row.startAt < row.endAt, '期末时间必须晚于期初')
  if (old) Object.assign(old, row)
  else changes.metrics = { ...row, id }
}
