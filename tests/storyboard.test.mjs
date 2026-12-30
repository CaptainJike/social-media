import { videoSource } from '../modules/editor/inspection.mjs'
import { sampleMedia, tempDir, listen, postJson } from './helpers.mjs'
import test from 'node:test'
import { withEditor } from '../integrations/editor-mcp.mjs'
import { setTimeout as pause } from 'node:timers/promises'
import assert from 'node:assert/strict'
import { readFileSync, existsSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { execFileSync } from 'node:child_process'
import { server } from '../server/main.mjs'
import { backup, restore } from '../tools/backup.mjs'

test('video probes stay local and invalidate on file replacement', async (t) => {
  function library(width) {
    const path = join(tempDir(t, 'probe-'), 'same.mp4')
    const lib = { probes: new Map(), files: new Map([['same', path]]), assets: [{ type: 'video', url: '/media/same' }] }
    const write = w => sampleMedia(path, 'color=s=' + w + 'x90:r=10:d=1')
    write(width)
    return { read: async () => (await videoSource(lib, 'same')).info.width, write, cache: () => lib.probes.get(path) }
  }
  const a = library(160), b = library(240)
  assert.deepEqual(await Promise.all([a.read(), b.read()]), [160, 240])
  const cached = a.cache()
  assert.ok(cached)
  await a.read()
  assert.equal(a.cache(), cached)
  a.write(320)
  assert.deepEqual(await Promise.all([a.read(), b.read()]), [320, 240])
})

// Optional integration test with real local editors. Only touch generated, temporary projects.
async function exportNative(native, root) {
  const path = native.folder
  assert(path.startsWith(root + '/'))
  await withEditor(
    native.kind,
    dirname(path),
    [root],
    new AbortController().signal,
    async (call) => {
      if (native.kind === 'concat') {
        await call('project_open', { path })
        const { job } = await call('export_start', {
          path,
          output: join(path, '成片.mp4'),
          crf: 20,
          codec: 'h264',
        })
        await call('export_wait', { job, timeoutSeconds: 30 })
        await call('project_close', { path, save: false })
        assert(existsSync(join(path, '成片.mp4')))
      } else {
        const json = (f) => JSON.parse(readFileSync(join(path, f), 'utf8'))
        const project = json('project.json')
        const clip = Object.keys(json('assets-index.json')).find((k) =>
          k.startsWith('assets/videos/'),
        )
        await call('opentv_stitch_video', {
          projectId: project.id,
          canvasId: project.activeCanvasId,
          clipPaths: [clip],
          outputFilename: '成片.mp4',
          width: 320,
          height: 180,
          fps: 30,
          keepClipAudio: true,
          subtitles: [{ startSec: 0, endSec: 1, text: '开场' }],
        })
      }
    },
  )
}
async function start(t, root) {
  const app = server(root)
  const { origin, stop } = await listen(t, app)
  const url = origin + '/'
  return { url, base: (await fetch(url)).url, stop }
}
async function request(url, body, status = 200) {
  const res = await fetch(
    url,
    body
      ? {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        }
      : {},
  )
  const result = await res.json()
  assert.equal(res.status, status, result.error)
  return result
}
async function upload(base, filename) {
  const r = await fetch(base + 'api/assets', {
    method: 'POST',
    headers: {
      'content-type': 'application/octet-stream',
      'x-file-name': encodeURIComponent('demo' + filename.slice(-4)),
    },
    body: readFileSync(filename),
  })
  assert.equal(r.status, 201)
  return (await r.json()).id
}
async function episode(base) {
  const state = await request(base + 'api/state')
  const data = await request(base + 'api/action', {
    type: 'topic',
    title: '一日旅行',
    kind: state.options.kinds[0],
    createProject: true,
    revision: state.revision,
    budget: 0,
  })
  return data.episodes[0].id
}

test('shot order, cuts, silence, subtitle drafts and account isolation survive restart and restore', async (t) => {
  const tmp = tempDir(t, 'board-test-')
  const root = join(tmp, '独立 账号')
  const { base: a, url, stop } = await start(t, root)
  const next = await request(url + 'api/accounts', { name: '第二账号' }, 201)
  const b = url + 'w/' + next.id + '/'
  const file = join(tmp, 'sample.mp4'),
    image = join(tmp, 'image.png')
  sampleMedia(file, 'testsrc2=size=320x180:rate=30:duration=2', 'sine=frequency=610:duration=2')
  sampleMedia(image, 'color=c=red:s=200x300', null, null)
  const [id, other] = await Promise.all([episode(a), episode(b)])
  const [clip, again] = await Promise.all([upload(a, file), upload(b, file)])
  const still = await upload(a, image)
  assert.notEqual(clip, again)
  assert.equal(await upload(a, file), clip)
  const shots = [
    { line: '开场', visual: '街景', offsetFrames: 15, frames: 30, asset: clip },
    { line: '结尾', visual: '静物', offsetFrames: 0, frames: 15, asset: still },
  ]
  const board = { episode: id, revision: 0, shots, script: '开场\n结尾', ratio: 'source' }
  const save = a + 'api/board',
    read = save + '/' + id
  await request(b + 'api/board/' + id, null, 404)
  await request(b + 'api/board', { ...board, episode: other }, 400)
  for (const patch of [
    { asset: '../other.mp4' },
    { frames: 0 },
    { offsetFrames: -1 },
    { line: '长'.repeat(25) },
  ]) {
    await request(save, { ...board, shots: [{ ...shots[0], ...patch }] }, 400)
  }
  await request(save, { ...board, shots: [{ ...shots[0], frames: 80 }, shots[1]] })
  const build = a + 'api/assemble'
  await request(build, { kind: 'local', episode: id, revision: 1 }, 400)
  const results = await Promise.all(
    [1, 2].map(() =>
      postJson(save, { ...board, revision: 1 }),
    ),
  )
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 409])
  assert.equal((await request(save, { ...board, revision: 2 })).revision, 2)
  const edit = { kind: 'local', episode: id, revision: 2 }
  await request(build, { ...edit, revision: 1 }, 409)
  const output = await request(build, edit)
  assert.equal((await request(build, edit)).reused, true)
  const draft = 'api/captions/drafts/' + output.target
  const doc = await request(a + draft)
  assert.equal(doc.manual, true)
  assert.deepEqual(
    doc.cues.map((c) => [c.text, c.start, c.end]),
    [
      ['开场', 0, 1],
      ['结尾', 1, 1.5],
    ],
  )
  assert.equal((await fetch(b + draft)).status, 404)
  assert.equal((await request(b + 'api/board/' + other)).shots.length, 0)
  const key = (await request(a + 'api/state')).account.id
  const master = join(root, 'accounts', key, 'drafts', output.target, 'clean.mp4')
  const probe = JSON.parse(
    execFileSync('ffprobe', [
      '-v',
      'error',
      '-show_entries',
      'stream=codec_type,width,height,nb_frames,duration',
      '-of',
      'json',
      master,
    ]),
  )
  assert.equal(probe.streams[0].nb_frames, '45')
  assert.equal(probe.streams[1].codec_type, 'audio')
  assert(Math.abs(+probe.streams[1].duration - 1.5) < 0.03)
  const rgb = execFileSync('ffmpeg', [
    '-v',
    'error',
    '-ss',
    '1.2',
    '-i',
    master,
    '-vf',
    'crop=10:10',
    '-frames:v',
    '1',
    '-f',
    'rawvideo',
    '-pix_fmt',
    'rgb24',
    'pipe:1',
  ])
  assert(rgb[0] > 220 && rgb[1] < 40)
  if (process.env.STORYBOARD_TEST_EDITORS === '1') {
    for (const kind of ['opentv', 'concat']) {
      const native = await request(build, { ...edit, kind })
      assert(native.available && native.version)
      assert(existsSync(join(native.folder, kind === 'opentv' ? 'project.json' : 'project.concat')))
      assert.equal((await request(build, { ...edit, kind })).id, native.id)
      await exportNative(native, root)
    }
    let returned = []
    const deadline = Date.now() + 25000
    while (returned.length < 2 && Date.now() < deadline) {
      await pause(350)
      returned = (await request(a + 'api/state')).captionVersions.filter((v) => v.returned)
    }
    assert.equal(returned.length, 2)
    assert(
      returned.every(
        (v) =>
          v.episodeId === id &&
          v.output &&
          v.revision === edit.revision &&
          v.width === 320 &&
          v.audio,
      ),
    )
    assert.match(returned.find((v) => v.kind === 'opentv').cues, /开场/)
    assert.equal(returned.find((v) => v.kind === 'concat').frames, 45)
    assert.equal((await request(b + 'api/state')).captionVersions.length, 0)
    assert((await request(read)).sources.some((x) => x.group.startsWith('OpenTV')))
  }
  await request(b + 'api/reveal-edit', { episode: other, id: output.id }, 404)
  const extra = {
    ...board,
    episode: other,
    revision: 0,
    shots: [
      { ...shots[0], asset: again, frames: 9 },
      { ...shots[0], asset: again, offsetFrames: 0, frames: 12, line: '结尾' },
    ],
  }
  await request(b + 'api/board', extra)
  const second = { kind: 'local', episode: other, revision: 1 }
  const repeated = await request(b + 'api/assemble', second)
  assert.equal((await request(b + 'api/captions/drafts/' + repeated.target)).duration, 0.7)
  if (process.env.STORYBOARD_TEST_EDITORS === '1') {
    for (const kind of ['opentv', 'concat'])
      assert((await request(b + 'api/assemble', { ...second, kind })).available)
  }
  await stop()
  const againApp = await start(t, root)
  assert.deepEqual((await request(againApp.base + 'api/board/' + id)).shots, shots)
  await againApp.stop()
  backup(root, key, join(tmp, 'snapshot'))
  const copy = join(tmp, 'copy')
  restore(copy, join(tmp, 'snapshot'))
  const restored = await start(t, copy)
  const saved = await request(restored.base + 'api/board/' + id)
  assert.deepEqual(saved.shots, shots)
  assert.equal(saved.outputs.filter((o) => o.available).length, 1)
  assert.equal((await request(restored.base + draft)).duration, 1.5)
})
