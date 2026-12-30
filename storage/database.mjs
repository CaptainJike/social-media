import { fail } from '../modules/input.mjs'
import { DatabaseSync } from 'node:sqlite'
import { mkdirSync, readFileSync, chmodSync } from 'node:fs'
import { join } from 'node:path'

// Cache statements by connection. Bind values on every call, never cache result rows.
export class Connection extends DatabaseSync {
  #statements = new Map()
  #tables = new Map()

  writer(table, change) {
    if (!tables.includes(table)) throw Error('未知工作台数据表')
    const key = table + (change ? ':edit' : ':import')
    if (!this.#tables.has(key)) {
      const fields = this.all('PRAGMA table_info(' + table + ')').map((x) => x.name)
      const update = fields.filter((x) => x !== 'id' && (!change || x !== 'position'))
      const sql = insertSQL(table, fields, update, 'id') + (change ? ' RETURNING *' : '')
      this.#tables.set(key, { fields, upsert: this.prepare(sql) })
    }
    return this.#tables.get(key)
  }
  #query(sql) {
    let stmt = this.#statements.get(sql)
    if (!stmt) {
      stmt = this.prepare(sql)
      if (this.#statements.size >= 96) this.#statements.delete(this.#statements.keys().next().value)
      this.#statements.set(sql, stmt)
    }
    return stmt
  }
  get(sql, ...args) {
    return this.#query(sql).get(...args)
  }
  all(sql, ...args) {
    return this.#query(sql).all(...args)
  }
  run(sql, ...args) {
    return this.#query(sql).run(...args)
  }
  // Table and columns are defined by the caller, never by request keys. First fixed field is the conflict key.
  insert(table, fixed, updates) {
    const row = { ...fixed, ...updates }
    return this.run(insertSQL(table, Object.keys(row), Object.keys(updates || {})), ...Object.values(row))
  }
  close() {
    this.#tables.clear()
    this.#statements.clear()
    super.close()
  }
}

function insertSQL(table, fields, updates, conflict = fields[0]) {
  if (![table, ...fields].every((name) => /^[a-zA-Z_]\w*$/.test(name))) throw Error('无效的存储字段')
  const columns = fields.join(',')
  const insert = 'INSERT INTO ' + table + '(' + columns + ') VALUES (' + fields.map(() => '?').join(',') + ')'
  if (!updates.length) return insert
  const changes = updates.map((name) => name + '=excluded.' + name)
  return insert + ' ON CONFLICT(' + conflict + ') DO UPDATE SET ' + changes.join(',')
}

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
  '016-agent.sql',
  '017-models.sql',
  '018-creator.sql',
]
export const schemaVersion = migrations.length
export function openDatabase(dir) {
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const path = join(dir, 'studio.sqlite')
  const db = new Connection(path)
  function version() {
    const current = db.prepare('PRAGMA user_version').get().user_version
    if (current > schemaVersion) throw Error('数据库版本较新，请升级工作台')
    return current
  }
  try {
    version()
    chmodSync(path, 0o600)
    db.exec('PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL;')
    transaction(db, () => {
      const current = version()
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
    revision: db.get('SELECT revision FROM workspace').revision,
  }
  for (const table of tables)
    state[table] = db.all('SELECT * FROM ' + table + ' ORDER BY position').map(decode)
  return state
}

// A command changes at most one row per collection. Only order inside an account matters.
// Imports supply the complete ordered arrays. Live edits keep the existing sort key.
export function persistState(db, state, changes = null) {
  if (state.version !== 1 || !Number.isSafeInteger(state.revision)) throw Error('工作台数据版本不受支持')
  for (const table of tables) {
    const rows = changes ? (changes[table] ? [changes[table]] : []) : state[table]
    if (!rows.length) continue
    const { fields, upsert } = db.writer(table, !!changes)
    const edge = table === 'notes' ? 'max(position)+1' : 'min(position)-1'
    const first = changes ? (db.get('SELECT ' + edge + ' AS n FROM ' + table).n ?? 0) : 0
    rows.forEach((row, index) => {
      if (!row.id || Object.keys(row).some((k) => !fields.includes(k)))
        throw Error(table + ' 存在未知字段或缺失 ID')
      const args = fields.map((k) => (k === 'position' ? first + index : encode(k, row[k])))
      if (changes) changes[table] = decode(upsert.get(...args))
      else upsert.run(...args)
    })
  }
  db.run('UPDATE workspace SET revision=?', state.revision)
}

// Table and predicate are internal constants. User input is bound only as parameters.
export function lookup(db, table, where, ...values) {
  if (values.some((value) => typeof value !== 'string')) return
  const row = db.get('SELECT * FROM ' + table + ' WHERE ' + where + ' ORDER BY position LIMIT 1', ...values)
  return row && decode(row)
}

export function referenceStore(db) {
  function read(id) {
    const row = db.get('SELECT * FROM breakdowns WHERE id=?', id)
    if (!row) return null
    const segments = db
      .all('SELECT start,end,text,original FROM segments WHERE breakdown=? ORDER BY position', id)
      .map(({ original, ...s }) => (original == null ? s : { ...s, original }))
    return { ...row, segments, spoken_text: segments.map((s) => s.text).join('\n') }
  }
  function insert(r) {
    const fields = db
      .prepare('PRAGMA table_info(breakdowns)')
      .all()
      .map((x) => x.name)
    db.insert('breakdowns', Object.fromEntries(fields.map((k) => [k, r[k] ?? (k === 'version' ? 0 : null)])))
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
      db.run(
        'UPDATE segments SET text=?,original=? WHERE breakdown=? AND position=?',
        next,
        next === original ? null : original,
        id,
        edit.index,
      )
      db.run('UPDATE breakdowns SET version=version+1 WHERE id=?', id)
      return read(id)
    })
  }
  return {
    read,
    insert,
    correct,
    save: (r) => transaction(db, () => insert(r)),
    list: () =>
      db.all(
        'SELECT id,created,title,author,platform,coalesce(sourceDuration,duration) AS duration FROM breakdowns ORDER BY created DESC',
      ),
  }
}
