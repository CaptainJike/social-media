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
