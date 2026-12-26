import { openDatabase, readState, persistState, transaction } from '../storage/database.mjs'
import { change } from '../modules/topics/commands.mjs'

export function store(dir) {
  const db = openDatabase(dir)
  return {
    db,
    read: () => transaction(db, () => readState(db), 'DEFERRED'),
    run(action, library, options) {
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
        if (action.type === 'attach') {
          const source = library.captionVersions.find(
            (v) => v.key === action.version && v.draft && !v.episodeId,
          )
          if (!source || !previous.episodes.some((e) => e.id === action.episode))
            throw Object.assign(Error('请选择当前账号的项目和未归属成片'), { status: 400 })
          db.prepare('INSERT INTO version_owners VALUES (?,?)').run(source.key, action.episode)
        } else change(next, action, library, options)
        next.revision++
        persistState(db, next, previous)
        return next
      })
    },
  }
}
