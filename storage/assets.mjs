import { transaction } from './database.mjs'
import { fail } from '../modules/input.mjs'
import { createHash, randomUUID } from 'node:crypto'
import { writeFile, mkdir, rename, rm, realpath } from 'node:fs/promises'
import { extname, join } from 'node:path'

export function fileName(req, prompt = '请上传文件') {
  if (req.headers['content-type'] !== 'application/octet-stream') fail(prompt, 415)
  let title
  try {
    title = decodeURIComponent(req.headers['x-file-name'] || '')
  } catch {
    fail('文件名无效')
  }
  if (!title || title.length > 240 || /[\x00-\x1f\/\\]/.test(title)) fail('文件名无效')
  return title
}

export async function receiveFile(req, file) {
  const n = Number(req.headers['content-length'])
  if (!Number.isSafeInteger(n) || n <= 0 || n > 512 * 1024 * 1024)
    fail('文件不能为空，须在 512 MiB 以内', 413)
  const digest = createHash('sha256')
  let count = 0
  async function* chunks() {
    for await (const chunk of req) {
      count += chunk.length
      if (count > n) fail('文件长度异常')
      digest.update(chunk)
      yield chunk
    }
  }
  await writeFile(file, chunks(), { flag: 'wx', mode: 0o600 })
  if (count !== n) fail('文件不完整')
  return { bytes: count, id: digest.digest('hex') }
}

export async function upload(req, dir, db) {
  const title = fileName(req)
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
  if (!type) fail('仅支持 MP4、PNG、JPG、WebP、MP3、WAV、M4A')
  const folder = join(dir, 'assets')
  await mkdir(folder, { recursive: true, mode: 0o700 })
  if ((await realpath(folder)) !== folder) fail('素材目录无效')
  const id = randomUUID(),
    path = 'assets/' + id + ext,
    target = join(dir, path)
  const tmp = target + '.part'
  try {
    const { id: key } = await receiveFile(req, tmp)
    const existing = () => db.get('SELECT id FROM assets WHERE digest=?', key)
    const saved = existing()
    if (saved) return { id: saved.id, reused: true }
    await rename(tmp, target)
    try {
      const race = transaction(db, () => {
        const other = existing()
        if (other) return other
        db.run('INSERT INTO assets VALUES(?,?,?,?,?,?,?)', id, title, '本地导入', type, path, key, Date.now())
      })
      if (!race) return { id }
      await rm(target)
      return { id: race.id, reused: true }
    } catch (e) {
      await rm(target, { force: true })
      throw e
    }
  } finally {
    await rm(tmp, { force: true })
  }
}
