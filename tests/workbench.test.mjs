import test from 'node:test'
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { fixture } from './fixture.mjs'

test('selection persists, duplicate actions and stale edits cannot create duplicate episodes', async (t) => {
  const { read, post, url } = await fixture(t)
  const initial = await read()
  assert.equal(initial.revision, 0)
  assert.equal(initial.fees[0].actual, null)
  assert.equal(initial.reviews[0].result, '候选')
  const choose = { revision: 0, type: 'choose', id: initial.topics[0].id }
  const res = await post(choose)
  assert.equal(res.status, 200)
  assert.equal((await post(choose)).status, 409)
  assert.equal((await post({ ...choose, revision: 1 })).status, 400)
  const { episodes } = await read('/api/queue')
  assert.equal(episodes.length, 2)
  assert.equal(episodes[0].brief.id, choose.id)
  assert.equal(episodes[0].stage, '待编排')
  assert.equal(
    (
      await post({
        type: 'fee',
        revision: 1,
        episode: 'fixture-episode',
        task: 'fixture-order-001',
        estimate: 2.5,
        status: '在途',
      })
    ).status,
    400,
  )
  assert.equal(
    (await post({ type: 'settle', revision: 1, id: 'fixture-charge', actual: '1.23' })).status,
    200,
  )
  assert.equal((await read()).fees[0].actual, 1.23)
  const cross = await fetch(url + '/api/state', { headers: { Origin: 'https://other.example' } })
  assert.equal(cross.status, 403)
  assert.equal((await fetch(url + '/data/studio.json')).status, 404)
})
test('media range, time-coded notes, revision-specific approval and SRT replacement', async (t) => {
  const { read, post, url, prefix } = await fixture(t)
  const v = (await read()).projects[0].exports[0]
  assert.equal(v.duration, 2)
  const bytes = await fetch(url + v.url, { headers: { Range: 'bytes=32-47' } })
  assert.equal(bytes.status, 206)
  assert.equal((await bytes.arrayBuffer()).byteLength, 16)
  const note = {
    type: 'note',
    revision: 0,
    episode: 'fixture-episode',
    time: 1,
    text: '核对第一句话',
    version: v.key,
  }
  assert.equal((await post({ ...note, time: 9 })).status, 400)
  assert.equal((await post(note)).status, 200)
  const review = {
    type: 'review',
    result: '通过',
    version: v.key,
    revision: 1,
    episode: 'fixture-episode',
  }
  assert.equal((await post(review)).status, 400)
  await post({ type: 'resolve', id: (await read()).notes[0].id, revision: 1 })
  assert.equal((await post({ ...review, revision: 2 })).status, 200)
  writeFileSync(prefix + '.srt', '1\n00:00:00,100 --> 00:00:01,200\n新版本\n')
  assert.notEqual((await read()).projects[0].exports[0].key, v.key)
  assert.equal((await post({ ...review, revision: 3 })).status, 400)
})

test('RSS discovery limits age, removes duplicates, rejects non-web links and missing dates', async () => {
  const { parseFeed } = await import('../modules/topics/feed.mjs')
  const now = Date.parse('2026-10-11T10:00:00Z')
  const entry = (url, day = 10) =>
    '<item><title><![CDATA[AI 线索]]></title><link>' +
    url +
    '</link><pubDate>2026-10-' +
    day +
    'T09:00:00Z</pubDate></item>'
  const result = parseFeed(
    '<rss><channel>' +
      entry('https://example.org/1').repeat(2) +
      entry('https://example.org/2', '08') +
      entry('file:///wrong') +
      entry('https://example.org/3', 'unknown') +
      '</channel></rss>',
    now,
  )
  assert.equal(result.length, 1)
  assert.equal(result[0].title, 'AI 线索')
})

test('进度修改只替换当前项目，失败时保留原值及修订号', async (t) => {
  const { read, post } = await fixture(t)
  const initial = await read()
  const action = { type: 'stage', episode: initial.episodes[0].id, stage: '写稿中', revision: 0 }
  assert.equal((await post({ ...action, progress: 'x'.repeat(1001) })).status, 400)
  assert.equal((await read()).revision, 0)
  assert.equal((await post({ ...action, progress: '待校对' })).status, 200)
  const saved = await read()
  assert.equal(saved.revision, 1)
  assert.deepEqual(saved.episodes[0], {
    ...initial.episodes[0],
    stage: '写稿中',
    progress: '待校对',
  })
  for (const key of ['topics', 'notes', 'fees', 'reviews', 'metrics'])
    assert.deepEqual(saved[key], initial[key])
})
