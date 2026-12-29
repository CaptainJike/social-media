// Historical review codes stay stable for backups, exports and upload checks.
export function reviewLabel(result) {
  if (result === '通过') return '已定稿'
  if (result === '待审核') return '待审片'
  if (result === '候选') return '试镜候选'
  return result
}
