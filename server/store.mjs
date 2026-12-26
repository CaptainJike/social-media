import { openDatabase, readState, persistState, transaction } from '../storage/database.mjs'
import { change } from '../modules/topics/commands.mjs'

export function store(dir) {
  const db = openDatabase(dir)
  return {
    db,
    read: () => transaction(db, () => readState(db), 'DEFERRED'),
    run(action, library) {
      return transaction(db, () => {
        const previous = readState(db)
        if (action.revision !== previous.revision)
          throw Object.assign(Error('其他页面刚更新了记录，请刷新后重试'), { status: 409 })
        if (
          action.reference &&
          !db.prepare('SELECT id FROM breakdowns WHERE id=?').get(action.reference)
        )
          throw Object.assign(Error('关联的口播记录不存在'), { status: 400 })
        const next = structuredClone(previous)
        change(next, action, library)
        next.revision++
        persistState(db, next, previous)
        return next
      })
    },
  }
}
