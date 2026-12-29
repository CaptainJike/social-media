import React, { useState, useEffect } from 'react'
import { Field, Modal, Submit, Empty, versionLabel, versions, useApp } from './ui'

export function localDate(ms) {
  if (ms == null) return ''
  const d = new Date(ms)
  return new Date(ms - d.getTimezoneOffset() * 60000).toISOString().slice(0, 19)
}
const stamp = (ms) => (ms == null ? '未排期' : new Date(ms).toLocaleString())
export function ready(s) {
  return versions(s).filter(
    (v) => v.result === '通过' && !s.publications.some((p) => p.version === v.key),
  )
}
function offsetLabel(minutes) {
  const abs = Math.abs(minutes)
  const value =
    abs >= 1440
      ? (abs / 1440).toFixed(1) + ' 天'
      : abs >= 60
        ? (abs / 60).toFixed(1) + ' 小时'
        : abs + ' 分钟'
  return minutes === 0 ? '准时' : (minutes > 0 ? '晚 ' : '早 ') + value
}
function Edit({ post, v, close }) {
  const { s, run } = useApp()
  const [phase, setPhase] = useState(post?.phase ?? '计划中')
  const images = s.assets.filter((x) => x.type === 'image' && /^(jpg|jpeg|png)$/i.test(x.format))
  const receipt = phase === '已发布',
    archived = ['仅归档', '取消'].includes(phase)
  const changed = post && post.approval !== s.reviews.find((x) => x.version === post.version)?.id
  const [cover, choose] = useState(post?.cover ?? (v?.cover ? 'version' : ''))
  const preview = cover === 'version' ? v?.cover : images.find((x) => x.id === cover)?.url
  async function save(event) {
    event.preventDefault()
    const fields = Object.fromEntries(new FormData(event.currentTarget))
    for (const key of ['planned', 'published'])
      if (fields[key]) fields[key] = new Date(fields[key]).toISOString()
    const result = await run(
      {
        type: 'publication',
        ...fields,
        id: post?.id,
        episode: post?.episode ?? v.episode.id,
        version: post?.version ?? v.key,
        confirmed: fields.confirmed === 'on',
        reconfirmed: fields.reconfirmed === 'on',
      },
      '已保存本地登记',
    )
    if (result) close()
  }
  return (
    <Modal title={post ? '修改发布记录' : '登记发布去向'} close={close}>
      <form onSubmit={save}>
        <strong>
          {s.account.name} · {v ? versionLabel(v) : '成片已失效'}
        </strong>
        <p className="helper">只保存到本机。不会上传、定时或替你发布。换版需从新定稿单独登记。</p>
        <div className="pair">
          <Field
            name="phase"
            value={phase}
            controlled
            options={
              post?.phase === '已发布'
                ? ['已发布']
                : ['计划中', '待核对', '已发布', '仅归档', '取消']
            }
            onChange={(ev) => setPhase(ev.target.value)}
            label="当前状态"
          />
          <Field
            name="platform"
            label="目标平台"
            value={post?.platform ?? s.profile.platform}
            maxLength={60}
            required={!archived}
          />
        </div>
        <Field
          name="planned"
          label="计划时间（本地）"
          type="datetime-local"
          step="1"
          value={localDate(post?.planned)}
        />
        <Field
          multi
          name="copy"
          label="发布文案"
          maxLength={3000}
          value={post?.copy ?? v?.episode.title}
        />
        <Field
          name="cover"
          label="封面"
          controlled
          value={cover}
          onChange={(ev) => choose(ev.target.value)}
          options={[
            ['', '另行准备'],
            ...(v?.cover ? [['version', '本版封面']] : []),
            ...images.map((x) => [x.id, x.title]),
            ...(cover && !preview ? [[cover, '原封面已失效，请重选']] : []),
          ]}
        />
        {preview && <img className="douyin-cover" src={preview} alt="封面预览" />}
        {receipt && (
          <>
            <Field
              name="published"
              label="实际发布时间（本地）"
              type="datetime-local"
              step="1"
              value={localDate(post?.published)}
              required
            />
            <Field
              name="url"
              label="作品链接"
              type="url"
              maxLength={500}
              value={post?.url}
              required
            />
            <label>
              <input type="checkbox" name="confirmed" required />{' '}
              我已核对实际发布账号、版本、时间和链接
            </label>
          </>
        )}
        {changed && !archived && (
          <label>
            <input name="reconfirmed" required type="checkbox" /> 审片结果曾改变，我已重新核对定稿
          </label>
        )}
        <footer>
          <button type="button" onClick={close}>
            返回
          </button>
          <Submit>保存登记</Submit>
        </footer>
      </form>
    </Modal>
  )
}

