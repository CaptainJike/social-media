import test from 'node:test'
import assert from 'node:assert/strict'
import { tmpdir } from 'node:os'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { migrate } from '../tools/legacy/migrate.mjs'
import { backup, restore } from '../tools/backup.mjs'
import { connect } from '../tools/connect.mjs'
import { openDatabase, readState } from '../storage/database.mjs'
import { registry } from '../storage/accounts.mjs'

test('migration: no writes to source, retry, conflict, backup, restore and damaged backup rejected', (t) => {
  const temp = mkdtempSync(join(tmpdir(), 'studio-restore-'))
  t.after(() => rmSync(temp, { recursive: true, force: true }))
  const source = join(temp, '原项目'),
    dir = join(temp, 'target')
  const project = join(source, '工作台/data')
  mkdirSync(project, { recursive: true })
  const state = {
    version: 1,
    revision: 4,
    topics: [],
    episodes: [],
    fees: [],
    notes: [],
    reviews: [],
    metrics: [],
  }
  const file = join(project, 'studio.json')
  writeFileSync(file, JSON.stringify(state))
  const dry = migrate(source, dir)
  assert.equal(dry.revision, 4)
  const { id } = migrate(source, dir, { apply: true })
  assert.equal(migrate(source, dir, { apply: true }).reused, true)
  assert.equal(readFileSync(file, 'utf8'), JSON.stringify(state))
  writeFileSync(file, JSON.stringify({ ...state, revision: 5 }))
  assert.throws(() => migrate(source, dir, { apply: true }), /未覆盖/)
  const external = join(temp, 'external')
  mkdirSync(join(external, 'new'), { recursive: true })
  writeFileSync(join(external, 'new/project.json'), '{}')
  assert.throws(() => connect(dir, id, 'opentv', external), /画布/)
  writeFileSync(
    join(external, 'new/project.json'),
    JSON.stringify({
      id: 'sample',
      name: '测试画布',
      canvases: [{ id: 'canvas', file: 'canvas.json' }],
    }),
  )
  writeFileSync(join(external, 'new/canvas.json'), '{"nodes":[],"edges":[]}')
  connect(dir, id, 'opentv', external)
  const reg = registry(dir)
  const second = reg.create('乙')
  reg.close()
  assert.throws(() => connect(dir, second.id, 'opentv', external), /其他账号/)
  const output = join(temp, 'backup')
  backup(dir, id, output)
  const newRoot = join(temp, 'fresh')
  const account = restore(newRoot, output)
  const restored = registry(newRoot)
  const db = openDatabase(restored.root(account.id))
  assert.deepEqual(readState(db), state)
  assert.equal(db.prepare('SELECT count(*) as n FROM connections').get().n, 0)
  db.close()
  restored.close()
  assert.throws(() => restore(newRoot, output), /名称已使用/)
  writeFileSync(join(output, 'files/studio.sqlite'), 'corrupt')
  assert.throws(() => restore(join(temp, 'other'), output), /校验/)
  const original = registry(dir)
  const reopened = openDatabase(original.root(id))
  assert.deepEqual(readState(reopened), state)
  reopened.close()
  original.close()
})
test('failed migration publishes no account', (t) => {
  const temp = mkdtempSync(join(tmpdir(), 'studio-broken-'))
  t.after(() => rmSync(temp, { recursive: true, force: true }))
  const legacy = join(temp, 'source/工作台/data')
  mkdirSync(legacy, { recursive: true })
  writeFileSync(join(legacy, 'studio.json'), JSON.stringify({ version: 99 }))
  const dest = join(temp, 'new')
  assert.throws(() => migrate(join(temp, 'source'), dest, { apply: true }), /版本/)
  const reg = registry(dest)
  assert.deepEqual(reg.list(), [])
  reg.close()
})
