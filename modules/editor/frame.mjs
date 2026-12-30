// UI coordinates use a 1080-unit short edge, independent of the output pixels.
export function cardFrame(video) {
  const portrait = video.width / video.height >= 0.5 && video.width / video.height <= 0.65
  const [width, height] = !video.local && portrait ? [1080, 1920] : [video.width, video.height]
  const scale = Math.min(width, height) / 1080
  const w = width / scale,
    h = height / scale
  return {
    width,
    height,
    w,
    h,
    scale,
    left: Math.ceil((w * 96) / 1080),
    right: Math.floor(w * 0.85),
    top: Math.ceil((h * 264) / 1920),
    bottom: Math.floor(h * 0.8) - 180,
  }
}

// First matching cue, including overlapping ASR segments. Unordered imports retain file order.
export function cueIndex(cues) {
  const ends = new Float64Array(cues.length)
  for (const [i, cue] of cues.entries()) {
    if (!Number.isFinite(cue.start) || !Number.isFinite(cue.end) || (i && cue.start < cues[i - 1].start))
      return t => cues.findIndex(c => c.start <= t && t < c.end)
    ends[i] = i ? Math.max(ends[i - 1], cue.end) : cue.end
  }
  return t => {
    let lo = 0, hi = ends.length
    while (lo < hi) {
      const mid = (lo + hi) >>> 1
      if (ends[mid] > t) hi = mid
      else lo = mid + 1
    }
    return cues[lo]?.start <= t ? lo : -1
  }
}
