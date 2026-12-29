import test from 'node:test'
import assert from 'node:assert/strict'
import { versions, latestExports, ready, latestScoreFor } from '../web/src/versions.mjs'

test('version lists reuse one unchanged snapshot and preserve review order, scope and ties', () => {
  function state(title) {
    return {
      projects: [{ id: 'p', exports: [{ key: 'e', updated: 2 }] }],
      episodes: [
        { id: 'a', project: 'p', title },
        { id: 'b', title },
      ],
      captionVersions: [
        { episodeId: 'a', key: 'c', updated: 2 },
        { episodeId: 'b', key: 'd', updated: 3 },
        { episodeId: null, key: 'unassigned', updated: 4 },
      ],
      topicScores: [
        { topic: 't', total: 80 },
        { topic: 't', total: 90 },
      ],
      reviews: [
        { version: 'e', result: '通过' },
        { version: 'e', result: '需修改' },
        { version: 'c', result: '通过' },
      ],
      publications: [{ version: 'c' }],
    }
  }
  const a = state('甲'),
    b = state('乙')
  const list = versions(a)
  assert.deepEqual(
    list.map((v) => [v.key, v.result]),
    [
      ['d', '待审核'],
      ['e', '通过'],
      ['c', '通过'],
    ],
  )
  assert.equal(versions(a), list)
  assert.equal(latestExports(list).get('a').key, 'e')
  assert.equal(latestScoreFor(a, 't').total, 80)
  assert.equal(latestScoreFor(a, 'x'), null)
  assert.deepEqual(
    ready(a).map((v) => v.key),
    ['e'],
  )
  assert.equal(versions(b)[0].episode.title, '乙')
  assert.notEqual(versions(b), list)
  const edited = { ...a, reviews: [{ version: 'e', result: '需修改' }, ...a.reviews] }
  assert.equal(ready(edited).length, 0)
  assert.equal(ready(a).length, 1)
  assert.equal(ready({ ...a, publications: [] }).length, 2)
})
