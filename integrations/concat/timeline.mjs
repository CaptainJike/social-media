import { join } from 'node:path'
import { check } from '../../storage/storyboards.mjs'

// Only operate on the project created in this call. Concat owns its format, media bin and edits.
export async function createTimeline(plan, location, call) {
  const { width, height, rate, shots } = plan
  const label = Array.from(plan.title.normalize('NFC').replace(/[^\p{L}\p{N}_-]+/gu, '-'))
    .slice(0, 32)
    .join('')
  const name = 'Cut-' + label + '-' + location.slice(-6)
  const path = join(location, name)
  const project = await call('project_create', {
    location,
    name,
    video: { width, height, rateNum: rate, rateDen: 1 },
  })
  const trackId = project.timeline.tracks.at(-1).id
  const media = new Map()
  const captions = []
  for (const s of shots) {
    if (!media.has(s.file)) {
      const imported = await call('media_import', { path, file: s.file })
      media.set(s.file, imported.createdId)
    }
    const placed = await call('clip_add', {
      path,
      mediaId: media.get(s.file),
      trackId,
      start: s.start,
    })
    const clipId = placed.createdId
    const length = placed.timeline.clips.find((c) => c.id === clipId).duration
    const delta = s.duration + s.offset - length
    if (Math.abs(delta) > 0.00001) await call('clip_trim', { path, clipId, edge: 'end', delta })
    if (s.offset) {
      await call('clip_trim', { path, clipId, edge: 'start', delta: s.offset })
      await call('clips_move', { path, moves: [{ clipId, trackId, start: s.start }] })
    }
    if (s.line.trim()) captions.push({ start: s.start, end: s.end, text: s.line })
  }
  if (captions.length) await call('captions_add', { path, captions })
  await call('project_save', { path })
  await call('project_close', { path, save: false })
  await call('project_open', { path })
  const { timeline } = await call('timeline_read', { path })
  const clips = timeline.clips.filter((c) => c.media)
  const text = timeline.clips.filter((c) => c.kind === 'text')
  const near = (a, b) => Math.abs(a - b) < 0.5 / rate
  check(
    clips.length === shots.length &&
      shots.every(
        (s, i) =>
          clips[i].media === media.get(s.file) &&
          near(clips[i].start, s.start) &&
          near(clips[i].end, s.end) &&
          near(clips[i].sourceStart, s.offset),
      ) &&
      text.length === captions.length &&
      captions.every(
        (c, i) =>
          text[i].text === c.text && near(text[i].start, c.start) && near(text[i].end, c.end),
      ),
    'Concat 回读的剪辑或字幕时间与分镜不符，未交付工程',
    422,
  )
  await call('project_close', { path, save: false })
  return name
}
