import { firstBy, groupEpisodes, groupBy } from '../../modules/topics/records.mjs'

// A refresh or save replaces the React state object. Never key across accounts by record ID.
function perSnapshot(build) {
  const cache = new WeakMap()
  return (snapshot) => {
    if (!cache.has(snapshot)) cache.set(snapshot, build(snapshot))
    return cache.get(snapshot)
  }
}

const byId = perSnapshot((rows) => firstBy(rows, 'id'))
const byTopic = perSnapshot((rows) => firstBy(rows, 'topic'))
const byVersion = perSnapshot((rows) => firstBy(rows, 'version'))
export const byStatus = perSnapshot((rows) => groupBy(rows, (t) => t.status))
const byEpisode = perSnapshot(groupEpisodes)
export const findId = (rows, id) => byId(rows).get(id)
export const forEpisode = (rows, id) => byEpisode(rows).get(id) ?? []
export const projectFor = (s, e) => findId(s.projects, e?.project)
export const latestScoreFor = (s, id) => (s.topicScores && byTopic(s.topicScores).get(id)) ?? null
export const reviewFor = (s, key) => byVersion(s.reviews).get(key)
export const coversFor = perSnapshot((assets) =>
  assets.filter((a) => a.type === 'image' && /^(png|jpe?g)$/i.test(a.format)),
)
export const sourceVideos = perSnapshot((assets) =>
  assets.filter((a) => a.type === 'video' && a.url && (!a.format || a.format.toLowerCase() === 'mp4')),
)
export const exportsFor = perSnapshot((projects) => projects.flatMap((p) => p.exports))

export const versions = perSnapshot((s) => {
  const captions = groupBy(s.captionVersions, (v) => v.episodeId)
  return s.episodes
    .flatMap((episode) =>
      [...(projectFor(s, episode)?.exports || []), ...(captions.get(episode.id) || [])].map((v) => ({
        ...v,
        episode,
        result: reviewFor(s, v.key)?.result || '待审核',
      })),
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
