import { basename, dirname } from 'node:path'
import { realpathSync } from 'node:fs'
import { check } from '../../storage/storyboards.mjs'

// A separate local OpenTV project for this revision. No provider, generation or execution calls.
export async function createCanvas(plan, home, call) {
  const { project, canvas } = await call('opentv_create_project', {
    name: plan.title,
    kind: 'video',
    aspectRatio: { vertical: '9:16', horizontal: '16:9', square: '1:1', source: 'auto' }[
      plan.ratio
    ],
  })
  const folder = realpathSync(project.rootDir)
  check(
    dirname(folder) === home && /^[a-zA-Z0-9_-]+$/.test(basename(folder)),
    'OpenTV 未在新目录创建工程',
    422,
  )
  const ids = { projectId: project.id, canvasId: canvas.id }
  const files = new Map()
  const nodes = []
  for (const [i, s] of plan.shots.entries()) {
    const x = 80 + (i % 4) * 530,
      y = 80 + Math.floor(i / 4) * 1050
    const title = '镜头 ' + (i + 1) + ' · ' + s.start.toFixed(2) + '–' + s.end.toFixed(2) + ' 秒'
    const prompt =
      [s.visual, s.line && '台词　' + s.line, s.video && '素材入点　' + s.offset.toFixed(2) + ' 秒']
        .filter(Boolean)
        .join('\n') || title
    const text = await call('opentv_add_node', {
      ...ids,
      type: 'text',
      position: { x, y },
      label: title,
      prompt,
    })
    nodes.push(text.node.id)
    if (!s.file) continue
    const media = await call('opentv_import_asset', {
      ...ids,
      ...(files.has(s.file) ? { assetRelativePath: files.get(s.file) } : { sourcePath: s.file }),
      createNode: true,
      nodeLabel: '素材 · ' + (i + 1),
      position: { x, y: y + 450 },
    })
    files.set(s.file, media.asset.relativePath)
    nodes.push(media.node.id)
  }
  const saved = await call('opentv_get_canvas', ids)
  check(
    nodes.every((id) => saved.canvas.nodes.some((n) => n.id === id)),
    'OpenTV 画布未保存完整',
    422,
  )
  return basename(folder)
}
