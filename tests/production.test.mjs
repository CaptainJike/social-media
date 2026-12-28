import test from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { readFileSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  preflight,
  evaluateCandidate,
  evaluateScript,
  evaluateDelivery,
  rankedCandidates,
  topicDimensions,
} from '../modules/topics/preflight.mjs'
import { buildCalibration } from '../modules/analytics/calibration.mjs'
import { motion } from '../modules/editor/inspection.mjs'
import { openDatabase } from '../storage/database.mjs'
import { listTopicScores, saveTopicScore } from '../storage/scores.mjs'
import { server } from '../server/main.mjs'
import { backup, restore } from '../tools/backup.mjs'
import { registry } from '../storage/accounts.mjs'

function today() {
  const now = new Date()
  return new Date(now.getTime() - now.getTimezoneOffset() * 60000).toISOString().slice(0, 10)
}

test('V2 topic weights sum to 100, enforce hard gates, grades and calendar date checks', () => {
  assert.equal(
    topicDimensions.reduce((sum, d) => sum + d.weight, 0),
    100,
  )
  const base = {
    batch: '候选',
    collected: today(),
    grade: 'A',
    needs_quota: 0,
    source_url: 'https://example.test/a',
    demand: 90,
    fit: 85,
    emotion: 80,
    value: 85,
    differentiation: 80,
    growth: 75,
    timeliness: 70,
    interaction: 65,
  }
  const ok = evaluateCandidate(base)
  assert.equal(ok.version, 'v2')
  assert.equal(ok.score, 81.8)
  assert.equal(ok.grade, 'A')
  assert.equal(ok.eligible, true)
  assert.equal(ok.label, 'A 级 · 进入制作候选')

  // High weighted score must still fail when a core threshold is violated.
  const perfect = {
    ...base,
    demand: 100,
    fit: 100,
    emotion: 100,
    value: 100,
    differentiation: 100,
    growth: 100,
    timeliness: 100,
    interaction: 100,
  }
  const noDemand = evaluateCandidate({ ...perfect, demand: 0 })
  assert.equal(noDemand.score, 80)
  assert.equal(noDemand.eligible, false)
  assert.match(noDemand.label, /需求不足/)

  const noFit = evaluateCandidate({ ...perfect, fit: 59 })
  assert.equal(noFit.eligible, false)
  assert.match(noFit.label, /账号匹配不足/)

  const noValue = evaluateCandidate({ ...perfect, value: 49 })
  assert.equal(noValue.eligible, false)
  assert.match(noValue.label, /价值不足/)

  const noDiff = evaluateCandidate({ ...perfect, differentiation: 49 })
  assert.equal(noDiff.eligible, false)
  assert.match(noDiff.label, /差异化不足/)

  assert.equal(evaluateCandidate({ ...base, score_version: 2, demand: null }).score, null)
  assert(!evaluateCandidate({ ...base, source_url: 'bad' }).eligible)
  assert(!evaluateCandidate({ ...base, source_url: 'ledger:2026-02-31' }).eligible)
  assert(evaluateCandidate({ ...base, source_url: 'ledger:2026-02-28' }).eligible)
  assert(!evaluateCandidate({ ...base, format: 'A' }).eligible)
  assert(!evaluateCandidate({ ...base, needs_quota: true }).eligible)
  assert.equal(
    evaluateCandidate({
      ...base,
      demand: 60,
      fit: 60,
      emotion: 55,
      value: 55,
      differentiation: 55,
      growth: 55,
      timeliness: 55,
      interaction: 55,
    }).grade,
    'D',
  )
  assert.equal(
    evaluateCandidate({
      ...base,
      demand: 60,
      fit: 60,
      emotion: 55,
      value: 55,
      differentiation: 55,
      growth: 55,
      timeliness: 55,
      interaction: 55,
    }).eligible,
    false,
  )
  assert.equal(
    evaluateCandidate({ ...base, collected: '2026-01-01' }, { now: '2026-02-01' }).eligible,
    false,
  )
  assert.match(
    evaluateCandidate({ ...base, collected: '2026-01-01' }, { now: '2026-02-01' }).label,
    /时效已过期/,
  )

  const sorted = rankedCandidates([
    {
      ...base,
      demand: 65,
      fit: 65,
      emotion: 65,
      value: 65,
      differentiation: 65,
      growth: 65,
      timeliness: 65,
      interaction: 65,
    },
    { ...base, banned: true },
    perfect,
    { ...base, batch: '对标' },
  ])
  assert.equal(sorted.length, 3)
  assert.equal(sorted[0].grade, 'S')
  assert.equal(sorted[1].grade, 'C')
  assert(!sorted[2].eligible)
})

