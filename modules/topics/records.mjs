// Reviews and scores arrive newest first. Re-approval must not select an older decision.
export const firstBy = (rows, field) => {
  const first = new Map()
  for (const row of rows) if (!first.has(row[field])) first.set(row[field], row)
  return first
}
export function addGroup(groups, key, item) {
  const group = groups.get(key)
  if (group) group.push(item)
  else groups.set(key, [item])
}

export function groupBy(rows, key) {
  const groups = new Map()
  for (const row of rows) addGroup(groups, key(row), row)
  return groups
}
export const groupEpisodes = (rows) => groupBy(rows, (row) => row.episode)

// Older local servers return a full snapshot. For single-row saves retain every untouched array.
export function applyChanges(previous, { changes, ...state }) {
  for (const [table, row] of Object.entries(changes ?? {})) {
    const rows = previous[table]
    const index = rows.findIndex((x) => x.id === row.id)
    state[table] = index >= 0 ? rows.with(index, row) : table === 'notes' ? [...rows, row] : [row, ...rows]
  }
  return { ...previous, ...state }
}

export function episodeVersion(lib, e, version) {
  return (
    lib.projects.find((p) => p.id === e.project)?.exports.find((x) => x.key === version) ??
    lib.captionVersions.find((x) => x.key === version && x.episodeId === e.id)
  )
}
export const projectStages = ['待编排', '调研中', '写稿中', '分镜中', '制作中', '验证中', '待核实', '暂停']
export const feeStates = ['预估', '在途', '待对账', '已结算']
export const publicationPhases = ['计划中', '待核对', '已发布', '仅归档', '取消']
export const isArchived = (phase) => phase === '取消' || phase === '仅归档'
export const isCover = (a) => a.type === 'image' && /^(png|jpe?g)$/i.test(a.format)
export const metricFields = [
  ['plays', '播放量'],
  ['followers', '新增关注'],
  ['retention', '5 秒留存率', '%'],
  ['finish', '完播率', '%'],
  ['hours', '制作耗时', '小时'],
]
