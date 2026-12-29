import { DatabaseSync } from 'node:sqlite'
import { readFileSync, lstatSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { transaction } from './database.mjs'
import { requireThat as check } from './identity.mjs'

const upgrades = ['015-spaces.sql', '016-versions.sql', '017-jobs.sql', '018-history.sql']
export function initialize(db, space) {
  const version = db.prepare('PRAGMA user_version').get().user_version
  check(version >= 14 && version <= 14 + upgrades.length, 409, 'SCHEMA_MISMATCH')
  transaction(db, () => {
    for (let step = version - 14; step < upgrades.length; step++) {
      db.exec(readFileSync(new URL('./migrations/' + upgrades[step], import.meta.url), 'utf8'))
      db.exec('PRAGMA user_version=' + (step + 15))
    }
    db.prepare('INSERT OR IGNORE INTO space_meta(singleton,id) VALUES(1,?)').run(space)
    check(db.prepare('SELECT id FROM space_meta').get().id === space, 409, 'BINDING_MISMATCH')
  })
}
export function scopeStore(root, space) {
  const file = join(root, 'studio.sqlite')
  check(realpathSync(file) === file && lstatSync(file).nlink === 1, 409, 'INVALID_STORE')
  const db = new DatabaseSync(file)
  const get = (q, ...a) => db.prepare(q).get(...a)
  const all = (q, ...a) => db.prepare(q).all(...a)
  const run = (q, ...a) => db.prepare(q).run(...a)
  try {
    db.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=2500')
    check(
      get('PRAGMA user_version').user_version === 14 + upgrades.length &&
        get('SELECT id FROM space_meta').id === space,
      409,
      'MIGRATION_REQUIRED',
    )
    return { db, get, all, run, root, space }
  } catch (err) {
    db.close()
    throw err
  }
}
