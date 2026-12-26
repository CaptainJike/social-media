import { readFileSync, realpathSync } from 'node:fs'
import { join, basename, dirname } from 'node:path'

export function readConcat(file) {
  if (
    realpathSync(file) !== file ||
    realpathSync(join(dirname(file), 'concat.json')) !== join(dirname(file), 'concat.json')
  )
    throw Error('关联路径已更改')
  if (basename(file) !== 'project.concat') throw Error('需要 Concat 工程文件')
  const meta = JSON.parse(readFileSync(join(dirname(file), 'concat.json'), 'utf8'))
  const data = JSON.parse(readFileSync(file, 'utf8'))
  if (!data['concat-project'] || !data.lanes || !meta.name) throw Error('无法读取 Concat 工程')
  return {
    name: meta.name,
    version: meta.concat,
    tracks: Object.keys(data.lanes).length,
    items: Object.keys(data.items || {}).length,
    width: meta.video?.width,
    height: meta.video?.height,
  }
}
export function concatProjects(db) {
  return db
    .prepare("SELECT path FROM connections WHERE kind='concat'")
    .all()
    .map(({ path }) => {
      try {
        return readConcat(path)
      } catch {
        return { unavailable: true, name: basename(dirname(path)) }
      }
    })
}
