import { DatabaseSync } from 'node:sqlite'
import { join, resolve, sep, basename, dirname, isAbsolute } from 'node:path'
import { realpathSync, statSync, readdirSync, existsSync, readFileSync } from 'node:fs'
import { transaction } from '../storage/database.mjs'
import { readConcat } from './concat/index.mjs'
import { defaults, validateSettings } from '../modules/topics/preferences.mjs'

function requireValue(ok, message, status = 400) {
  if (!ok) throw Object.assign(Error(message), { status })
}
export function preferences(db, account) {
  const { settings, revision } = db.prepare('SELECT * FROM preferences').get()
  return { options: { ...defaults(account.preset), ...JSON.parse(settings) }, revision }
}
export function savePreferences(db, account, action) {
  return transaction(db, () => {
    const prev = preferences(db, account)
    requireValue(action.revision === prev.revision, '设置已变动，请刷新后重试', 409)
    requireValue(
      action.options && typeof action.options === 'object' && !Array.isArray(action.options),
      '请核对设置',
    )
    const next = validateSettings({ ...prev.options, ...action.options })
    if (next.plateAsset)
      requireValue(
        db
          .prepare("SELECT 1 FROM assets WHERE id=? AND type='image' AND lower(path) LIKE '%.png'")
          .get(next.plateAsset),
        '请从本账号素材库选择 PNG 母图',
      )
    if (next.currency !== prev.options.currency)
      requireValue(
        !db
          .prepare(
            'SELECT 1 FROM fees UNION ALL SELECT 1 FROM topics UNION ALL SELECT 1 FROM episodes LIMIT 1',
          )
          .get(),
        '已有历史预算或账单，不能直接更改币种',
      )
    db.prepare('UPDATE preferences SET settings=?,revision=revision+1').run(JSON.stringify(next))
    return preferences(db, account)
  })
}

const overlaps = (a, b) => a === b || a.startsWith(b + sep) || b.startsWith(a + sep)
const scope = (kind, path) => (kind === 'concat' ? dirname(path) : path)
function checkFormat(kind, path) {
  if (kind === 'concat') {
    const meta = join(dirname(path), 'concat.json')
    if (realpathSync(meta) !== meta || !statSync(path).isFile()) return false
    return !!readConcat(path)
  }
  if (!statSync(path).isDirectory()) return false
  return readdirSync(path, { withFileTypes: true }).some((entry) => {
    if (!entry.isDirectory() || entry.name.startsWith('.')) return false
    const dir = join(path, entry.name),
      project = join(dir, 'project.json')
    if (!existsSync(project) || realpathSync(project) !== project) return false
    try {
      const data = JSON.parse(readFileSync(project, 'utf8'))
      const canvas = data.canvases.find((c) => c.id === data.activeCanvasId) || data.canvases[0]
      const file = resolve(dir, canvas.file)
      if (
        !(
          data.id &&
          data.name &&
          canvas.id &&
          file.startsWith(dir + sep) &&
          realpathSync(file) === file &&
          statSync(file).isFile()
        )
      )
        return false
      const doc = JSON.parse(readFileSync(file, 'utf8'))
      return Array.isArray(doc.nodes) && Array.isArray(doc.edges)
    } catch {
      return false
    }
  })
}
export function listConnections(db) {
  return db
    .prepare('SELECT kind,path FROM connections ORDER BY kind,path')
    .all()
    .map(({ kind, path }) => {
      let available = false
      try {
        available = realpathSync(path) === path && checkFormat(kind, path)
      } catch {
        available = false
      }
      return { kind, path, available, name: basename(scope(kind, path)) }
    })
}
// Serialize overlap checks across all accounts. Keep the original association until validation succeeds.
export function updateConnection(
  reg,
  account,
  db,
  { kind, path: input, previous, revision, op },
  cli = false,
) {
  requireValue(
    ['opentv', 'concat'].includes(kind) && ['check', 'add', 'replace', 'remove'].includes(op),
    '请选择有效的关联操作',
  )
  return reg.exclusive(() =>
    transaction(db, () => {
      const version = preferences(db, account).revision
      requireValue(cli || revision === version, '设置已变动，请刷新后重试', 409)
      const links = db.prepare('SELECT path FROM connections WHERE kind=?').all(kind)
      const modifying = op === 'remove' || op === 'replace'
      if (modifying)
        requireValue(
          links.some((r) => r.path === previous),
          '原关联不存在，请刷新',
          409,
        )
      let path
      if (op !== 'remove') {
        requireValue(
          typeof input === 'string' &&
            input.trim() &&
            input.length < 4096 &&
            (cli || isAbsolute(input)),
          '请输入本机工程的完整路径',
        )
        try {
          path = realpathSync(resolve(input))
          if (kind === 'concat' && statSync(path).isDirectory())
            path = realpathSync(join(path, 'project.concat'))
        } catch {
          requireValue(false, '未找到路径或没有读取权限')
        }
        const folder = scope(kind, path)
        requireValue(
          folder !== dirname(folder) && !overlaps(folder, reg.base),
          '外部工程须与工作台的私有数据分开存放',
        )
        for (const a of reg.list()) {
          if (a.id === account.id) continue
          const other = new DatabaseSync(join(reg.root(a.id), 'studio.sqlite'), { readOnly: true })
          try {
            const rows = other.prepare('SELECT kind,path FROM connections').all()
            requireValue(
              !rows.some((x) => overlaps(scope(x.kind, x.path), folder)),
              '该位置已归属其他账号，请先分开存放外部工程',
            )
          } finally {
            other.close()
          }
        }
        let ok = false
        try {
          ok = checkFormat(kind, path)
        } catch {
          ok = false
        }
        requireValue(
          ok,
          kind === 'opentv'
            ? '请选择包含 OpenTV 工程子目录和画布的父目录'
            : '请选择有效的 project.concat 及同目录的 concat.json',
        )
        if (op === 'check') return { valid: true, path }
        requireValue(
          !links.some((x) => x.path === path && x.path !== previous) || cli,
          '该工程已关联',
        )
        if (kind === 'opentv' && op === 'add')
          requireValue(!links.some((x) => x.path !== path), '此账号已有 OpenTV 关联，请使用更换')
      }
      if (modifying)
        db.prepare('DELETE FROM connections WHERE kind=? AND path=?').run(kind, previous)
      if (op !== 'remove')
        db.prepare('INSERT OR IGNORE INTO connections VALUES(?,?)').run(kind, path)
      db.exec('UPDATE preferences SET revision=revision+1')
      return { account: account.name, kind, connected: op !== 'remove' }
    }),
  )
}
