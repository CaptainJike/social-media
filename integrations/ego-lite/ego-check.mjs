// Only the local synthetic fixture below can be targeted. No production credentials or media.
import { execFileSync, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import assert from 'node:assert/strict'

const form = `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>Social Media 本地上传测试</title>
<h1>本地模拟稿</h1><p>合成素材 · 仅发送到本机</p>
<label>视频 <input type="file" accept="video/mp4" id="video"></label>
<button id="choose">选择封面</button><label>标题 <input id="title"></label>
<output id="state">等待视频与封面</output>
<script>
const ok = new Set()
async function accept(key, file) {
  if (!file) return
  const result = await fetch('./' + key, { method: 'POST', body: file, credentials: 'omit' })
  if (result.ok) ok.add(key)
  document.querySelector('#state').textContent = ok.size === 2 ? '已收到两个文件' : '已收到 ' + ok.size + ' 个文件'
}
document.querySelector('#video').onchange = e => accept('video', e.target.files[0])
document.querySelector('#choose').onclick = () => {
  const input = document.createElement('input')
  input.type = 'file'
  input.accept = 'image/png'
  input.onchange = () => accept('cover', input.files[0])
  input.click()
}
</script></html>`

export async function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'social-media-ego-'))
  const video = join(dir, '模拟成片.mp4')
  const cover = join(dir, '测试封面.png')
  const id = randomUUID()
  const base = '/' + id + '/'
  const received = new Set()
  const server = createServer(async (req, res) => {
    const reply = (code, body) =>
      res
        .writeHead(code, {
          'Cache-Control': 'no-store',
          'Content-Type': 'text/html; charset=utf-8',
          'Content-Security-Policy':
            "default-src 'none'; script-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
        })
        .end(body)
    const host = '127.0.0.1:' + server.address().port
    if (
      req.headers.host !== host ||
      (req.headers.origin && req.headers.origin !== 'http://' + host)
    )
      return reply(403)
    if (req.method === 'GET' && req.url === base) return reply(200, form)
    const key = req.url === base + 'video' ? 'video' : req.url === base + 'cover' ? 'cover' : null
    if (!key || req.method !== 'POST') return reply(404)
    if (req.headers.origin !== 'http://' + host) return reply(403)
    try {
      const expected = readFileSync(key === 'video' ? video : cover)
      if (Number(req.headers['content-length']) !== expected.length) return reply(400)
      const chunks = []
      for await (const chunk of req) chunks.push(chunk)
      if (!Buffer.concat(chunks).equals(expected)) return reply(422)
      if (received.has(key)) return reply(409)
      received.add(key)
      reply(204)
    } catch {
      reply(400)
    }
  })
  const close = () => {
    if (server.listening) {
      server.close()
      server.closeAllConnections()
    }
    rmSync(dir, { recursive: true, force: true })
  }
  try {
    execFileSync(
      'ffmpeg',
      [
        '-nostdin',
        '-v',
        'error',
        '-f',
        'lavfi',
        '-i',
        'color=c=navy:s=180x320:d=1:r=24',
        '-c:v',
        'libx264',
        '-pix_fmt',
        'yuv420p',
        video,
        '-frames:v',
        '1',
        cover,
      ],
      { timeout: 10000 },
    )
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    return {
      video,
      cover,
      received,
      close,
      name: 'Social Media本地演练-' + id.slice(0, 12),
      url: 'http://127.0.0.1:' + server.address().port + base,
    }
  } catch (e) {
    close()
    throw e
  }
}

// Only generate trusted code from internal values. Never serve a script execution endpoint.
export function rounds({ name, url, video, cover }) {
  const quote = JSON.stringify
  const resume = 'const task = await useTaskSpace(' + quote(name) + ');'
  const check = `const page = task.page('p1');
    if (await page.url() !== ${quote(url)}) throw Error('本地测试页已切换');
    const view = await page.snapshot();
    if (!String(view).includes('本地模拟稿')) throw Error('模拟页未就绪');`
  return [
    `const task = await createTaskSpace(${quote(name)});
    await task.page('p1').goto(${quote(url)});
    ${check}
    console.log('MOLI_READY')`,
    `${resume}
    ${check}
    await page.fill('#title', '茉莉 · 模拟稿');
    await page.setInputFiles('#video', [${quote(video)}]);
    const picker = page.waitForFileChooser({timeout: 6000});
    await page.click('#choose');
    await (await picker).setFiles(${quote(cover)});
    await page.waitForFunction(() => document.querySelector('#state').textContent === '已收到两个文件', undefined, {timeout: 8000});
    console.log('MOLI_FILES')`,
    `${resume}
    ${check}
    const result = await page.evaluate(() => document.querySelector('#title').value === '茉莉 · 模拟稿' && document.querySelector('#state').textContent === '已收到两个文件');
    if (!result) throw Error('模拟稿状态未保留');
    console.log('MOLI_VERIFIED')`,
    `${resume}
    await task.finish({keep: []});
    console.log('MOLI_FINISHED')`,
  ]
}

function run(bin, code, marker) {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, ['nodejs'], { shell: false, timeout: 30000, killSignal: 'SIGKILL' })
    let output = ''
    function capture(chunk) {
      output = (output + chunk).slice(-32768)
    }
    child.stdout.setEncoding('utf8').on('data', capture)
    child.stderr.setEncoding('utf8').on('data', capture)
    child.on('error', reject)
    child.stdin.on('error', (e) => {
      if (e.code !== 'EPIPE') reject(e)
    })
    child.on('close', (rc, signal) => {
      if (/onboarding/i.test(output)) return reject(Error('请先在 Ego Lite 完成首次设置。'))
      if (/user_control|EGO_TASK_SPACE_USER_CONTROL/.test(output))
        return reject(Error('用户已接管，已停止。'))
      if (signal || rc !== 0 || !output.split(/\r?\n/).some((line) => line.trim() === marker))
        return reject(Error(marker + ' 未通过，请检查 Ego Lite 的任务空间。'))
      resolve()
    })
    child.stdin.end(code)
  })
}

async function main() {
  const local = join(homedir(), '.local/bin/ego-browser')
  const bin = existsSync(local) ? local : 'ego-browser'
  const guide = execFileSync(bin, ['skill'], { encoding: 'utf8', timeout: 6000 })
  if (
    !guide.includes('[ego-browser:skill] end of guide') ||
    ![
      'createTaskSpace',
      'useTaskSpace',
      'setInputFiles',
      'waitForFileChooser',
      'task.finish',
    ].every((k) => guide.includes(k))
  )
    throw Error('本机 Ego Lite 指南不匹配，请先核对版本。')
  const job = await fixture()
  try {
    console.log('仅使用本机模拟素材，任务空间为 ' + job.name)
    const [open, submit, verify, finish] = rounds(job)
    await run(bin, open, 'MOLI_READY')
    await run(bin, submit, 'MOLI_FILES')
    assert.deepEqual(job.received, new Set(['video', 'cover']))
    await run(bin, verify, 'MOLI_VERIFIED')
    await run(bin, finish, 'MOLI_FINISHED')
    console.log('通过 · 本机收到了匹配的 MP4 和 PNG，标题已跨轮保留，测试任务已结束。')
  } finally {
    job.close()
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  main().catch((e) => {
    console.error(e.code === 'ENOENT' ? '请检查 ego-browser 和 ffmpeg 是否可用。' : e.message)
    process.exitCode = 1
  })
