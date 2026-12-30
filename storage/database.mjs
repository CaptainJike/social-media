import { fail } from '../modules/input.mjs'
import { DatabaseSync } from 'node:sqlite'
import { mkdirSync, readFileSync, chmodSync } from 'node:fs'
import { join } from 'node:path'

export function transaction(db, action, mode = 'IMMEDIATE') {
  db.exec('BEGIN ' + mode)
  try {
    const result = action()
    db.exec('COMMIT')
    return result
  } catch (err) {
    db.exec('ROLLBACK')
    throw err
  }
}

const migrations = [
  '001-studio.sql',
  '002-profile.sql',
  '003-library.sql',
  '004-catalog.sql',
  '005-research.sql',
  '006-production.sql',
  '007-workflow.sql',
  '008-storyboards.sql',
  '009-returns.sql',
  '010-douyin.sql',
  '011-scoring.sql',
  '012-score-evidence.sql',
  '013-knowledge.sql',
  '014-distillation.sql',
  '015-operations.sql',
]
export const schemaVersion = migrations.length
export function openDatabase(dir) {
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const path = join(dir, 'studio.sqlite')
  const db = new DatabaseSync(path)
  try {
    const current = db.prepare('PRAGMA user_version').get().user_version
    if (current > migrations.length) throw Error('数据库版本较新，请升级工作台')
    chmodSync(path, 0o600)
    db.exec('PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL;')
    transaction(db, () => {
      const current = db.prepare('PRAGMA user_version').get().user_version
      if (current > migrations.length) throw Error('数据库版本较新，请升级工作台')
      for (let i = current; i < migrations.length; i++) {
        db.exec(readFileSync(new URL('./migrations/' + migrations[i], import.meta.url), 'utf8'))
        db.exec('PRAGMA user_version=' + (i + 1))
      }
    })
    return db
  } catch (err) {
    db.close()
    throw err
  }
}

const tables = ['topics', 'episodes', 'fees', 'notes', 'reviews', 'metrics']
const money = new Set(['estimate', 'actual', 'budget'])
const optional = new Set([
  'scoreId',
  'researchAsset',
  'researchPosition',
  'reference',
  'asset',
  'topic',
  'progress',
  'settled',
  'platform',
  'startTotal',
  'endTotal',
  'startAt',
  'endAt',
])
function encode(key, value) {
  if (value == null) return null
  if (money.has(key)) {
    if (!Number.isFinite(value) || Math.abs(Math.round(value * 100) - value * 100) > 0.0001)
      throw Error('金额精度无效')
    return Math.round(value * 100)
  }
  return key === 'resolved' ? Number(value) : value
}
function decode({ position, ...row }) {
  for (const key in row) {
    const value = row[key]
    if (value === null && optional.has(key)) delete row[key]
    if (value !== null && money.has(key)) row[key] = value / 100
    if (key === 'resolved') row[key] = !!value
  }
  return row
}
export function readState(db) {
  const state = {
    version: 1,
    revision: db.prepare('SELECT revision FROM workspace').get().revision,
  }
  for (const table of tables)
    state[table] = db
      .prepare('SELECT * FROM ' + table + ' ORDER BY position')
      .all()
      .map(decode)
  return state
}

// A command changes at most one row per collection. Only order inside an account matters.
// Imports supply the complete ordered arrays. Live edits keep the existing sort key.
export function persistState(db, state, changes = null) {
  if (state.version !== 1 || !Number.isSafeInteger(state.revision)) throw Error('工作台数据版本不受支持')
  for (const table of tables) {
    const rows = changes ? (changes[table] ? [changes[table]] : []) : state[table]
    if (!rows.length) continue
    const fields = db
      .prepare('PRAGMA table_info(' + table + ')')
      .all()
      .map((x) => x.name)
    const update = fields.filter((x) => x !== 'id' && (!changes || x !== 'position'))
    const upsert = db.prepare(
      'INSERT INTO ' +
        table +
        ' VALUES (' +
        fields.map(() => '?').join(',') +
        ') ON CONFLICT(id) DO UPDATE SET ' +
        update.map((x) => x + '=excluded.' + x).join(',') +
        (changes ? ' RETURNING *' : ''),
    )
    const edge = table === 'notes' ? 'max(position)+1' : 'min(position)-1'
    const first = changes ? (db.prepare('SELECT ' + edge + ' AS n FROM ' + table).get().n ?? 0) : 0
    rows.forEach((row, index) => {
      if (!row.id || Object.keys(row).some((k) => !fields.includes(k)))
        throw Error(table + ' 存在未知字段或缺失 ID')
      const args = fields.map((k) => (k === 'position' ? first + index : encode(k, row[k])))
      if (changes) changes[table] = decode(upsert.get(...args))
      else upsert.run(...args)
    })
  }
  db.prepare('UPDATE workspace SET revision=?').run(state.revision)
}

// Table and predicate are internal constants. User input is bound only as parameters.
export function lookup(db, table, where, ...values) {
  if (values.some((value) => typeof value !== 'string')) return
  const row = db
    .prepare('SELECT * FROM ' + table + ' WHERE ' + where + ' ORDER BY position LIMIT 1')
    .get(...values)
  return row && decode(row)
}

export function referenceStore(db) {
  function read(id) {
    const row = db.prepare('SELECT * FROM breakdowns WHERE id=?').get(id)
    if (!row) return null
    const segments = db
      .prepare('SELECT start,end,text,original FROM segments WHERE breakdown=? ORDER BY position')
      .all(id)
      .map(({ original, ...s }) => (original == null ? s : { ...s, original }))
    return { ...row, segments, spoken_text: segments.map((s) => s.text).join('\n') }
  }
  function insert(r) {
    const fields = db
      .prepare('PRAGMA table_info(breakdowns)')
      .all()
      .map((x) => x.name)
    db.prepare('INSERT INTO breakdowns VALUES(' + fields.map(() => '?').join(',') + ')').run(
      ...fields.map((k) => (k === 'version' ? (r.version ?? 0) : (r[k] ?? null))),
    )
    const step = db.prepare('INSERT INTO segments VALUES(?,?,?,?,?,?)')
    r.segments.forEach((s, i) => step.run(r.id, i, s.start, s.end, s.text, s.original ?? null))
  }
  function correct(id, edit) {
    return transaction(db, () => {
      const record = read(id)
      const cue = record?.segments[edit.index]
      if (!cue) fail('片段不存在', 404)
      if (edit.version !== record.version) fail('记录已在其他页面更新，请刷新', 409)
      const next = edit.text.trim(),
        original = cue.original ?? cue.text
      db.prepare('UPDATE segments SET text=?,original=? WHERE breakdown=? AND position=?').run(
        next,
        next === original ? null : original,
        id,
        edit.index,
      )
      db.prepare('UPDATE breakdowns SET version=version+1 WHERE id=?').run(id)
      return read(id)
    })
  }
  return {
    read,
    insert,
    correct,
    save: (r) => transaction(db, () => insert(r)),
    list: () =>
      db
        .prepare(
          'SELECT id,created,title,author,platform,coalesce(sourceDuration,duration) AS duration FROM breakdowns ORDER BY created DESC',
        )
        .all(),
  }
}
