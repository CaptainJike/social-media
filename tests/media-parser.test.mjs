import test from 'node:test'
import assert, { deepEqual, doesNotMatch, equal, rejects } from 'node:assert/strict'
import { copyFile, readdir, readFile, writeFile, symlink, mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { fixture } from './fixture.mjs'
import { mediaParser, savedMedia } from '../modules/extraction/media-parser.mjs'

const api = '/api/media-parser/'
const demo = {
  platform: '海螺AI',
  watermark: 'platform',
  video_id: 'demo',
  source: 'https://hailuoai.video/zh-Intl/share/ai-video/demo',
  video_list: [
    'https://cdn.hailuoai.video/a.mp4?token=first',
    'https://cdn.hailuoai.video/b.mp4?token=second',
  ],
  title: '合成视频',
  desc: '离线样片',
  author: '',
  is_preview: false,
}
test('local API lists parsers and rejects unsupported, private and cross-origin inputs offline', async (t) => {
  const { read, post, url } = await fixture(t)
  const p = await read(api + 'platforms')
  assert(p.parsers.includes('海螺AI'))
  assert(p.public_html.includes('抖音'))
  equal(
    p.parsers.some((x) => p.public_html.includes(x)),
    false,
  )
  for (const [body, code] of [
    [{ url: 'http://127.0.0.1/private' }, 'UNSUPPORTED_LINK'],
    [{ text: 'https://name:pass@hailuoai.video/share/ai-video/demo' }, 'UNSUPPORTED_LINK'],
    [{ url: 'https://hailuoai.video/zh-Intl/my-work-detail/123' }, 'SHARE_REQUIRED'],
    [{ url: demo.source, dest: '/tmp' }, 'INPUT'],
    [{ text: 'x'.repeat(4097) }, 'INPUT'],
  ]) {
    const res = await post(body, api + 'parse')
    equal(res.status, 400)
    equal((await res.json()).code, code)
  }
  equal((await post({ parseId: 'unknown' }, api + 'import')).status, 410)
  equal(
    (
      await fetch(url + api + 'parse', {
        method: 'POST',
        headers: { Origin: 'https://example.org' },
      })
    ).status,
    403,
  )
  deepEqual(await read(api + 'library'), { assets: [] })
})

test('import uses only a ticket, validates MP4, deduplicates, remembers provenance and streams ranges', async (t) => {
  let downloads = 0
  const { url, dir, read, post, prefix } = await fixture(t, async (job) => {
    if (job.op === 'parse') return demo
    equal(job.op, 'download')
    equal(job.url, demo.video_list[1])
    downloads++
    await copyFile(prefix + '.mp4', job.dest)
  })
  const parse = async () => (await post({ url: demo.source }, api + 'parse')).json()
  const { parseId, expiresAt } = await parse()
  assert(parseId && expiresAt > Date.now())
  deepEqual(await read(api + 'library'), { assets: [] })
  for (const extra of [
    { index: 2 },
    { index: -1 },
    { index: '1' },
    { dest: 'other' },
    { url: 'http://localhost' },
  ])
    equal((await post({ parseId, ...extra }, api + 'import')).status, 400)
  const save = (id = parseId) => post({ parseId: id, index: 1 }, api + 'import')
  const pair = await Promise.all([save(), save()])
  deepEqual(pair.map((r) => r.status).sort(), [200, 201])
  const { asset } = await pair[0].json()
  equal(asset.audio, true)
  equal(asset.watermark, 'platform')
  equal(asset.duration, 2)
  equal(asset.width, 384)
  equal(asset.height, 672)
  equal(asset.index, 1)
  equal(asset.source, demo.source)
  equal((await save()).status, 200)
  equal(downloads, 1)
  equal((await save((await parse()).parseId)).status, 200)
  equal(downloads, 2)
  deepEqual(await readdir(join(dir, 'imports')), [asset.sha256])
  const meta = await readFile(join(dir, 'imports', asset.sha256, 'source.json'), 'utf8')
  doesNotMatch(meta, /token=|cdn\.|parseId|expiresAt/)
  deepEqual((await read(api + 'library')).assets, [asset])
  deepEqual(
    (await read()).assets.find((x) => x.id === asset.id),
    asset,
  )
  const part = await fetch(url + asset.url, { headers: { Range: 'bytes=0-15' } })
  equal(part.status, 206)
  equal((await part.arrayBuffer()).byteLength, 16)
  equal((await fetch(url + '/data/imports/' + asset.sha256 + '/source.json')).status, 404)
})

test('incomplete imports and metadata-only results leave no usable video or temporary files', async (t) => {
  const { dir, post, root } = await fixture(t, async (job) => {
    if (job.op === 'parse') return job.text === 'metadata' ? { ...demo, video_list: [] } : demo
    await writeFile(job.dest, 'not MP4')
  })
  const parse = async (text) => (await post({ text }, api + 'parse')).json()
  equal((await parse('metadata')).parseId, null)
  const { parseId } = await parse('bad')
  const res = await post({ parseId }, api + 'import')
  equal(res.status, 422)
  equal((await res.json()).code, 'NOT_VIDEO')
  deepEqual(await readdir(join(dir, 'imports')), [])
  const target = join(root, 'unsafe')
  await mkdir(target)
  await symlink(join(dir, 'imports'), join(target, 'imports'))
  deepEqual(savedMedia(target), [])
  const parser = mediaParser(target, async () => demo)
  const ticket = await parser.parse({ text: 'unsafe' })
  await rejects(parser.save({ parseId: ticket.parseId }), { code: 'BLOCKED_TARGET' })
})

test('expired tickets cannot download, including after service restart', async (t) => {
  const { dir } = await fixture(t)
  const parser = mediaParser(dir, async () => demo)
  const { parseId } = await parser.parse({ text: 'test' })
  await rejects(mediaParser(dir).save({ parseId }), { code: 'EXPIRED' })
  t.mock.method(Date, 'now', () => Number.MAX_SAFE_INTEGER)
  await rejects(parser.save({ parseId }), { code: 'EXPIRED' })
})
