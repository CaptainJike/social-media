import {
  mkdtempSync,
  existsSync,
  realpathSync,
  readFileSync,
  readdirSync,
  statSync,
  copyFileSync,
  mkdirSync,
  rmSync,
  openSync,
  readSync,
  closeSync,
  constants,
} from 'node:fs'
import { join, extname, resolve, relative, dirname, sep } from 'node:path'
import { tmpdir } from 'node:os'
import { pathToFileURL } from 'node:url'
import { createHash } from 'node:crypto'
import { deepStrictEqual } from 'node:assert'
import { registry } from '../../storage/accounts.mjs'
import {
  transaction,
  referenceStore,
  readState,
  persistState,
  openDatabase,
} from '../../storage/database.mjs'
import { importDraft } from '../../storage/import-draft.mjs'
import { legacyAssets } from './legacy-assets.mjs'
import { loadLibrary } from '../../server/library.mjs'
import { readConcat } from '../../integrations/concat/index.mjs'
import { defaultData } from '../../server/main.mjs'

function sha(file) {
  const h = createHash('sha256'),
    buf = Buffer.alloc(1024 * 1024),
    fd = openSync(file, 'r')
  try {
    let n
    while ((n = readSync(fd, buf, 0, buf.length, null))) h.update(buf.subarray(0, n))
    return h.digest('hex')
  } finally {
    closeSync(fd)
  }
}
function walk(dir) {
  if (!existsSync(dir)) return []
  if (realpathSync(dir) !== dir) throw Error('迁移目录包含链接')
  return readdirSync(dir, { withFileTypes: true })
    .sort((a, b) => a.name.localeCompare(b.name))
    .flatMap((f) => {
      const file = join(dir, f.name)
      if (f.isSymbolicLink()) throw Error('迁移源包含未确认的链接')
      return f.isDirectory() ? walk(file) : f.isFile() && f.name !== '.DS_Store' ? [file] : []
    })
}
function snapshot(root) {
  const old = join(root, '工作台'),
    data = join(old, 'data'),
    drafts = join(old, 'pixverse-cleaner/.moli-drafts')
  const assets = legacyAssets(root).filter((x) => existsSync(x[4]))
  const links = walk(join(root, '创作稿')).filter(
    (f) => f.endsWith('/project.concat') && existsSync(join(dirname(f), 'concat.json')),
  )
  const protectedFiles = ['studio.json', 'breakdowns', 'renders', 'imports', 'hailuo']
  const files = protectedFiles.flatMap((name) =>
    name === 'studio.json' ? [join(data, name)] : walk(join(data, name)),
  )
  const masters = walk(drafts)
  const checks = new Map()
  for (const file of [...files, ...masters, ...assets.map((a) => a[4]), ...links]) {
    if (!file.startsWith(root + sep) || realpathSync(file) !== file)
      throw Error('迁移输入超出原工作区')
    checks.set(file, sha(file))
  }
  const digest = createHash('sha256')
    .update(JSON.stringify([...checks]))
    .digest('hex')
  return { data, drafts, files, masters, checks, digest, assets, links }
}