test('legacy V1 research items keep compatibility while flagging missing V2 dimensions and core gates', () => {
  const row = {
    batch: '候选',
    grade: 'A',
    needs_quota: 0,
    source_url: 'https://example.test/a',
    demand: 100,
    emotion: 80,
    headline: 90,
    value: 60,
    timeliness: 80,
    coverage: 70,
    interaction: 70,
    differentiation: 80,
  }
  const legacy = evaluateCandidate(row)
  assert.equal(legacy.version, 'v1')
  assert.equal(legacy.legacy, true)
  assert.equal(legacy.score, 80.5)
  assert.equal(legacy.eligible, false)
  assert.match(legacy.label, /旧口径/)
  assert.equal(evaluateCandidate({ ...row, headline: null, preset: 99 }).score, null)
  assert.equal(evaluateCandidate({ ...row, demand: 40 }).gateFailures.length, 1)
  const manual = evaluateCandidate({
    grade: 'A',
    needs_quota: 0,
    source_url: 'https://example.test/a',
    preset: 95,
  })
  assert.equal(manual.manual, true)
  assert.equal(manual.score, 95)
  assert.equal(manual.eligible, false)
})

test('script preflight, script stage score and delivery score stay separated', () => {
  const input = {
    title: '例',
    text: '开始\n本次实测 3.4% 的素材出现这个问题\n为什么？',
    tags: '#a #a',
  }
  assert.equal(preflight(input).issues.length, 2)
  assert.deepEqual(preflight(input).hooks, input.text.split('\n'))
  assert.match(preflight({ ...input, branded: true }).issues.join(','), /14 字的行 · 2/)

  const strongScript = evaluateScript({
    title: '实测 3 种剪辑方案，第 2 个省一半时间',
    text: '为什么 90% 的剪辑都卡在这一步？\n本次实测 3 种流程，耗时从 40 分钟降到 18 分钟\n步骤一先拆镜，步骤二再统一字幕\n你平时卡在哪一步？',
    tags: '#剪辑 #教程',
  })
  const weakScript = evaluateScript({ title: '聊聊剪辑', text: '今天说一下' })
  assert(strongScript.score > weakScript.score)
  assert.equal(evaluateScript({}).score, null)

  const goodDelivery = evaluateDelivery({
    version: {
      width: 1080,
      height: 1920,
      fps: 30,
      duration: 30,
      audio: true,
      cues: '1\n00:00:00,000 --> 00:00:01,000\n你好',
    },
    openCount: 0,
  })
  const blockedDelivery = evaluateDelivery({
    version: { width: 640, height: 360, fps: 15, duration: 10, audio: false, cues: '' },
    openCount: 2,
  })
  assert.equal(goodDelivery.ready, true)
  assert(goodDelivery.score > blockedDelivery.score)
  assert.equal(blockedDelivery.ready, false)
  assert(blockedDelivery.blockers.length >= 3)
})

