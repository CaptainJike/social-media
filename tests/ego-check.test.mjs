import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, existsSync } from 'node:fs'
import { fixture, rounds } from '../integrations/ego-lite/ego-check.mjs'

test('本机模拟上传只接受匹配的测试文件，不重复接收', async () => {
  const job = await fixture()
  try {
    const origin = new URL(job.url).origin
    assert.equal(new URL(job.url).hostname, '127.0.0.1')
    const form = await (await fetch(job.url)).text()
    assert.match(form, /本地模拟稿/)
    assert.doesNotMatch(form, /发布|https?:\/\//)
    const upload = async (name, body, from = origin) =>
      (await fetch(job.url + name, { method: 'POST', body, headers: { origin: from } })).status
    const movie = readFileSync(job.video)
    assert.equal(await upload('video', movie, 'https://example.invalid'), 403)
    assert.equal(await upload('other', movie), 404)
    assert.equal(await upload('video', Buffer.alloc(movie.length)), 422)
    assert.equal(await upload('cover', movie), 400)
    assert.equal(await upload('video', movie), 204)
    assert.equal(await upload('video', movie), 409)
    assert.equal(await upload('cover', readFileSync(job.cover)), 204)
    assert.equal(job.received.size, 2)
    const scripts = rounds(job)
    assert.equal(scripts.length, 4)
    const AsyncFunction = (async () => {}).constructor
    for (const s of scripts) {
      new AsyncFunction(s)
      assert.ok(s.includes(job.name))
      assert.doesNotMatch(s, /https:|process.env|execFile|child_process/)
    }
    assert.ok(scripts[1].indexOf('waitForFileChooser') < scripts[1].indexOf('page.click'))
    assert.match(scripts[3], /finish/)
  } finally {
    job.close()
  }
  assert.ok(!existsSync(job.video))
  assert.ok(!existsSync(job.cover))
})
