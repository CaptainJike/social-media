import { DatabaseSync } from 'node:sqlite'
import { dirname, join, resolve, sep } from 'node:path'
import {
  cpSync,
  existsSync,
  readFileSync,
  writeFileSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  mkdirSync,
  openSync,
  readSync,
  closeSync,
} from 'node:fs'
import { createHash } from 'node:crypto'
import { pathToFileURL } from 'node:url'
import { deepStrictEqual } from 'node:assert'
import { schemaVersion } from '../storage/database.mjs'
import { registry } from '../storage/accounts.mjs'
import { defaultData } from '../server/main.mjs'

// Quiescent account snapshots include all durable media. No live WAL or transient job directories.
function manifest(dir) {
  const items = []
  for (const name of readdirSync(dir, { recursive: true, withFileTypes: true })) {
    if (name.isSymbolicLink()) throw Error('备份遇到外部链接')
    if (!name.isFile()) continue
    const f = join(name.parentPath, name.name),
      h = createHash('sha256'),
      buf = Buffer.alloc(1024 * 1024)
    const fd = openSync(f, 'r')
    try {
      let n
      while ((n = readSync(fd, buf, 0, buf.length, null))) h.update(buf.subarray(0, n))
    } finally {
      closeSync(fd)
    }
    items.push([f.slice(dir.length + 1), h.digest('hex')])
  }
  return items.sort(([a], [b]) => a.localeCompare(b))
}
function inspect(file) {
  const db = new DatabaseSync(file, { readOnly: true })
  try {
    if (db.prepare('PRAGMA user_version').get().user_version > schemaVersion)
      throw Error('备份数据库版本超出支持范围')
    if (
      db.prepare('PRAGMA integrity_check').get().integrity_check !== 'ok' ||
      db.prepare('PRAGMA foreign_key_check').get()
    )
      throw Error('备份数据库损坏')
  } finally {
    db.close()
  }
}
export function backup(directory, id, output) {
  const registryDb = registry(directory)
  try {
    const root = registryDb.root(id)
    const target = resolve(output)
    if (existsSync(target)) throw Error('目标目录已存在')
    mkdirSync(dirname(target), { recursive: true, mode: 0o700 })
    if ((realpathSync(dirname(target)) + sep).startsWith(realpathSync(directory) + sep))
      throw Error('备份必须保存在数据目录之外')
    const stage = mkdtempSync(join(dirname(target), '.backup-'))
    try {
      const dest = join(stage, 'files')
      mkdirSync(dest, { mode: 0o700 })
      const db = new DatabaseSync(join(root, 'studio.sqlite'), { readOnly: true })
      try {
        const version = db.prepare('PRAGMA data_version').get().data_version
        db.prepare('VACUUM INTO ?').run(join(dest, 'studio.sqlite'))
        for (const sub of [
          'assets',
          'drafts',
          'brand',
          'renders',
          'hailuo',
          'imports',
          'OpenTV',
          'edits',
          'returns',
        ]) {
          if (existsSync(join(root, sub)))
            cpSync(join(root, sub), join(dest, sub), {
              recursive: true,
              errorOnExist: true,
              force: false,
            })
        }
        if (db.prepare('PRAGMA data_version').get().data_version !== version)
          throw Error('备份过程中记录发生变化，请停止写入后重试')
      } finally {
        db.close()
      }
      inspect(join(dest, 'studio.sqlite'))
      const records = manifest(dest)
      writeFileSync(
        join(stage, 'manifest.json'),
        JSON.stringify({ version: 1, account: registryDb.find(id), records }),
        { mode: 0o600 },
      )
      renameSync(stage, target)
      return records.length
    } finally {
      if (existsSync(stage)) rmSync(stage, { recursive: true, force: true })
    }
  } finally {
    registryDb.close()
  }
}
export function restore(directory, source) {
  const root = realpathSync(source)
  const { version, account, records } = JSON.parse(
    readFileSync(join(root, 'manifest.json'), 'utf8'),
  )
  const files = join(root, 'files')
  if (version !== 1 || realpathSync(files) !== files) throw Error('备份版本或来源无效')
  deepStrictEqual(manifest(files), records, '备份校验未通过')
  inspect(join(files, 'studio.sqlite'))
  const reg = registry(directory)
  try {
    return reg.create(
      account.name,
      (stage) => {
        // Restore into an empty, unpublished workspace, never overwrite an existing account.
        for (const entry of readdirSync(files))
          cpSync(join(files, entry), join(stage, entry), { recursive: true })
        deepStrictEqual(manifest(stage), records, '恢复内容不一致')
        const restored = new DatabaseSync(join(stage, 'studio.sqlite'))
        // Links and locks belong to the original machine. Reconnect externally after restoration.
        try {
          restored.exec('PRAGMA foreign_keys=ON; DELETE FROM connections')
          // Native timelines can contain absolute paths. Keep their files in the snapshot,
          // but rebuild links from the restored account instead of opening original media.
          if (
            restored
              .prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='edit_outputs'")
              .get()
          )
            restored.exec("DELETE FROM edit_outputs WHERE kind!='local'")
        } finally {
          restored.close()
        }
      },
      account.preset,
      true,
    )
  } finally {
    reg.close()
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [op, id, dest] = process.argv.slice(2)
  if (op === 'save' && dest) console.log('备份文件数', backup(defaultData, id, dest))
  else if (op === 'restore' && id) console.log('已恢复', restore(defaultData, id))
  else
    throw Error(
      '用法：npm run backup -- save <账号ID> <新目录> 或 npm run backup -- restore <备份目录>',
    )
}
