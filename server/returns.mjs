import { promisify } from 'node:util'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { realpathSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { discover } from '../integrations/exports.mjs'
import { received, snapshot } from '../storage/returns.mjs'

const run = promisify(execFile)
async function probe(path, signal, webm) {
  const { stdout, stderr } = await run(
    'ffprobe',
    [
      '-v',
      'error',
      '-protocol_whitelist',
      'file',
      ...(webm ? ['-f', 'matroska'] : ['-f', 'mov', '-enable_drefs', '0']),
      '-count_packets',
      '-show_entries',
      'stream=codec_type,width,height,avg_frame_rate,nb_frames,nb_read_packets:format=duration',
      '-of',
      'json',
      path,
    ],
    { timeout: 120000, signal },
  )
  const { streams, format } = JSON.parse(stdout)
  const v = streams.find((x) => x.codec_type === 'video')
  if (
    stderr.trim() ||
    !(format.duration > 0 && v?.width && v.height && +v.nb_read_packets > 0) ||
    (+v.nb_frames > 0 && +v.nb_frames !== +v.nb_read_packets)
  )
    throw Error('成片不完整')
  const [a, b] = v.avg_frame_rate.split('/').map(Number)
  return {
    width: v.width,
    height: v.height,
    frames: +v.nb_read_packets,
    duration: +format.duration,
    fps: b ? +(a / b).toFixed(3) : null,
    audio: streams.some((s) => s.codec_type === 'audio'),
    size: statSync(path).size,
  }
}

// One serialized scanner per opened account. Restarting repeats discovery, not ingestion.
export function monitor(db, dir) {
  dir = realpathSync(dir)
  const root = join(dir, 'returns')
  const controller = new AbortController()
  const { signal } = controller
  let seen = new Map(),
    timer
  let status = { pending: [], issues: [] }
  function state() {
    const routes = db.prepare('SELECT path,episode FROM concat_routes ORDER BY path').all()
    const outputs = db
      .prepare(
        "SELECT id,episode,kind FROM edit_outputs WHERE kind IN ('opentv','concat') ORDER BY created",
      )
      .all()
    const linked = db.prepare('SELECT id,project FROM episodes WHERE project IS NOT NULL').all()
    const count = db.prepare('SELECT COUNT(*) AS n FROM return_versions').get().n
    const token = createHash('sha256')
      .update(JSON.stringify([routes, outputs, linked, count, status]))
      .digest('hex')
    return {
      token,
      status,
      routes,
      outputs,
      enabled: !!(routes.length || outputs.length || linked.length),
    }
  }
  async function tick() {
    const pending = new Set(),
      next = new Map()
    try {
      const { items, issues } = discover(db, dir)
      for (const item of items) {
        if (signal.aborted) return
        const { source, stamp, episode } = item
        const before = seen.get(source)
        const now = { stamp, episode }
        next.set(source, now)
        try {
          if (received(db, root, item)) continue
          if (before?.stamp !== stamp || before.episode !== episode) {
            pending.add(episode)
            continue
          }
          if (before.retry > Date.now()) {
            now.retry = before.retry
            issues.add(episode)
            continue
          }
          pending.add(episode)
          status = { pending: [...pending], issues: [...issues] }
          // Recheck the full binding and all sidecars after asynchronous copy and probe.
          await snapshot(db, root, item, signal, probe, () =>
            discover(db, dir).items.some(
              (x) =>
                x.episode === episode &&
                x.source === source &&
                x.stamp === stamp &&
                x.project === item.project &&
                x.output === item.output,
            ),
          )
          pending.delete(episode)
        } catch {
          if (signal.aborted) return
          pending.delete(episode)
          issues.add(episode)
          now.retry = Date.now() + 60000
        }
      }
      seen = next
      status = { pending: [...pending], issues: [...issues] }
    } catch {
      status = { pending: [], issues: [], failed: true }
    } finally {
      if (!signal.aborted) timer = setTimeout(tick, 2000).unref()
    }
  }
  tick()
  return {
    state,
    close() {
      clearTimeout(timer)
      controller.abort()
    },
  }
}
