import { equal } from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync } from 'node:fs'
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

export async function request(url, body, status = 200) {
  const response = await (body == null ? fetch(url) : postJson(url, body))
  const data = await response.json()
  equal(response.status, status, data.error || url)
  return data
}

export function accountClient(origin, id) {
  const url = origin + '/w/' + id + '/'
  const base = url + 'api/'
  const read = () => request(base + 'state')
  const post = (endpoint, body, status) => request(base + endpoint, body, status)
  const cmd = async (body, status, path = 'action') =>
    post(path, { revision: (await read()).revision, ...body }, status)
  return { url, base, read, cmd, post }
}

export function controls(page, scope = '') {
  const button = (name) => page.getByRole('button', { name, exact: true })
  const field = (name) => page.locator(scope + '[name="' + name + '"]')
  const click = (name) => button(name).click()
  const exact = (text) => page.getByText(text, { exact: true })
  const label = (name) => page.getByLabel(name)
  return { button, field, click, exact, label }
}

export function checkLayout(page, height, { extra = '', tag = false, widths = [1280, 390, 320] } = {}) {
  return async (label = page.url()) => {
    for (const width of widths) {
      await page.setViewportSize({ width, height })
      const fits = await page.evaluate(({ extra, tag }) => {
        const panels = document.querySelectorAll('dialog' + extra)
        return document.documentElement.scrollWidth <= innerWidth &&
          (!tag || document.querySelector('.account-tag').clientWidth > 0) &&
          [...panels].every((el) => el.scrollWidth <= el.clientWidth + 1)
      }, { extra, tag })
      equal(fits, true, label + ' at ' + width)
    }
  }
}

// Build exactly the requested historic schema without invoking the current upgrade path.
export function oldStudio(dir, version) {
  const folder = new URL('../storage/migrations/', import.meta.url)
  const files = readdirSync(folder).filter((name) => name.endsWith('.sql')).sort()
  const db = new DatabaseSync(join(dir, 'studio.sqlite'))
  for (let i = 0; i < version; i++) {
    equal(Number(files[i].split('-')[0]), i + 1)
    db.exec(readFileSync(new URL(files[i], folder), 'utf8'))
  }
  return db
}

// Synthetic media only. A still image has no codec, a silent clip has no audio filter.
export function sampleMedia(path, video, audio, codec = 'libx264') {
  const input = filter => ['-f', 'lavfi', '-i', filter]
  execFileSync('ffmpeg', [
    '-nostdin', '-v', 'error', '-y', ...input(video), ...(audio ? input(audio) : []),
    ...(codec ? ['-c:v', codec] : ['-frames:v', '1']), ...(audio ? ['-c:a', 'aac'] : []), path,
  ])
}
