import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import { mkdtempSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { server } from '../server/main.mjs'
import { backup, restore } from '../tools/backup.mjs'

test('B0 isolated edition: same-name scopes, metadata baseline and disaster clone', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'p0-bench-'))
  const root = join(dir, 'primary')
  const app = server(root)
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  await new Promise((ok, fail) => app.once('error', fail).listen(0, '127.0.0.1', ok))
  const origin = 'http://127.0.0.1:' + app.address().port
  const query = async (path, body) => {
    const res = await fetch(
      origin + path,
      body
        ? {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(body),
          }
        : {},
    )
    assert.ok(res.ok, String(res.status))
    return res.json()
  }
  let ids
  try {
    const prefix = '/api/accounts'
    ids = await Promise.all(
      Array.from({ length: 20 }, (_, i) =>
        query(prefix, { name: '合成频道' + i }).then((x) => x.id),
      ),
    )
    const path = (id) => '/w/' + id + '/api/'
    const samples = [[], []]
    await Promise.all(
      ids.map(async (id, i) => {
        const p = path(id)
        const topic = await query(p + 'action', {
          type: 'topic',
          title: '同题',
          kind: '经验分享',
          budget: 0,
          revision: 0,
          createProject: true,
        })
        const episode = topic.episodes[0].id
        const stop = performance.now() + Number(process.env.P0_SECONDS || 0) * 1000
        let n = 0
        do {
          const start = performance.now()
          const board = await query(p + 'board/' + episode)
          const mid = performance.now()
          const saved = await query(p + 'board', {
            episode,
            script: '片段' + i + '-' + n,
            revision: board.revision,
            ratio: 'square',
            shots: [],
          })
          const end = performance.now()
          assert.equal(saved.revision, n + 1)
          if (n > 0) {
            samples[0].push(mid - start)
            samples[1].push(end - mid)
          }
          n++
          if (process.env.P0_SECONDS) await new Promise((done) => setTimeout(done, 1000))
        } while (n < 3 || performance.now() < stop)
      }),
    )
    for (const [i, a] of samples.entries()) {
      a.sort((x, y) => x - y)
      t.diagnostic(
        JSON.stringify({
          probe: i ? 'write' : 'read',
          requests: a.length,
          p95ms: a[Math.floor(a.length * 0.95)],
        }),
      )
    }
  } finally {
    await new Promise((ok) => app.close(ok))
  }
  const start = performance.now()
  const dest = join(dir, 'copy')
  backup(root, ids[0], dest)
  const other = restore(join(dir, 'secondary'), dest)
  assert.notEqual(other.id, ids[0])
  assert.ok(statSync(join(dir, 'secondary', 'accounts', other.id, 'studio.sqlite')).size)
  t.diagnostic('backup + restore ms ' + (performance.now() - start))
})
