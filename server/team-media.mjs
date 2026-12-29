import {
  constants,
  openSync,
  read,
  closeSync,
  fstatSync,
  realpathSync,
  createReadStream,
  mkdirSync,
  writeFileSync,
  unlinkSync,
} from 'node:fs'
import { join, basename } from 'node:path'
import { randomUUID, createHash } from 'node:crypto'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { requireThat as check, cleanText } from '../storage/identity.mjs'
const exec = promisify(execFile)
export function safeFile(root, relative) {
  const f = join(root, relative)
  check(f.startsWith(root + '/') && realpathSync(f) === f, 404, 'NOT_FOUND')
  const fd = openSync(f, constants.O_RDONLY | constants.O_NOFOLLOW)
  try {
    const stat = fstatSync(fd)
    check(stat.isFile() && stat.nlink === 1, 404, 'NOT_FOUND')
    return { fd, size: stat.size }
  } catch (err) {
    closeSync(fd)
    throw err
  }
}
export async function prepareAsset(ctx, req) {
  const type = req.headers['content-type']
  const ext = { 'image/png': 'png', 'image/jpeg': 'jpg', 'video/mp4': 'mp4' }[type]
  check(ext && typeof ext === 'string', 415, 'UNSUPPORTED_MEDIA')
  const title = cleanText(decodeURIComponent(req.headers['x-file-name'] || ''), 160)
  check(basename(title) === title && !title.includes('\\'), 422, 'INVALID_NAME')
  const n = Number(req.headers['content-length'])
  check(Number.isSafeInteger(n) && n > 0 && n <= 512 * 1024 * 1024, 413, 'TOO_LARGE')
  const id = randomUUID(),
    dir = join(ctx.root, 'assets')
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  check(realpathSync(dir) === dir, 404, 'NOT_FOUND')
  const original = 'assets/' + id + '.' + ext,
    preview = 'assets/' + id + '.preview.jpg'
  const src = join(ctx.root, original),
    dst = join(ctx.root, preview)
  let retained = false
  const created = []
  ctx.cleanup = () => {
    if (!retained)
      for (const file of created)
        try {
          unlinkSync(file)
        } catch {}
  }
  const { createWriteStream } = await import('node:fs')
  const { pipeline } = await import('node:stream/promises')
  const hash = createHash('sha256')
  let count = 0
  const out = createWriteStream(src, { flags: 'wx', mode: 0o600 })
  out.once('open', () => created.push(src))
  await pipeline(
    req,
    async function* (stream) {
      for await (const bytes of stream) {
        ctx.recheck()
        count += bytes.length
        check(count <= n, 413, 'TOO_LARGE')
        hash.update(bytes)
        yield bytes
      }
    },
    out,
  )
  check(n === count, 400, 'TRUNCATED')
  const fingerprint = hash.digest('hex')
  const input = [
    '-v',
    'error',
    '-protocol_whitelist',
    'file',
    '-f',
    ext === 'mp4' ? 'mov' : 'image2',
    ...(ext === 'mp4' ? ['-enable_drefs', '0'] : ['-pattern_type', 'none']),
  ]
  try {
    const probe = await exec(
      'ffprobe',
      [...input, '-show_entries', 'stream=codec_name,width,height', '-of', 'json', src],
      { timeout: 10000 },
    )
    const track = JSON.parse(probe.stdout).streams.find((x) => x.width && x.height)
    check(
      track &&
        track.width * track.height <= 25000000 &&
        (ext === 'mp4' || track.codec_name === (ext === 'png' ? 'png' : 'mjpeg')),
      422,
      'UNDECODABLE',
    )
    const thumb = await exec(
      'ffmpeg',
      [
        '-nostdin',
        ...input,
        '-i',
        src,
        '-frames:v',
        '1',
        '-vf',
        'scale=320:320:force_original_aspect_ratio=decrease',
        '-f',
        'image2pipe',
        '-vcodec',
        'mjpeg',
        'pipe:1',
      ],
      { encoding: 'buffer', timeout: 20000 },
    )
    check(thumb.stdout.length > 0, 422, 'UNDECODABLE')
    writeFileSync(dst, thumb.stdout, { flag: 'wx', mode: 0o600 })
    created.push(dst)
  } catch {
    check(false, 422, 'UNDECODABLE')
  }
  ctx.afterCommit = () => {
    retained = ctx.inserted
  }
  return { id, original, preview, title, type, fingerprint }
}
export function register(ctx) {
  const { id, original, preview, title, type, fingerprint } = ctx.body
  const saved = ctx.get('SELECT asset FROM files WHERE digest=?', fingerprint)
  if (saved) return { id: saved.asset, rev: 1, reused: true }
  ctx.run(
    'INSERT INTO assets VALUES(?,?,?,?,?,?,?)',
    id,
    title,
    '工作区导入',
    type.startsWith('image') ? 'image' : 'video',
    original,
    fingerprint,
    ctx.clock(),
  )
  ctx.run('INSERT INTO files VALUES(?,?,?,?,?,0)', id, fingerprint, original, preview, type)
  ctx.inserted = true
  return { id, rev: 1 }
}
// Verify the bytes on the same descriptor used to stream the registered version.
async function verifyBytes(ctx, fd, size, expected) {
  const hash = createHash('sha256')
  const bytes = Buffer.alloc(256 * 1024)
  const readChunk = promisify(read)
  for (let at = 0; at < size; ) {
    const { bytesRead } = await readChunk(fd, bytes, 0, Math.min(size - at, bytes.length), at)
    check(bytesRead > 0, 409, 'CONTENT_CHANGED')
    hash.update(bytes.subarray(0, bytesRead))
    at += bytesRead
    if (at % (4 * 1024 * 1024) === 0) ctx.recheck()
  }
  check(hash.digest('hex') === expected, 409, 'CONTENT_CHANGED')
  ctx.recheck()
}
export async function stream(ctx, relative, mime, expected) {
  const { req, res } = ctx
  let file
  try {
    file = safeFile(ctx.root, relative)
  } catch {
    check(false, 404, 'NOT_FOUND')
  }
  const { fd, size } = file
  if (expected)
    try {
      await verifyBytes(ctx, fd, size, expected)
    } catch (err) {
      closeSync(fd)
      throw err
    }
  const range = req.headers.range
  let a = 0,
    b = size - 1
  if (range) {
    const m = /^bytes=(\d*)-(\d*)$/.exec(range)
    if (m && (m[1] || m[2])) {
      a = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2]))
      b = m[1] && m[2] ? Math.min(Number(m[2]), b) : b
    } else a = size
    if (a < 0 || a > b || a >= size) {
      closeSync(fd)
      res.setHeader('Content-Range', 'bytes */' + size)
      check(false, 416, 'RANGE')
    }
    res.setHeader('Content-Range', 'bytes ' + a + '-' + b + '/' + size)
  }
  res.writeHead(range ? 206 : 200, {
    'Content-Type': mime,
    'Accept-Ranges': 'bytes',
    'Content-Length': b - a + 1,
  })
  if (req.method === 'HEAD') {
    closeSync(fd)
    res.end()
    return
  }
  const source = createReadStream(null, { fd, start: a, end: b, highWaterMark: 65536 })
  const stop = () => {
    source.destroy()
    res.destroy()
  }
  const verify = () => {
    try {
      ctx.recheck()
      return true
    } catch {
      stop()
      return false
    }
  }
  const timer = setInterval(verify, 400)
  res.once('close', () => {
    clearInterval(timer)
    source.destroy()
  })
  source.on('data', (chunk) => {
    if (verify() && !res.write(chunk)) source.pause()
  })
  res.on('drain', () => source.resume())
  source.on('error', stop)
  source.on('end', () => res.end())
}
