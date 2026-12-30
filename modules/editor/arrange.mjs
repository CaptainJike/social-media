import { check } from '../input.mjs'
import { videoSource } from './inspection.mjs'

// Divide a requested frame budget without ever looping a short clip or reading past its end.
function spread(total, caps) {
  const frames = caps.map(() => 0)
  let left = Math.min(total, caps.reduce((sum, cap) => sum + cap, 0))
  check(left >= 6 * caps.length && caps.every((n) => n >= 6), '素材太短，每镜至少需要 0.2 秒。请减少句子或补素材。')
  while (left) {
    const open = frames.filter((n, i) => n < caps[i]).length
    let slots = open
    for (let i = 0; i < caps.length; i++) {
      if (frames[i] === caps[i]) continue
      const add = Math.min(caps[i] - frames[i], Math.floor(left / slots--))
      frames[i] += add
      left -= add
    }
  }
  return frames
}

export async function arrange(lib, catalog, rows, assets, seconds, signal) {
  check(rows.length && rows.length <= 40, '请提供 1 至 40 句台词，长句每 24 字拆一镜。')
  check(assets.length <= rows.length, '素材数量多于镜头，请为每份素材至少准备一句台词，或减少选中的素材。')
  const groups = rows.map((_, i) => Math.floor(i * assets.length / rows.length))
  const caps = rows.map(() => 9000)
  const result = rows.map(({ line, visual }, i) => ({
    line, visual: visual || '', asset: assets[groups[i]] || '', offsetFrames: 0, frames: 90,
  }))
  for (let index = 0; index < assets.length; index++) {
    const id = assets[index]
    const item = catalog.get(id)
    check(item, '素材已移走或不属于当前账号。', 404)
    if (!item.video) continue
    const { info } = await videoSource(lib, id, signal, item)
    const indices = groups.flatMap((g, i) => g === index ? [i] : [])
    const available = Math.round(info.duration * 30)
    indices.forEach((i, k) => {
      caps[i] = Math.floor(available / indices.length) + (k < available % indices.length ? 1 : 0)
    })
  }
  const wanted = Math.round((seconds || Math.min(300, rows.length * 3)) * 30)
  const lengths = spread(wanted, caps)
  let offset = 0
  for (const [i, shot] of result.entries()) {
    if (groups[i] !== groups[i - 1]) offset = 0
    if (catalog.get(shot.asset)?.video) shot.offsetFrames = offset
    shot.frames = lengths[i]
    offset += lengths[i]
  }
  return result
}

// Retime only newly divided, contiguous shots from one input. Keep each input's in/out points.
export function balanceShots(rows, catalog) {
  const result = []
  for (let start = 0; start < rows.length;) {
    const first = rows[start]
    const video = catalog.get(first.asset)?.video
    let end = start + 1
    while (end < rows.length && rows[end].asset === first.asset &&
      (!video || rows[end].offsetFrames === rows[end - 1].offsetFrames + rows[end - 1].frames)) end++
    const group = rows.slice(start, end)
    const free = group.reduce((n, r) => n + r.frames - 6, 0)
    const weights = group.map((r) => Math.max(1, r.line.trim().length))
    const total = weights.reduce((n, weight) => n + weight, 0)
    let offset = first.offsetFrames, weight = 0, assigned = 0
    for (const [i, row] of group.entries()) {
      weight += weights[i]
      const share = Math.round(free * weight / total)
      const frames = 6 + share - assigned
      result.push({ ...row, frames, offsetFrames: video ? offset : 0 })
      assigned = share
      offset += frames
    }
    start = end
  }
  return result
}
