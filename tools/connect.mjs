import { resolve, join, sep } from 'node:path'
import { realpathSync, statSync, readdirSync, existsSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { defaultData } from '../server/main.mjs'
import { registry } from '../storage/accounts.mjs'
import { openDatabase, transaction } from '../storage/database.mjs'
import { readConcat } from '../integrations/concat/index.mjs'

export function connect(directory, id, kind, input) {
  const reg = registry(directory)
  try {
    if (!id) return reg.list()
    if (!reg.find(id) || !['opentv', 'concat'].includes(kind) || !input)
      throw Error('请提供已登记的账号 ID、工具名和工程位置')
    let path = realpathSync(resolve(input))
    if (kind === 'concat') {
      if (statSync(path).isDirectory()) path = realpathSync(join(path, 'project.concat'))
      readConcat(path)
    } else if (
      !statSync(path).isDirectory() ||
      !readdirSync(path).some((x) => existsSync(join(path, x, 'project.json')))
    ) {
      throw Error('请选择包含 OpenTV 工程子目录的文件夹')
    }
    const overlaps = (a, b) => a === b || a.startsWith(b + sep) || b.startsWith(a + sep)
    if (overlaps(path, realpathSync(directory))) throw Error('外部工程须与工作台的私有数据分开存放')
    for (const row of reg.list()) {
      if (row.id === id) continue
      const other = openDatabase(reg.root(row.id))
      try {
        if (
          other
            .prepare('SELECT path FROM connections')
            .all()
            .some((link) => overlaps(link.path, path))
        )
          throw Error('该位置已归属其他账号，请先分开存放外部工程')
      } finally {
        other.close()
      }
    }
    const db = openDatabase(reg.root(id))
    try {
      return transaction(db, () => {
        if (
          kind === 'opentv' &&
          db.prepare("SELECT 1 FROM connections WHERE kind='opentv' AND path<>?").get(path)
        )
          throw Error('此账号已有 OpenTV 关联，禁止直接替换')
        db.prepare('INSERT OR IGNORE INTO connections VALUES(?,?)').run(kind, path)
        return { account: reg.find(id).name, kind, connected: true }
      })
    } finally {
      db.close()
    }
  } finally {
    reg.close()
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  console.log(connect(defaultData, ...process.argv.slice(2)))
