import { resolve, join, sep, extname, basename } from 'node:path'
import { readFileSync } from 'node:fs'
export function scanOpenTV(
  folder,
  { local, add, entries, inspect, files, projects, warnings, digest, legacyName, managed },
) {
  for (const dir of folder ? entries(folder) : []) {
    if (!dir.isDirectory() || dir.name.startsWith('.')) continue
    const path = resolve(folder, dir.name)
    const meta = local(join(path, 'project.json'))
    if (!meta) continue
    try {
      const p = JSON.parse(readFileSync(meta, 'utf8'))
      const c = p.canvases.find((x) => x.id === p.activeCanvasId) || p.canvases[0]
      const doc = local(resolve(path, c.file))
      if (!doc?.startsWith(path + sep) || !p.id || !c.id) throw Error('invalid canvas')
      const canvas = JSON.parse(readFileSync(doc, 'utf8'))
      const nodes = canvas.nodes.map(({ id, type, data }) => {
        const a = data.outputAssets?.[0]
        const ref = a?.relativePath && local(resolve(path, a.relativePath))
        const media =
          ref?.startsWith(join(path, 'assets') + sep) &&
          /\.(wav|mp3|mp4|png|jpg|jpeg|webp|m4a)$/i.test(ref)
            ? add(ref)
            : null
        return {
          id,
          type,
          label: data.label,
          status: data.status,
          model: data.model,
          duration: a?.durationSec,
          media,
          takes: data.takeHistory?.length || 0,
        }
      })
      const exports = []
      const out = managed?.has(p.id) ? null : local(join(path, '导出'))
      for (const f of out?.startsWith(path + sep) ? entries(out) : []) {
        if (!f.isFile() || !/\.mp4$/i.test(f.name)) continue
        const file = join(out, f.name),
          prefix = file.slice(0, -4)
        const info = inspect(file),
          url = add(file, info.key)
        const srt = add(prefix + '.srt')
        const cover = ['-封面.png', '-封面.jpg', '.png', '.jpg']
          .map((ext) => add(prefix + ext))
          .find(Boolean)
        const cues = srt ? readFileSync(files.get(srt.split('/').pop()), 'utf8') : ''
        exports.push({
          ...info,
          key: digest(JSON.stringify([info.key, srt, cover])),
          title: basename(prefix),
          url,
          srt,
          cues,
          cover,
        })
      }
      const orders = (p.videoOrders || []).map((x) => ({
        id: x.taskId,
        node: x.nodeId,
        model: x.take?.modelId,
        status: x.status,
        created: x.take?.createdAt,
      }))
      projects.push({
        id: p.id,
        name: !legacyName ? p.name : p.name.replace(/^MoliCat\s*·\s*/, ''),
        folder: dir.name,
        canvas: c.id,
        nodes,
        orders,
        updated: p.updatedAt,
        edges: canvas.edges.length,
        exports: exports.sort((a, b) => b.updated - a.updated),
      })
    } catch {
      warnings.push(dir.name + ' 的画布读取失败，请检查项目文件。')
    }
  }
}
