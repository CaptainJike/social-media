import { createHash, randomUUID } from 'node:crypto'
import { writeFile, mkdir, rename, rm, realpath } from 'node:fs/promises'
import { extname, join } from 'node:path'
function invalid(message, status = 400) {
  throw Object.assign(Error(message), { status })
}
export async function upload(req, dir, db) {
  if (req.headers['content-type'] !== 'application/octet-stream') invalid('请上传文件', 415)
  let title
  try {
    title = decodeURIComponent(req.headers['x-file-name'] || '')
  } catch {
    invalid('文件名无效')
  }
  if (!title || title.length > 240 || /[\x00-\x1f\/\\]/.test(title)) invalid('文件名无效')
  const ext = extname(title).toLowerCase()
  const type = {
    '.mp4': 'video',
    '.jpg': 'image',
    '.jpeg': 'image',
    '.png': 'image',
    '.webp': 'image',
    '.mp3': 'audio',
    '.wav': 'audio',
    '.m4a': 'audio',
  }[ext]
  if (!type) invalid('仅支持 MP4、PNG、JPG、WebP、MP3、WAV、M4A')
  const n = Number(req.headers['content-length'])
  if (!Number.isSafeInteger(n) || n <= 0 || n > 512 * 1024 * 1024)
    invalid('文件须在 512 MiB 以内', 413)
  const folder = join(dir, 'assets')
  await mkdir(folder, { recursive: true, mode: 0o700 })
  if ((await realpath(folder)) !== folder) invalid('素材目录无效')
  const id = randomUUID(),
    path = 'assets/' + id + ext,
    target = join(dir, path)
  const digest = createHash('sha256')
  let count = 0
  async function* chunks() {
    for await (const chunk of req) {
      count += chunk.length
      if (count > n) invalid('文件长度异常')
      digest.update(chunk)
      yield chunk
    }
  }
  const tmp = target + '.part'
  try {
    await writeFile(tmp, chunks(), { flag: 'wx', mode: 0o600 })
    if (count !== n) invalid('文件不完整')
    const key = digest.digest('hex')
    const saved = db.prepare('SELECT id from assets where digest=?').get(key)
    if (saved) return { id: saved.id, reused: true }
    await rename(tmp, target)
    // Recheck in the write transaction after the last await.
    let begun = false
    try {
      db.exec('BEGIN IMMEDIATE')
      begun = true
      const race = db.prepare('SELECT id FROM assets WHERE digest=?').get(key)
      if (race) {
        db.exec('ROLLBACK')
        begun = false
        await rm(target)
        return { id: race.id, reused: true }
      }
      db.prepare('INSERT INTO assets VALUES(?,?,?,?,?,?,?)').run(
        id,
        title,
        '本地导入',
        type,
        path,
        key,
        Date.now(),
      )
      db.exec('COMMIT')
    } catch (e) {
      if (begun) db.exec('ROLLBACK')
      await rm(target, { force: true })
      throw e
    }
    return { id }
  } finally {
    await rm(tmp, { force: true })
  }
}
