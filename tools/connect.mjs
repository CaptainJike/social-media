import { pathToFileURL } from 'node:url'
import { defaultData } from '../server/main.mjs'
import { registry } from '../storage/accounts.mjs'
import { openDatabase } from '../storage/database.mjs'
import { updateConnection } from '../integrations/manage.mjs'

export function connect(directory, id, kind, input) {
  const reg = registry(directory)
  try {
    if (!id) return reg.list()
    const account = reg.find(id)
    if (!account || !input) throw Error('请提供已登记的账号 ID、工具名和工程位置')
    const db = openDatabase(reg.root(id))
    try {
      return updateConnection(reg, account, db, { kind, path: input, op: 'add' }, true)
    } finally {
      db.close()
    }
  } finally {
    reg.close()
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  console.log(connect(defaultData, ...process.argv.slice(2)))
