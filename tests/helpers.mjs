import { execFileSync } from 'node:child_process'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

export function tempDir(t, prefix) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

export async function listen(t, app) {
  await new Promise((ok, fail) => app.once('error', fail).listen(0, '127.0.0.1', ok))
  const stop = async () => {
    if (!app.listening) return
    await new Promise((done) => {
      app.close(done)
      // Chrome can hold a speculative socket until browser teardown.
      app.closeAllConnections()
    })
  }
  t.after(stop)
  return { origin: 'http://127.0.0.1:' + app.address().port, stop }
}

export async function chromePage(t, width, height) {
  const { chromium } = await import('playwright-core')
  const browser = await chromium.launch({ channel: 'chrome', headless: true })
  t.after(() => browser.close())
  return browser.newPage(width ? { viewport: { width, height } } : {})
}

export function postJson(url, body) {
  return fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
}

// Synthetic media only. A still image has no codec, a silent clip has no audio filter.
export function sampleMedia(path, video, audio, codec = 'libx264') {
  const input = filter => ['-f', 'lavfi', '-i', filter]
  execFileSync('ffmpeg', [
    '-nostdin', '-v', 'error', '-y', ...input(video), ...(audio ? input(audio) : []),
    ...(codec ? ['-c:v', codec] : ['-frames:v', '1']), ...(audio ? ['-c:a', 'aac'] : []), path,
  ])
}
