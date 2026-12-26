import test from 'node:test'
import assert from 'node:assert/strict'
import { preflight, evaluateCandidate, rankedCandidates } from '../modules/topics/preflight.mjs'
import { motion } from '../modules/editor/inspection.mjs'

test('historical scores require evidence, full dimensions, quota and material checks', () => {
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
  assert.equal(evaluateCandidate(row).score, 80.5)
  assert.equal(evaluateCandidate({ ...row, headline: null, preset: 99 }).score, null)
  assert(!evaluateCandidate({ ...row, source_url: 'bad' }).eligible)
  assert(!evaluateCandidate({ ...row, format: 'A' }).eligible)
  assert(!evaluateCandidate({ ...row, needs_quota: true }).eligible)
  const sorted = rankedCandidates([
    { ...row, demand: 50 },
    { ...row, banned: true },
    row,
    { ...row, batch: '对标' },
  ])
  assert.equal(sorted.length, 3)
  assert.equal(sorted[0].label, '优先复核')
  assert.equal(sorted[1].label, '储备')
  assert(!sorted[2].eligible)
})

test('script preflight uses original lines, applies account-specific hints only when enabled', () => {
  const input = {
    title: '例',
    text: '开始\n本次实测 3.4% 的素材出现这个问题\n为什么？',
    tags: '#a #a',
  }
  assert.equal(preflight(input).issues.length, 2)
  assert.deepEqual(preflight(input).hooks, input.text.split('\n'))
  assert.match(preflight({ ...input, branded: true }).issues.join(','), /14 字的行 · 2/)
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
