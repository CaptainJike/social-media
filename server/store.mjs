import { check, fail } from '../modules/input.mjs'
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
    run(action, library, options, onCommit) {
      return transaction(db, () => {
        const { type, id, watch, knowledge, pendingScore, research, reference } = action
        const revision = db.get('SELECT revision FROM workspace').revision
        if (action.revision !== revision) fail('其他页面刚更新了记录，请刷新后重试', 409)
        if (type === 'review' && action.boardRevision != null) {
          const version = library.captionVersions.find((v) => v.key === action.version)
          check(version?.draft && db.get(
            'SELECT 1 FROM storyboards b JOIN edit_outputs o ON o.episode=b.episode AND o.revision=b.revision ' +
            'JOIN drafts d ON d.id=o.target WHERE b.episode=? AND b.revision=? AND d.id=? AND d.rev=?',
            action.episode, action.boardRevision, version.draft, version.revision,
          ), '这版分镜或字幕已经变化，请重开作品核对后再定稿。', 409)
        }
        if (reference && !db.get('SELECT id FROM breakdowns WHERE id=?', reference))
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
          db.run('INSERT INTO version_owners VALUES (?,?)', source.key, action.episode)
        } else {
          if (type === 'metrics' && watch) {
            const task = db.get('SELECT window FROM watches WHERE id=?', String(watch))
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
        if (topic && action.original != null) {
          const text = action.original
          check(typeof text === 'string' && text.length <= 12000 && !text.includes('\0'), '原稿最多 12000 字')
          db.run('INSERT INTO topic_scripts VALUES (?,?)', topic.id, text)
        }
        if (changes.metrics) linkObservation(db, action, changes.metrics)
        if (topic && knowledge != null) db.run('INSERT INTO topic_origins VALUES (?,?)', topic.id, knowledge)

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
            db.run('UPDATE episodes SET scoreId=? WHERE id=?', score.id, episode.id)
          }
        }
        // Corrected receipts may also update multiple linked observations.
        onCommit?.(changes)
        if (action.delta !== true || type === 'publication') return { ...readState(db), ...extra }
        return { ...state, changes, ...extra }
      })
    },
  }
}
