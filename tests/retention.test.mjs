import test from 'node:test'
import assert, { deepEqual, equal, throws } from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { openDatabase } from '../storage/database.mjs'
import { retainAssembly, retainLatest } from '../storage/retention.mjs'
import { sampleMedia, tempDir } from './helpers.mjs'

function studio(t) {
  const dir = tempDir(t, 'single-export-')
  const db = openDatabase(dir)
  t.after(() => db.close())
  for (const episode of ['first', 'second'])
    db.run("INSERT INTO episodes(id,position,title,stage,created) VALUES(?,0,'同名','剪辑',datetime('now'))", episode)
  const file = join(dir, 'source.mp4')
  sampleMedia(file, 'color=c=navy:s=160x90:d=1:r=12')
  const folder = (key) => join(dir, 'renders', key)
  const has = (key) => existsSync(folder(key))
  const make = (created, meta = {}, key = randomUUID()) => {
    const path = folder(key)
    mkdirSync(path, { recursive: true })
    copyFileSync(file, join(path, 'preview.mp4'))
    for (const ext of ['csv', 'srt', 'json']) writeFileSync(join(path, 'preview.' + ext), 'test')
    writeFileSync(join(path, 'render.json'), JSON.stringify({
      type: 'captions', episode: 'first', draft: 'a'.repeat(24), revision: 1, created, ...meta,
    }))
    return key
  }
  return { db, dir, make, folder, has, file, apply: (key) => retainLatest(db, dir, key) }
}

test('retirement requires a valid replacement inside the same account, project, stage and dimensions', (t) => {
  const a = studio(t), b = studio(t)
  const first = a.make(1)
  b.make(1, {}, first)
  const other = a.make(2, { episode: 'second' })
  const independent = a.make(3, { episode: null })
  const tall = a.make(4)
  sampleMedia(join(a.folder(tall), 'preview.mp4'), 'color=s=90x160:d=1:r=12')
  const broken = a.make(5)
  writeFileSync(join(a.folder(broken), 'preview.mp4'), 'partial')
  deepEqual(a.apply(broken), [])
  const extra = a.make(6)
  writeFileSync(join(a.folder(extra), 'private.txt'), 'outside the manifest')
  const linked = randomUUID()
  symlinkSync(b.folder(first), a.folder(linked))
  const latest = a.make(7)
  throws(() => retainLatest(a.db, b.dir, first), /不匹配/)
  deepEqual(a.apply('../' + first), [])
  deepEqual(a.apply(first), [])
  deepEqual(a.apply(latest), [first])
  deepEqual(a.apply(latest), [])
  assert(!a.has(first) && b.has(first))
  assert([other, independent, tall, broken, extra, linked, latest].every(a.has))
  const next = a.make(8, { episode: null })
  deepEqual(a.apply(next), [independent])
})

test('protect review, upload and source references without copying them to replacements', (t) => {
  const { make, db, has, apply } = studio(t)
  const selected = make(1)
  db.run("INSERT INTO douyin_selections VALUES('digest','selection',?,1,NULL)", selected)
  const approved = make(2)
  const approve = (key) => db.run(
    "INSERT INTO reviews(id,episode,position,version,result) VALUES(?,'first',0,?,'通过')", randomUUID(), key)
  approve(approved)
  const source = make(3)
  deepEqual(apply(source), [])
  const card = (id) => ({ type: 'cards', draft: null, source: id, cards: [] })
  const old = make(4, card(source))
  const latest = make(5)
  deepEqual(apply(latest), [])
  approve(latest)
  deepEqual(apply(latest), [approved])
  const replacement = make(6, card(latest))
  deepEqual(apply(replacement), [old, source])
  assert(has(selected) && has(latest) && has(replacement))
  equal(db.get('SELECT version FROM douyin_selections').version, selected)
})

test('only superseded, unchanged storyboard drafts are removed and transaction failures restore files', (t) => {
  const { dir, db, file, make, has, apply } = studio(t)
  db.run("INSERT INTO storyboards VALUES('first',3,'source','')")
  const plate = (id) => join(dir, 'drafts', id)
  function edit(n, revision) {
    const id = String(n).repeat(24)
    mkdirSync(plate(id), { recursive: true })
    copyFileSync(file, join(plate(id), 'clean.mp4'))
    db.run("INSERT INTO drafts VALUES(?,'剪辑',?,1,1,'{}')", id, revision)
    db.run("INSERT INTO edit_outputs VALUES(?,'first',?,'local',?,'',?)", randomUUID(), n, id, n)
    return { key: make(n, { draft: id }), id }
  }
  const old = edit(1, 1)
  const latest = edit(2, 2)
  db.exec("CREATE TRIGGER reject BEFORE DELETE ON drafts BEGIN SELECT RAISE(ABORT,'busy'); END")
  throws(() => apply(latest.key), /busy/)
  assert(has(old.key) && existsSync(plate(old.id)))
  db.exec('DROP TRIGGER reject')
  deepEqual(apply(latest.key), [old.key])
  assert(!existsSync(plate(old.id)))
  const next = edit(3, 1)
  deepEqual(apply(next.key), [latest.key])
  assert(existsSync(plate(latest.id)))
  equal(db.get('SELECT COUNT(*) n FROM edit_outputs').n, 2)
  deepEqual(db.all('PRAGMA foreign_key_check'), [])
})

test('rebuilding an unexported storyboard keeps edits, exports and other aspect ratios', (t) => {
  const { dir, db, file, make } = studio(t)
  db.run("INSERT INTO storyboards VALUES('first',5,'source','')")
  function edit(n, rev = 1) {
    const id = String(n).repeat(24)
    const folder = join(dir, 'drafts', id)
    mkdirSync(folder, { recursive: true })
    copyFileSync(file, join(folder, 'clean.mp4'))
    db.run("INSERT INTO drafts VALUES(?,'剪辑',?,1,1,'{}')", id, rev)
    db.run("INSERT INTO edit_outputs VALUES(?,'first',?,'local',?,'',?)", randomUUID(), n, id, n)
    return id
  }
  const old = edit(1), manual = edit(2, 2), linked = edit(3), tall = edit(4), current = edit(5)
  make(1, { draft: linked })
  sampleMedia(join(dir, 'drafts', tall, 'clean.mp4'), 'color=s=90x160:d=1:r=12')
  retainAssembly(db, dir, 'first', current)
  assert(!existsSync(join(dir, 'drafts', old)))
  deepEqual(db.all('SELECT id FROM drafts ORDER BY id').map((r) => r.id), [manual, linked, tall, current])
})
