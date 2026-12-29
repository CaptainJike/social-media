import { openDatabase, readState, persistState, transaction } from '../storage/database.mjs'
import {
  latestTopicScore,
  listTopicScores,
  readResearch,
  saveTopicScore,
} from '../storage/scores.mjs'
import { change } from '../modules/topics/commands.mjs'
import { operations, updateOperations, linkObservation } from '../modules/publishing/operations.mjs'
import { graph } from '../storage/knowledge.mjs'

export function store(dir) {
  const db = openDatabase(dir)
  return {
    db,
    read: () => transaction(db, () => ({ ...readState(db), ...operations(db) }), 'DEFERRED'),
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
        if (['publication', 'watch', 'brief'].includes(action.type)) {
          updateOperations(db, next, action, library, options)
          db.prepare('UPDATE workspace SET revision=revision+1').run()
          return { ...readState(db), ...operations(db) }
        }
        if (action.type === 'metrics' && action.watch) {
          const task = db.prepare('SELECT window FROM watches WHERE id=?').get(String(action.watch))
          if (task) options = { ...options, windows: [...options.windows, task.window] }
        }
        if (action.type === 'attach') {
          const source = library.captionVersions.find(
            (v) => v.key === action.version && v.draft && !v.episodeId,
          )
          if (!source || !previous.episodes.some((e) => e.id === action.episode))
            throw Object.assign(Error('请选择当前账号的项目和未归属成片'), { status: 400 })
          db.prepare('INSERT INTO version_owners VALUES (?,?)').run(source.key, action.episode)
        } else change(next, action, library, options)
        if (action.type === 'topic' && !action.id && action.research) {
          const history = readResearch(db, action.research)
          next.topics[0].researchAsset = history.asset
          next.topics[0].researchPosition = history.position
        }
        next.revision++
        persistState(db, next, previous)
        if (action.type === 'metrics') {
          linkObservation(
            db,
            action,
            action.id ? next.metrics.find((x) => x.id === action.id) : next.metrics[0],
          )
          Object.assign(next, operations(db))
        }
        if (action.type === 'topic' && !action.id && action.knowledge != null) {
          if (!graph(db, library, previous).nodes.some((n) => n.key === action.knowledge))
            throw Object.assign(Error('知识来源不存在，请重新选择'), { status: 400 })
          db.prepare('INSERT INTO topic_origins VALUES (?,?)').run(
            next.topics[0].id,
            action.knowledge,
          )
        }
        // Save the trial and bind the production decision in the same transaction.
        if (action.type === 'topic' && !action.id && action.pendingScore) {
          const topic = next.topics[0]
          if (action.pendingScore.source_url && topic.source !== action.pendingScore.source_url)
            throw Object.assign(Error('来源已更改，请返回试评重新核实'), { status: 400 })
          const saved = saveTopicScore(
            db,
            {
              ...action.pendingScore,
              topic: topic.id,
              source_url: topic.source,
            },
            topic.created,
          )
          if (!saved.eligible)
            throw Object.assign(Error('请重新核实试评：' + saved.flags.join(' · ')), {
              status: 400,
            })
          next.topicScores = listTopicScores(db)
        }
        if (next.episodes.length > previous.episodes.length) {
          const episode = next.episodes[0]
          const score = latestTopicScore(db, episode.topic)
          if (score && Date.parse(score.created) <= Date.parse(episode.created)) {
            episode.scoreId = score.id
            db.prepare('UPDATE episodes SET scoreId=? WHERE id=?').run(score.id, episode.id)
          }
        }
        return next
      })
    },
  }
}
