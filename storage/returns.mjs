import { createHash, randomUUID } from 'node:crypto'
import {
  constants,
  createReadStream,
  existsSync,
  mkdirSync,
  realpathSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
} from 'node:fs'
import { copyFile } from 'node:fs/promises'
import { join, extname, dirname } from 'node:path'
import { check, getEpisode } from './storyboards.mjs'
import { accountRoot, inUse, manifests } from './retention.mjs'
import { transaction } from './database.mjs'
import { listConnections } from '../integrations/manage.mjs'

export function setDestination(db, { episode, path, remove = false }) {
  return transaction(db, () => {
    getEpisode(db, episode)
    check(typeof path === 'string' && typeof remove === 'boolean', '请选择已关联的 Concat 工程')
    const current = db.get('SELECT episode FROM concat_routes WHERE path=?', path)
    if (remove) {
      check(current?.episode === episode, '回传关联已变更，请刷新', 409)
      db.run('DELETE FROM concat_routes WHERE path=?', path)
    } else {
      check(
        listConnections(db).some((c) => c.kind === 'concat' && c.path === path && c.available),
        '工程未关联或不可用',
      )
      check(!current, '这个工程已绑定制作项目，请先解除回传', 409)
      db.run('INSERT INTO concat_routes(path,episode) VALUES(?,?)', path, episode)
    }
    return { episode }
  })
}

const names = (row) => [row.video, row.subtitles, row.cover]
function stored(root, name) {
  if (!/^[a-f0-9]{64}\.(mp4|mov|webm|srt|png|jpg|jpeg)$/.test(name)) return
  const path = join(root, name)
  if (existsSync(path) && realpathSync(path) === path && statSync(path).isFile()) return path
}
export function received(db, root, item) {
  const row = db.get(
    'SELECT v.* FROM return_receipts r JOIN return_versions v ON r.version=v.id WHERE r.source=? AND r.stamp=?',
    item.source,
    item.stamp,
  )
  return !!row && names(row).every((n) => !n || stored(root, n))
}

async function stage(file, root, signal) {
  const temp = join(root, '.incoming-' + randomUUID())
  try {
    if (realpathSync(file.path) !== file.path) throw Error()
    await copyFile(file.path, temp, constants.COPYFILE_FICLONE | constants.COPYFILE_EXCL)
    const hash = createHash('sha256')
    for await (const block of createReadStream(temp, { signal })) hash.update(block)
    return { temp, name: hash.digest('hex') + extname(file.path).toLowerCase() }
  } catch (err) {
    rmSync(temp, { force: true })
    throw err
  }
}

// Probe the private copy. A filename being overwritten must never change a reviewed version.
export async function snapshot(db, root, item, signal, probe, stillCurrent) {
  mkdirSync(root, { recursive: true, mode: 0o700 })
  if (realpathSync(root) !== root) throw Error()
  const staged = []
  try {
    for (const file of item.files) {
      signal.throwIfAborted()
      if (file && (!file.info.size || (file === item.files[1] && file.info.size > 4 * 1024 * 1024)))
        throw Error()
      staged.push(file ? await stage(file, root, signal) : null)
    }
    const [video, subtitles, cover] = staged.map((s) => s?.name || '')
    signal.throwIfAborted()
    const previous = db.get('SELECT info FROM return_versions WHERE video=? LIMIT 1', video)
    const info =
      previous?.info || JSON.stringify(await probe(staged[0].temp, signal, video.endsWith('.webm')))
    signal.throwIfAborted()
    if (!stillCurrent() || realpathSync(root) !== root) return
    const published = transaction(db, () => {
      for (const f of staged) {
        if (!f || stored(root, f.name)) continue
        renameSync(f.temp, join(root, f.name))
      }
      const { episode, kind, source, stamp, output = null, revision = null, project = null, title } = item
      let id = db.get(
        'SELECT id FROM return_versions WHERE episode=? AND video=? AND subtitles=? AND cover=?',
        episode,
        video,
        subtitles,
        cover,
      )?.id
      if (!id) {
        const last = db.get(
          'SELECT number,updated FROM return_versions WHERE episode=? ORDER BY number DESC LIMIT 1',
          episode,
        )
        id = item.legacy?.version
        if (!id || db.get('SELECT 1 FROM return_versions WHERE id=?', id)) id = randomUUID()
        db.insert('return_versions', {
          id,
          episode,
          number: (last?.number || 0) + 1,
          title,
          updated: Math.max(item.updated, (last?.updated || 0) + 1),
          kind,
          project,
          output,
          revision,
          video,
          subtitles,
          cover,
          info: JSON.stringify({ ...JSON.parse(info), legacyId: item.legacy?.videoId }),
        })
      }
      db.run(
        'INSERT OR REPLACE INTO return_receipts(source,stamp,version,kind,output) VALUES(?,?,?,?,?)',
        source,
        stamp,
        id,
        kind,
        output,
      )
      return id
    })
    try {
      retireReturns(db, dirname(root), published)
    } catch {
      console.warn('新回传已保存，旧回传未能全部清理。')
    }
  } finally {
    for (const file of staged) if (file) rmSync(file.temp, { force: true })
  }
}

