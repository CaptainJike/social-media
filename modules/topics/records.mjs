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
