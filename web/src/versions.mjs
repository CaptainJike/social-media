// A refresh or save replaces the React state object. Never key across accounts by record ID.
function perSnapshot(build) {
  const cache = new WeakMap()
  return (snapshot) => {
    if (!cache.has(snapshot)) cache.set(snapshot, build(snapshot))
    return cache.get(snapshot)
  }
}

// Reviews and scores arrive newest first. Re-approval must not select an older decision.
const firstBy = (rows, field) => {
  const first = new Map()
  for (const row of rows) if (!first.has(row[field])) first.set(row[field], row)
  return first
}
const projects = perSnapshot((s) => firstBy(s.projects, 'id'))
const scores = perSnapshot((s) => firstBy(s.topicScores || [], 'topic'))
export const projectFor = (s, e) => projects(s).get(e?.project)
export const latestScoreFor = (s, id) => scores(s).get(id) ?? null

export const versions = perSnapshot((s) => {
  const captions = new Map()
  for (const v of s.captionVersions) {
    if (!captions.has(v.episodeId)) captions.set(v.episodeId, [])
    captions.get(v.episodeId).push(v)
  }
  const reviews = firstBy(s.reviews, 'version')
  return s.episodes
    .flatMap((episode) =>
      [...(projectFor(s, episode)?.exports || []), ...(captions.get(episode.id) || [])].map(
        (v) => ({ ...v, episode, result: reviews.get(v.key)?.result || '待审核' }),
      ),
    )
    .sort((a, b) => b.updated - a.updated)
})
export const latestExports = perSnapshot((list) => {
  const latest = new Map()
  for (const v of list) if (!latest.has(v.episode.id)) latest.set(v.episode.id, v)
  return latest
})
export const ready = perSnapshot((s) => {
  const planned = new Set(s.publications.map((p) => p.version))
  return versions(s).filter((v) => v.result === '通过' && !planned.has(v.key))
})
export function watchState(w, now) {
  if (w.metric) return '已记录'
  if (w.skipped) return '已跳过'
  if ((w.deferred ?? w.due) <= now) return '已到期'
  return w.deferred ? '已延后' : '待观察'
}
