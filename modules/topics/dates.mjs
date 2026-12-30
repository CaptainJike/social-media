function isValidCalendarDate(dateStr) {
  const m = /^(\d{4})-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.exec(dateStr)
  if (!m) return false
  const y = Number(m[1]),
    mo = Number(m[2]),
    d = Number(m[3])
  const dt = new Date(Date.UTC(y, mo - 1, d))
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === d
}

export function isValidSource(url) {
  if (typeof url !== 'string' || !url.trim()) return false
  if (/^https?:\/\/[^\s/]+\.[^\s/]+(\/\S*)?$/i.test(url)) return true
  if (/^ledger:/i.test(url)) return isValidCalendarDate(url.slice(7))
  return false
}

// Collection dates are local calendar days, independent of clock time and DST.
export function localDate(value, milliseconds = false) {
  if (value == null || value === '') return ''
  const date = new Date(value)
  if (!Number.isFinite(date.getTime())) return ''
  return new Date(+date - date.getTimezoneOffset() * 60000)
    .toISOString()
    .slice(0, milliseconds ? -1 : 19)
}

export const localDay = (now = new Date()) => localDate(now).slice(0, 10)

export function collectionIssue(collected, now = new Date(), maxAgeDays = 14) {
  if (!collected) return '需补采集日期'
  if (typeof collected !== 'string' || !isValidCalendarDate(collected)) return '采集日期无效'
  const today = localDay(now)
  if (!today || collected > today) return '采集日期不能晚于今天'
  if ((Date.parse(today) - Date.parse(collected)) / 86400000 > maxAgeDays)
    return '时效已过期，需重新采集'
  return null
}
