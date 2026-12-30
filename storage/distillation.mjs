import { createHash, randomUUID } from 'node:crypto'
import { referenceStore, transaction } from './database.mjs'
import { check } from '../modules/input.mjs'
import { analyzeSamples } from '../modules/topics/distill.mjs'
import { manifest } from '../tools/runtime.mjs'

const defaults = { provider: 'openai', model: 'gpt-6.3-astra', effort: 'high', revision: 0 }
const efforts = ['default', 'none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']

export function analyses(db) {
  const versions = new Map(
    db
      .prepare('SELECT id,version FROM breakdowns')
      .all()
      .map((r) => ['ref:' + r.id, r.version]),
  )
  const items = new Map()
  for (const { card, result } of db.prepare('SELECT card,result FROM knowledge_analysis').all()) {
    const value = JSON.parse(result)
    value.stale = value.samples.some((s) => versions.get(s.source) !== s.version)
    items.set(card, value)
  }
  return items
}

export function templates(db) {
  const items = analyses(db)
  const links = new Map(
    db
      .prepare('SELECT topic,source FROM topic_origins')
      .all()
      .map((r) => [r.topic, r.source]),
  )
  const cards = db
    .prepare(
      'SELECT id,title,kind FROM knowledge_cards JOIN knowledge_analysis ON card=id ORDER BY updated DESC',
    )
    .all()
    .map(({ id, ...row }) => ({ ...row, key: 'card:' + id, analysis: items.get(id) }))
  return { cards, origins: Object.fromEntries(links) }
}

function samples(db, action) {
  const { kind, sources, versions } = action
  check(
    Array.isArray(sources) &&
      Array.isArray(versions) &&
      versions.length === sources.length &&
      ((kind === '博主蒸馏' && sources.length >= 2 && sources.length <= 20) ||
        (kind === '爆款视频蒸馏' && sources.length === 1)) &&
      new Set(sources).size === sources.length,
    '请选择一条视频或同一博主的 2–20 条不同口播',
  )
  const store = referenceStore(db)
  return sources.map((s, i) => {
    check(typeof s === 'string' && /^ref:[a-f0-9]{64}$/.test(s), '无效的口播编号')
    const r = store.read(s.slice(4))
    check(r?.spoken_text.trim(), '找不到该口播或口播为空')
    check(r.version === versions[i], '口播已更新，请刷新后重新确认', 409)
    return r
  })
}

// Secrets and the in-flight lock belong to one live workspace, never to the process.
export function distillation(db, dir, transport) {
  let key = '',
    running = false
  function config() {
    const saved = db
      .prepare('SELECT provider,model,effort,revision FROM analysis_preferences')
      .get()
    return { ...(saved || defaults), hasKey: !!key, efforts, localModel: manifest.distill.name }
  }
  function configure({ provider, model, effort, revision, credential, forget }) {
    check(!running, '请等待本次分析结束', 409)
    check(
      ['local', 'openai'].includes(provider) &&
        efforts.includes(effort) &&
        typeof model === 'string' &&
        /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,159}$/.test(model),
      '请核对模型 ID、服务和推理强度',
    )
    check(
      !credential || (typeof credential === 'string' && /^[!-~]{8,512}$/.test(credential)),
      '请核对 API 密钥格式',
    )
    transaction(db, () => {
      check(config().revision === revision, '模型配置已变化，请刷新后重试', 409)
      db.prepare('INSERT OR REPLACE INTO analysis_preferences VALUES(1,?,?,?,?)').run(
        provider,
        model,
        effort,
        revision + 1,
      )
    })
    key = forget ? '' : credential || key
    return config()
  }
  async function run(action, signal) {
    const { kind, sources, versions } = action
    const configNow = config()
    check(configNow.revision === action.revision, '模型配置已变化，请刷新后重新确认', 409)
    const local = configNow.provider === 'local'
    check(local || action.allowCloud === true, '请确认本次发送口播至 OpenAI', 403)
    const records = samples(db, action)
    const engine = {
      provider: configNow.provider,
      model: local ? configNow.localModel : configNow.model,
      effort: local ? 'default' : configNow.effort,
    }
    const fingerprint = createHash('sha256')
      .update(JSON.stringify([1, engine, kind, sources, versions]))
      .digest('hex')
    const cached = db
      .prepare('SELECT card FROM knowledge_analysis WHERE fingerprint=?')
      .get(fingerprint)
    if (cached) return { key: 'card:' + cached.card, cached: true }
    check(!running, '当前账号正在分析，请稍后重试', 409)
    running = true
    try {
      const report = await analyzeSamples({ records, kind, ...engine, key, dir, transport, signal })
      return transaction(db, () => {
        check(!signal.aborted, '分析已取消', 409)
        samples(db, action)
        const id = randomUUID(),
          created = Date.now()
        const title =
          (kind === '博主蒸馏'
            ? (records[0].author || '博主') + ' · ' + records.length + ' 条作品'
            : records[0].title
          ).slice(0, 120) || kind
        const result = {
          ...report,
          ...engine,
          created,
          samples: sources.map((source, i) => ({ source, version: versions[i] })),
        }
        db.prepare(
          'INSERT INTO knowledge_cards(id,kind,title,tags,body,updated) VALUES(?,?,?,?,?,?)',
        ).run(id, kind, title, 'AI 深度分析 脚本模板', '选题方向 · ' + report.topic, created)
        const insert = db.prepare('INSERT INTO knowledge_sources VALUES(?,?)')
        for (const source of sources) insert.run(id, source)
        db.prepare('INSERT INTO knowledge_analysis VALUES(?,?,?)').run(
          id,
          fingerprint,
          JSON.stringify(result),
        )
        return { key: 'card:' + id, cached: false }
      })
    } finally {
      running = false
    }
  }
  return { config, configure, run }
}