test('calibration joins locked V2 scores with post-publish metrics per window', () => {
  const topics = ['t1', 't2', 't3', 't4', 't5'].map((id) => ({ id, title: id }))
  const episodes = topics.map((t, i) => ({
    id: 'e' + (i + 1),
    topic: t.id,
    scoreId: t.id,
    title: '作品 ' + (i + 1),
  }))
  const scoreRow = (topic, created, d, total, grade) => ({
    topic,
    id: topic,
    created,
    version: 'v2',
    demand: d,
    fit: d,
    emotion: d,
    value: d,
    differentiation: d,
    growth: d,
    timeliness: d,
    interaction: d,
    total,
    grade,
  })
  const topicScores = [
    { ...scoreRow('t1', '2026-01-01T00:00:00Z', 50, 50, 'D'), id: 'early' },
    { ...scoreRow('t1', '2026-06-01T00:00:00Z', 55, 55, 'D'), id: 'late' },
    scoreRow('t1', '2026-01-02T00:00:00Z', 92, 92, 'S'),
    scoreRow('t2', '2026-01-01T00:00:00Z', 84, 84, 'A'),
    scoreRow('t3', '2026-01-01T00:00:00Z', 74, 74, 'B'),
    scoreRow('t4', '2026-01-01T00:00:00Z', 64, 64, 'C'),
    scoreRow('t5', '2026-01-01T00:00:00Z', 60, 60, 'C'),
  ]
  const metrics = [
    { episode: 'e1', window: '48h', plays: 10000, followers: 100, finish: 52 },
    { episode: 'e2', window: '48h', plays: 8000, followers: 4, finish: 44 },
    { episode: 'e3', window: '48h', plays: 5000, followers: 25, finish: 36 },
    { episode: 'e4', window: '48h', plays: 3000, followers: 12, finish: 28 },
    { episode: 'e5', window: '48h', plays: 2000, followers: 5, finish: 22 },
    { episode: 'e1', window: '24h', plays: 4000, followers: 30, finish: 50 },
  ]
  const report = buildCalibration({ topics, episodes, topicScores, metrics, minSamples: 5 })
  assert.equal(report.scoredTopics, 5)
  assert.equal(report.matchedWorks, 5)
  assert.equal(report.observationCount, 6)
  const w24 = report.windows.find((w) => w.window === '24h')
  const w48 = report.windows.find((w) => w.window === '48h')
  assert.equal(w24.sufficient, false)
  assert.equal(w24.correlations.length, 0)
  assert.equal(w48.sufficient, true)
  assert.equal(w48.highTier.count, 2)
  assert.equal(w48.highTier.avgScore, 88)
  assert(w48.highTier.avgPlays > w48.restTier.avgPlays)
  assert(w48.highPlayLowFollow.some((x) => x.episodeId === 'e2'))
  const totalCorr = w48.correlations.find((c) => c.key === 'total')
  assert(totalCorr.plays > 0.9)
  assert(totalCorr.finish > 0.9)
})

test('collection requires a real date within 14 local calendar days', () => {
  const row = {
    ...Object.fromEntries(topicDimensions.map((d) => [d.key, 90])),
    source_url: 'https://example.test/item',
    grade: 'A',
    needs_quota: 0,
  }
  const now = new Date(2028, 2, 14, 23, 59)
  for (const collected of [undefined, '', '2028-02-30', 'invalid', '2028-03-15', '2028-02-28']) {
    assert.equal(
      evaluateCandidate({ ...row, collected }, { now }).eligible,
      false,
      String(collected),
    )
  }
  assert(evaluateCandidate({ ...row, collected: '2028-02-29' }, { now }).eligible)
})

test('delivery separates blocking issues from warnings and uses delivery actions', () => {
  const version = { width: 1080, height: 1920, audio: true, duration: 30, fps: 30, burned: true }
  for (const patch of [
    { burned: false, cues: ' ' },
    { width: 0 },
    { duration: 0 },
    { audio: false },
    { audio: null },
  ]) {
    const result = evaluateDelivery({ version: { ...version, ...patch } })
    assert.equal(result.ready, false)
    assert(result.blockers.length)
    assert.match(result.action, /待处理/)
  }
  const wide = evaluateDelivery({ version: { ...version, width: 1920, height: 1080 } })
  assert(wide.warnings.length)
  assert.equal(wide.ready, true)
  assert.equal(wide.blockers.length, 0)
  assert.match(wide.action, /复核/)
  assert.equal(evaluateDelivery({ version, openCount: 1 }).ready, false)
})

