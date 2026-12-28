import { createHash } from 'node:crypto'
import { existsSync, readFileSync, realpathSync, readdirSync, statSync } from 'node:fs'
import { basename, dirname, join, resolve, extname } from 'node:path'
import { readOutputs } from '../storage/storyboards.mjs'

const hash = (value) => createHash('sha256').update(value).digest('hex')
const key = (value) => hash(value).slice(0, 24)
const entries = (dir) => readdirSync(dir, { withFileTypes: true })
function regular(path) {
  if (!existsSync(path) || realpathSync(path) !== path) return
  const info = statSync(path)
  if (info.isFile()) return { path, info }
}
function json(file) {
  if (!regular(file)) throw Error('工程文件不可用')
  return JSON.parse(readFileSync(file, 'utf8'))
}

// Match the old library's public review key on the first snapshot of a linked export.
function legacyId([video, sub, cover]) {
  const { path, info: s } = video
  const media = (f) => (f ? '/media/' + key(f.path + f.info.mtimeMs) : null)
  const videoId = key([path, s.size, s.mtimeMs, s.ctimeMs].join('|'))
  return { videoId, version: key(JSON.stringify([videoId, media(sub), media(cover)])) }
}
function candidate(route, path) {
  const video = regular(path)
  if (
    !video ||
    /^(?:\.|~)|[.-](?:tmp|part|partial|temp|incomplete)\.(mp4|mov|webm)$/i.test(basename(path))
  )
    return
  const prefix = path.slice(0, -extname(path).length)
  const files = [
    video,
    regular(prefix + '.srt'),
    ['-封面.png', '-封面.jpg', '.png', '.jpg', '.jpeg']
      .map((x) => regular(prefix + x))
      .find(Boolean),
  ]
  const stamp = hash(
    JSON.stringify(
      files.map((f) => {
        if (!f) return null
        const { dev, ino, size, mtimeMs, ctimeMs } = f.info
        return [f.path, dev, ino, size, mtimeMs, ctimeMs]
      }),
    ),
  )
  return {
    ...route,
    files,
    stamp,
    title: basename(prefix),
    source: hash(JSON.stringify([route.kind, path])),
    updated: Math.max(...files.filter(Boolean).map((f) => f.info.mtimeMs)),
    legacy: route.project && basename(dirname(path)) === '导出' ? legacyId(files) : null,
  }
}

function exportsIn(route) {
  const { folder, kind } = route
  if (!folder || realpathSync(folder) !== folder) throw Error('工程目录不可用')
  const paths = new Set()
  const addVideos = (dir) => {
    for (const f of entries(dir))
      if (f.isFile() && (kind === 'concat' ? /\.(mp4|mov|webm)$/i : /\.mp4$/i).test(f.name))
        paths.add(join(dir, f.name))
  }
  for (const f of entries(folder)) {
    if (f.isDirectory() && /^(导出|exports)$/i.test(f.name)) addVideos(join(folder, f.name))
  }
  if (kind === 'concat') {
    const doc = json(join(folder, 'project.concat'))
    if (!doc['concat-project'] || !doc.lanes) throw Error('无效时间线')
    addVideos(folder)
    // Concat defaults to the project root. Never count a media-bin input as an export.
    const inputs = new Set()
    for (const m of Object.values(doc.media || {})) {
      if (typeof m?.path !== 'string') continue
      const file = resolve(folder, m.path)
      inputs.add(file.normalize().toLowerCase())
    }
    for (const path of paths) if (inputs.has(path.normalize().toLowerCase())) paths.delete(path)
  } else {
    const { id } = json(join(folder, 'project.json'))
    if (!id || (route.project && route.project !== id)) throw Error('画布标识不匹配')
    const index = join(folder, 'assets-index.json')
    if (regular(index)) {
      for (const [path, meta] of Object.entries(json(index))) {
        if (
          /^assets\/videos\/[^/\\]+\.mp4$/i.test(path) &&
          (!meta?.projectId || meta.projectId === id) &&
          (!meta?.relativePath || meta.relativePath === path) &&
          (meta?.category === 'final' || meta?.role === 'final')
        )
          paths.add(join(folder, path))
      }
    }
  }
  return [...paths].map((path) => candidate(route, path)).filter(Boolean)
}

// Only registered roots and validated, account-owned edit outputs are eligible.
// Never infer ownership from project names, filenames or the active UI tab.
export function discover(db, dir) {
  const routes = [],
    issues = new Set(),
    items = []
  for (const { episode } of db
    .prepare("SELECT DISTINCT episode FROM edit_outputs WHERE kind IN ('opentv','concat')")
    .all()) {
    for (const row of readOutputs(db, dir, episode)) {
      if (row.kind === 'local') continue
      routes.push({
        episode,
        kind: row.kind,
        folder: row.folder,
        output: row.id,
        revision: row.revision,
      })
    }
  }
  for (const { episode, path } of db.prepare('SELECT episode,path FROM concat_routes').all())
    routes.push({ episode, kind: 'concat', folder: dirname(path) })
  const root = db.prepare("SELECT path FROM connections WHERE kind='opentv'").get()?.path
  const bound = db
    .prepare('SELECT id AS episode,project FROM episodes WHERE project IS NOT NULL')
    .all()
  if (root && bound.length) {
    const byId = new Map()
    try {
      if (realpathSync(root) !== root) throw Error()
      for (const entry of entries(root)) {
        if (!entry.isDirectory() || entry.name.startsWith('.')) continue
        const folder = join(root, entry.name)
        const file = join(folder, 'project.json')
        if (!regular(file)) continue
        try {
          const { id } = json(file)
          byId.set(id, byId.has(id) ? null : folder)
        } catch {
          /* A partially saved project is retried on the next scan. */
        }
      }
    } catch {
      /* Report missing or ambiguous bindings per episode below. */
    }
    for (const b of bound) routes.push({ ...b, kind: 'opentv', folder: byId.get(b.project) })
  }
  for (const route of routes) {
    try {
      items.push(...exportsIn(route))
    } catch {
      issues.add(route.episode)
    }
  }
  return {
    items: items.sort((a, b) => a.updated - b.updated || a.source.localeCompare(b.source)),
    issues,
  }
}
