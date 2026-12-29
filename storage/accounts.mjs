import { DatabaseSync } from 'node:sqlite'
import {
  mkdirSync,
  existsSync,
  realpathSync,
  renameSync,
  chmodSync,
  lstatSync,
  rmSync,
} from 'node:fs'
import { join, resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import { openDatabase, transaction } from './database.mjs'

export function registry(directory) {
  mkdirSync(directory, { recursive: true, mode: 0o700 })
  const base = realpathSync(directory)
  // Never open an incompatible data root with the personal schema, even if its marker is a broken link.
  if (
    ['.team', '.rehearsal'].some((name) => lstatSync(join(base, name), { throwIfNoEntry: false }))
  )
    throw Error('数据目录不兼容，请选择个人工作台的数据目录')
  const accounts = join(base, 'accounts')
  mkdirSync(accounts, { recursive: true, mode: 0o700 })
  if (realpathSync(accounts) !== accounts) throw Error('账号目录不能是链接')
  const file = join(base, 'accounts.sqlite')
  const index = lstatSync(file, { throwIfNoEntry: false })
  if (index && (!index.isFile() || index.nlink !== 1 || realpathSync(file) !== file))
    throw Error('账号索引不是独立文件')
  const db = new DatabaseSync(file)
  chmodSync(file, 0o600)
  db.exec('PRAGMA busy_timeout=5000')
  const schema =
    'CREATE TABLE IF NOT EXISTS accounts(id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE, preset TEXT NOT NULL, created INTEGER NOT NULL) STRICT'
  transaction(db, () => {
    db.exec(schema)
    const sql = db.prepare("SELECT sql FROM sqlite_master WHERE name='accounts'").get().sql
    if (/CHECK\s*\(preset\s+IN/i.test(sql)) {
      db.exec('ALTER TABLE accounts RENAME TO original_accounts')
      db.exec(schema)
      db.exec(
        'INSERT INTO accounts SELECT id,name,preset,created FROM original_accounts; DROP TABLE original_accounts',
      )
    }
  })
  const list = () => db.prepare('SELECT * FROM accounts ORDER BY created,id').all()
  const find = (id) => db.prepare('SELECT * FROM accounts WHERE id=?').get(id)
  function root(id) {
    if (!/^[0-9a-f-]{36}$/.test(id) || !find(id)) throw Error('账号不存在')
    const path = resolve(accounts, id)
    if (
      !existsSync(path) ||
      realpathSync(path) !== path ||
      !lstatSync(join(path, 'studio.sqlite')).isFile()
    )
      throw Error('账号存储异常，需要从备份恢复')
    return path
  }
  // Publication is the last step. Failed staging areas never replace an existing account.
  function create(input, prepare = () => {}, preset = 'standard', restore = false) {
    const name = typeof input === 'string' ? input.trim().normalize('NFC') : ''
    if (!name || name.length > 40 || /[\x00-\x1f\x7f/\\]/.test(name))
      throw Object.assign(Error('请填写 1 到 40 个字符的账号名称'), { status: 400 })
    const id = randomUUID()
    const stage = join(base, '.new-' + id)
    mkdirSync(stage, { mode: 0o700 })
    try {
      if (list().some((a) => a.name === name))
        throw Object.assign(Error('该账号名称已使用'), { status: 409 })
      if (restore) prepare(stage)
      else {
        const workspace = openDatabase(stage)
        try {
          prepare(stage, workspace, id)
        } finally {
          workspace.close()
        }
      }
      transaction(db, () => {
        db.prepare('INSERT INTO accounts VALUES(?,?,?,?)').run(id, name, preset, Date.now())
        renameSync(stage, join(accounts, id))
      })
      return find(id)
    } finally {
      if (existsSync(stage)) rmSync(stage, { recursive: true, force: true })
    }
  }
  function rename(id, input) {
    const name = typeof input === 'string' ? input.trim().normalize('NFC') : ''
    if (!name || name.length > 40 || /[\x00-\x1f\x7f/\\]/.test(name))
      throw Object.assign(Error('请检查账号名称'), { status: 400 })
    if (list().some((x) => x.id !== id && x.name === name))
      throw Object.assign(Error('该名称已使用'), { status: 409 })
    db.prepare('UPDATE accounts SET name=? WHERE id=?').run(name, id)
    return find(id)
  }
  return {
    base,
    find,
    list,
    root,
    create,
    rename,
    exclusive: (fn) => transaction(db, fn),
    close: () => db.close(),
  }
}
