import { randomUUID, createHash } from 'node:crypto'
import {
  closeSync,
  createReadStream,
  mkdirSync,
  realpathSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { timeline, assemble } from '../modules/editor/timeline.mjs'
import { requireThat as check, digest } from '../storage/identity.mjs'
import { safeFile, stream } from './team-media.mjs'
import { shape, valid, snapshot, permitted, validateUsage } from './versions.mjs'
const exec = promisify(execFile)
async function hash(path) {
  const h = createHash('sha256')
  for await (const chunk of createReadStream(path)) h.update(chunk)
  return h.digest('hex')
}
const stamp = (n) =>
  new Date(Math.round((n * 1000) / 30)).toISOString().slice(11, 23).replace('.', ',')
function subtitles(shots) {
  let at = 0,
    n = 0,
    text = ''
  for (const [i, s] of shots.entries()) {
    const cap = s.caption
    valid(cap.mode !== 'pending', 'shots.' + i + '.caption')
    if (cap.mode === 'text') {
      text +=
        ++n +
        '\n' +
        stamp(at + (cap.start ?? 0)) +
        ' --> ' +
        stamp(at + (cap.end ?? s.frames)) +
        '\n' +
        cap.text +
        '\n\n'
    }
    at += s.frames
  }
  return text
}
function input(c) {
  shape(c.body, ['rev', 'snapshotId'])
  valid(Number.isSafeInteger(c.body.rev), 'rev')
  const b = snapshot(c, c.project().id, c.body.rev)
  check(b.snapshotId === c.body.snapshotId, 409, 'SNAPSHOT_CHANGED')
  validateUsage(c, b)
  return b
}
function save(c) {
  const b = input(c)
  const { id, manifest, video, srt } = c.output
  c.run(
    'INSERT INTO artifacts VALUES(?,?,?,?,?,?,?)',
    id,
    b.snapshotId,
    JSON.stringify(manifest),
    c.user,
    c.clock(),
    video,
    srt,
  )
  c.afterCommit = () => {
    c.retain = true
  }
  c.delta = { id, hash: manifest.digest }
  return { id, manifest }
}
save.prepare = async (c) => {
  const b = input(c),
    text = subtitles(b.shots)
  const lib = { files: new Map(), assets: [], projects: [], boards: [], captionVersions: [] }
  for (const id of Object.keys(b.files)) {
    const row = permitted(c, id)
    closeSync(safeFile(c.root, row.original).fd)
    const path = join(c.root, row.original)
    check((await hash(path)) === row.digest, 409, 'CONTENT_CHANGED')
    lib.files.set(id, path)
    lib.assets.push({
      id,
      title: id,
      type: row.media_type === 'video/mp4' ? 'video' : 'image',
      url: '/media/' + id,
    })
  }
  c.recheck()
  const dir = join(c.root, 'renders')
  mkdirSync(dir, { mode: 0o700, recursive: true })
  check(realpathSync(dir) === dir, 404, 'NOT_FOUND')
  const id = randomUUID(),
    video = 'renders/' + id + '.mp4',
    srt = text ? 'renders/' + id + '.srt' : null
  const ctrl = new AbortController(),
    stop = () => ctrl.abort()
  const timer = setInterval(() => {
    try {
      c.recheck()
      validateUsage(c, b)
    } catch {
      stop()
    }
  }, 400)
  c.res.once('close', stop)
  c.cleanup = () => {
    clearInterval(timer)
    c.res.off('close', stop)
    if (!c.retain)
      for (const f of [srt, video].filter(Boolean)) {
        try {
          unlinkSync(join(c.root, f))
        } catch {}
      }
  }
  try {
    const plan = await timeline(
      lib,
      c.project(),
      { shots: b.shots, ratio: b.effective.ratio },
      'local',
      ctrl.signal,
    )
    await assemble(plan, join(c.root, video), ctrl.signal)
    if (srt) writeFileSync(join(c.root, srt), text, { flag: 'wx', mode: 0o600 })
    const { width, height, frames, rate, sound, ratio } = plan
    const manifest = {
      project: b.project,
      rev: b.rev,
      snapshotId: b.snapshotId,
      fingerprint: b.fingerprint,
      shotIds: b.shots.map((s) => s.shotId),
      actor: c.user,
      tool: (await exec('ffmpeg', ['-version'])).stdout.split('\n')[0],
      width,
      height,
      frames,
      rate,
      sound,
      ratio,
      digest: await hash(join(c.root, video)),
      subtitles: srt ? { mode: 'sidecar', digest: digest(text) } : { mode: 'intentional_none' },
    }
    c.output = { id, manifest, video, srt }
  } catch (err) {
    if (ctrl.signal.aborted) check(false, 403, 'STOPPED')
    if (err.status === 403) throw err
    check(false, 422, 'INVALID_TIMELINE')
  }
}
export function artifact(c, id) {
  const row = c.get('SELECT * FROM artifacts WHERE id=?', id)
  check(row, 404, 'NOT_FOUND')
  return { ...row, manifest: JSON.parse(row.manifest) }
}
export const artifactRoutes = [
  ['POST', 'projects/:project/exports', 'artifact.export', save],
  [
    'GET',
    'artifacts/:id',
    'artifact.view',
    (c) => {
      const { id, manifest } = artifact(c, c.params.id)
      return { id, manifest }
    },
  ],
  [
    'GET',
    'artifacts/:id/files/:kind',
    'artifact.export',
    (c) => {
      const row = artifact(c, c.params.id),
        k = c.params.kind
      check(k === 'video' || (k === 'subtitles' && row.subtitles), 404, 'NOT_FOUND')
      return stream(
        c,
        row[k],
        k === 'video' ? 'video/mp4' : 'application/x-subrip',
        k === 'video' ? row.manifest.digest : row.manifest.subtitles.digest,
      )
    },
  ],
]