test('calibration counts unique projects, skips unbound scores and requires enough valid pairs', () => {
  const episodes = Array.from({ length: 7 }, (_, i) => ({
    id: i,
    topic: 't' + i,
    scoreId: 's' + i,
  }))
  const topicScores = episodes.map(({ topic, scoreId }, i) => ({
    id: scoreId,
    version: 'v2',
    topic,
    total: 80 + i,
    grade: 'A',
  }))
  episodes[5].scoreId = null
  episodes[6].scoreId = 's0'
  const metrics = episodes.map(({ id }, i) => ({
    episode: id,
    window: '24h',
    plays: 100 + i,
    updated: '2026-03-02',
    finish: i < 3 ? i : null,
    followers: i < 4 ? i : null,
  }))
  metrics.push({
    ...metrics[0],
    url: 'https://example.test/alias',
    updated: '2026-03-01',
    plays: 9999,
  })
  const report = buildCalibration({ episodes, topicScores, metrics })
  assert.equal(report.matchedWorks, 5)
  assert.equal(report.observationCount, 6)
  const [w] = report.windows
  assert.equal(w.sampleCount, 5)
  assert.equal(w.highTier.avgPlays, 102)
  assert.deepEqual(w.validCounts, { plays: 5, finish: 3, per1k: 4 })
  assert.equal(w.correlations[0].plays, 1)
  assert.equal(w.correlations[0].finish, null)
  assert.equal(w.correlations[0].per1k, null)
  const sparse = buildCalibration({
    episodes,
    topicScores,
    metrics: metrics.map((m) => ({ ...m, plays: null })),
  })
  assert.equal(sparse.windows[0].sufficient, false)
})

