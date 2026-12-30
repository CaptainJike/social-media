import { randomUUID, createHash } from 'node:crypto'
import {
  existsSync, lstatSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync,
} from 'node:fs'
import { join } from 'node:path'
import { inspectFile } from '../modules/editor/probe.mjs'
import { transaction } from './database.mjs'

const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/
const draftId = /^[a-f0-9]{24}$/
const generated = /^(render\.json|preview\.(mp4|srt|csv|json)|cover\.(png|jpg)|card[0-7]\.png)$/

// A new export has its own review identity. Never transfer an approval or upload selection.
export function inUse(db, key, media, replacement) {
  const approved = (id) =>
    db.get('SELECT result FROM reviews WHERE version=? ORDER BY position LIMIT 1', id)?.result === '通过'
  return (
    db.get('SELECT 1 FROM publications WHERE version=?', key) ||
    db.get('SELECT 1 FROM douyin_drafts WHERE version=?', key) ||
    db.get('SELECT 1 FROM douyin_selections WHERE version=?', key) ||
    db.get('SELECT 1 FROM storyboard_shots WHERE asset=?', media) ||
    (approved(key) && !approved(replacement))
  )
}

export function accountRoot(db, dir) {
  const root = realpathSync(dir)
  const file = db.all('PRAGMA database_list').find((r) => r.name === 'main')?.file
  if (!file || realpathSync(file) !== join(root, 'studio.sqlite')) throw Error('账号数据目录不匹配')
  return root
}

export function manifests(dir) {
  const root = join(dir, 'renders')
  if (!existsSync(root)) return []
  if (realpathSync(root) !== root) throw Error('成片目录不在账号内')
  const rows = []
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    if (!uuid.test(entry.name) || !entry.isDirectory()) continue
    const path = join(root, entry.name)
    const file = join(path, 'render.json')
    if (!lstatSync(file).isFile()) throw Error('成片清单不可用')
    const meta = JSON.parse(readFileSync(file, 'utf8'))
    rows.push({ key: entry.name, path, meta })
  }
  return rows
}

function output(row, probes) {
  const { path, meta } = row
  const hud = meta.type === 'captions'
  if (hud ? typeof meta.draft !== 'string' || !draftId.test(meta.draft)
    : !Array.isArray(meta.cards) || !meta.source || meta.draft) return
  if (!Number.isSafeInteger(meta.created)) return
  const files = readdirSync(path, { withFileTypes: true })
  if (files.some((f) => !f.isFile() || !generated.test(f.name))) return
  if (hud && ['srt', 'csv', 'json'].some((ext) => !existsSync(join(path, 'preview.' + ext)))) return
  const video = join(path, 'preview.mp4')
  const stat = lstatSync(video, { throwIfNoEntry: false })
  if (!stat?.isFile()) return
  const info = inspectFile(probes, video, stat)
  if (!(info.width && info.height && info.duration > 0 && info.frames > 0)) return
  const media = createHash('sha256')
    .update([video, stat.size, stat.mtimeMs, stat.ctimeMs].join('|')).digest('hex').slice(0, 24)
  return { media, group: [hud, info.width, info.height].join('/') }
}

// Retire only generated clean plates superseded by a newer storyboard. A hand-edited
// draft newer than the exported revision, a standalone draft or a shared input stays.
function retireDraft(db, dir, rows, id, revision, episode, draft, move) {
  if (!id || !draft || id === draft || !draftId.test(id) || rows.some((r) => r.meta.draft === id)) return
  const edits = db.all('SELECT * FROM edit_outputs WHERE target=?', id)
  const previous = edits[0]
  if (edits.length !== 1 || previous.kind !== 'local' || previous.episode !== episode) return
  const next = db.get("SELECT * FROM edit_outputs WHERE target=? AND kind='local' AND episode=?",
    draft, episode)
  if (!next || next.revision <= previous.revision) return
  if (db.get('SELECT rev FROM drafts WHERE id=?', id)?.rev !== revision) return
  const plate = join(dir, 'drafts', id)
  const fresh = join(dir, 'drafts', draft, 'clean.mp4')
  if (realpathSync(fresh) !== fresh || !lstatSync(fresh).isFile() ||
      !db.get('SELECT 1 FROM drafts WHERE id=?', draft)) return
  if (realpathSync(plate) !== plate || readdirSync(plate).join() !== 'clean.mp4' ||
      !lstatSync(join(plate, 'clean.mp4')).isFile()) return
  move(plate)
  db.run('DELETE FROM edit_outputs WHERE id=?', previous.id)
  db.run('DELETE FROM drafts WHERE id=?', id)
}

