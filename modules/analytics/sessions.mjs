import { randomUUID, createHash } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'
import { transaction, schemaVersion } from '../../storage/database.mjs'
export const stages = ['选题', '脚本', '素材与分镜', '剪辑', '验收', '发布与复盘']
function check(ok, msg, status = 400) {
  if (!ok) throw Object.assign(Error(msg), { status })
}
// The registry transaction serializes handoffs even across two local servers.
// No active-account state or project data is stored in the registry.
function running(db, registry, account) {
  const rows = []
  for (const { id } of registry?.list() ?? [account]) {
    const path = id === account.id ? null : join(registry.root(id), 'studio.sqlite')
    const other = path ? new DatabaseSync(path, { readOnly: true }) : db
    try {
      check(
        other.prepare('PRAGMA user_version').get().user_version <= schemaVersion,
        '请先检查其他账号的数据库版本',
        409,
      )
      if (
        !other
          .prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='work_sessions'")
          .get()
      )
        continue
      for (const row of other
        .prepare('SELECT id, started FROM work_sessions WHERE ended IS NULL')
        .all())
        rows.push({ ...row, path, account: id })
    } finally {
      if (path) other.close()
    }
  }
  return rows
}
export function recordSession(
  db,
  { episode, stage, stop, ended, replace, correct, prior },
  registry,
  account = {},
) {
  check(
    typeof episode === 'string' && db.prepare('SELECT 1 FROM episodes WHERE id=?').get(episode),
    '请选择当前账号的制作项目',
  )
  const run = () => {
    const now = Date.now()
    if (stop !== undefined || correct !== undefined)
      return transaction(db, () => {
        const key = correct ?? stop
        check(typeof key === 'string', '请选择计时记录')
        const row = db
          .prepare('SELECT * FROM work_sessions WHERE id=? AND episode=?')
          .get(key, episode)
        check(
          row &&
            (correct !== undefined
              ? row.ended !== null && row.ended === prior
              : row.ended === null),
          '计时已变更，请刷新',
          409,
        )
        const end = ended === undefined ? now : ended
        check(
          Number.isSafeInteger(end) && end >= row.started && end <= now,
          '结束时间应在开始时间和当前时间之间',
        )
        db.prepare('UPDATE work_sessions SET ended=? WHERE id=?').run(end, key)
        return { stopped: true }
      })
    check(stages.includes(stage), '无效的工作环节')
    check(
      !db.prepare('SELECT 1 FROM work_sessions WHERE episode=? AND ended IS NULL').get(episode),
      '该项目已有进行中的计时',
      409,
    )
    const active = running(db, registry, account)
    check(active.length <= 1, '有多段历史计时在运行，请先回到各账号核对结束时间', 409)
    const old = active[0]
    if (old) {
      const code = createHash('sha256')
        .update(JSON.stringify([old.account, old.id, account.id, episode, stage]))
        .digest('hex')
      if (replace !== code)
        throw Object.assign(
          Error(
            (old.path ? '其他账号' : '本账号') + '已有人工计时。确认结束旧计时并开始当前项目？',
          ),
          { status: 409, code },
        )
      check(now >= old.started, '本机时钟早于开始时间，请先校正')
    } else check(replace === undefined, '原计时已结束，请重新开始', 409)
    if (old?.path) db.prepare('ATTACH DATABASE ? AS previous_clock').run(old.path)
    try {
      return transaction(db, () => {
        if (old) {
          const table = old.path ? 'previous_clock.work_sessions' : 'work_sessions'
          check(
            db
              .prepare('UPDATE ' + table + ' SET ended=? WHERE id=? AND ended IS NULL')
              .run(now, old.id).changes === 1,
            '计时已变更，请刷新',
            409,
          )
        }
        const id = randomUUID()
        db.prepare('INSERT INTO work_sessions VALUES(?,?,?,?,NULL)').run(id, episode, stage, now)
        return { id, started: now }
      })
    } finally {
      if (old?.path) db.exec('DETACH DATABASE previous_clock')
    }
  }
  return registry ? registry.exclusive(run) : run()
}
export function production(db) {
  return {
    stages,
    sessions: db.prepare('SELECT * FROM work_sessions ORDER BY started DESC').all(),
    events: db.prepare('SELECT * FROM production_events ORDER BY recorded DESC').all(),
    samples: db.prepare('SELECT * FROM export_samples ORDER BY asset,run').all(),
    examples: db.prepare('SELECT * FROM screening_examples ORDER BY asset,position').all(),
  }
}