test('topic_scores persist per account and reject cross-account references', async (t) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'scores test-')))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const app = server(dir, { online: async () => false })
  await new Promise((ok) => app.listen(0, '127.0.0.1', ok))
  t.after(
    () =>
      new Promise((ok) => {
        app.close(ok)
        app.closeAllConnections()
      }),
  )
  const url = 'http://127.0.0.1:' + app.address().port + '/'
  const reg = registry(dir)
  const a = reg.create('账号A', () => {})
  const b = reg.create('账号B', () => {})
  reg.close()

  const post = (path, body) =>
    fetch(url + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })

  const created = await (
    await post('w/' + a.id + '/api/action', {
      type: 'topic',
      revision: 0,
      title: '测试选题',
      kind: '经验分享',
      budget: 0,
      source: 'https://example.org/item',
    })
  ).json()
  const topicId = created.topics[0].id

  const payload = {
    topic: topicId,
    demand: 85,
    fit: 80,
    emotion: 75,
    value: 80,
    differentiation: 78,
    growth: 70,
    timeliness: 65,
    interaction: 60,
    evidence_grade: 'A',
    collected: today(),
    needs_quota: 0,
    total: 99, // must be ignored; server computes authoritative score
    grade: 'S',
  }
  // Cross-account reference must be rejected
  assert.equal((await post('w/' + b.id + '/api/topic-scores', payload)).status, 400)
  // Valid account saves authoritative server-computed V2 score
  const res = await post('w/' + a.id + '/api/topic-scores', payload)
  assert.equal(res.status, 201)
  const saved = await res.json()
  assert.equal(saved.total, 77.2)
  assert.equal(saved.grade, 'B')
  assert.equal(saved.eligible, true)

  // Verify persistence via reopen
  const dbA = openDatabase(join(dir, 'accounts', a.id))
  const dbB = openDatabase(join(dir, 'accounts', b.id))
  try {
    assert.equal(listTopicScores(dbA).length, 1)
    assert.equal(listTopicScores(dbB).length, 0)
    const gated = saveTopicScore(dbA, {
      ...payload,
      format: 'A',
      needs_quota: 1,
      source_url: 'https://example.test/history',
      collected: '2020-01-01',
    })
    assert.equal(gated.format, 'A')
    assert.equal(gated.source_url, 'https://example.test/history')
    assert.equal(gated.collected, '2020-01-01')
    const retry = saveTopicScore(dbA, { ...payload, collected: undefined, needs_quota: undefined })
    assert.match(retry.flags.join(), /素材待核实/)
    assert.match(retry.flags.join(), /需确认额度/)
    assert.match(retry.flags.join(), /时效已过期/)
    const verified = saveTopicScore(dbA, {
      ...payload,
      material_ready: true,
      needs_quota: 1,
      quota_approved: true,
    })
    assert.equal(verified.eligible, true)
    assert.equal(verified.material_ready, true)
    assert.equal(verified.quota_approved, true)
    const chosen = await (
      await post('w/' + a.id + '/api/action', {
        type: 'choose',
        id: topicId,
        revision: created.revision,
      })
    ).json()
    assert.equal(chosen.episodes[0].scoreId, verified.id)
    saveTopicScore(dbA, { ...payload, demand: 0 })
    assert.equal(dbA.prepare('SELECT scoreId FROM episodes').get().scoreId, verified.id)
    const create = {
      type: 'topic',
      revision: chosen.revision,
      title: '同时创建',
      kind: '经验分享',
      budget: 0,
      source: 'https://example.test/score',
      createProject: true,
    }
    const failed = await post('w/' + a.id + '/api/action', {
      ...create,
      pendingScore: { ...payload, fit: 101 },
    })
    assert.equal(failed.status, 400)
    assert.equal(dbA.prepare('SELECT count(*) AS n FROM episodes').get().n, 1)
    const next = await (
      await post('w/' + a.id + '/api/action', { ...create, pendingScore: payload })
    ).json()
    const locked = listTopicScores(dbA).find((x) => x.id === next.episodes[0].scoreId)
    assert.equal(locked.topic, next.topics[0].id)
    assert.equal(locked.source_url, create.source)
    assert.throws(() => saveTopicScore(dbA, { ...payload, fit: 120 }), /0 到 100/)
  } finally {
    dbA.close()
    dbB.close()
  }
})

test('frame sampling survives partial reads and distinguishes frozen and cut intervals', async () => {
  const size = 180 * 320
  const frames = Buffer.concat([Buffer.alloc(size * 3), Buffer.alloc(size, 255)])
  const result = await motion([
    frames.subarray(0, 7),
    frames.subarray(7, size + 9),
    frames.subarray(size + 9),
  ])
  assert.equal(result.samples, 4)
  assert.deepEqual(result.cuts, [1.5])
  assert.deepEqual(result.spans, [{ start: 0, end: 1 }])
  assert.equal((await motion([Buffer.alloc(size)])).stillPercent, null)
  await assert.rejects(() => motion([frames.subarray(1)]), /incomplete/)
})

