import { fail } from '../modules/input.mjs'
import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'
import { transaction, schemaVersion } from './database.mjs'
import { duration } from '../modules/analytics/duration.mjs'

// Read only the accounts explicitly selected for this view. Never open a worker or migrate a peer.
export function agenda(registry, ids, now = Date.now()) {
  if (
    !registry ||
    !Array.isArray(ids) ||
    ids.some((id) => typeof id !== 'string' || !registry.find(id)) ||
    ids.length !== new Set(ids).size
  )
    fail('请选择已登记的账号')
  const spans = []
  const accounts = ids.map((id) => {
    try {
      const db = new DatabaseSync(join(registry.root(id), 'studio.sqlite'), { readOnly: true })
      try {
        return transaction(
          db,
          () => {
            if (db.prepare('PRAGMA user_version').get().user_version !== schemaVersion)
              throw Error('需要检查版本')
            const due = db
              .prepare(
                'SELECT count(*) AS due,min(coalesce(deferred,due)) AS earliest FROM watches WHERE metric IS NULL AND skipped=0 AND coalesce(deferred,due)<=?',
              )
              .get(now)
            const pending = db
              .prepare(
                "SELECT count(*) AS pending,min(planned) AS planned FROM publications WHERE phase IN ('计划中','待核对')",
              )
              .get()
            const unknown = db
              .prepare(
                `SELECT count(*) AS undecided FROM reviews r WHERE result='通过'
       AND NOT EXISTS(SELECT 1 FROM reviews newer WHERE newer.version=r.version AND newer.position<r.position)
       AND NOT EXISTS(SELECT 1 FROM publications p WHERE p.version=r.version)`,
              )
              .get()
            const times = db.prepare('SELECT started,ended FROM work_sessions').all()
            for (const row of times) spans.push(row)
            return {
              id,
              ...due,
              ...pending,
              ...unknown,
              running: times.filter((x) => x.ended === null).length,
            }
          },
          'DEFERRED',
        )
      } finally {
        db.close()
      }
    } catch {
      return { id, unavailable: true }
    }
  })
  return { accounts, ...duration(spans, now) }
}
