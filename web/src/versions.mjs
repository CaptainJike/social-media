import { firstBy, groupEpisodes, groupBy, isCover } from '../../modules/topics/records.mjs'

// A refresh or save replaces the React state object. Never key across accounts by record ID.
export function perSnapshot(build, fields) {
  const root = new WeakMap()
  return (snapshot) => {
    let cache = root,
      key = snapshot
    if (fields) {
      key = snapshot[fields[0]]
      for (let i = 1; i < fields.length; i++) {
        if (!cache.has(key)) cache.set(key, new WeakMap())
        cache = cache.get(key)
        key = snapshot[fields[i]]
      }
    }
    if (!cache.has(key)) cache.set(key, build(snapshot))
    return cache.get(key)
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
export const coversFor = perSnapshot((assets) => assets.filter(isCover))
export const sourceVideos = perSnapshot((assets) =>
  assets.filter((a) => a.type === 'video' && a.url && (!a.format || a.format.toLowerCase() === 'mp4')),
)
export const exportsFor = perSnapshot((projects) => projects.flatMap((p) => p.exports))

// Keep indexes alive across unrelated saves (fees, notes, new topics).
const versionFields = ['episodes', 'projects', 'captionVersions', 'reviews']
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
}, versionFields)
export const latestExports = perSnapshot((list) => {
  const latest = new Map()
  for (const v of list) if (!latest.has(v.episode.id)) latest.set(v.episode.id, v)
  return latest
})
export const pendingReviews = perSnapshot((list) =>
  [...latestExports(list).values()].filter((v) => v.result !== '通过'),
)
export const versionIndex = perSnapshot((list) => firstBy(list, 'key'))
export const projectVersions = perSnapshot((list) => groupBy(list, (v) => v.episode.id))
export const publicationIndex = perSnapshot((rows) => groupBy(rows, (p) => p.version))
export const ready = perSnapshot(
  (s) => {
    const posts = publicationIndex(s.publications)
    return versions(s).filter((v) => v.result === '通过' && !posts.has(v.key))
  },
  [...versionFields, 'publications'],
)
export const pendingPost = (p) => p.phase === '计划中' || p.phase === '待核对'
export function watchState(w, now) {
  if (w.metric) return '已记录'
  if (w.skipped) return '已跳过'
  if ((w.deferred ?? w.due) <= now) return '已到期'
  return w.deferred ? '已延后' : '待观察'
}
