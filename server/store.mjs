import { fail } from '../modules/input.mjs'
import { lookup, openDatabase, readState, persistState, transaction } from '../storage/database.mjs'
import { latestTopicScore, listTopicScores, readResearch, saveTopicScore } from '../storage/scores.mjs'
import { change } from '../modules/topics/commands.mjs'
import { operations, updateOperations, linkObservation } from '../modules/publishing/operations.mjs'
import { graph } from '../storage/knowledge.mjs'

export function store(dir) {
  const db = openDatabase(dir)
  const find = lookup.bind(null, db)
  return {
    db,
    episode: ({ episode, project }) =>
      episode ? find('episodes', 'id=?', episode) : project && find('episodes', 'project=?', project),
    read: () => transaction(db, () => ({ ...readState(db), ...operations(db) }), 'DEFERRED'),
    run(action, library, options) {
      return transaction(db, () => {
        const { type, id, watch, knowledge, pendingScore, research, reference } = action
        const revision = db.prepare('SELECT revision FROM workspace').get().revision
        if (action.revision !== revision) fail('其他页面刚更新了记录，请刷新后重试', 409)
        if (reference && !db.prepare('SELECT id FROM breakdowns WHERE id=?').get(reference))
          fail('关联的口播记录不存在')

        const changes = {}
        const edit = (table, key = id) => {
          const row = find(table, 'id=?', key)
          if (row) changes[table] = row
          return row
        }
        const operation = ['publication', 'watch', 'brief'].includes(type)
        if (operation) updateOperations(db, find, action, library, options)
        else if (type === 'attach') {
          const source = library.captionVersions.find(
            (v) => v.key === action.version && v.draft && !v.episodeId,
          )
          if (!source || !find('episodes', 'id=?', action.episode)) fail('请选择当前账号的项目和未归属成片')
          db.prepare('INSERT INTO version_owners VALUES (?,?)').run(source.key, action.episode)
        } else {
          if (type === 'metrics' && watch) {
            const task = db.prepare('SELECT window FROM watches WHERE id=?').get(String(watch))
            if (task) options = { ...options, windows: [...options.windows, task.window] }
          }
          change({ changes, edit, find }, action, library, options)
        }

        const topic = type === 'topic' && !id && changes.topics
        if (topic && research) {
          const history = readResearch(db, research)
          topic.researchAsset = history.asset
          topic.researchPosition = history.position
        }
        if (topic && knowledge != null && !graph(db, library).nodes.some((n) => n.key === knowledge))
          fail('知识来源不存在，请重新选择')
        const state = { version: 1, revision: revision + 1 }
        persistState(db, state, changes)
        if (changes.metrics) linkObservation(db, action, changes.metrics)
        if (topic && knowledge != null)
          db.prepare('INSERT INTO topic_origins VALUES (?,?)').run(topic.id, knowledge)

        // The trial score, its selected project and the revision commit together.
        const extra = operation || changes.metrics ? operations(db) : {}
        if (topic && pendingScore) {
          if (pendingScore.source_url && topic.source !== pendingScore.source_url)
            fail('来源已更改，请返回试评重新核实')
          const saved = saveTopicScore(
            db,
            {
              ...pendingScore,
              topic: topic.id,
              source_url: topic.source,
            },
            topic.created,
          )
          if (!saved.eligible) fail('请重新核实试评：' + saved.flags.join(' · '))
          extra.topicScores = listTopicScores(db)
        }
        const episode = changes.episodes
        if (episode && (type === 'choose' || type === 'topic')) {
          const score = latestTopicScore(db, episode.topic)
          if (score && Date.parse(score.created) <= Date.parse(episode.created)) {
            episode.scoreId = score.id
            db.prepare('UPDATE episodes SET scoreId=? WHERE id=?').run(score.id, episode.id)
          }
        }
        // Corrected receipts may also update multiple linked observations.
        if (action.delta !== true || type === 'publication') return { ...readState(db), ...extra }
        return { ...state, changes, ...extra }
      })
    },
  }
}
