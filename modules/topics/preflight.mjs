import { defaults } from './preferences.mjs'
const weights = {
  demand: 20,
  emotion: 15,
  headline: 15,
  value: 15,
  timeliness: 10,
  coverage: 10,
  interaction: 10,
  differentiation: 5,
}
export function evaluateCandidate(row) {
  const flags = []
  const dims = Object.entries(weights)
  const valid = (n) => Number.isFinite(n) && n >= 0 && n <= 100
  const manual = row.preset != null && dims.every(([name]) => row[name] == null)
  const score = manual
    ? valid(row.preset)
      ? row.preset
      : null
    : dims.every(([name]) => valid(row[name]))
      ? Math.round(dims.reduce((sum, [key, w]) => sum + w * row[key], 0) / 10) / 10
      : null
  if (row.banned) flags.push('已排除')
  if (
    !/^https?:\/\/[^\s/]+\.[^\s/]+(\/\S*)?$|^ledger:\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/i.test(
      row.source_url || '',
    )
  )
    flags.push('需补来源')
  if (!['A', 'B'].includes(row.grade)) flags.push('需复核证据')
  if (row.needs_quota == null) flags.push('额度未知')
  else if (row.needs_quota && !row.quota_approved) flags.push('需确认额度')
  if (row.format === 'A' && !row.material_ready) flags.push('素材待核实')
  if (score == null) flags.push('评分不完整')
  return {
    score,
    manual,
    flags,
    eligible: flags.length === 0 && score >= 65,
    label: flags.length
      ? flags.join(' · ')
      : score >= 80
        ? '优先复核'
        : score >= 65
          ? '储备'
          : '低优先级',
  }
}
export function rankedCandidates(items) {
  return items
    .filter((r) => r.batch === '候选')
    .map((row) => ({ row, ...evaluateCandidate(row) }))
    .sort((a, b) => Number(b.eligible) - Number(a.eligible) || (b.score ?? -1) - (a.score ?? -1))
}
export function preflight({
  title = '',
  text = '',
  tags = '',
  branded = false,
  options = defaults(branded ? 'molicat' : 'standard'),
}) {
  const lines = text
    .trim()
    .split(/\r?\n/)
    .map((x) => x.trim())
    .filter(Boolean)
  const length = (s) => Array.from(s.replace(/\s+/g, '')).length
  const issues = []
  if (!title.trim()) issues.push('还没有标题')
  if (!lines.length) issues.push('还没有口播稿')
  const readings = [
    ...new Set(
      text.match(
        /(?:[a-zA-Z]+[- ]?)?\d+(?:\.\d+)+%?|\d+(?:%|[pP]\b)|\b[A-Z][A-Za-z]*[A-Z][A-Za-z]*\b/g,
      ) || [],
    ),
  ]
  if (readings.length) issues.push('配音前确认读法 · ' + readings.join('、'))
  const topics = [...tags.matchAll(/#([^\s#]+)/g)].map((m) => m[1])
  if (new Set(topics).size < topics.length) issues.push('有重复话题')
  {
    const { titleLimit, tagCount, lineLimit, watchWords } = options
    if (titleLimit && length(title) > titleLimit) issues.push('标题超过 ' + titleLimit + ' 字')
    if (tagCount && topics.length !== tagCount)
      issues.push('当前 ' + topics.length + ' 个话题，账号参考为 ' + tagCount + ' 个')
    const long = lines
      .map((x, i) => (lineLimit && length(x) > lineLimit ? i + 1 : null))
      .filter(Boolean)
    if (long.length) issues.push('字幕超过 ' + lineLimit + ' 字的行 · ' + long.join('、'))
    const risky = watchWords.filter((w) => text.includes(w))
    if (risky.length) issues.push('复核账号用语 · ' + risky.join('、'))
  }
  const facts = lines.filter((l) => /\d|结果|发现|实测/.test(l))
  const hooks = [
    ...new Set([lines[0], facts[0], lines.find((l) => /[?？]/.test(l))].filter(Boolean)),
  ]
  return { issues, hooks, chars: length(text), lines: lines.length }
}
