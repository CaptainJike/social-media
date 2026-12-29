import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import {
  readFileSync,
  writeFileSync,
  rmSync,
  mkdirSync,
  symlinkSync,
  readdirSync,
  existsSync,
} from 'node:fs'
import { rehearsal } from '../tools/rehearsal.mjs'
import { registry } from '../storage/accounts.mjs'
import { openDatabase } from '../storage/database.mjs'
import { digest } from '../storage/identity.mjs'
import { backup, restore } from '../tools/backup.mjs'
import { team } from './team-fixture.mjs'
import { python } from '../tools/runtime.mjs'

const migrations = new URL('../storage/migrations/', import.meta.url)
const names = readdirSync(migrations)
  .filter((x) => /^\d\d\d-/.test(x))
  .sort()
const open = (dir, id) => new DatabaseSync(join(dir, 'accounts', id, 'studio.sqlite'))
function build(t, versions = [14]) {
  const lab = rehearsal()
  t.after(() => {
    lab.close()
    rmSync(lab.home, { recursive: true, force: true })
  })
  const reg = registry(lab.source)
  const bindings = versions.map((v, i) => {
    const name = '合成空间' + i
    const { id } = reg.create(
      name,
      (stage) => {
        const db = new DatabaseSync(join(stage, 'studio.sqlite'))
        const run = (s, ...args) => db.prepare(s).run(...args)
        try {
          db.exec('PRAGMA foreign_keys=ON')
          for (const file of names.slice(0, v))
            db.exec(readFileSync(new URL(file, migrations), 'utf8'))
          db.exec('PRAGMA user_version=' + v)
          run(
            "INSERT INTO episodes(id,position,title,stage,created) VALUES('p',0,'同名','草稿','2025-01-01')",
          )
          run("INSERT INTO connections VALUES('concat','detached-reference')")
          for (const [i, amt] of [0, null, 301].entries())
            run(
              "INSERT INTO fees VALUES(?,?,'p','记录',400,?,?,?,?,?)",
              'f' + i,
              i,
              amt,
              'job' + i,
              amt == null ? 'pending' : 'closed',
              '2025-01-01',
              amt == null ? null : '2025-01-02',
            )
          assert.throws(
            () =>
              run(
                "INSERT INTO fees VALUES('duplicate',4,'p','记录',400,0,'job0','closed','2025-01-01',NULL)",
              ),
            /UNIQUE/,
          )
          if (v >= 11) {
            run("INSERT INTO generation_runs(task,production,credits) VALUES('job1','示例',18)")
            run("INSERT INTO storyboards VALUES('p',3,'horizontal','重复')")
            for (const j of [0, 1])
              run(
                "INSERT INTO storyboard_shots VALUES('p',?,?,'蓝色','asset',0,12)",
                j,
                j ? '字' : '',
              )
          }
          if (v === 14)
            run(
              'UPDATE preferences SET settings=?',
              JSON.stringify({ currency: 'CNY', ratio: 'source' }),
            )
          for (const folder of [
            'assets',
            'drafts',
            'brand',
            'renders',
            'hailuo',
            'imports',
            'OpenTV',
            'edits',
            'returns',
          ]) {
            mkdirSync(join(stage, folder))
            writeFileSync(join(stage, folder, 'example.txt'), 'fixture')
          }
          const png = execFileSync('ffmpeg', [
            '-v',
            'error',
            '-f',
            'lavfi',
            '-i',
            'color=blue:s=160x90',
            '-frames:v',
            '1',
            '-c:v',
            'png',
            '-f',
            'image2pipe',
            'pipe:1',
          ])
          writeFileSync(join(stage, 'assets', 'a.png'), png)
          run(
            "INSERT INTO assets VALUES('asset','同名','合成','image','assets/a.png',?,1)",
            digest(png),
          )
          const d = join(stage, 'drafts', 'draft1')
          mkdirSync(d)
          execFileSync('ffmpeg', [
            '-v',
            'error',
            '-f',
            'lavfi',
            '-i',
            'color=red:s=160x90:d=1:r=12',
            '-c:v',
            'libx264',
            join(d, 'clean.mp4'),
          ])
          run("INSERT INTO drafts VALUES('draft1','测试',2,1,1,'{}')")
          run("INSERT INTO cues VALUES('draft1',0,0,0,1,'字幕','[]')")
        } finally {
          db.close()
        }
      },
      i ? 'standard' : 'molicat',
      true,
    )
    return { id, org: 'red', owner: 'red-owner', admin: 'red-admin', recipient: 'reader-' + i }
  })
  reg.close()
  const sourceFile = (i = 0) => join(lab.source, 'accounts', bindings[i].id, 'studio.sqlite')
  return { ...lab, sourceFile, bindings }
}
test('M01 M02 M03 M04 M05 M07 M09: two complete dry runs with old versions and zero-delta rollback', (t) => {
  for (let round = 0; round < 2; round++) {
    const lab = build(t, [3, 11, 13, 14]),
      b = lab.bindings
    const old = b.map((_, i) => digest(readFileSync(lab.sourceFile(i))))
    const res = lab.prepare(b)
    assert.deepEqual(
      res.report.accounts.map((x) => x.version).sort((a, b) => a - b),
      [3, 11, 13, 14],
    )
    for (const a of res.report.accounts) {
      assert.equal(a.tables.length, 43)
      assert.equal(a.tables.find((x) => x.name === 'fees').source.rows, 3)
      if (a.version > 3) assert.equal(new Set(a.shots.map((x) => x.shot)).size, 2)
      if (a.version === 14)
        assert.equal(
          a.amounts.find((x) => x.currency === 'CNY' && x.state === 'historic').total,
          301,
        )
      if (a.version === 11) assert.equal(a.amounts.find((x) => x.unit === 'minor').currency, null)
    }
    assert.deepEqual(
      b.map((_, i) => digest(readFileSync(lab.sourceFile(i)))),
      old,
    )
    assert.ok(lab.prepare(b).reused)
    assert.throws(() => registry(res.trial, { team: true }), /冻结/)
    assert.throws(() => lab.activate(res.id, true), /INTERRUPTED_SWITCH/)
    const candidate = lab.activate(res.id)
    assert.throws(() => registry(lab.source), /冻结/)
    assert.throws(() => openDatabase(join(candidate, 'accounts', b[0].id)), /较新/)
    const file = join(candidate, 'accounts', b[0].id, 'studio.sqlite')
    const py = spawnSync(
      python,
      [
        '-B',
        '-c',
        'import sys,pathlib,storage.drafts as d; d.DB=pathlib.Path(sys.argv[1]); d.store({"id":"fake","rev":2,"style":{},"cues":[]})',
        file,
      ],
      { encoding: 'utf8' },
    )
    assert.notEqual(py.status, 0)
    assert.match(py.stderr, /团队草稿/)
    const db = open(candidate, b[0].id)
    assert.equal(db.prepare('SELECT count(*) n FROM connections').get().n, 0)
    assert.equal(db.prepare('SELECT count(*) n FROM charges').get().n, 0)
    assert.equal(db.prepare("SELECT amount FROM prior_amounts WHERE id='f0'").get().amount, 0)
    assert.equal(db.prepare("SELECT amount FROM prior_amounts WHERE id='f1'").get().amount, null)
    db.close()
    const result = lab.rollback()
    assert.equal(result.changed, false)
    assert.equal(result.active, 'source')
    const reg = registry(lab.source)
    assert.deepEqual(
      reg
        .list()
        .map((x) => x.id)
        .sort(),
      b.map((x) => x.id).sort(),
    )
    reg.close()
    t.diagnostic(
      JSON.stringify({
        round,
        bytes: res.report.size,
        convertMs: res.report.elapsed,
        rollbackMs: result.elapsed,
        tables: res.report.accounts.length * 43,
      }),
    )
  }
})
test('M03 M04 M09: interrupted and out-of-window copies, wrong owner, missing file, links and bad targets', (t) => {
  const lab = build(t),
    b = lab.bindings
  assert.throws(() => lab.prepare(b, { free: 0 }), /DISK_FULL/)
  assert.throws(() => lab.prepare([]), /MAPPING/)
  const lease = registry(lab.source)
  assert.throws(() => lab.prepare(b), /locked/)
  lease.close()
  for (const fault of ['copy', 'index', 'upgrade'])
    assert.throws(() => lab.prepare(b, { fault }), /INTERRUPTED/)
  assert.throws(() => lab.prepare(b, { windowMs: 0 }), /WINDOW/)
  const run = lab.prepare(b)
  writeFileSync(join(run.trial, 'accounts', b[0].id, 'assets', 'a.png'), 'invalid')
  assert.throws(() => lab.activate(run.id), /SEAL_MISMATCH/)
  assert.equal(lab.status().active, 'source')
  const other = build(t)
  symlinkSync(other.source, join(other.source, 'link'))
  assert.throws(() => other.prepare(other.bindings), /LINK/)
  const missing = build(t)
  rmSync(join(missing.source, 'accounts', missing.bindings[0].id, 'assets', 'a.png'))
  assert.throws(() => missing.prepare(missing.bindings), /MISSING/)
})
test('M01 M03: future, corrupt, dangling accounts and references fail preflight', (t) => {
  for (const kind of ['future', 'damage', 'reference', 'target']) {
    const lab = build(t)
    const id = lab.bindings[0].id
    if (kind === 'damage') writeFileSync(lab.sourceFile(), 'corrupt')
    else if (kind === 'target') lab.bindings[0].id = 'foreign'
    else {
      const db = open(lab.source, id)
      db.exec(
        kind === 'future'
          ? 'PRAGMA user_version=999'
          : "PRAGMA foreign_keys=OFF; UPDATE fees SET episode='gone'",
      )
      db.close()
    }
    assert.throws(() => lab.prepare(lab.bindings), /UNSUPPORTED_VERSION|database|CORRUPT|MAPPING/)
    assert.equal(lab.status().epoch, 0)
  }
})
test('M06: clone receives a new ID, independent bytes and no active connection', (t) => {
  const lab = build(t, [14, 14])
  const id = lab.bindings[0].id,
    other = digest(readFileSync(lab.sourceFile(1)))
  const to = join(lab.home, 'safe-copy'),
    dest = join(lab.home, 'restored')
  backup(lab.source, id, to)
  const restored = restore(dest, to)
  assert.notEqual(restored.id, id)
  const db = open(dest, restored.id)
  assert.equal(db.prepare('SELECT count(*) n FROM connections').get().n, 0)
  assert.equal(db.prepare('SELECT count(*) n FROM cues').get().n, 1)
  db.close()
  assert.ok(existsSync(join(dest, 'accounts', restored.id, 'drafts', 'draft1', 'clean.mp4')))
  assert.equal(digest(readFileSync(lab.sourceFile(1))), other)
})
test('M02 M07: migrated content reopens, new membership revocation prevents rollback', async (t) => {
  const lab = build(t, [14, 11]),
    run = lab.prepare(lab.bindings)
  const trial = lab.activate(run.id),
    id = lab.bindings[0].id,
    path = 'spaces/' + id + '/'
  const f = await team(t, {}, { trial, issuer: lab.issuer })
  const reader = await f.login('reader-0')
  assert.equal((await reader(path + 'history/drafts/draft1')).value.cues[0].text, '字幕')
  const board = (await reader(path + 'projects/p/boards/3')).value
  assert.equal(board.shots[0].caption.mode, 'pending')
  assert.equal((await reader('spaces/' + lab.bindings[1].id + '/projects')).status, 404)
  const owner = await f.login('red-owner')
  const db = new DatabaseSync(join(trial, '.team', 'identity.sqlite'), { readOnly: true })
  const row = db.prepare('SELECT * FROM grants WHERE space=?').get(id)
  db.close()
  assert.equal(
    (
      await owner(
        'orgs/' + owner.organizations[0].id + '/spaces/' + id + '/grants/' + row.id,
        'DELETE',
        null,
        1,
      )
    ).status,
    204,
  )
  assert.equal((await reader(path + 'projects')).status, 401)
  assert.throws(() => lab.rollback(), /locked/)
  await f.stop()
  const result = lab.rollback()
  assert.equal(result.active, 'frozen')
  assert.notDeepEqual(result.then.auth.grants, result.now.auth.grants)
  assert.throws(() => registry(lab.source), /冻结/)
  assert.throws(() => registry(run.trial, { team: true }), /冻结/)
})