export function loadReturns(db, dir, add, projects, versions, warnings) {
  const root = join(dir, 'returns')
  const bound = new Map(db.all('SELECT id,project FROM episodes').map((e) => [e.id, e.project]))
  for (const row of db.all('SELECT * FROM return_versions ORDER BY updated DESC')) {
    try {
      const [video, sub, image] = names(row).map((name) => {
        if (!name) return
        const path = stored(root, name)
        if (!path) throw Error()
        return path
      })
      const { legacyId, ...info } = JSON.parse(row.info)
      const v = {
        ...info,
        key: row.id,
        updated: row.updated,
        title: row.title,
        episodeId: row.episode,
        returned: true,
        format: extname(video).slice(1),
        kind: row.kind,
        number: row.number,
        revision: row.revision,
        output: row.output,
        url: add(video, legacyId),
        srt: sub ? add(sub) : null,
        cover: image ? add(image) : null,
        cues: sub ? readFileSync(sub, 'utf8') : '',
      }
      const p =
        row.project && bound.get(row.episode) === row.project && projects.find((x) => x.id === row.project)
      if (p) p.exports.push(v)
      else versions.push(v)
    } catch {
      warnings.push('回传文件缺失或不可读，请检查账号存储和备份。')
    }
  }
  for (const p of projects) p.exports.sort((a, b) => b.updated - a.updated)
}

// Each live external path keeps its own receipt. Only retire displaced private
// copies, never the editor's project, an independent output or a shared blob.
export function retireReturns(db, dir, key) {
  const current = db.get('SELECT * FROM return_versions WHERE id=?', key)
  if (!current) return
  dir = accountRoot(db, dir)
  const root = join(dir, 'returns')
  if (!names(current).every((name) => !name || stored(root, name))) return
  const info = JSON.parse(current.info)
  const sources = new Set(manifests(dir).map((r) => r.meta.source))
  const unused = transaction(db, () => {
    const garbage = new Set()
    const older = db.all(`SELECT * FROM return_versions v WHERE episode=? AND kind=? AND number<?
      AND NOT EXISTS(SELECT 1 FROM return_receipts WHERE version=v.id)`,
      current.episode, current.kind, current.number)
    for (const row of older) {
      const prior = JSON.parse(row.info)
      if (sources.has(row.id) || prior.width !== info.width || prior.height !== info.height ||
          extname(row.video) !== extname(current.video)) continue
      const video = stored(root, row.video)
      if (!video) continue
      const media = prior.legacyId || createHash('sha256')
        .update(video + statSync(video).mtimeMs).digest('hex').slice(0, 24)
      if (inUse(db, row.id, media, current.id)) continue
      db.run('DELETE FROM return_versions WHERE id=?', row.id)
      for (const name of names(row)) if (name) garbage.add(name)
    }
    return [...garbage].filter((name) =>
      !db.get('SELECT 1 FROM return_versions WHERE video=? OR subtitles=? OR cover=?', name, name, name))
  })
  for (const name of unused) {
    const file = stored(root, name)
    if (file) rmSync(file)
  }
}