export function Publish({ id }) {
  const { s } = useApp()
  const list = versions(s),
    approved = list.filter((v) => v.result === '通过'),
    unknown = ready(s)
  const posts = [...s.publications].sort(
    (a, b) =>
      Number(!pending(a)) - Number(!pending(b)) ||
      (a.planned ?? Infinity) - (b.planned ?? Infinity),
  )
  function pending(p) {
    return ['计划中', '待核对'].includes(p.phase)
  }
  const [editing, set] = useState(() => {
    const post = id === 'plan' ? posts.find(pending) : null
    if (post) return { post }
    const v = id === 'next' ? unknown[0] : approved.find((v) => v.key === id)
    return v ? { v } : null
  })
  function close() {
    set(null)
    if (id) location.hash = 'publish'
  }
  return (
    <section className="ops">
      <div className="section">
        <h2>定稿去向</h2>
        <a className="textlink" href="#review">
          回到审片室
        </a>
      </div>
      <p className="helper">
        选择仅归档、计划发布或补登已发布作品。每个平台单独登记，按实际发布时间安排复盘。
      </p>
      {id && !editing && <p className="helper">原目标已变更或不再可用，请重新核对下方列表。</p>}
      {!approved.length && (
        <div className="panel">
          <Empty text="当前没有可登记的定稿。请先在审片室确认版本。" />
        </div>
      )}
      {approved.map((v) => (
        <div key={v.key} className="panel ops-row">
          <div>
            <strong>{v.episode.title}</strong>
            <p className="helper">
              {versionLabel(v)} ·{' '}
              {unknown.some((x) => x.key === v.key)
                ? '发布情况未知'
                : '已登记 ' + posts.filter((p) => p.version === v.key).length + ' 次'}
            </p>
          </div>
          <div className="actions">
            <a href={'#review/' + v.key} className="btn">
              核对成片
            </a>
            <button className="primary" onClick={() => set({ v })}>
              登记去向
            </button>
          </div>
        </div>
      ))}
      <div className="section">
        <h2>发布记录</h2>
        <a className="textlink" href="#report">
          查看复盘
        </a>
      </div>
      {posts.map((post) => {
        const v = list.find((v) => v.key === post.version)
        return (
          <article className="panel ops-row" key={post.id}>
            <div>
              <strong>
                {post.platform || '本地'} · {post.phase}
              </strong>
              <p>
                {s.episodes.find((e) => e.id === post.episode)?.title} ·{' '}
                {v ? versionLabel(v) : '版本失效'}
              </p>
              <small>
                {post.published != null
                  ? '实际 ' + stamp(post.published)
                  : post.planned != null
                    ? '计划 ' + stamp(post.planned)
                    : '未排期'}
                {v?.result !== '通过' ? ' · 请重新核对版本' : ''}
              </small>
              {post.url && <p className="helper">{post.url}</p>}
            </div>
            <div className="actions">
              <button onClick={() => set({ post })}>修改登记</button>
              {post.phase === '已发布' && (
                <a className="btn" href={'#report/post/' + post.id}>
                  复盘窗口
                </a>
              )}
            </div>
          </article>
        )
      })}
      {!posts.length && <p className="helper">尚无发布记录。抖音预检和选片记录单独保留。</p>}
      {editing && (
        <Edit
          post={editing.post}
          v={editing.v ?? list.find((v) => v.key === editing.post.version)}
          close={close}
        />
      )}
    </section>
  )
}

export function watchState(w, now) {
  if (w.metric) return '已记录'
  if (w.skipped) return '已跳过'
  if ((w.deferred ?? w.due) <= now) return '已到期'
  return w.deferred ? '已延后' : '待观察'
}
export function Windows({ open, postId }) {
  const { s, run, busy } = useApp()
  const [defer, set] = useState(null)
  const [all, show] = useState(Boolean(postId))
  const [now, tick] = useState(Date.now)
  useEffect(() => {
    const timer = setInterval(() => tick(Date.now()), 30000)
    return () => clearInterval(timer)
  }, [])
  const tasks = s.watches.filter((w) => !postId || w.publication === postId)
  if (!tasks.length) return null
  const due = tasks.filter((w) => watchState(w, now) === '已到期')
  const change = (id, mode, until) => run({ type: 'watch', id, mode, until }, '复盘安排已更新')
  return (
    <section className="ops">
      <div className="section">
        <h3>到期复盘 · {due.length}</h3>
        <button onClick={() => show(!all)}>
          {all ? '仅看到期' : '全部窗口（' + tasks.length + '）'}
        </button>
      </div>
      {(all ? tasks : due).map((w) => {
        const p = s.publications.find((p) => p.id === w.publication)
        const offset = Math.round((w.captured - w.due) / 60000)
        return (
          <div key={w.id} className="panel ops-row">
            <div>
              <strong>
                {p.platform} · {w.window} · {watchState(w, now)}
              </strong>
              <p>{s.episodes.find((e) => e.id === p.episode)?.title}</p>
              <small>
                目标 {stamp(w.due)}
                {w.deferred ? ' · 延至 ' + stamp(w.deferred) : ''}
                {w.metric ? ' · 采集 ' + stamp(w.captured) + '（' + offsetLabel(offset) + '）' : ''}
              </small>
            </div>
            <div className="actions">
              <button disabled={busy} className="primary" onClick={() => open(w)}>
                {w.metric ? '核对数据' : '填入数据'}
              </button>
              {!w.metric && !w.skipped && (
                <>
                  <button disabled={busy} onClick={() => set(w)}>
                    延后
                  </button>
                  <button disabled={busy} onClick={() => change(w.id, 'skip')}>
                    跳过
                  </button>
                </>
              )}
              {(!!w.skipped || w.deferred != null) && (
                <button disabled={busy} onClick={() => change(w.id, 'resume')}>
                  恢复提醒
                </button>
              )}
            </div>
          </div>
        )
      })}
      {defer && (
        <Modal title="延后复盘" close={() => set(null)}>
          <form
            onSubmit={async (ev) => {
              ev.preventDefault()
              const date = new Date(new FormData(ev.currentTarget).get('until'))
              if (await change(defer.id, 'defer', date.toISOString())) set(null)
            }}
          >
            <Field
              type="datetime-local"
              step="1"
              required
              name="until"
              label="下次提醒（本地）"
              value={localDate(Math.max(now, defer.due) + 3600000)}
            />
            <footer>
              <Submit>确认延后</Submit>
            </footer>
          </form>
        </Modal>
      )}
    </section>
  )
}
