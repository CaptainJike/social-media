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
import { join, extname } from 'node:path'
import { check, getEpisode } from './storyboards.mjs'
import { transaction } from './database.mjs'
import { listConnections } from '../integrations/manage.mjs'

export function setDestination(db, { episode, path, remove = false }) {
  return transaction(db, () => {
    getEpisode(db, episode)
    check(typeof path === 'string' && typeof remove === 'boolean', '请选择已关联的 Concat 工程')
    const current = db.prepare('SELECT episode FROM concat_routes WHERE path=?').get(path)
    if (remove) {
      check(current?.episode === episode, '回传关联已变更，请刷新', 409)
      db.prepare('DELETE FROM concat_routes WHERE path=?').run(path)
    } else {
      check(
        listConnections(db).some((c) => c.kind === 'concat' && c.path === path && c.available),
        '工程未关联或不可用',
      )
      check(!current, '这个工程已绑定制作项目，请先解除回传', 409)
      db.prepare('INSERT INTO concat_routes(path,episode) VALUES(?,?)').run(path, episode)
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
  const row = db
    .prepare(
      'SELECT v.* FROM return_receipts r JOIN return_versions v ON r.version=v.id WHERE r.source=? AND r.stamp=?',
    )
    .get(item.source, item.stamp)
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
    const previous = db.prepare('SELECT info FROM return_versions WHERE video=? LIMIT 1').get(video)
    const info =
      previous?.info || JSON.stringify(await probe(staged[0].temp, signal, video.endsWith('.webm')))
    signal.throwIfAborted()
    if (!stillCurrent() || realpathSync(root) !== root) return
    transaction(db, () => {
      for (const f of staged) {
        if (!f || stored(root, f.name)) continue
        renameSync(f.temp, join(root, f.name))
      }
      const {
        episode,
        kind,
        source,
        stamp,
        output = null,
        revision = null,
        project = null,
        title,
      } = item
      let id = db
        .prepare(
          'SELECT id FROM return_versions WHERE episode=? AND video=? AND subtitles=? AND cover=?',
        )
        .get(episode, video, subtitles, cover)?.id
      if (!id) {
        const last = db
          .prepare(
            'SELECT number,updated FROM return_versions WHERE episode=? ORDER BY number DESC LIMIT 1',
          )
          .get(episode)
        id = item.legacy?.version
        if (!id || db.prepare('SELECT 1 FROM return_versions WHERE id=?').get(id)) id = randomUUID()
        db.prepare(
          'INSERT INTO return_versions(id,episode,number,title,updated,kind,project,output,revision,video,subtitles,cover,info) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)',
        ).run(
          id,
          episode,
          (last?.number || 0) + 1,
          title,
          Math.max(item.updated, (last?.updated || 0) + 1),
          kind,
          project,
          output,
          revision,
          video,
          subtitles,
          cover,
          JSON.stringify({ ...JSON.parse(info), legacyId: item.legacy?.videoId }),
        )
      }
      db.prepare(
        'INSERT OR REPLACE INTO return_receipts(source,stamp,version,kind,output) VALUES(?,?,?,?,?)',
      ).run(source, stamp, id, kind, output)
    })
  } finally {
    for (const file of staged) if (file) rmSync(file.temp, { force: true })
  }
}

export function loadReturns(db, dir, add, projects, versions, warnings) {
  const root = join(dir, 'returns')
  const bound = new Map(
    db
      .prepare('SELECT id,project FROM episodes')
      .all()
      .map((e) => [e.id, e.project]),
  )
  for (const row of db.prepare('SELECT * FROM return_versions ORDER BY updated DESC').all()) {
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
        row.project &&
        bound.get(row.episode) === row.project &&
        projects.find((x) => x.id === row.project)
      if (p) p.exports.push(v)
      else versions.push(v)
    } catch {
      warnings.push('回传文件缺失或不可读，请检查账号存储和备份。')
    }
  }
  for (const p of projects) p.exports.sort((a, b) => b.updated - a.updated)
}
