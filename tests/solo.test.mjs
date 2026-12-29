import { loadLibrary } from '../server/library.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { DatabaseSync } from 'node:sqlite'
import { registry } from '../storage/accounts.mjs'
import { openDatabase } from '../storage/database.mjs'
import { backup } from '../tools/backup.mjs'

function temp(t) {
  const dir = mkdtempSync(join(tmpdir(), 'solo-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

test('new installations only need an account index and existing local metadata stays untouched', (t) => {
  const dir = temp(t)
  const first = registry(dir)
  const a = first.create('个人频道')
  first.close()
  const db = new DatabaseSync(join(dir, 'accounts.sqlite'))
  t.after(() => db.close())
  assert.deepEqual(
    db
      .prepare("SELECT name FROM sqlite_schema WHERE type='table'")
      .all()
      .map((r) => r.name),
    ['accounts'],
  )
  db.exec(`CREATE TABLE installation(singleton INTEGER PRIMARY KEY,owner TEXT UNIQUE);
    CREATE TABLE local_spaces(space TEXT PRIMARY KEY REFERENCES accounts(id),owner TEXT REFERENCES installation(owner));
    INSERT INTO installation VALUES(1,'original')`)
  db.prepare("INSERT INTO local_spaces VALUES(?,'original')").run(a.id)
  const reopened = registry(dir)
  t.after(() => reopened.close())
  assert.equal(reopened.find(a.id).name, a.name)
  reopened.create('副业频道')
  assert.equal(reopened.list().length, 2)
  assert.deepEqual(
    db
      .prepare('SELECT * FROM local_spaces')
      .all()
      .map((r) => [r.space, r.owner]),
    [[a.id, 'original']],
  )
})

test('incompatible roots are refused before creating an index or account directory', (t) => {
  for (const marker of ['.team', '.rehearsal']) {
    for (const broken of [true, false]) {
      const dir = temp(t)
      if (broken) symlinkSync('missing', join(dir, marker))
      else writeFileSync(join(dir, marker), '')
      assert.throws(() => registry(dir), /不兼容/)
      assert.ok(!existsSync(join(dir, 'accounts.sqlite')))
      assert.ok(!existsSync(join(dir, 'accounts')))
    }
  }
})

test('the index must be a standalone file, including when a symlink has no target', (t) => {
  for (const link of [symlinkSync, linkSync]) {
    const dir = temp(t)
    const target = join(dir, 'target')
    if (link === linkSync) writeFileSync(target, '')
    link(target, join(dir, 'accounts.sqlite'))
    assert.throws(() => registry(dir), /独立文件/)
    assert.equal(existsSync(target), link === linkSync)
  }
})

test('newer databases cannot be opened or silently converted by backup', (t) => {
  const dir = temp(t)
  const data = join(dir, 'data')
  const accounts = registry(data)
  const { id } = accounts.create('新格式', (_, db) => db.exec('PRAGMA user_version=18'))
  const root = accounts.root(id)
  accounts.close()
  assert.throws(() => openDatabase(root), /数据库版本/)
  const dest = join(dir, 'backup')
  assert.throws(() => backup(data, id, dest), /数据库版本/)
  assert.ok(!existsSync(dest))
  const db = new DatabaseSync(join(root, 'studio.sqlite'), { readOnly: true })
  t.after(() => db.close())
  assert.equal(db.prepare('PRAGMA user_version').get().user_version, 18)
})

test('asset scans refresh file metadata and exclude redirected files or folders', (t) => {
  const base = temp(t),
    root = join(base, 'workspace')
  const db = openDatabase(root)
  t.after(() => db.close())
  const file = join(root, 'assets', 'image.png')
  mkdirSync(join(root, 'assets'))
  writeFileSync(file, 'test')
  const foreign = join(base, 'foreign.png')
  writeFileSync(foreign, 'other')
  const insert = db.prepare("INSERT INTO assets VALUES(?,?,'','image',?,?,0)")
  insert.run('a', 'sample', 'assets/image.png', 'a')
  insert.run('b', 'sample', 'link/foreign.png', 'b')
  insert.run('c', 'sample', '../foreign.png', 'c')
  symlinkSync(base, join(root, 'link'), 'dir')
  const assets = () => loadLibrary(root, root, db).assets.map((x) => [x.id, x.bytes])
  assert.deepEqual(assets(), [['a', 4]])
  writeFileSync(file, 'again')
  assert.deepEqual(assets(), [['a', 5]])
  rmSync(file)
  symlinkSync(foreign, file, 'file')
  assert.deepEqual(assets(), [])
})
