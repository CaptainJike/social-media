// Local adapter for ucmao/media-parser. No remote Flask app, in-page scripts or user cookies.
import { execFile } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import {
  createReadStream,
  existsSync,
  lstatSync,
  readdirSync,
  readFileSync,
  realpathSync,
} from 'node:fs'
import { mkdir, mkdtemp, rename, rm, stat, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

const executable = fileURLToPath(new URL('../../.venv/bin/python', import.meta.url))
const script = fileURLToPath(new URL('./media_worker.py', import.meta.url))
const execute = promisify(execFile)
const errors = {
  UNSUPPORTED_LINK: [400, '请提供支持平台的完整公开分享链接'],
  SHARE_REQUIRED: [400, '请从海螺复制公开分享链接，作品详情页和创作页无法解析'],
  REDIRECT_FAILED: [422, '无法打开分享链接，请检查短链接是否有效'],
  LOGIN_REQUIRED: [422, '该内容需要登录或验证，请改用可公开访问的分享链接'],
  NO_MEDIA: [422, '页面未提供可用的公开素材，链接可能已失效'],
  BLOCKED_TARGET: [403, '链接目标受限或网页超出大小限制'],
  VIDEO_UNAVAILABLE: [422, '未获得完整视频，直链可能已过期，请重新解析'],
  NOT_VIDEO: [422, '下载结果不是可读取的 MP4 视频'],
  TOO_LARGE: [413, '单次入库上限为 512 MiB'],
  UNAVAILABLE: [502, '暂时无法读取平台内容'],
  TIMEOUT: [504, '解析或下载超时，请稍后再试'],
  WORKER: [503, '解析引擎不可用，请检查 Python 独立环境和依赖'],
  EXPIRED: [410, '解析记录已失效，请重新解析'],
  INPUT: [400, '请求字段有误，请检查链接、解析编号或视频序号'],
  BUSY: [429, '本机解析任务繁忙，请稍后重试'],
}
function failure(code) {
  const [status, message] = errors[code] || errors.UNAVAILABLE
  return Object.assign(new Error(message), { status, code })
}

export async function runMediaWorker(job) {
  const env = { LOG_TO_FILE: '0', PYTHONUTF8: '1', PATH: '/usr/bin:/bin' }
  let result
  try {
    const work = execute(executable, ['-I', '-B', script], {
      env,
      timeout: job.op === 'download' ? 120000 : 28000,
      killSignal: 'SIGKILL',
      maxBuffer: 2 * 1024 * 1024,
    })
    work.child.stdin.on('error', () => {}) // process exit is reported by execFile
    work.child.stdin.end(JSON.stringify(job))
    const { stdout } = await work
    result = JSON.parse(stdout)
  } catch (e) {
    throw failure(e.killed ? 'TIMEOUT' : 'WORKER')
  }
  if (result.error) throw failure(result.error)
  return result
}

function plainFile(file) {
  try {
    return lstatSync(file).isFile()
  } catch {
    return false
  }
}
export function savedMedia(dir) {
  const folder = join(dir, 'imports')
  if (!existsSync(folder) || realpathSync(folder) !== join(realpathSync(dir), 'imports')) return []
  const list = []
  for (const entry of readdirSync(folder, { withFileTypes: true })) {
    if (!entry.isDirectory() || !/^[a-f0-9]{64}$/.test(entry.name)) continue
    const base = join(folder, entry.name),
      manifest = join(base, 'source.json'),
      file = join(base, 'video.mp4')
    if (!plainFile(file) || !plainFile(manifest)) continue
    try {
      const item = JSON.parse(readFileSync(manifest, 'utf8'))
      if (item?.sha256 === entry.name && typeof item.title === 'string')
        list.push({
          ...item,
          id: 'import-' + entry.name,
          url: '/media/import-' + entry.name,
          type: 'video',
          desc: [item.platform, item.author, item.is_preview ? '平台预览片' : '导入素材']
            .filter(Boolean)
            .join(' · '),
        })
    } catch (e) {
      if (!(e instanceof SyntaxError)) throw e
    }
  }
  return list.sort((a, b) => b.created - a.created)
}
async function inspect(file) {
  let data
  try {
    const { stdout } = await execute(
      'ffprobe',
      [
        '-v',
        'error',
        '-protocol_whitelist',
        'file',
        '-f',
        'mov',
        '-enable_drefs',
        '0',
        '-show_entries',
        'format=duration:stream=codec_type,width,height,avg_frame_rate,codec_name,nb_frames:stream_disposition=attached_pic',
        '-of',
        'json',
        file,
      ],
      { timeout: 10000, maxBuffer: 65536 },
    )
    data = JSON.parse(stdout)
  } catch (e) {
    if (e.code === 'ENOENT') throw Object.assign(new Error('请先安装 FFprobe'), { status: 503 })
    throw failure('NOT_VIDEO')
  }
  const v = data.streams?.find((s) => s.codec_type === 'video' && !s.disposition?.attached_pic)
  const duration = Number(data.format?.duration)
  if (!v?.width || !v.height || !Number.isFinite(duration) || duration <= 0)
    throw failure('NOT_VIDEO')
  const [a, b] = (v.avg_frame_rate || '0/0').split('/').map(Number)
  return {
    width: v.width,
    height: v.height,
    codec: v.codec_name,
    duration,
    fps: b ? a / b : null,
    frames: Number(v.nb_frames) || null,
    audio: data.streams.some((s) => s.codec_type === 'audio'),
  }
}

async function saveVideo(dir, record, index, worker) {
  const folder = resolve(dir, 'imports')
  await mkdir(folder, { recursive: true, mode: 0o700 })
  if (realpathSync(folder) !== join(realpathSync(dir), 'imports')) throw failure('BLOCKED_TARGET')
  const tmp = await mkdtemp(join(folder, '.pending-'))
  try {
    const file = join(tmp, 'video.mp4')
    await worker({
      op: 'download',
      dest: file,
      url: record.video_list[index],
      source: record.source,
    })
    const size = (await stat(file)).size
    if (size > 512 * 1024 * 1024) throw failure('TOO_LARGE')
    const details = await inspect(file)
    const hash = createHash('sha256')
    for await (const chunk of createReadStream(file)) hash.update(chunk)
    const sha256 = hash.digest('hex')
    const entry = {
      sha256,
      created: Date.now(),
      platform: record.platform,
      watermark: record.watermark ?? 'unknown',
      source: record.source,
      video_id: record.video_id,
      author: record.author,
      title: record.title || record.platform + ' 视频',
      description: record.desc,
      is_preview: record.is_preview,
      index,
      size,
      ...details,
    }
    await writeFile(join(tmp, 'source.json'), JSON.stringify(entry, null, 2) + '\n', {
      mode: 0o600,
    })
    let duplicate = false
    try {
      await rename(tmp, join(folder, sha256))
    } catch (e) {
      if (!['EEXIST', 'ENOTEMPTY'].includes(e.code)) throw e
      duplicate = true
    }
    const asset = savedMedia(dir).find((x) => x.sha256 === sha256)
    if (!asset) throw failure('UNAVAILABLE')
    return { asset, duplicate }
  } finally {
    await rm(tmp, { recursive: true, force: true })
  }
}

export function mediaParser(dir, worker = runMediaWorker) {
  const tickets = new Map()
  const imports = new Map()
  let running = 0
  async function limited(fn) {
    if (running >= 3) throw failure('BUSY')
    running++
    try {
      return await fn()
    } finally {
      running--
    }
  }
  return {
    async platforms() {
      return limited(() => worker({ op: 'platforms' }))
    },
    async parse(body) {
      const input = body.text ?? body.url
      if (
        Object.keys(body).length !== 1 ||
        typeof input !== 'string' ||
        !input.trim() ||
        input.length > 4096
      )
        throw failure('INPUT')
      const info = await limited(() => worker({ op: 'parse', text: input.trim() }))
      const result = { ...info, parseId: null, expiresAt: null }
      if (info.video_list?.length) {
        result.parseId = randomUUID()
        result.expiresAt = Date.now() + 15 * 60 * 1000
        for (const [id, x] of tickets) if (x.expiresAt <= Date.now()) tickets.delete(id)
        if (tickets.size >= 64) tickets.delete(tickets.keys().next().value)
        const { platform, source, video_id, author, title, desc, is_preview } = info
        tickets.set(result.parseId, {
          platform,
          watermark: info.watermark,
          source,
          video_id,
          author,
          title,
          desc,
          is_preview,
          expiresAt: result.expiresAt,
          video_list: [...info.video_list],
          saved: new Map(),
        })
      }
      return result
    },
    async save(body) {
      const { parseId, index = 0 } = body
      if (
        typeof parseId !== 'string' ||
        !Number.isInteger(index) ||
        index < 0 ||
        Object.keys(body).some((k) => k !== 'parseId' && k !== 'index')
      )
        throw failure('INPUT')
      const record = tickets.get(parseId)
      if (!record || record.expiresAt <= Date.now()) throw failure('EXPIRED')
      if (index >= record.video_list.length) throw failure('INPUT')
      const previous = record.saved.get(index)
      if (previous) {
        const asset = savedMedia(dir).find((item) => item.sha256 === previous)
        if (asset) return { asset, duplicate: true }
      }
      const key = parseId + '/' + index
      if (imports.has(key)) return { ...(await imports.get(key)), duplicate: true }
      const job = limited(() => saveVideo(dir, record, index, worker))
      imports.set(key, job)
      try {
        const result = await job
        record.saved.set(index, result.asset.sha256)
        return result
      } finally {
        imports.delete(key)
      }
    },
  }
}
