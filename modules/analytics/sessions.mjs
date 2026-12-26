import { randomUUID } from 'node:crypto'
import { transaction } from '../../storage/database.mjs'
export const stages = ['选题', '脚本', '素材与分镜', '剪辑', '验收', '发布与复盘']
function check(ok, msg, status = 400) {
  if (!ok) throw Object.assign(Error(msg), { status })
}
export function recordSession(db, { episode, stage, stop }) {
  return transaction(db, () => {
    check(
      typeof episode === 'string' && db.prepare('SELECT 1 FROM episodes WHERE id=?').get(episode),
      '请选择当前账号的制作项目',
    )
    const now = Date.now()
    const active = db
      .prepare('SELECT id,started FROM work_sessions WHERE episode=? AND ended IS NULL')
      .get(episode)
    if (stop !== undefined) {
      check(typeof stop === 'string' && active?.id === stop, '计时已变更，请刷新', 409)
      check(now >= active.started, '本机时钟早于开始时间，请检查系统时间')
      db.prepare('UPDATE work_sessions SET ended=? WHERE id=?').run(now, stop)
      return { stopped: true }
    }
    check(stages.includes(stage), '无效的工作环节')
    check(!active, '该项目已有进行中的计时', 409)
    const id = randomUUID()
    db.prepare('INSERT INTO work_sessions VALUES(?,?,?,?,NULL)').run(id, episode, stage, now)
    return { id }
  })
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