test('schema 11 upgrade locks only pre-project scores and retains unknown evidence across restarts', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'upgrade-scores-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const old = new DatabaseSync(join(dir, 'studio.sqlite'))
  for (const name of [
    '001-studio',
    '002-profile',
    '003-library',
    '004-catalog',
    '005-research',
    '006-production',
    '007-workflow',
    '008-storyboards',
    '009-returns',
    '010-douyin',
    '011-scoring',
  ]) {
    old.exec(
      readFileSync(new URL('../storage/migrations/' + name + '.sql', import.meta.url), 'utf8'),
    )
  }
  old.exec(`
    PRAGMA user_version=11;
    INSERT INTO topics(id,position,title,kind,status,origin,created) VALUES
      ('a',0,'甲','测试','已选','测试','2026-01-01'), ('b',1,'乙','测试','已选','测试','2026-01-01');
    INSERT INTO episodes(id,position,title,stage,created,topic) VALUES
      ('e1',0,'甲','待编排','2026-02-01','a'), ('e2',1,'乙','待编排','2026-02-01','b');
  `)
  const insert = old.prepare(`INSERT INTO topic_scores VALUES (
    ?, ?, ?, 'v2', 90,90,90,90,90,90,90,90,90,'S','A',0,0,'["素材待核实"]',NULL)`)
  insert.run('before', 'a', '2026-01-15')
  insert.run('after', 'a', '2026-03-15')
  insert.run('late', 'b', '2026-03-15')
  old.close()
  for (let i = 0; i < 2; i++) {
    const db = openDatabase(dir)
    try {
      assert.deepEqual(
        db
          .prepare('SELECT scoreId FROM episodes ORDER BY id')
          .all()
          .map((x) => x.scoreId),
        ['before', null],
      )
      const rows = listTopicScores(db)
      assert.equal(rows.length, 3)
      assert.equal(rows[0].format, 'A')
      assert.equal(rows[0].collected, null)
      assert.equal(rows[0].source_url, null)
      assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), [])
    } finally {
      db.close()
    }
  }
})

test('same topic and history IDs in two accounts keep independent gates, locks and backups', async (t) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'score accounts-')))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const dir = join(root, 'work')
  const reg = registry(dir)
  const accounts = ['A', 'B'].map((format) =>
    reg.create(format, (_, db) => {
      db.exec(`
      INSERT INTO assets VALUES ('same', '合成历史', '', 'text', 'same.txt', 'test', 0);
      INSERT INTO topics(id,position,title,kind,status,origin,created,researchAsset,researchPosition)
        VALUES ('t',0,'相同选题','测试','候选','测试','2026-01-01','same',1);
    `)
      db.prepare(
        `INSERT INTO research_items(asset,position,collected,batch,format,needs_quota)
      VALUES ('same',1,?,'候选',?,0)`,
      ).run(today(), format)
    }),
  )
  reg.close()
  const app = server(dir, { online: async () => false })
  await new Promise((ok) => app.listen(0, '127.0.0.1', ok))
  t.after(() => app.close())
  const post = async (account, path, data) => {
    const url = 'http://127.0.0.1:' + app.address().port + '/w/' + account.id + '/api/' + path
    return fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
    })
  }
  const payload = {
    topic: 't',
    source_url: 'https://example.test/history',
    evidence_grade: 'A',
    needs_quota: 0,
    ...Object.fromEntries(topicDimensions.map((d) => [d.key, 90])),
  }
  const invalid = await post(accounts[0], 'topic-scores', {
    ...payload,
    research: { asset: '../other', position: 1 },
  })
  assert.equal(invalid.status, 400)
  const results = await Promise.all(
    accounts.map(async (account) => {
      const score = await (await post(account, 'topic-scores', payload)).json()
      const choice = await (
        await post(account, 'action', { type: 'choose', id: 't', revision: 0 })
      ).json()
      assert.equal(choice.episodes[0].scoreId, score.id)
      return score
    }),
  )
  assert.notEqual(results[0].id, results[1].id)
  assert.deepEqual(
    results.map((x) => x.eligible),
    [false, true],
  )
  assert.deepEqual(results[0].flags, ['素材待核实'])
  const copy = join(root, 'backup')
  backup(dir, accounts[0].id, copy)
  const recovered = restore(join(root, 'restored'), copy)
  const db = openDatabase(join(root, 'restored', 'accounts', recovered.id))
  try {
    assert.deepEqual(listTopicScores(db), [results[0]])
    assert.equal(db.prepare('SELECT scoreId FROM episodes').get().scoreId, results[0].id)
  } finally {
    db.close()
  }
})
