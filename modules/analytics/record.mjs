export function recordMetrics(s, a, { getEpisode, amount, str, check, created, id, windows }) {
  const e = getEpisode(),
    url = str(a.url, 500, true)
  check(/^https?:\/\/[^\s]+$/i.test(url), '请输入作品链接')
  const old = s.metrics.find((x) => x.episode === e.id && x.window === a.window && x.url === url)
  check(old || windows.includes(a.window), '观察窗口无效')
  const row = { episode: e.id, window: a.window, url, updated: created }
  for (const k of ['plays', 'followers', 'retention', 'finish', 'hours']) {
    const n = amount(a[k], true)
    if (['plays', 'followers'].includes(k))
      check(n === null || Number.isInteger(n), '播放和新增关注应是整数')
    if (['retention', 'finish'].includes(k)) check(n === null || n <= 100, '百分比不能超过 100')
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
  else s.metrics.unshift({ ...row, id })
}
