import test from 'node:test'
import assert, { doesNotMatch, equal, match } from 'node:assert/strict'
import { readFileSync, existsSync } from 'node:fs'
import { fixture, rounds } from '../integrations/ego-lite/ego-check.mjs'

test('本机模拟上传只接受匹配的测试文件，不重复接收', async () => {
  const job = await fixture()
  try {
    const origin = new URL(job.url).origin
    equal(new URL(job.url).hostname, '127.0.0.1')
    const form = await (await fetch(job.url)).text()
    match(form, /本地模拟稿/)
    doesNotMatch(form, /发布|https?:\/\//)
    const upload = async (name, body, from = origin) =>
      (await fetch(job.url + name, { method: 'POST', body, headers: { origin: from } })).status
    const movie = readFileSync(job.video)
    equal(await upload('video', movie, 'https://example.invalid'), 403)
    equal(await upload('other', movie), 404)
    equal(await upload('video', Buffer.alloc(movie.length)), 422)
    equal(await upload('cover', movie), 400)
    equal(await upload('video', movie), 204)
    equal(await upload('video', movie), 409)
    equal(await upload('cover', readFileSync(job.cover)), 204)
    equal(job.received.size, 2)
    const scripts = rounds(job)
    equal(scripts.length, 4)
    const AsyncFunction = (async () => {}).constructor
    for (const s of scripts) {
      new AsyncFunction(s)
      assert(s.includes(job.name))
      doesNotMatch(s, /https:|process.env|execFile|child_process/)
    }
    assert(scripts[1].indexOf('waitForFileChooser') < scripts[1].indexOf('page.click'))
    match(scripts[3], /finish/)
  } finally {
    job.close()
  }
  assert(!existsSync(job.video))
  assert(!existsSync(job.cover))
})
