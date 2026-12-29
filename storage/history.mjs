import { join, extname } from 'node:path'
import { readFileSync, mkdirSync, realpathSync, existsSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { defaults, currencies } from '../modules/topics/preferences.mjs'
import { digest, requireThat as check } from './identity.mjs'
import { initialize } from './platform.mjs'
import { transaction } from './database.mjs'

const hash = (x) => digest(JSON.stringify(x))
function media(db, root) {
  const indexed = new Map()
  const previews = join(root, 'review-proxies')
  check(!existsSync(previews), 409, 'PROXY_CONFLICT')
  mkdirSync(previews, { mode: 0o700 })
  for (const a of db.prepare('SELECT id,path,digest FROM assets').all()) {
    const f = join(root, a.path)
    check(
      f.startsWith(root + '/') && realpathSync(f) === f && digest(readFileSync(f)) === a.digest,
      409,
      'MISSING_OR_CHANGED_MEDIA',
    )
    const mime = {
      '.jpg': 'image/jpeg',
      '.jpeg': 'image/jpeg',
      '.png': 'image/png',
      '.mp4': 'video/mp4',
    }[extname(f).toLowerCase()]
    if (!mime) {
      db.prepare('INSERT INTO prior_media VALUES(?,?)').run(a.id, 'READ_ONLY_SOURCE')
      continue
    }
    const preview = 'review-proxies/' + hash(a.id) + '.jpg'
    execFileSync(
      'ffmpeg',
      [
        '-nostdin',
        '-v',
        'error',
        '-n',
        '-protocol_whitelist',
        'file',
        ...(mime === 'video/mp4'
          ? ['-f', 'mov', '-enable_drefs', '0']
          : ['-f', 'image2', '-pattern_type', 'none']),
        '-i',
        f,
        '-frames:v',
        '1',
        '-vf',
        'scale=320:320:force_original_aspect_ratio=decrease',
        join(root, preview),
      ],
      { timeout: 15000 },
    )
    check(existsSync(join(root, preview)), 409, 'UNREADABLE_MEDIA')
    db.prepare('INSERT INTO files VALUES(?,?,?,?,?,0)').run(a.id, a.digest, a.path, preview, mime)
    indexed.set(a.id, { digest: a.digest, rev: 0 })
  }
  return indexed
}
function ledger(db, code) {
  const insert = db.prepare('INSERT INTO prior_amounts VALUES(?,?,?,?,?,?,?)')
  const currency = Object.hasOwn(currencies, code) ? code : null
  for (const f of db.prepare('SELECT * FROM fees').all()) {
    const state = currency && f.actual != null && f.settled ? 'historic' : 'unresolved'
    insert.run('fees', f.id, f.actual, currency, 'minor', state, f.task)
  }
  for (const r of db.prepare('SELECT task,credits,finished FROM generation_runs').all())
    insert.run(
      'generation_runs',
      r.task,
      r.credits,
      null,
      'credits',
      r.finished && r.credits != null ? 'historic' : 'unresolved',
      r.task,
    )
}
export function upgradeHistory(db, root, account, version, source, actor) {
  initialize(db, account.id)
  transaction(db, () => {
    const get = (q) => db.prepare(q).get(),
      run = (q, ...a) => db.prepare(q).run(...a)
    const saved = JSON.parse(get('SELECT settings FROM preferences').settings)
    const opts = { ...defaults(account.preset), ...saved }
    run(
      'INSERT INTO origin_profile VALUES(1,?,?,?,?)',
      account.preset,
      JSON.stringify(opts),
      version,
      source,
    )
    const body = { ratio: opts.ratio, watchWords: opts.watchWords, lineLimit: opts.lineLimit }
    run(
      "INSERT INTO configs VALUES('account','defaults',1,?,'published',?,?,?)",
      '导入的账号规则',
      JSON.stringify(body),
      actor,
      Date.now(),
    )
    // Disable external links in the copy only. Offline sources stay in the verified backup.
    db.exec('DELETE FROM connections')
    run('UPDATE preferences SET settings=?', JSON.stringify({ ...opts, codex: false, feed: '' }))
    const files = media(db, root)
    ledger(db, saved.currency)
    const model = { configRefs: {}, account: { rev: 1, body } }
    for (const { id } of db.prepare('SELECT id FROM episodes').all()) {
      run('INSERT INTO project_defaults VALUES(?,?)', id, JSON.stringify(model))
      run('INSERT INTO owners VALUES(?,?)', id, actor)
    }
    for (const b of db.prepare('SELECT * FROM storyboards').all()) {
      const key = [account.id, b.episode, b.revision]
      const id = hash(key),
        used = Object.create(null)
      const shots = db
        .prepare('SELECT * FROM storyboard_shots WHERE episode=? ORDER BY position')
        .all(b.episode)
        .map((x) => {
          if (x.asset) {
            check(files.has(x.asset), 409, 'UNRESOLVED_SHOT')
            used[x.asset] = files.get(x.asset)
          }
          return {
            shotId: hash([...key, x.position]),
            line: x.line,
            visual: x.visual,
            asset: x.asset || undefined,
            offsetFrames: x.offsetFrames,
            frames: x.frames,
            caption: x.line.trim() ? { mode: 'text', text: x.line } : { mode: 'pending' },
            bindings: {},
            bound: {},
          }
        })
      const doc = {
        project: b.episode,
        script: b.script,
        configRefs: {},
        configs: {},
        override: b.ratio,
        effective: { ...body, ratio: b.ratio },
        sources: { ratio: 'legacy' },
        warnings: [],
        files: used,
        shots,
      }
      run(
        'INSERT INTO snapshots VALUES(?,?,?,?,?,?,?)',
        b.episode,
        b.revision,
        id,
        JSON.stringify(doc),
        hash(doc),
        actor,
        Date.now(),
      )
      shots.forEach((x, i) => run("INSERT INTO shot_bindings VALUES(?,?,?,'{}')", id, x.shotId, i))
    }
    check(!get('PRAGMA foreign_key_check'), 409, 'INVALID_REFERENCES')
  })
}
