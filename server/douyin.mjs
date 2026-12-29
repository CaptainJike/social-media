import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdirSync, realpathSync } from 'node:fs'
import { extname, join } from 'node:path'
import { createInterface } from 'node:readline'
import { episodeVersion } from '../modules/topics/commands.mjs'
import { transaction } from '../storage/database.mjs'
import { python, root, runtimeEnv } from '../tools/runtime.mjs'

function fail(message, status = 400) {
  throw Object.assign(Error(message), { status })
}

function copy({ title, description, tags, cover, ai }) {
  if (
    ![title, description, tags, cover].every((v) => typeof v === 'string' && !v.includes('\0')) ||
    typeof ai !== 'boolean' ||
    !title.trim() ||
    /[\r\n]/.test(title) ||
    title.length > 90 ||
    description.length > 2000 ||
    tags.length > 400 ||
    cover.length > 128
  )
    fail('请核对标题、简介、话题和封面')
  const words = tags
    .trim()
    .split(/[\s,，]+/)
    .filter(Boolean)
    .map((x) => '#' + x.replace(/^#/, ''))
  if (words.join(' ').length > 400) fail('话题加上 # 后不能超过 400 字')
  if (words.some((x) => !/^#[^#]+$/.test(x)) || new Set(words).size !== words.length)
    fail('请用空格或逗号分隔话题，去除重复和空话题')
  return { title: title.trim(), description: description.trim(), tags: words, cover, ai }
}

function launch() {
  return spawn(python, ['-IB', join(root, 'modules/publishing/douyin_upload.py')], {
    env: runtimeEnv(),
    cwd: root,
    stdio: ['pipe', 'pipe', 'ignore'],
  })
}

// One controller per registered workspace. No client-supplied paths, URLs or browser flags.
export function douyin(db, dir, library, spawnWorker = launch) {
  let job
  const draftFor = db.prepare(
    'SELECT revision,title,description,tags,cover,ai,digest FROM douyin_drafts WHERE version=? AND episode=?',
  )
  const receipt = db.prepare('SELECT id,selected,ready FROM douyin_selections WHERE digest=?')
  function status({ version, episode }) {
    const row = draftFor.get(version, episode)
    const current = job?.version === version && job.episode === episode
    return {
      draft: row && { ...row, digest: undefined, ai: !!row.ai },
      selection: row && receipt.get(row.digest),
      job: current
        ? { id: job.id, phase: job.phase, message: job.message, active: !!job.child }
        : null,
      occupied: !!job?.child && !current,
    }
  }

  function approved({ version, episode }) {
    const review = db
      .prepare(
        'SELECT id,result FROM reviews WHERE version=? AND episode=? ORDER BY position LIMIT 1',
      )
      .get(version, episode)
    if (
      review?.result !== '通过' ||
      db.prepare('SELECT 1 FROM notes WHERE version=? AND resolved=0').get(version)
    )
      fail('请先处理本版的修改笔记并确认定稿，再上传', 409)
    return review.id
  }

  function files({ version, episode }, cover) {
    const e = db.prepare('SELECT id,project FROM episodes WHERE id=?').get(episode)
    const lib = library()
    const v = e && episodeVersion(lib, e, version)
    const file = (url) => url && lib.files.get(url.split('/').pop())
    const video = file(v?.url)
    if (!video || extname(video).toLowerCase() !== '.mp4' || !v.duration || v.warning)
      fail('找不到本账号可用的 MP4 成片，请刷新审片室', 422)
    const image =
      cover === 'version'
        ? v.cover
        : lib.assets.find((x) => x.type === 'image' && x.id === cover)?.url
    const path = file(image)
    if (cover && (!path || !/^\.(png|jpe?g)$/i.test(extname(path))))
      fail('请选择本账号的 PNG 或 JPG 封面')
    return { video, cover: cover ? path : null }
  }

  function verify(j) {
    if (approved(j) !== j.review || draftFor.get(j.version, j.episode)?.revision !== j.revision)
      fail('定稿状态或文案已变化，请关闭助手并重新核对', 409)
    const paths = files(j, j.copy.cover)
    if (paths.video !== j.files.video || paths.cover !== j.files.cover)
      fail('成片或封面已变化，请刷新审片室', 409)
  }

  function checked(j, digest) {
    if (j.phase !== 'checking' || !/^[a-f0-9]{64}$/.test(digest)) fail('本地校验异常')
    transaction(db, () => {
      if (
        (draftFor.get(j.version, j.episode)?.revision ?? 0) !== j.revision ||
        approved(j) !== j.review
      )
        fail('其他窗口已更新文案或定稿状态，请重新打开', 409)
      const { title, description, tags, cover, ai } = j.copy
      db.prepare(
        'INSERT INTO douyin_drafts (version,episode,revision,title,description,tags,cover,ai,digest,updated) VALUES (?,?,?,?,?,?,?,?,?,?) ' +
          'ON CONFLICT(version) DO UPDATE SET revision=excluded.revision,title=excluded.title,description=excluded.description,tags=excluded.tags,cover=excluded.cover,ai=excluded.ai,digest=excluded.digest,updated=excluded.updated',
      ).run(
        j.version,
        j.episode,
        j.revision + 1,
        title,
        description,
        tags.join(' '),
        cover,
        Number(ai),
        digest,
        Date.now(),
      )
    })
    j.revision++
    j.digest = digest
    if (receipt.get(digest)) fail('同一视频已有选片记录，请先核对作品管理', 409)
    if (j.mode === 'check') j.phase = 'checked'
    else {
      j.phase = 'opening'
      j.child.stdin.write('open\n')
    }
  }

  function event(j, { phase, message, digest }) {
    if (phase === 'checked') return checked(j, digest)
    if (phase === 'reserve') {
      if (j.mode !== 'open' || j.phase !== 'confirmed' || !j.digest) fail('本次选片尚未确认')
      verify(j)
      // Persist before the browser touches the file. A crash must never cause an automatic retry.
      const mark = db
        .prepare(
          'INSERT OR IGNORE INTO douyin_selections(digest,id,version,selected) VALUES (?,?,?,?)',
        )
        .run(j.digest, j.id, j.version, Date.now())
      if (!mark.changes) fail('该视频可能已上传，请先核对作品管理', 409)
      j.phase = 'selected'
      j.child.stdin.write('reserve\n')
      return
    }
    if (phase === 'ready')
      db.prepare('UPDATE douyin_selections SET ready=? WHERE id=?').run(Date.now(), j.id)
    j.phase = phase
    if (phase === 'error') j.message = message
  }

  function start(a) {
    const { version, episode, mode, revision } = a
    const j = { version, episode, mode, revision, id: randomUUID(), phase: 'opening' }
    const profile = join(dir, 'douyin')
    let payload = { mode, profile }
    if (mode === 'manage') {
      if (!db.prepare('SELECT 1 FROM reviews WHERE version=? AND episode=?').get(version, episode))
        fail('请从本账号的审片版本进入')
    } else {
      j.review = approved(j)
      if ((draftFor.get(version, episode)?.revision ?? 0) !== revision)
        fail('文案已更新，请重新打开', 409)
      j.copy = copy(a)
      j.files = files(j, j.copy.cover)
      payload = { ...payload, ...j.copy, ...j.files }
      j.phase = 'checking'
    }
    if (mode !== 'check') {
      mkdirSync(profile, { recursive: true, mode: 0o700 })
      if (realpathSync(profile) !== profile) fail('请检查本账号的浏览器目录')
    }
    const child = spawnWorker()
    job = j
    j.child = child
    function stop(message) {
      j.phase = 'error'
      j.message = message
      if (!child.stdin.destroyed && !child.stdin.writableEnded) child.stdin.end()
    }
    child.on('error', () => stop('无法启动上传助手，请检查本机 Python 环境'))
    child.stdin.on('error', () => stop('助手连接中断，请核对浏览器'))
    createInterface({ input: child.stdout }).on('line', (line) => {
      if (job !== j || j.phase === 'error') return
      try {
        event(j, JSON.parse(line))
      } catch (err) {
        stop(err.status ? err.message : '处理上传任务失败，已停止自动操作')
      }
    })
    child.once('close', () => {
      j.child = null
      if (!['error', 'checked', 'ready', 'cancelled'].includes(j.phase))
        j.phase = j.phase === 'manage' ? 'closed' : 'interrupted'
    })
    child.stdin.write(JSON.stringify(payload) + '\n')
  }

  function handle(a) {
    const { version, episode, mode } = a
    if (![version, episode].every((x) => typeof x === 'string' && /^[\w-]{1,128}$/.test(x)))
      fail('请指定本账号的审片版本')
    if (mode === 'status') return status(a)
    if (['video', 'path', 'profile', 'browser', 'url'].some((field) => Object.hasOwn(a, field)))
      fail('只能使用工作台已登记的版本和素材')
    if (['login', 'confirm', 'cancel'].includes(mode)) {
      if (
        !job?.child ||
        job.id !== a.job ||
        job.version !== version ||
        job.episode !== episode ||
        !['login', 'confirm'].includes(job.phase) ||
        (mode !== 'cancel' && job.phase !== mode)
      )
        fail('任务状态已变化，请重新核对', 409)
      if (mode !== 'cancel') verify(job)
      job.phase = { confirm: 'confirmed', cancel: 'cancelling', login: 'search' }[mode]
      job.child.stdin.write(mode + '\n')
    } else {
      if (job?.child) fail('本账号已有助手窗口，请先处理或关闭原标签页', 409)
      if (mode === 'reset') {
        if (
          a.verified !== true ||
          typeof a.selection !== 'string' ||
          !db
            .prepare(
              'DELETE FROM douyin_selections WHERE id=? AND digest=(SELECT digest FROM douyin_drafts WHERE episode=? AND version=?)',
            )
            .run(a.selection, episode, version).changes
        )
          fail('请先核对这条选片记录', 409)
        job = null
      } else if (['check', 'open', 'manage'].includes(mode)) start(a)
      else fail('未知的上传操作')
    }
    return status(a)
  }
  return {
    handle,
    close() {
      job?.child?.stdin.end()
      job = null
    },
  }
}
