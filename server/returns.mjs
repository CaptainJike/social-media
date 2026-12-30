import { probe } from '../modules/editor/probe.mjs'
import { createHash } from 'node:crypto'
import { realpathSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { discover } from '../integrations/exports.mjs'
import { received, snapshot } from '../storage/returns.mjs'

async function verify(path, signal, webm) {
  const { track, info } = await probe(path, { signal, webm, count: true, timeout: 120000 })
  const frames = +track.nb_read_packets
  if (!(info.duration > 0 && info.width && info.height && frames > 0) ||
      (info.frames > 0 && info.frames !== frames)) throw Error('成片不完整')
  return { ...info, frames, size: statSync(path).size }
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
          await snapshot(db, root, item, signal, verify, () =>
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