export function migrate(from, directory, { apply = false, name = 'MoliCat' } = {}) {
  const root = realpathSync(from)
  const { data, drafts, files, masters, checks, digest, assets, links } = snapshot(root)
  const read = (file) => JSON.parse(readFileSync(file, 'utf8'))
  const state = read(join(data, 'studio.json'))
  if (
    state.version !== 1 ||
    !['topics', 'episodes', 'reviews', 'fees', 'metrics', 'notes'].every((key) =>
      Array.isArray(state[key]),
    )
  )
    throw Error('旧工作台版本或数据格式不受支持')
  const report = {
    apply,
    revision: state.revision,
    topics: state.topics.length,
    episodes: state.episodes.length,
    reviews: state.reviews.length,
    fees: state.fees.length,
    files: 0,
    bytes: 0,
    breakdowns: 0,
    drafts: 0,
    concat: 0,
  }
  const dest = apply ? resolve(directory) : mkdtempSync(join(tmpdir(), 'studio-dry-'))
  const reg = registry(dest)
  try {
    const old = reg.list().find((x) => x.name === name)
    if (old) {
      const db = openDatabase(reg.root(old.id))
      try {
        if (db.prepare("SELECT digest FROM imports WHERE kind='legacy'").get()?.digest === digest)
          return { reused: true, id: old.id }
        throw Error('目标账号已存在且来源不同，未覆盖。请使用新账号名称')
      } finally {
        db.close()
      }
    }
    const account = reg.create(
      name,
      (stage, db) => {
        const copy = (src, to) => {
          const target = join(stage, to)
          if (!target.startsWith(stage + sep)) throw Error('文件路径异常')
          mkdirSync(dirname(target), { recursive: true, mode: 0o700 })
          copyFileSync(src, target, constants.COPYFILE_EXCL)
          if (sha(target) !== checks.get(src)) throw Error('复制校验失败')
          report.bytes += statSync(target).size
          report.files++
        }
        transaction(db, () => {
          const refs = referenceStore(db)
          for (const file of files) {
            const name = relative(data, file)
            if (name === 'studio.json') continue
            if (name.startsWith('breakdowns/')) {
              const item = read(file)
              if (name !== 'breakdowns/' + item.id + '.json') throw Error('口播记录 ID 不一致')
              refs.insert(item)
              deepStrictEqual(refs.read(item.id), { version: 0, ...item }, '口播核对失败')
              report.breakdowns++
            } else copy(file, name)
          }
          for (const file of masters) {
            const within = relative(drafts, file)
            if (within.endsWith('/draft.json')) {
              const doc = read(file)
              if (
                within !== doc.id + '/draft.json' ||
                !checks.has(join(drafts, doc.id, 'clean.mp4'))
              )
                throw Error('字幕底片缺失或 ID 不一致')
              importDraft(db, doc)
              report.drafts++
            } else copy(file, join('drafts', within))
          }
          persistState(db, state)
          deepStrictEqual(readState(db), state, '原始业务记录无法完整往返，请检查兼容性')
          for (const [key, title, desc, type, src] of assets) {
            const path = key === 'master' ? 'brand/AI.png' : 'assets/' + key + extname(src)
            copy(src, path)
            db.prepare('INSERT INTO assets VALUES(?,?,?,?,?,?,?)').run(
              key,
              title,
              desc,
              type,
              path,
              checks.get(src),
              Math.round(statSync(src).mtimeMs),
            )
          }
          db.prepare("UPDATE profile SET platform='抖音'").run()
          const openTV = join(root, 'OpenTV')
          if (existsSync(openTV)) {
            if (realpathSync(openTV) !== openTV) throw Error('外部工程位置异常')
            db.prepare("INSERT INTO connections VALUES('opentv',?)").run(openTV)
          }
          for (const file of links) {
            readConcat(file)
            db.prepare("INSERT INTO connections VALUES('concat',?)").run(file)
            report.concat++
          }
          const lib = loadLibrary(stage, stage, db)
          if (lib.warnings.length) throw Error(lib.warnings.join(' / '))
          const versions = new Set(
            [...lib.projects.flatMap((p) => p.exports), ...lib.captionVersions].map((v) => v.key),
          )
          if (
            state.episodes.some((e) => e.project && !lib.projects.some((p) => p.id === e.project))
          )
            throw Error('项目关联不完整')
          if ([...state.reviews, ...state.notes].some((r) => !versions.has(r.version)))
            throw Error('审片记录找不到对应版本')
          report.versions = versions.size
          report.assets = lib.assets.length
          db.prepare('INSERT INTO imports VALUES(?,?,?)').run('legacy', digest, Date.now())
          if (
            db.prepare('PRAGMA integrity_check').get().integrity_check !== 'ok' ||
            db.prepare('PRAGMA foreign_key_check').get()
          )
            throw Error('数据库一致性检查失败')
          if (snapshot(root).digest !== digest) throw Error('旧工作台数据有更新，请稍后重试')
        })
      },
      'molicat',
    )
    return apply ? { ...report, id: account.id } : report
  } finally {
    reg.close()
    if (!apply) rmSync(dest, { recursive: true, force: true })
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [from, ...options] = process.argv.slice(2)
  if (!from || options.some((x) => x !== '--apply'))
    throw Error('用法：node tools/legacy/migrate.mjs <原工作区> [--apply]')
  console.log(migrate(from, defaultData, { apply: options.includes('--apply') }))
}
