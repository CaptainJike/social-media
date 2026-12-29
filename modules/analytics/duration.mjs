export function duration(rows, now = Date.now()) {
  let last = 0,
    total = 0,
    overlap = false
  for (const x of [...rows].sort((a, b) => a.started - b.started)) {
    const end = x.ended ?? now
    if (x.started < last && end > x.started) overlap = true
    total += Math.max(0, end - Math.max(x.started, last))
    last = Math.max(last, end)
  }
  return { total, overlap }
}
