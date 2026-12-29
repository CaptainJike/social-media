// Offline exercise only. Always allocates new roots and has no CLI or production path parameter.
import { DatabaseSync } from 'node:sqlite'
import {
  mkdtempSync,
  realpathSync,
  lstatSync,
  readdirSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  copyFileSync,
  existsSync,
  statfsSync,
  constants,
} from 'node:fs'
import { basename, dirname, join, relative } from 'node:path'
import { tmpdir } from 'node:os'
import { randomUUID } from 'node:crypto'
import { deepStrictEqual } from 'node:assert'
import { openDatabase, transaction } from '../storage/database.mjs'
import { identity, digest, requireThat as check } from '../storage/identity.mjs'
import { upgradeHistory } from '../storage/history.mjs'
import { registry } from '../storage/accounts.mjs'
const hash = (x) => digest(JSON.stringify(x))
const issuer = 'https://rehearsal.example.invalid'
const marker = '.rehearsal'
const validId = (id) => /^[a-f0-9-]{36}$/.test(id)
function scan(root) {
  check(realpathSync(root) === root, 409, 'ROOT_ALIAS')
  const entries = []
  for (const name of readdirSync(root, { recursive: true, withFileTypes: true })) {
    const file = join(name.parentPath, name.name),
      key = relative(root, file)
    check(!name.isSymbolicLink() && realpathSync(file) === file, 409, 'LINK')
    if (name.isDirectory()) continue
    const stat = lstatSync(file)
    check(stat.isFile() && stat.nlink === 1, 409, 'LINK')
    check(!/-(journal|wal)$/.test(key) || !stat.size, 409, 'STOP_WRITERS')
    if (/-(wal|shm|journal)$/.test(key)) continue
    entries.push({ key, bytes: stat.size, sha: digest(readFileSync(file)) })
  }
  return entries.sort((a, b) => a.key.localeCompare(b.key))
}
function copy(root, to, entries) {
  check(realpathSync(to) === to, 409, 'COPY_ALIAS')
  for (const x of entries) {
    const dest = join(to, x.key)
    mkdirSync(dirname(dest), { recursive: true, mode: 0o700 })
    check(realpathSync(dirname(dest)) === dirname(dest), 409, 'COPY_ALIAS')
    copyFileSync(join(root, x.key), dest, constants.COPYFILE_EXCL)
  }
  deepStrictEqual(scan(to), entries)
}
function examine(path, fn, write = false) {
  const db = new DatabaseSync(path, { readOnly: !write })
  try {
    check(
      db.prepare('PRAGMA integrity_check').get().integrity_check === 'ok' &&
        !db.prepare('PRAGMA foreign_key_check').get(),
      409,
      'CORRUPT',
    )
    return fn(db)
  } finally {
    db.close()
  }
}
function summary(db) {
  const result = {}
  for (const { name } of db
    .prepare(
      "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
    )
    .all()) {
    check(/^[a-z][a-z0-9_]*$/i.test(name), 409, 'UNKNOWN_TABLE')
    const data = db
      .prepare('SELECT * FROM "' + name + '"')
      .all()
      .map((row) => JSON.stringify(row))
      .sort()
    result[name] = { rows: data.length, sha: hash(data) }
  }
  return result
}
function index(root) {
  const items = examine(join(root, 'accounts.sqlite'), (db) =>
    db.prepare('SELECT * FROM accounts ORDER BY id').all(),
  )
  check(items.length && items.every((a) => validId(a.id)), 409, 'INVALID_INDEX')
  deepStrictEqual(
    readdirSync(join(root, 'accounts')).sort(),
    items.map((a) => a.id),
  )
  return items
}
function inspect(root) {
  const rows = index(root)
  return rows.map((a) => {
    const path = join(root, 'accounts', a.id)
    return examine(join(path, 'studio.sqlite'), (db) => {
      const v = db.prepare('PRAGMA user_version').get().user_version
      check([3, 11, 13, 14].includes(v), 409, 'UNSUPPORTED_VERSION')
      const required = (pathName, expected) => {
        const file = join(path, pathName)
        check(
          file.startsWith(path + '/') &&
            existsSync(file) &&
            realpathSync(file) === file &&
            lstatSync(file).isFile() &&
            (!expected || expected === digest(readFileSync(file))),
          409,
          'MISSING_OR_CHANGED_MEDIA',
        )
      }
      for (const r of db.prepare('SELECT path,digest FROM assets').all()) required(r.path, r.digest)
      for (const d of db.prepare('SELECT id FROM drafts').all())
        required(join('drafts', d.id, 'clean.mp4'))
      if (v >= 11) {
        for (const r of db.prepare('SELECT video,subtitles,cover FROM return_versions').all())
          for (const f of Object.values(r)) if (f) required(f)
      }
      for (const d of db.prepare('SELECT id,duration FROM drafts').all()) {
        const bad = db
          .prepare('SELECT 1 FROM cues WHERE draft=? AND (start<0 OR end>? OR start>=end)')
          .get(d.id, d.duration + 0.002)
        check(!bad, 409, 'INVALID_TIMELINE')
      }
      return { id: a.id, v, tables: summary(db) }
    })
  })
}
function ownership(rows, bindings) {
  check(Array.isArray(bindings) && bindings.length === rows.length, 409, 'MAPPING')
  for (const { id } of rows) {
    const b = bindings.find((x) => x.id === id)
    check(
      b &&
        b.org &&
        b.owner &&
        b.admin &&
        b.recipient &&
        b.owner !== b.admin &&
        ![b.owner, b.admin].includes(b.recipient),
      409,
      'MAPPING',
    )
  }
  const orgs = new Map()
  for (const b of bindings) {
    const spec = { name: b.org, owner: b.owner, admin: b.admin }
    if (orgs.has(b.org)) deepStrictEqual(orgs.get(b.org), spec)
    orgs.set(b.org, spec)
  }
  return [...orgs.values()]
}
function bind(target, accounts, bindings, orgs) {
  const auth = identity(target, { issuer, bootstrap: orgs })
  auth.close()
  const indexDB = join(target, 'accounts.sqlite')
  const actors = {}
  examine(
    join(target, '.team', 'identity.sqlite'),
    (db) =>
      transaction(db, () => {
        for (const account of accounts) {
          const b = bindings.find((x) => x.id === account.id)
          const org = db.prepare('SELECT id FROM orgs WHERE name=?').get(b.org).id
          const actor =
            db
              .prepare('SELECT id FROM people WHERE issuer=? AND subject=?')
              .get(issuer, b.recipient)?.id ?? randomUUID()
          db.prepare('INSERT OR IGNORE INTO people VALUES(?,?,?)').run(actor, issuer, b.recipient)
          db.prepare("INSERT OR IGNORE INTO members(org,person,role) VALUES(?,?,'member')").run(
            org,
            actor,
          )
          db.prepare('INSERT INTO spaces(id,org,label) VALUES(?,?,?)').run(
            account.id,
            org,
            account.name,
          )
          // No inherited editor, model or financial rights. Only the named recipient may read.
          db.prepare("INSERT INTO grants VALUES(?,?,?,'V',?,NULL,'active',1)").run(
            randomUUID(),
            account.id,
            actor,
            'migration',
          )
          db.prepare(
            "INSERT INTO events(actor,action,subject,result,at) VALUES(?,'migration.accept',?,'ok',?)",
          ).run(actor, account.id, Date.now())
          actors[account.id] = actor
        }
      }),
    true,
  )
  examine(
    indexDB,
    (db) =>
      transaction(db, () => {
        for (const a of accounts)
          db.prepare('INSERT INTO accounts VALUES(?,?,?,?)').run(a.id, a.id, 'standard', a.created)
      }),
    true,
  )
  return actors
}
function stage(backup, trial, batch, bindings, fault) {
  const rows = index(backup)
  const orgs = ownership(rows, bindings)
  const actors = bind(trial, rows, bindings, orgs)
  if (fault === 'index') throw Error('INTERRUPTED_INDEX')
  const report = []
  for (const a of rows) {
    const original = join(backup, 'accounts', a.id),
      dst = join(trial, 'accounts', a.id)
    mkdirSync(dst, { mode: 0o700 })
    const entries = scan(original)
    copy(original, dst, entries)
    const file = join(dst, 'studio.sqlite')
    const version = examine(file, (db) => db.prepare('PRAGMA user_version').get().user_version)
    const db = openDatabase(dst)
    try {
      const before = summary(db)
      check(Object.keys(before).length === 43, 409, 'SCHEMA_COUNT')
      upgradeHistory(db, dst, a, version, batch, actors[a.id])
      const after = summary(db),
        tables = []
      for (const [name, source] of Object.entries(before)) {
        const changed = source.sha !== after[name].sha
        if (changed)
          check(
            ['preferences', 'connections', 'concat_routes'].includes(name),
            409,
            'UNEXPLAINED_DELTA',
          )
        tables.push({ name, source, target: after[name], changed })
      }
      report.push({
        id: a.id,
        version,
        tables,
        files: entries.length - 1,
        amounts: db
          .prepare(
            'SELECT currency,unit,state,count(*) n,sum(amount) total FROM prior_amounts GROUP BY currency,unit,state',
          )
          .all(),
        shots: db.prepare('SELECT shot FROM shot_bindings ORDER BY shot').all(),
      })
    } finally {
      db.close()
    }
    for (const x of entries.filter((x) => x.key !== 'studio.sqlite'))
      check(digest(readFileSync(join(dst, x.key))) === x.sha, 409, 'MEDIA_DELTA')
    if (fault === 'upgrade') throw Error('INTERRUPTED_UPGRADE')
  }
  writeFileSync(join(trial, marker), 'isolated', { flag: 'wx', mode: 0o600 })
  return report
}
function measure(root) {
  const ids = index(root).map((a) => a.id)
  const domains = ids.map((id) =>
    examine(join(root, 'accounts', id, 'studio.sqlite'), (db) => {
      check(db.prepare('SELECT id FROM space_meta').get().id === id, 409, 'BINDING')
      return {
        id,
        tables: summary(db),
        seq: db.prepare('SELECT coalesce(max(seq),0) n FROM change_log').get().n,
      }
    }),
  )
  const auth = examine(join(root, '.team', 'identity.sqlite'), (db) => {
    deepStrictEqual(
      db
        .prepare('SELECT id FROM spaces ORDER BY id')
        .all()
        .map((s) => s.id),
      ids,
    )
    return summary(db)
  })
  const media = scan(root).filter((x) => !x.key.endsWith('.sqlite'))
  return { domains, auth, media }
}
export function rehearsal() {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'studio-drill-')))
  const source = join(home, 'source')
  registry(source).close()
  writeFileSync(join(source, marker), 'isolated', { mode: 0o600 })
  const file = join(home, 'gate.sqlite')
  const gate = new DatabaseSync(file)
  gate.exec(
    "CREATE TABLE gate(active TEXT,epoch INTEGER,batch TEXT,baseline TEXT); INSERT INTO gate VALUES('source',0,NULL,NULL); CREATE TABLE runs(id TEXT PRIMARY KEY,backup TEXT,trial TEXT,report TEXT,seal TEXT,original TEXT)",
  )
  const status = () => gate.prepare('SELECT * FROM gate').get()
  const lock = (fn) => transaction(gate, fn, 'EXCLUSIVE')
  const dir = (prefix) => mkdtempSync(join(home, prefix + '-'))
  function prepare(bindings, { fault, free = Infinity, windowMs = 60000 } = {}) {
    return lock(() => {
      const start = performance.now()
      check(status().active === 'source', 409, 'NOT_FROZEN')
      const original = scan(source)
      const size = original.reduce((s, x) => s + x.bytes, 0),
        fs = statfsSync(home)
      check(
        Math.min(free, fs.bavail * fs.bsize) >= Math.ceil(size * 4.8) + 1048576,
        409,
        'DISK_FULL',
      )
      const id = hash([original, bindings, 18])
      const prev = gate.prepare('SELECT * FROM runs WHERE id=?').get(id)
      if (prev) {
        check(
          hash(scan(prev.trial)) === prev.seal && hash(scan(prev.backup)) === prev.original,
          409,
          'SEAL_MISMATCH',
        )
        return {
          id,
          trial: prev.trial,
          backup: prev.backup,
          report: JSON.parse(prev.report),
          reused: true,
        }
      }
      const backup = dir('backup')
      copy(source, backup, original)
      if (fault === 'copy') throw Error('INTERRUPTED_COPY')
      const preflight = inspect(backup)
      const trial = dir('trial')
      const report = stage(backup, trial, id, bindings, fault)
      measure(trial)
      deepStrictEqual(scan(source), original)
      const elapsed = performance.now() - start
      check(elapsed <= windowMs, 409, 'WINDOW')
      const data = { accounts: report, preflight, elapsed, size }
      gate
        .prepare('INSERT INTO runs VALUES(?,?,?,?,?,?)')
        .run(id, backup, trial, JSON.stringify(data), hash(scan(trial)), hash(original))
      return { id, trial, backup, report: data, reused: false }
    })
  }
  function activate(id, fault) {
    return lock(() => {
      const row = gate.prepare('SELECT * FROM runs WHERE id=?').get(id)
      check(row && status().active === 'source', 409, 'INVALID_BATCH')
      check(
        hash(scan(row.backup)) === row.original &&
          hash(scan(source)) === row.original &&
          hash(scan(row.trial)) === row.seal,
        409,
        'SEAL_MISMATCH',
      )
      const state = measure(row.trial)
      gate
        .prepare('UPDATE gate SET active=?,epoch=epoch+1,batch=?,baseline=?')
        .run(basename(row.trial), id, JSON.stringify(state))
      if (fault) throw Error('INTERRUPTED_SWITCH')
      return row.trial
    })
  }
  function rollback() {
    return lock(() => {
      const start = performance.now()
      const g = status(),
        row = gate.prepare('SELECT * FROM runs WHERE id=?').get(g.batch)
      check(row && g.active === basename(row.trial), 409, 'NOT_ACTIVE')
      const now = measure(row.trial),
        then = JSON.parse(g.baseline)
      check(
        hash(scan(source)) === row.original && hash(scan(row.backup)) === row.original,
        409,
        'SOURCE_CHANGED',
      )
      // Preserve an independent, verifiable T1 before any decision to go back.
      const retained = dir('retained')
      copy(row.trial, retained, scan(row.trial))
      deepStrictEqual(now, measure(retained))
      const changed = hash(now) !== hash(then)
      gate.prepare('UPDATE gate SET active=?,epoch=epoch+1').run(changed ? 'frozen' : 'source')
      return {
        changed,
        retained,
        then,
        now,
        elapsed: performance.now() - start,
        active: status().active,
      }
    })
  }
  return { home, source, issuer, prepare, activate, rollback, status, close: () => gate.close() }
}
