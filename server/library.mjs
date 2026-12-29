import { loadReturns } from '../storage/returns.mjs'
import { scanOpenTV } from '../integrations/opentv/index.mjs'
import { readFileSync, realpathSync, statSync, lstatSync, readdirSync, existsSync } from 'node:fs'
import { join, resolve, sep, extname, basename, dirname, normalize } from 'node:path'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { savedMedia } from '../modules/extraction/media-parser.mjs'

const digest = (value) => createHash('sha256').update(value).digest('hex').slice(0, 24)
const probes = new Map()
function inspect(path) {
  const s = statSync(path)
  const key = digest([path, s.size, s.mtimeMs, s.ctimeMs].join('|'))
  if (probes.has(key)) return probes.get(key)
  let info = { key, updated: s.mtimeMs, size: s.size }
  try {
    const { streams, format } = JSON.parse(
      execFileSync(
        'ffprobe',
        [
          '-v',
          'error',
          '-protocol_whitelist',
          'file',
          '-f',
          'mov',
          '-show_entries',
          'stream=codec_type,width,height,avg_frame_rate,nb_frames:format=duration',
          '-of',
          'json',
          path,
        ],
        { timeout: 4000, stdio: ['ignore', 'pipe', 'pipe'] },
      ),
    )
    const v = streams.find((x) => x.codec_type === 'video')
    const [a, b] = v.avg_frame_rate.split('/').map(Number)
    Object.assign(info, {
      width: v.width,
      height: v.height,
      fps: b ? +(a / b).toFixed(3) : null,
      duration: +format.duration,
      frames: Number(v.nb_frames),
      audio: streams.some((x) => x.codec_type === 'audio'),
    })
  } catch {
    info.warning = '无法读取规格，请核对文件及 FFprobe。'
  }
  probes.set(key, info)
  return info
}
function entries(dir) {
  return existsSync(dir) ? readdirSync(dir, { withFileTypes: true }) : []
}
export function loadLibrary(root, dir, database, account) {
  const files = new Map(),
    projects = [],
    captionVersions = [],
    warnings = []
  const base = realpathSync(root)
  if (dir && existsSync(dir)) dir = realpathSync(dir)
  const external = database?.prepare("SELECT path FROM connections WHERE kind='opentv'").get()?.path
  const folder = external || (!account?.id && join(base, 'OpenTV'))
  let linkedFolder = null
  if (folder) {
    try {
      if (realpathSync(folder) === folder && statSync(folder).isDirectory()) linkedFolder = folder
    } catch {
      // A moved external project must not block access to the local library.
      linkedFolder = null
    }
  }
  if (external && !linkedFolder) warnings.push('外部 OpenTV 工程目录不可用，请重新关联')
  function local(path) {
    if (!existsSync(path)) return null
    const file = realpathSync(path)
    if (
      file !== path ||
      (!file.startsWith(base + sep) && !(linkedFolder && file.startsWith(linkedFolder + sep)))
    )
      return null
    return file
  }
  function add(path, id) {
    const file = local(path)
    if (!file || !statSync(file).isFile()) return null
    id ||= digest(file + statSync(file).mtimeMs)
    files.set(id, file)
    return '/media/' + id
  }
  const markers = new Set(
    (database?.prepare('SELECT DISTINCT asset FROM production_markers').all() || []).map(
      (x) => x.asset,
    ),
  )
  const sources = new Map()
  for (const r of database?.prepare('SELECT * FROM asset_sources ORDER BY source').all() || []) {
    if (!sources.has(r.asset)) sources.set(r.asset, [])
    sources.get(r.asset).push(r)
  }
  const faceInfo = new Map()
  for (const f of database?.prepare('SELECT * FROM face_parts').all() || []) {
    for (const id of [f.full, f.layer]) {
      if (!faceInfo.has(id)) faceInfo.set(id, [])
      faceInfo.get(id).push(f)
    }
  }
  // Recheck the directory chain on each scan, but only once per shared folder.
  const folders = new Map()
  function assetSize(path, id) {
    const parent = dirname(path)
    if (!folders.has(parent))
      folders.set(
        parent,
        parent === base || (parent.startsWith(base + sep) && local(parent) === parent),
      )
    if (!folders.get(parent)) return null
    const stat = lstatSync(path, { throwIfNoEntry: false })
    if (!stat?.isFile()) return null
    files.set(id, path)
    return stat.size
  }
  const assets = (
    database
      ?.prepare('SELECT id,title,description AS desc,type,path FROM assets ORDER BY created DESC')
      .all() || []
  )
    .map(({ path, ...row }) => {
      const labels = sources.get(row.id) || []
      const collections = [
        ...new Set(
          labels
            .filter((x) => ['collection', 'production'].includes(x.usage))
            .map((x) => x.purpose),
        ),
      ]
      const categories = [...new Set(labels.map((x) => x.category))]
      const original = labels.find((x) => x.usage === 'production')
      if (original) {
        const group = basename(dirname(original.source))
        if (/^v\d+[-_]/.test(group) || /^(SKILL|README|LICENSE)$/i.test(row.title))
          row.title = group + ' · ' + row.title
      }
      const file = join(base, path)
      const bytes = assetSize(file, row.id)
      return {
        ...row,
        hasMarkers: markers.has(row.id),
        url: bytes == null ? null : '/media/' + row.id,
        format: extname(path).slice(1),
        bytes: bytes ?? 0,
        usage: labels.find((entry) => entry.usage !== 'collection')?.usage || labels[0]?.usage,
        collections,
        categories,
        aliases: labels.map((x) =>
          ['collection', 'production'].includes(x.usage) ? basename(x.source) : x.purpose,
        ),
        parts: faceInfo.get(row.id) || [],
      }
    })
    .filter((x) => x.url)
  // Resolve document links only against files already granted to this account.
  const bySource = new Map(),
    byAsset = new Map()
  for (const asset of assets) {
    for (const label of sources.get(asset.id) || []) bySource.set(label.source, asset.id)
    byAsset.set(files.get(asset.id).slice(base.length + 1), asset.id)
  }
  for (const asset of assets) {
    if (asset.format !== 'md' || asset.bytes > 512 * 1024) continue
    const doc = (sources.get(asset.id) || []).find((x) => x.usage === 'production')
    if (!doc) continue
    const linked = new Set()
    for (const [, href] of readFileSync(files.get(asset.id), 'utf8').matchAll(
      /\]\(([^)#]+)(?:#.*?)?\)/g,
    )) {
      const relative = normalize(join(dirname(doc.source), href))
      const localKey = relative.match(/(?:^|\/)data\/accounts\/[0-9a-f-]{36}\/(.*)$/)?.[1]
      const id = bySource.get(relative) || byAsset.get(localKey)
      if (id && id !== asset.id) linked.add(id)
    }
    asset.related = [...linked]
  }
  if (dir) {
    const repaired = local(join(dir, 'hailuo'))
    const plates = []
    if (repaired && repaired === join(realpathSync(dir), 'hailuo')) {
      for (const d of entries(repaired)) {
        if (!d.isDirectory() || !/^[a-f0-9]{24}$/.test(d.name)) continue
        const folder = join(repaired, d.name),
          video = join(folder, 'clean.mp4'),
          meta = join(folder, 'source.json')
        if (local(video) !== video || local(meta) !== meta) continue
        try {
          const { name, created, duration, frames, audio } = JSON.parse(readFileSync(meta, 'utf8'))
          if (typeof name !== 'string' || !Number.isFinite(duration) || !Number.isFinite(created))
            throw Error()
          const id = 'h3-' + d.name
          const url = add(video, id)
          if (url)
            plates.push({
              id,
              url,
              created,
              duration,
              frames,
              audio,
              type: 'video',
              preset: 'moli-hailuo',
              title: name.replace(/(?:-原片)?[.]mp4$/i, '') + '-母图修复版',
              desc: '海螺 H3 · 母图对齐 · 768 × 1344',
            })
        } catch {
          warnings.push('一条海螺修复记录无法读取，请检查 data/hailuo 下的来源文件。')
        }
      }
    }
    assets.push(...plates.sort((a, b) => b.created - a.created))
    for (const item of savedMedia(dir)) {
      if (add(join(dir, 'imports', item.sha256, 'video.mp4'), item.id)) assets.push(item)
    }
  }
  try {
    scanOpenTV(linkedFolder, {
      local,
      add,
      entries,
      inspect,
      files,
      projects,
      warnings,
      digest,
      managed:
        account?.id && database
          ? new Set(
              database
                .prepare('SELECT project FROM episodes WHERE project IS NOT NULL')
                .all()
                .map((x) => x.project),
            )
          : null,
      legacyName: account?.preset === 'molicat',
    })
  } catch {
    warnings.push('无法读取外部 OpenTV 工程，请检查目录和权限')
  }
  const boards = []
  if (database && dir) {
    for (const row of database
      .prepare(
        "SELECT id,episode,target FROM edit_outputs WHERE kind='opentv' ORDER BY created DESC",
      )
      .all()) {
      if (!/^[a-f0-9-]{36}$/.test(row.id)) continue
      const home = local(join(dir, 'edits', row.id))
      if (!home) continue
      const generated = []
      scanOpenTV(home, {
        local,
        add,
        entries,
        inspect,
        files,
        projects: generated,
        warnings,
        digest,
      })
      const project = generated.find((p) => p.folder === row.target)
      if (project) boards.push({ ...project, episode: row.episode })
    }
  }
  const owners = new Map(
    (database?.prepare('SELECT * FROM version_owners').all() || []).map((v) => [
      v.version,
      v.episode,
    ]),
  )
  if (dir)
    for (const item of entries(join(dir, 'renders'))) {
      if (!item.isDirectory() || !/^[a-f0-9-]{36}$/.test(item.name)) continue
      try {
        const folder = join(dir, 'renders', item.name)
        const meta = JSON.parse(readFileSync(local(join(folder, 'render.json')), 'utf8'))
        const p = projects.find((x) => x.id === meta.project)
        const hud = meta.type === 'captions'
        if (!p && !hud && !meta.episode) continue
        const path = local(join(folder, 'preview.mp4'))
        const info = inspect(path),
          url = add(path, info.key),
          srt = add(join(folder, 'preview.srt'))
        const cover = add(join(folder, 'cover.png')) || add(join(folder, 'cover.jpg'))
        const cues = srt ? readFileSync(files.get(srt.split('/').pop()), 'utf8') : ''
        const title =
          (hud ? meta.name + ' · HUD · ' : '本地合成 · ') +
          new Date(meta.created)
            .toLocaleString('zh-CN', {
              month: '2-digit',
              day: '2-digit',
              hour: '2-digit',
              minute: '2-digit',
              second: '2-digit',
              hour12: false,
            })
            .replaceAll('/', '-')
            .replaceAll(':', '.')
        const version = {
          ...info,
          key: item.name,
          title,
          url,
          srt,
          cues,
          cover,
          local: true,
          cards: meta.cards,
          source: meta.source,
          burned: hud ? !!cues.trim() : !!meta.burned,
          csv: add(join(folder, 'preview.csv')),
        }
        if (hud || !p)
          captionVersions.push({
            ...version,
            episodeId: meta.episode || owners.get(item.name) || null,
            draft: meta.draft,
            revision: meta.revision,
          })
        else {
          p.exports.push(version)
          p.exports.sort((a, b) => b.updated - a.updated)
        }
      } catch {
        warnings.push('一个本地合成版本无法读取。')
      }
    }
  if (database && dir && account?.id)
    loadReturns(database, dir, add, projects, captionVersions, warnings)
  captionVersions.sort((a, b) => b.updated - a.updated)
  return { files, projects, assets, boards, warnings, captionVersions }
}
