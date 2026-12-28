import { topicDimensions } from '../topics/preflight.mjs'

function mean(values) {
  if (!values.length) return null
  return Math.round((values.reduce((a, b) => a + b, 0) / values.length) * 100) / 100
}

function median(values) {
  if (!values.length) return null
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2
}

function pearson(xs, ys, minSamples) {
  const pairs = []
  for (let i = 0; i < xs.length; i++) {
    if (Number.isFinite(xs[i]) && Number.isFinite(ys[i])) pairs.push([xs[i], ys[i]])
  }
  if (pairs.length < Math.max(3, minSamples)) return null
  const mx = pairs.reduce((s, [x]) => s + x, 0) / pairs.length
  const my = pairs.reduce((s, [, y]) => s + y, 0) / pairs.length
  let num = 0,
    dx = 0,
    dy = 0
  for (const [x, y] of pairs) {
    const a = x - mx,
      b = y - my
    num += a * b
    dx += a * a
    dy += b * b
  }
  const denom = Math.sqrt(dx * dy)
  if (!denom) return null
  return Math.round((num / denom) * 1000) / 1000
}

function followersPer1k(metric) {
  if (metric.plays > 0 && metric.followers != null)
    return Math.round(((1000 * metric.followers) / metric.plays) * 100) / 100
  return null
}

// Compare only the assessment locked at project creation. Later edits are never predictions.
export function buildCalibration({
  topics = [],
  episodes = [],
  topicScores = [],
  metrics = [],
  minSamples = 5,
} = {}) {
  const scores = topicScores.filter((s) => s.version === 'v2')
  const scoreById = new Map(scores.map((s) => [s.id, s]))
  const matched = new Set()
  let observationCount = 0
  const episodeById = new Map(episodes.map((e) => [e.id, e]))
  const topicById = new Map(topics.map((t) => [t.id, t]))

  const byWindow = new Map()
  for (const m of metrics) {
    const ep = episodeById.get(m.episode)
    if (!ep?.topic || !ep.scoreId) continue
    const score = scoreById.get(ep.scoreId)
    if (score?.topic !== ep.topic) continue
    matched.add(ep.id)
    observationCount++
    // Multiple URLs for a project must not give it extra weight in a window.
    const list = byWindow.get(m.window) || new Map()
    const prior = list.get(ep.id)
    if (prior && (prior.metric.updated || '') >= (m.updated || '')) continue
    list.set(ep.id, {
      episodeId: ep.id,
      title: ep.title || topicById.get(ep.topic)?.title || '',
      score,
      metric: m,
      per1k: followersPer1k(m),
    })
    byWindow.set(m.window, list)
  }

  const windows = [...byWindow.entries()]
    .sort(([a], [b]) => parseInt(a, 10) - parseInt(b, 10) || a.localeCompare(b))
    .map(([window, works]) => {
      const rows = [...works.values()]
      const high = rows.filter((r) => r.score.grade === 'S' || r.score.grade === 'A')
      const rest = rows.filter((r) => r.score.grade !== 'S' && r.score.grade !== 'A')
      const tierStats = (list) => ({
        count: list.length,
        avgScore: mean(list.map((r) => r.score.total)),
        avgPlays: mean(list.map((r) => r.metric.plays).filter(Number.isFinite)),
        avgFinish: mean(list.map((r) => r.metric.finish).filter(Number.isFinite)),
        avgRetention: mean(list.map((r) => r.metric.retention).filter(Number.isFinite)),
        avgPer1k: mean(list.map((r) => r.per1k).filter(Number.isFinite)),
      })

      const withPlaysAndPer1k = rows.filter(
        (r) => Number.isFinite(r.metric.plays) && r.per1k != null,
      )
      const highPlayLowFollow = []
      if (withPlaysAndPer1k.length >= 2) {
        const medPlays = median(withPlaysAndPer1k.map((r) => r.metric.plays))
        const medPer1k = median(withPlaysAndPer1k.map((r) => r.per1k))
        for (const r of withPlaysAndPer1k) {
          if (r.metric.plays >= medPlays && r.per1k < medPer1k) {
            highPlayLowFollow.push({
              episodeId: r.episodeId,
              title: r.title,
              score: r.score.total,
              grade: r.score.grade,
              plays: r.metric.plays,
              per1k: r.per1k,
            })
          }
        }
      }

      const observations = {
        plays: rows.map((r) => r.metric.plays),
        finish: rows.map((r) => r.metric.finish),
        per1k: rows.map((r) => r.per1k),
      }
      const validCounts = Object.fromEntries(
        Object.entries(observations).map(([k, values]) => [
          k,
          values.filter(Number.isFinite).length,
        ]),
      )
      const sufficient = Object.values(validCounts).some((n) => n >= Math.max(3, minSamples))
      const correlations = sufficient
        ? [
            { key: 'total', label: 'V2 总分' },
            ...topicDimensions.map((d) => ({ key: d.key, label: d.label })),
          ].map(({ key, label }) => {
            const xs = rows.map((r) => (key === 'total' ? r.score.total : r.score[key]))
            return {
              key,
              label,
              plays: pearson(xs, observations.plays, minSamples),
              finish: pearson(xs, observations.finish, minSamples),
              per1k: pearson(xs, observations.per1k, minSamples),
            }
          })
        : []

      return {
        window,
        sampleCount: rows.length,
        validCounts,
        minSamples,
        sufficient,
        highTier: tierStats(high),
        restTier: tierStats(rest),
        highPlayLowFollow,
        correlations,
      }
    })

  return {
    scoredTopics: new Set(scores.map((s) => s.topic)).size,
    matchedWorks: matched.size,
    observationCount,
    windows,
  }
}
