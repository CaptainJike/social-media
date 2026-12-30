import { cueIndex } from '../modules/editor/frame.mjs'
import test from 'node:test'
import { deepEqual, equal, notEqual } from 'node:assert/strict'
import {
  findId,
  forEpisode,
  coversFor,
  sourceVideos,
  versions,
  latestExports,
  ready,
  latestScoreFor,
} from '../web/src/versions.mjs'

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
  equal(versions({ ...a, fees: [] }), list)
  for (const key of ['reviews', 'projects', 'captionVersions', 'episodes'])
    notEqual(versions({ ...a, [key]: [] }), list)
  deepEqual(
    list.map((v) => [v.key, v.result]),
    [
      ['d', '待审核'],
      ['e', '通过'],
      ['c', '通过'],
    ],
  )
  equal(versions(a), list)
  equal(latestExports(list).get('a').key, 'e')
  equal(latestScoreFor(a, 't').total, 80)
  equal(latestScoreFor(a, 'x'), null)
  deepEqual(
    ready(a).map((v) => v.key),
    ['e'],
  )
  equal(versions(b)[0].episode.title, '乙')
  notEqual(versions(b), list)
  const edited = { ...a, reviews: [{ version: 'e', result: '需修改' }, ...a.reviews] }
  equal(ready(edited).length, 0)
  equal(ready(a).length, 1)
  equal(ready({ ...a, publications: [] }).length, 2)
})

test('素材和项目记录以各账号的列表为界，同名同 ID 互不覆盖', () => {
  const photo = { id: 'a', title: '样例', type: 'image', format: 'PNG', episode: 'x' }
  const clip = { ...photo, type: 'video', format: 'MP4', url: '/media/example' }
  const a = [photo, { ...photo, id: 'b', episode: 'y' }]
  const b = [clip]
  equal(findId(a, 'a'), photo)
  equal(findId(b, 'a'), clip)
  deepEqual(coversFor(b), [])
  deepEqual(sourceVideos(a), [])
  deepEqual(sourceVideos(b), [clip])
  deepEqual(forEpisode(a, 'x'), [photo])
  deepEqual(forEpisode(b, 'x'), [clip])
  equal(forEpisode(b, 'x'), forEpisode(b, 'x'))
  deepEqual(forEpisode(b, 'y'), [])
  equal(findId([...b, photo], 'a'), clip)
  equal(findId(a, 'a'), photo)
})

test('playback keeps file order through gaps, nested cues and exact boundaries', () => {
  const cues = [[1, 5], [2, 3], [2, 6], [7, 8], [8, 9]].map(([start, end]) => ({ start, end }))
  for (const list of [[], cues, [...cues].reverse()]) {
    const at = cueIndex(list)
    for (let t = 0; t <= 10; t += 0.25)
      equal(at(t), list.findIndex(c => c.start <= t && t < c.end))
  }
})
