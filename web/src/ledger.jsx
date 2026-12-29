import { Windows, localDate, watchState } from './publish'
import { versions } from './ui'
import { duration } from '../../modules/analytics/duration.mjs'
import { ImportedTiming, CalibrationPanel } from './production'
import { ImportedRecords } from './catalog'
import React, { useState } from 'react'
import { Plus, ArrowUpRight, ReceiptText, Wallet, Clock3 } from 'lucide-react'
import { useApp, Badge, day, money, totals, Field, Empty, Submit, Modal } from './ui'
function localTime(iso) {
  if (!iso) return ''
  const d = new Date(iso)
  return new Date(+d - d.getTimezoneOffset() * 60000).toISOString().slice(0, 19)
}
function WorkTotal({ rows }) {
  const { total, overlap } = duration(rows)
  if (!rows.length) return null
  return (
    <p className="helper">
      人工用时（截至刷新）{(total / 3600000).toFixed(2)} 小时
      {overlap ? ' · 有重叠时段，合计已去重，请到项目核对' : ''}
    </p>
  )
}
function PossibleDuplicates({ rows }) {
  const groups = new Map()
  for (const r of rows) {
    if (r.plays == null) continue
    const key = JSON.stringify([
      r.episode,
      r.window,
      r.platform,
      r.plays,
      r.followers,
      r.finish,
      r.retention,
    ])
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key).push(r)
  }
  const matches = [...groups.values()].filter((items) => items.length > 1)
  if (!matches.length) return null
  return (
    <details className="production-tools">
      <summary>相同指标的不同链接 · {matches.length} 组待核对</summary>
      {matches.map((items) => (
        <p key={items[0].id}>
          {items[0].window} · {items[0].plays} 播放 · {items.map((x) => x.url).join(' / ')}
        </p>
      ))}
    </details>
  )
}
function observation(s, watch) {
  if (!watch) return null
  const p = s.publications.find((x) => x.id === watch.publication)
  const existing = s.metrics.find((m) => m.id === watch.metric)
  const match = s.metrics.find(
    (m) => m.episode === p.episode && m.url === p.url && m.window === watch.window,
  )
  const times = s.production.sessions.filter((x) => x.episode === p.episode && x.ended != null)
  const length = versions(s).find((x) => x.key === p.version)?.duration
  return {
    ...(existing ?? match),
    episode: p.episode,
    window: watch.window,
    url: p.url,
    platform: p.platform,
    watch: watch.id,
    association: !existing && !!match,
    published: p.published,
    captured: watch.captured ?? Date.now(),
    short: length != null && length < 5,
    hours:
      existing || match
        ? (existing ?? match).hours
        : times.length
          ? (duration(times).total / 3600000).toFixed(2)
          : '',
  }
}
export function Ledger({ id, detail, report = false }) {
  const { s, run, busy } = useApp()
  const [modal, set] = useState(() =>
      report && id === 'due'
        ? observation(
            s,
            s.watches.find((x) => watchState(x, Date.now()) === '已到期'),
          )
        : null,
    ),
    [status, change] = useState('待对账')
  const e = s.episodes.find((x) => x.id === id)
  const single = report && id === 'post'
  const linked = single
    ? new Set(s.watches.filter((w) => w.publication === detail).map((w) => w.metric))
    : null
  const rows = (report ? s.metrics : s.fees).filter((x) =>
    linked ? linked.has(x.id) : !e || x.episode === e.id,
  )
  const costs = report ? null : totals(rows)
  const projects = s.episodes.map((x) => [x.id, x.title])
  function close() {
    set(null)
    if (report && id === 'due') location.hash = 'report'
  }
  async function submit(ev) {
    ev.preventDefault()
    const type = report ? 'metrics' : modal.id ? 'settle' : 'fee'
    const fields = Object.fromEntries(new FormData(ev.currentTarget))
    const copy = ev.nativeEvent.submitter?.value === 'copy'
    if (modal.watch) {
      Object.assign(fields, {
        watch: modal.watch,
        episode: modal.episode,
        platform: modal.platform,
        url: modal.url,
        window: modal.window,
      })
      if (
        modal.association &&
        !window.confirm('已有相同链接和窗口的观察，确认核对数值并关联到本次发布？')
      )
        return
    }
    if (report && modal.id) {
      fields.episode = modal.episode
      if (!copy) fields.expectedUpdated = modal.updated
      if (copy && !window.confirm('保留原观察，另存为不同链接或窗口的新观察？')) return
    }
    if (report)
      for (const key of ['startAt', 'endAt', 'captured'])
        if (fields[key]) fields[key] = new Date(fields[key]).toISOString()
    if (await run({ type, id: copy ? undefined : modal.id, ...fields }, '已保存到本机')) close()
  }
  return (
    <>
      <div className="section toolbar">
        <select
          value={e?.id || ''}
          aria-label="筛选项目"
          onChange={(ev) => (location.hash = (report ? 'report' : 'fees') + '/' + ev.target.value)}
        >
          <option value="">全部项目</option>
          {projects.map(([k, name]) => (
            <option value={k} key={k}>
              {name}
            </option>
          ))}
        </select>
        {!single && (
          <button
            disabled={!projects.length}
            className="primary"
            onClick={() => {
              change('待对账')
              set({})
            }}
          >
            <Plus size={16} />
            {report ? '记录数据' : '登记费用'}
          </button>
        )}
      </div>
      {!report && (
        <div className="numbers">
          {[
            [Wallet, '已结算', costs.spent],
            [Clock3, '在途及待对账', costs.held],
            [ReceiptText, '计划支出', costs.planned],
          ].map(([Icon, label, n]) => (
            <div className="panel" key={label}>
              <Icon size={19} />
              {label}
              <strong>{money(n, s.options.currency)}</strong>
            </div>
          ))}
        </div>
      )}
      {!report && (
        <WorkTotal rows={s.production.sessions.filter((x) => !e || x.episode === e.id)} />
      )}
      {!e && !report && <ImportedTiming />}
      {report && !e && (
        <Windows open={(w) => set(observation(s, w))} postId={id === 'post' ? detail : null} />
      )}
      {single && (
        <a className="textlink" href="#report">
          查看全部项目和观察
        </a>
      )}
      {!single && !e && report && <CalibrationPanel />}
      {!single && !e && <ImportedRecords report={report} />}
      {report && <PossibleDuplicates rows={rows} />}
      <div className={report ? 'panel table metrics-list' : 'panel table'}>
        {rows.length ? (
          <table>
            <thead>
              <tr>
                {(report
                  ? [
                      '作品 / 窗口',
                      '播放',
                      '5 秒留存',
                      '完播',
                      '作品新增关注',
                      '账号净增',
                      '千播涨粉',
                      '耗时',
                      '操作',
                    ]
                  : ['项目与任务', '日期', '预估', '实际', '状态', '操作']
                ).map((z) => (
                  <th key={z}>{z}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((x) => (
                <tr key={x.id}>
                  <td>
                    <strong>{s.episodes.find((ep) => ep.id === x.episode)?.title}</strong>
                    {report ? (
                      <a target="_blank" rel="noreferrer" className="textlink" href={x.url}>
                        {x.platform} {x.window}
                        <ArrowUpRight size={14} />
                      </a>
                    ) : (
                      <>
                        <small>{x.title}</small>
                        <small>{x.task}</small>
                      </>
                    )}
                  </td>
                  {report ? (
                    <>
                      <td data-title="播放">{x.plays ?? '—'}</td>
                      <td data-title="5 秒留存">{x.retention != null ? x.retention + '%' : '—'}</td>
                      <td data-title="完播">{x.finish != null ? x.finish + '%' : '—'}</td>
                      <td data-title="作品新增关注">{x.followers ?? '—'}</td>
                      <td data-title="账号净增">
                        {x.startTotal != null && x.endTotal != null ? (
                          <>
                            <span>{x.endTotal - x.startTotal}</span>
                            <small>
                              实测{' '}
                              {
                                +((Date.parse(x.endAt) - Date.parse(x.startAt)) / 3600000).toFixed(
                                  2,
                                )
                              }{' '}
                              小时
                            </small>
                          </>
                        ) : (
                          '—'
                        )}
                      </td>
                      <td data-title="千播涨粉">
                        {x.plays && x.followers != null
                          ? ((1000 * x.followers) / x.plays).toFixed(2)
                          : '—'}
                      </td>
                      <td data-title="耗时">{x.hours != null ? x.hours + ' h' : '—'}</td>
                      <td>
                        <button
                          className="link"
                          onClick={() =>
                            set(
                              observation(
                                s,
                                s.watches.find((w) => w.metric === x.id),
                              ) ?? x,
                            )
                          }
                        >
                          更新
                        </button>
                      </td>
                    </>
                  ) : (
                    <>
                      <td>{day(x.created)}</td>
                      <td>{money(x.estimate, s.options.currency)}</td>
                      <td>{x.actual == null ? '—' : money(x.actual, s.options.currency)}</td>
                      <td>
                        <Badge tone={x.status === '已结算' ? 'green' : 'amber'}>{x.status}</Badge>
                      </td>
                      <td>
                        {x.status === '已结算' ? (
                          '已核实'
                        ) : (
                          <button className="link" onClick={() => set(x)}>
                            对账
                          </button>
                        )}
                      </td>
                    </>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <Empty
            text={
              report
                ? '暂无项目复盘。可按 ' + s.options.windows.join('、') + ' 记录数据。'
                : '暂无费用记录'
            }
          />
        )}
      </div>
      <p className="helper">
        {report
          ? '按作品链接和观察窗口保存。账号净增按期末减期初计算，不能跨作品相加。缺失数据留空。'
          : '台账只记录费用，不会扣款。订单不明先查原单，每次付费生成及返工都需单独确认。'}
      </p>
      {modal && (
        <Modal
          title={
            report
              ? '记录' + (modal.platform || s.profile.platform || '作品') + '表现'
              : modal.id
                ? '核对实际账单'
                : '登记费用'
          }
          close={close}
        >
          <form onSubmit={submit}>
            {modal.watch && (
              <>
                <p>
                  {s.episodes.find((e) => e.id === modal.episode)?.title} · {modal.platform} ·{' '}
                  {modal.window}
                </p>
                <small>
                  发布于 {new Date(modal.published).toLocaleString()} · {modal.url}
                </small>
                {modal.association && (
                  <p className="helper">
                    已有同链接同窗口的观察。请核对数据和采集时间，保存后关联。
                  </p>
                )}
                <Field
                  name="captured"
                  type="datetime-local"
                  step="1"
                  required
                  label="实际采集时间（本地）"
                  value={localDate(modal.captured)}
                />
                <small>
                  已结束的计时可带入新观察，请核实工时。
                  {modal.short ? '本片不足 5 秒，五秒留存不适用。' : ''}
                </small>
              </>
            )}
            {!modal.watch && (report || !modal.id) && (
              <Field
                name="episode"
                disabled={!!modal.id}
                label="制作项目"
                options={projects}
                value={modal.episode || e?.id}
              />
            )}
            {report ? (
              <>
                {!modal.watch && (
                  <>
                    <Field
                      name="platform"
                      maxLength={60}
                      label="发布平台"
                      value={modal.platform || s.profile.platform}
                    />
                    <Field
                      name="url"
                      type="url"
                      required
                      label="已发布作品链接"
                      value={modal.url}
                    />
                    <Field
                      name="window"
                      options={
                        modal.window
                          ? [...new Set([...s.options.windows, modal.window])]
                          : s.options.windows
                      }
                      label="观察窗口"
                      value={modal.window}
                    />
                  </>
                )}
                <div className="pair">
                  {[
                    ['plays', '播放量'],
                    ['followers', '新增关注'],
                    ['retention', '5 秒留存率（%）'],
                    ['finish', '完播率（%）'],
                    ['hours', '制作耗时（小时）'],
                  ].map(([name, label], i) =>
                    name === 'retention' && modal.short && modal.retention == null ? null : (
                      <Field
                        key={name}
                        name={name}
                        label={label}
                        type="number"
                        min="0"
                        step={i < 2 ? 1 : 0.01}
                        value={modal[name]}
                      />
                    ),
                  )}
                </div>
                <details open={modal.startTotal != null || modal.endTotal != null}>
                  <summary>账号粉丝总数</summary>
                  <p className="helper">可选。填写真实采集时间，不知道的数值留空。</p>
                  {['start', 'end'].map((key, i) => (
                    <div className="pair" key={key}>
                      <Field
                        name={key + 'Total'}
                        type="number"
                        min="0"
                        step="1"
                        label={(i ? '期末' : '期初') + '粉丝数'}
                        value={modal[key + 'Total']}
                      />
                      <Field
                        name={key + 'At'}
                        type="datetime-local"
                        step="1"
                        label={(i ? '期末' : '期初') + '采集时间'}
                        value={localTime(modal[key + 'At'])}
                      />
                    </div>
                  ))}
                </details>
              </>
            ) : modal.id ? (
              <>
                <p>
                  {modal.title} · 预估 {money(modal.estimate, s.options.currency)}
                </p>
                <Field
                  type="number"
                  min="0"
                  step=".01"
                  name="actual"
                  label={'账单实付（' + s.options.currency + '）'}
                  required
                />
              </>
            ) : (
              <>
                <Field
                  name="title"
                  label="费用说明"
                  required
                  placeholder="模型、时长、规格或返工原因"
                />
                <Field name="task" label="任务编号（如有）" />
                <div className="pair">
                  <Field
                    type="number"
                    min="0"
                    step=".01"
                    name="estimate"
                    label={'预估（' + s.options.currency + '）'}
                    required
                  />
                  <Field
                    name="status"
                    label="状态"
                    options={['预估', '在途', '待对账', '已结算']}
                    value={status}
                    onChange={(ev) => change(ev.target.value)}
                  />
                </div>
                {status === '已结算' && (
                  <Field
                    type="number"
                    min="0"
                    step=".01"
                    name="actual"
                    label={'账单实付（' + s.options.currency + '）'}
                    required
                  />
                )}
              </>
            )}
            <footer>
              {report && modal.id && !modal.watch && (
                <button type="submit" value="copy" disabled={busy}>
                  另存观察
                </button>
              )}
              <Submit />
            </footer>
          </form>
        </Modal>
      )}
    </>
  )
}