// Keep the previous files accessible on transaction failure. The temporary
// names are on the same filesystem and discarded immediately after commit.
function retireFiles(db, dir, action) {
  const moved = []
  function move(path) {
    const temp = join(dir, '.retire-' + randomUUID())
    renameSync(path, temp)
    moved.push({ path, temp })
  }
  try {
    transaction(db, () => action(move))
  } catch (error) {
    for (const { path, temp } of moved.reverse()) renameSync(temp, path)
    throw error
  }
  for (const { temp } of moved) rmSync(temp, { recursive: true })
  return moved.length > 0
}

// A storyboard can be rebuilt several times before its first subtitle export.
// Only an untouched local draft (revision 1) without an export is replaceable.
export function retainAssembly(db, dir, episode, draft, probes = new Map()) {
  if (!draftId.test(draft)) return
  dir = accountRoot(db, dir)
  const prior = db.all(`SELECT old.target FROM edit_outputs old JOIN edit_outputs fresh
      ON fresh.episode=old.episode AND fresh.kind=old.kind AND fresh.revision>old.revision
      JOIN drafts d ON d.id=old.target WHERE fresh.episode=? AND fresh.target=?
      AND fresh.kind='local' AND d.rev=1`, episode, draft)
  if (!prior.length) return
  const rows = manifests(dir)
  function dimensions(id) {
    if (!draftId.test(id)) return
    const file = join(dir, 'drafts', id, 'clean.mp4')
    if (!existsSync(file) || realpathSync(file) !== file || !lstatSync(file).isFile()) return
    const info = inspectFile(probes, file, lstatSync(file))
    if (info.frames > 0 && info.width && info.height) return info.width + 'x' + info.height
  }
  const shape = dimensions(draft)
  if (!shape) return
  for (const { target } of prior) {
    if (dimensions(target) !== shape) continue
    retireFiles(db, dir, (move) => retireDraft(db, dir, rows, target, 1, episode, draft, move))
  }
}

// Called only after publication of a complete render. Never prune on library reads.
export function retainLatest(db, dir, key, probes = new Map()) {
  if (!uuid.test(key)) return []
  dir = accountRoot(db, dir)
  const rows = manifests(dir)
  const current = rows.find((r) => r.key === key)
  if (!current) return []
  const owners = new Map(db.all('SELECT * FROM version_owners').map((r) => [r.version, r.episode]))
  for (const row of rows) row.episode = row.meta.episode || owners.get(row.key)
  if (current.episode && !db.get('SELECT 1 FROM episodes WHERE id=?', current.episode)) return []
  const fresh = output(current, probes)
  if (!fresh || (!current.episode && !current.meta.draft)) return []
  const used = new Set(rows.map((r) => r.meta.source))
  const older = rows.filter((r) =>
    r.meta.created < current.meta.created && r.episode === current.episode &&
    (current.episode || r.meta.draft === current.meta.draft) &&
    !used.has(r.key) &&
    (r.meta.type === 'captions' || r.meta.type === 'cards' || r.meta.project || uuid.test(r.meta.source)))
  const removed = []
  for (const old of older) {
    const prior = output(old, probes)
    if (prior?.group !== fresh.group) continue
    const retired = retireFiles(db, dir, (move) => {
      if (inUse(db, old.key, prior.media, key)) return
      move(old.path)
      db.run('DELETE FROM version_owners WHERE version=?', old.key)
      const remaining = rows.filter((r) => r !== old && !removed.includes(r.key))
      retireDraft(db, dir, remaining, old.meta.draft, old.meta.revision, current.episode, current.meta.draft, move)
    })
    if (retired) removed.push(old.key)
  }
  // Replacing a card can release its old caption source. Revisit the latest
  // caption export only when it is the new card's actual input.
  if (removed.length && current.meta.type === 'cards') {
    const input = rows.find((r) => r.key === current.meta.source)
    if (input?.meta.type === 'captions' && input.episode === current.episode)
      removed.push(...retainLatest(db, dir, input.key, probes))
  }
  return removed
}
