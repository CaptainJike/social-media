import { referenceStore } from '../../storage/database.mjs'
import { createHash, randomUUID } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runMediaWorker } from '../extraction/media-parser.mjs'
import { transcribe } from '../transcription/transcribe.mjs'

const api = '/api/breakdowns'
const limit = 512 * 1024 * 1024
const hash = (value) => createHash('sha256').update(value).digest('hex')
function fail(message, status = 400) {
  throw Object.assign(new Error(message), { status })
}

async function readJSON(req) {
  if (req.headers['content-type'] !== 'application/json') fail('需要 JSON', 415)
  req.setEncoding('utf8')
  let body = ''
  for await (const chunk of req) {
    body += chunk
    if (body.length > 32768) fail('分享文字过长', 413)
  }
  return JSON.parse(body)
}
async function receive(req, file) {
  const type = req.headers['content-type']
  if (type === 'application/json') {
    const input = await readJSON(req)
    if (
      typeof input?.text !== 'string' ||
      !input.text.trim() ||
      input.text.length > 4096 ||
      Object.keys(input).length !== 1
    )
      fail('请粘贴一条分享链接')
    return { text: input.text.trim() }
  }
  if (type !== 'application/octet-stream') fail('请提交分享文字或本地音视频', 415)
  let name
  try {
    name = decodeURIComponent(req.headers['x-file-name'] || '')
  } catch {
    fail('无法识别文件名')
  }
  if (!/^[^/\\\x00-\x1F]{1,230}\.(mp4|mov|m4a|mp3|wav|mkv|webm|aac|flac|ogg)$/i.test(name))
    fail('请使用支持的音视频文件')
  const size = Number(req.headers['content-length'])
  if (!Number.isSafeInteger(size) || size < 1 || size > limit)
    fail('文件不能为空或超过 512 MiB', 413)
  const digest = createHash('sha256')
  let bytes = 0
  async function* chunks() {
    for await (const chunk of req) {
      bytes += chunk.length
      if (bytes > size) fail('文件大小不符')
      digest.update(chunk)
      yield chunk
    }
  }
  await writeFile(file, chunks(), { flag: 'wx', mode: 0o600 })
  if (bytes !== size) fail('文件不完整')
  return { name, bytes, id: digest.digest('hex') }
}

export function breakdowns(
  db,
  worker = runMediaWorker,
  recognize = transcribe,
  preferences = () => ({ language: 'zh', vocabulary: [] }),
) {
  const refs = referenceStore(db)
  const { read, save, list } = refs
  let job = null
  async function processInput(input, file, current) {
    const { language, vocabulary } = preferences()
    let { id, bytes } = input
    let info
    if (input.text) {
      current.stage = '解析公开分享页'
      info = await worker({ op: 'parse', text: input.text })
      if (info.is_preview) fail('链接只提供预览，请使用有权处理的完整本地文件', 422)
      id = hash('reference:' + info.source)
      current.metadata = {
        platform: info.platform,
        source: info.source,
        author: info.author || '',
        title: info.title || info.platform + ' 视频',
        body_text: info.desc || '',
      }
    } else {
      current.metadata = {
        platform: '本机',
        source: '',
        title: input.name,
        author: '',
        body_text: '',
      }
    }
    if (language !== 'zh' || vocabulary.length)
      id = hash(JSON.stringify([id, language, vocabulary]))
    if (await read(id)) return { id, reused: true }
    if (info) {
      const url = info.video_list?.[0]
      if (!url) fail('没有公开可读取的音视频，请改用有权处理的本地文件', 422)
      if (info.video_list?.length > 1) fail('页面有多段视频，请选择单条作品或本地文件', 422)
      current.stage = '读取公开音视频'
      const download = await worker({ op: 'download', url, source: info.source, dest: file })
      bytes = download.size
    }
    const ready = Date.now()
    current.stage = '本机识别口播'
    const result = await recognize(file, { language, vocabulary })
    const created = Date.now()
    const record = {
      ...current.metadata,
      id,
      bytes,
      created,
      prepareMs: ready - current.started,
      transcribeMs: created - ready,
      ...result,
      sourceDuration: info?.duration || null,
    }
    await save(record)
    return { id, reused: false }
  }
  async function correct(req, id) {
    const edit = await readJSON(req)
    if (
      !Number.isInteger(edit?.index) ||
      edit.index < 0 ||
      typeof edit.text !== 'string' ||
      !edit.text.trim() ||
      edit.text.length > 1000 ||
      /[\r\n]/.test(edit.text)
    )
      fail('请检查校对内容')
    return refs.correct(id, edit)
  }
  async function run(current, input, temp) {
    try {
      const result = await processInput(input, join(temp, 'input'), current)
      Object.assign(current, result)
      delete current.metadata
    } catch (err) {
      current.error = err.status ? err.message : '提取失败，请检查本机文件和可用空间'
      current.code = err.code
    } finally {
      try {
        await rm(temp, { recursive: true, force: true })
      } catch {
        current.error = '无法清理本机临时文件，请检查权限'
      }
      current.stage = null
      current.elapsedMs = Date.now() - current.started
    }
  }
  return async function handle(req, path, json) {
    const match = path.match(/^\/api\/breakdowns\/([a-f0-9]{64})$/)
    if (req.method === 'PATCH' && match) return json(await correct(req, match[1]))
    if (req.method === 'GET') {
      if (path === api) return json({ items: await list(), job })
      if (path === api + '/status') return json({ job })
      const item = match && (await read(match[1]))
      if (!item) fail('找不到这份口播记录', 404)
      return json(item)
    }
    if (req.method !== 'POST' || path !== api) fail('不支持此操作', 405)
    if (job?.stage) fail('已有提取任务，请等本机处理完毕', 409)
    const current = { key: randomUUID(), stage: '接收输入', started: Date.now() }
    job = current
    let temp
    try {
      temp = await mkdtemp(join(tmpdir(), 'social-media-speech-'))
      const input = await receive(req, join(temp, 'input'))
      void run(current, input, temp)
      return json({ key: current.key }, 202)
    } catch (err) {
      job = null
      if (temp) await rm(temp, { recursive: true, force: true })
      throw err
    }
  }
}
