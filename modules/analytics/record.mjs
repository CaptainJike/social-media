export function recordMetrics(s, a, { getEpisode, amount, str, check, created, id }) {
  const e = getEpisode(),
    url = str(a.url, 500, true)
  check(/^https?:\/\/[^\s]+$/i.test(url), '请输入作品链接')
  check(['24h', '72h'].includes(a.window), '观察窗口无效')
  const row = { episode: e.id, window: a.window, url, updated: created }
  for (const k of ['plays', 'followers', 'retention', 'finish', 'hours']) {
    const n = amount(a[k], true)
    if (['plays', 'followers'].includes(k))
      check(n === null || Number.isInteger(n), '播放和新增关注应是整数')
    if (['retention', 'finish'].includes(k)) check(n === null || n <= 100, '百分比不能超过 100')
    row[k] = n
  }
  const old = s.metrics.find((x) => x.episode === e.id && x.window === a.window && x.url === url)
  if (old) Object.assign(old, row)
  else s.metrics.unshift({ ...row, id })
}
