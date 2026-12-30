import React, { useEffect, useState, useRef } from 'react'
import { scope } from './scope'
import { useApp, Modal } from './ui'
import './catalog.css'

export const previewUrl = (a) =>
  a.format === 'mov' ? scope + '/api/assets/' + a.id + '/preview' : a.url

const sort = new Intl.Collator('zh').compare
const choices = (items, select) => [...new Set(items.flatMap(select))].sort(sort)
const groups = (a) =>
  a.categories?.length
    ? a.categories
    : [a.preset ? '修复成片' : a.id?.startsWith('node-') ? 'OpenTV' : '其他素材']

export function CatalogTools({ items, children }) {
  const [limit, extend] = useState(15)
  const more = useRef(),
    grid = useRef()
  const index = React.useMemo(() => new Map(), [items])
  const [query, search] = useState(''),
    [collection, group] = useState(''),
    [category, pick] = useState('')
  const collections = React.useMemo(() => choices(items, (a) => a.collections || []), [items])
  const subset = React.useMemo(
    () => (collection ? items.filter((a) => a.collections?.includes(collection)) : items),
    [items, collection],
  )
  const options = React.useMemo(() => choices(subset, groups), [subset])
  const term = query.trim().toLowerCase()
  function matches(a) {
    if (category && !groups(a).includes(category)) return false
    if (!term) return true
    if (!index.has(a))
      index.set(
        a,
        [
          a.title,
          a.desc,
          ...groups(a),
          ...(a.collections || []),
          ...(a.aliases || []),
          ...(a.parts || []).flatMap((p) => [p.code, p.label, p.use_case]),
        ]
          .join(' ')
          .toLowerCase(),
      )
    return index.get(a).includes(term)
  }
  const filtered = term || category ? subset.filter(matches) : subset
  // Filter the whole library but mount media only as it approaches the viewport.
  const next = () => extend(limit + 15)
  useEffect(() => {
    if (!grid.current || !window.IntersectionObserver) return
    const observer = new IntersectionObserver(
      (entries) => {
        for (const { target, isIntersecting } of entries) {
          if (!isIntersecting) continue
          observer.unobserve(target)
          if (target === more.current) next()
          else target.preload = 'metadata'
        }
      },
      { rootMargin: '120px' },
    )
    if (more.current) observer.observe(more.current)
    for (const video of grid.current.querySelectorAll('video[data-thumbnail][preload="none"]'))
      observer.observe(video)
    return () => observer.disconnect()
  }, [limit, items, term, collection, category])
  if (!items.length) return null
  return (
    <>
      <div className="catalog-bar catalog-filter" onChange={() => extend(15)}>
        <input
          aria-label="搜索素材"
          type="search"
          placeholder="搜索名称、表情、口型或用途"
          value={query}
          onChange={(e) => search(e.target.value)}
        />
        {collections.length > 0 && (
          <select
            aria-label="按作品或资料组筛选"
            value={collection}
            onChange={(e) => {
              group(e.target.value)
              pick('')
            }}
          >
            <option value="">全部作品与资料</option>
            {collections.map((c) => (
              <option key={c}>{c}</option>
            ))}
          </select>
        )}
        <select aria-label="筛选素材分类" value={category} onChange={(e) => pick(e.target.value)}>
          <option value="">全部分类</option>
          {options.map((c) => (
            <option key={c} value={c}>
              {c}
            </option>
          ))}
        </select>
        <small>
          {filtered.length} / {items.length} 项
        </small>
        {(query || category || collection) && (
          <button
            onClick={() => {
              pick('')
              group('')
              search('')
              extend(15)
            }}
          >
            重置
          </button>
        )}
      </div>
      {filtered.length ? (
        <div className="assetgrid" ref={grid}>
          {filtered.slice(0, limit).map(children)}
        </div>
      ) : (
        <p className="info">没有符合条件的素材，请调整筛选条件。</p>
      )}
      {limit < filtered.length && (
        <button ref={more} onClick={next}>
          加载更多素材
        </button>
      )}
    </>
  )
}
export function AssetActions({ asset: a, close, show }) {
  const { s, edit } = useApp()
  const [target, select] = useState(''),
    [url, save] = useState(''),
    [error, warn] = useState(''),
    [busy, setBusy] = useState(false)
  const controller = useRef()
  useEffect(
    () => () => {
      controller.current?.abort()
      if (url) URL.revokeObjectURL(url)
    },
    [url],
  )
  const sources = [
    ...s.captionVersions,
    ...s.projects.flatMap((p) => p.exports),
    ...s.assets.filter((x) => x.type === 'video' && x.format === 'mp4' && x.usage !== 'overlay'),
  ].filter((x) => !x.format || x.format === 'mp4')
  const face = a.parts || []
  async function render() {
    const ctrl = new AbortController()
    controller.current = ctrl
    setBusy(true)
    warn('')
    try {
      const r = await fetch(scope + '/api/overlay', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ target, asset: a.id }),
        signal: ctrl.signal,
      })
      if (!r.ok) throw Error((await r.json()).error)
      const result = await r.blob()
      if (!ctrl.signal.aborted) save(URL.createObjectURL(result))
    } catch (e) {
      if (!ctrl.signal.aborted) warn(e.message)
    } finally {
      setBusy(false)
    }
  }
  const indexed = s.assets.some((i) => i.id === a.id)
  return (
    <div className="asset-actions">
      <p className="helper">
        {[
          a.collections?.join(' · '),
          a.categories?.join(' · ') || a.desc,
          a.format?.toUpperCase(),
          a.bytes ? (a.bytes / 1048576).toFixed(2) + ' MiB' : '',
        ]
          .filter(Boolean)
          .join(' · ')}
      </p>
      {face.map((p) => {
        const full = p.full === a.id
        const other = s.assets.find((i) => i.id === (full ? p.layer : p.full))
        return (
          <div key={p.kind + p.number} className="catalog-pair">
            <span>{[p.kind, p.label, p.use_case].filter(Boolean).join(' · ')}</span>
            {other && (
              <button type="button" className="link" onClick={() => show(other)}>
                查看{full ? '透明层' : '完整图'}
              </button>
            )}
          </div>
        )
      })}
      <div className="actions">
        {indexed && (
          <button
            className="primary"
            onClick={() => {
              close()
              edit({ asset: a.id, source: a.title })
            }}
          >
            用于新选题
          </button>
        )}
        {a.type === 'video' && (!a.format || a.format.toLowerCase() === 'mp4') && (
          <a className="btn soft" href={'#captions/asset-' + a.id}>
            {a.usage === 'h3' && s.options.repair ? '带入母图修复' : '带入视频增强与字幕'}
          </a>
        )}
        <a
          className="btn"
          href={a.url}
          download={
            a.title +
            (!a.format || a.title.toLowerCase().endsWith('.' + a.format) ? '' : '.' + a.format)
          }
        >
          下载原件
        </a>
      </div>
      {a.usage === 'overlay' && (
        <div className="asset-tail">
          <strong>叠加到视频结尾</strong>
          <p className="helper">
            选择同画幅的 MP4，最长 5 分钟。保持时长，沿用原音轨。合成后可下载，关闭窗口即释放预览。
          </p>
          <div className="catalog-bar">
            <select
              aria-label="选择叠加目标"
              value={target}
              disabled={busy}
              onChange={(e) => {
                select(e.target.value)
                save('')
                warn('')
              }}
            >
              <option value="">选择本账号的视频</option>
              {sources.map((v) => (
                <option key={v.url} value={v.url.split('/').pop()}>
                  {v.title}
                </option>
              ))}
            </select>
            <button type="button" disabled={busy || !target} className="primary" onClick={render}>
              {busy ? '正在合成…' : '合成预览'}
            </button>
          </div>
          {error && (
            <p role="alert" className="warn">
              {error}
            </p>
          )}
          {url && (
            <div className="viewer">
              <video
                controls
                playsInline
                src={url}
                onLoadedMetadata={(e) => {
                  e.currentTarget.currentTime = Math.max(0, e.currentTarget.duration - 4)
                }}
              />
              <a className="btn soft" download="片尾合成.mp4" href={url}>
                下载合成视频
              </a>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
const pct = (n) => (n == null ? '—' : n + '%')
const val = (n, unit = '') => (n == null ? '—' : n + unit)
const timeFields = [
  ['任务编号', 'task'],
  ['平台作品 ID', 'platform_id'],
  ['生成项目', 'production'],
  ['服务', 'service'],
  ['模型', 'model'],
  ['模式', 'mode'],
  ['画幅', 'aspect'],
  ['分辨率', 'resolution'],
  ['计划秒数', 'requested_seconds'],
  ['实际秒数', 'file_seconds'],
  ['参考类型', 'reference'],
  ['生成条数', 'quantity'],
  ['扣除积分', 'credits'],
  ['时区', 'timezone'],
  ['提交', 'submitted'],
  ['时间精度', 'precision'],
  ['首次观测', 'first_seen'],
  ['平台开工', 'started'],
  ['末次进度', 'last_progress'],
  ['末次百分比', 'percent'],
  ['平台完成', 'finished'],
  ['用户反馈', 'reported'],
  ['下载完成', 'downloaded'],
  ['验收完成', 'accepted'],
  ['排队秒数', 'queue_seconds'],
  ['生成秒数', 'generation_seconds'],
  ['提交到完成（秒）', 'completion_seconds'],
  ['等待下界（秒）', 'waiting_min_seconds'],
  ['提交到可见（秒）', 'visible_seconds'],
  ['结果', 'result'],
  ['备注', 'notes'],
]
export function ImportedRecords({ report }) {
  const { s, edit } = useApp()
  const [detail, open] = useState(null)
  const rows = report ? s.observations : s.generationRuns
  if (!rows?.length) return null
  const credits = rows.every((x) => x.credits != null)
    ? rows.reduce((sum, x) => sum + x.credits, 0)
    : null
  return (
    <section className="panel imported">
      <div className="section">
        <h3>{report ? '作品观测记录' : '视频生成耗时'}</h3>
        <small>
          {report ? '按原始观察窗口展示' : rows.length + ' 次任务 · ' + val(credits, ' 积分')}
        </small>
      </div>
      {!report && (
        <p className="helper">
          积分单独统计。未提供单价，未折算为人民币。平台未给出的时间显示为「—」。
        </p>
      )}
      {rows.map((r) => (
        <article
          key={r.task || [r.title, r.published_day, r.published_time, r.observation].join('/')}
        >
          <div className="catalog-pair">
            <strong>
              {report
                ? r.title
                : r.production + ' · ' + r.model + ' · ' + val(r.requested_seconds, ' 秒')}
            </strong>
            <div className="actions">
              {r.asset && (
                <a href={'#assets/' + r.asset} className="textlink">
                  {report ? '查看作品' : '查看原片'}
                </a>
              )}
              {report ? (
                <button
                  className="soft"
                  onClick={() =>
                    edit({
                      asset: r.asset || '',
                      source: r.title + ' · ' + r.observation,
                      evidence:
                        '播放 ' +
                        val(r.plays) +
                        '，2 秒跳出 ' +
                        pct(r.skip_2s) +
                        '，全片完播 ' +
                        pct(r.finish) +
                        '，新增关注 ' +
                        val(r.followers),
                    })
                  }
                >
                  引用到选题
                </button>
              ) : (
                <button onClick={() => open(r)}>任务详情</button>
              )}
            </div>
          </div>
          {report ? (
            <>
              <small>
                {r.published_day} {r.published_time} · {r.observation} · 时长{' '}
                {val(r.seconds, ' 秒')}
              </small>
              <div className="catalog-numbers">
                {[
                  ['播放量', val(r.plays)],
                  ['2 秒跳出', pct(r.skip_2s)],
                  ['5 秒完播', pct(r.complete_5s)],
                  ['平均观看', val(r.mean_watch, ' 秒')],
                  ['全片完播', pct(r.finish)],
                  ['新增关注', val(r.followers)],
                ].map(([label, v]) => (
                  <div key={label}>
                    <small>{label}</small>
                    <strong>{v}</strong>
                  </div>
                ))}
              </div>
              <p className="helper">
                赞 {val(r.likes)} · 赞率 {pct(r.like_rate)} · 评论 {val(r.comments)} · 收藏{' '}
                {val(r.saves)} · 当时账号粉丝 {val(r.account_followers)}
              </p>
            </>
          ) : (
            <>
              <small>
                {r.service} · {r.submitted} · {r.precision}
              </small>
              <p>
                {val(r.credits, ' 积分')}　
                {r.visible_seconds != null
                  ? '提交到可见 ' + r.visible_seconds + ' 秒'
                  : r.waiting_min_seconds != null
                    ? '已等待至少 ' + r.waiting_min_seconds + ' 秒'
                    : '等待时间未知'}
                　{r.result}
              </p>
            </>
          )}
        </article>
      ))}
      {detail && (
        <Modal title="生成任务详情" close={() => open(null)}>
          <dl className="run-data">
            {timeFields.map(([label, key]) => (
              <React.Fragment key={key}>
                <dt>{label}</dt>
                <dd>{detail[key] ?? '—'}</dd>
              </React.Fragment>
            ))}
          </dl>
        </Modal>
      )}
    </section>
  )
}
