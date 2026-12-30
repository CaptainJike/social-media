import { Batch, Imported } from './collections'
import { feeStates, metricFields, addGroup } from '../../modules/topics/records.mjs'
import { forEpisode, findId, versionIndex } from './versions.mjs'
import {
  Panel,
  Link,
  Pair,
  Section,
  Actions,
  DateField,
  formValues,
  Select,
  Action,
  External,
  versions,
  useApp,
  Badge,
  day,
  money,
  totals,
  Field,
  Empty,
  Submit,
  Modal,
  Fold,
  Hint,
} from './ui'
import { Windows, watchState } from './publish'
import { duration } from '../../modules/analytics/duration.mjs'
import { buildCalibration } from '../../modules/analytics/calibration.mjs'
import './catalog.css?lazy'
import './production.css?lazy'
import React, { useState } from 'react'
import { Plus, ArrowUpRight, ReceiptText, Wallet, Clock3 } from 'lucide-react'
function Amount({ name, label }) {
  const { s } = useApp()
  return (
    <Field
      type="number"
      min="0"
      step=".01"
      name={name}
      label={label + '（' + s.options.currency + '）'}
      required
    />
  )
}

function WorkTotal({ rows }) {
  const { total, overlap } = duration(rows)
  if (!rows.length) return null
  return (
    <Hint>
      人工用时（截至刷新）{(total / 3600000).toFixed(2)} 小时
      {overlap ? ' · 有重叠时段，合计已去重，请到项目核对' : ''}
    </Hint>
  )
}
function PossibleDuplicates({ rows }) {
  const groups = new Map()
  for (const r of rows) {
    if (r.plays == null) continue
    const key = JSON.stringify([r.episode, r.window, r.platform, r.plays, r.followers, r.finish, r.retention])
    addGroup(groups, key, r)
  }
  const matches = [...groups.values()].filter((items) => items.length > 1)
  if (!matches.length) return null
  return (
    <Fold tool title={<>相同指标的不同链接 · {matches.length} 组待核对</>}>
      {matches.map((items) => (
        <p key={items[0].id}>
          {items[0].window} · {items[0].plays} 播放 · {items.map((x) => x.url).join(' / ')}
        </p>
      ))}
    </Fold>
  )
}
function observation(s, watch) {
  if (!watch) return null
  const p = findId(s.publications, watch.publication)
  const existing = findId(s.metrics, watch.metric)
  const match = s.metrics.find((m) => m.episode === p.episode && m.url === p.url && m.window === watch.window)
  const times = forEpisode(s.production.sessions, p.episode).filter((x) => x.ended != null)
  const length = versionIndex(versions(s)).get(p.version)?.duration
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
const observations = [
  ['播放', (x) => x.plays],
  ['5 秒留存', (x) => (x.retention != null ? x.retention + '%' : null)],
  ['完播', (x) => (x.finish != null ? x.finish + '%' : null)],
  ['作品新增关注', (x) => x.followers],
  [
    '账号净增',
    (x) =>
      x.startTotal != null && x.endTotal != null ? (
        <>
          <span>{x.endTotal - x.startTotal}</span>
          <small>实测 {+((Date.parse(x.endAt) - Date.parse(x.startAt)) / 3600000).toFixed(2)} 小时</small>
        </>
      ) : null,
  ],
  ['千播涨粉', (x) => (x.plays && x.followers != null ? ((1000 * x.followers) / x.plays).toFixed(2) : null)],
  ['耗时', (x) => (x.hours != null ? x.hours + ' h' : null)],
]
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
  const e = findId(s.episodes, id)
  const single = report && id === 'post'
  const linked = single
    ? new Set(s.watches.filter((w) => w.publication === detail).map((w) => w.metric))
    : null
  const rows = (report ? s.metrics : s.fees).filter((x) =>
    linked ? linked.has(x.id) : !e || x.episode === e.id,
  )
  const costs = report ? null : totals(rows)
  const currency = s.options.currency
  const columns = report
    ? observations
    : [
        ['日期', (x) => day(x.created)],
        ['预估', (x) => money(x.estimate, currency)],
        ['实际', (x) => (x.actual == null ? null : money(x.actual, currency))],
        ['状态', (x) => <Badge tone={x.status === '已结算' ? 'green' : 'amber'}>{x.status}</Badge>],
      ]
  function update(row) {
    const watch = report && s.watches.find((w) => w.metric === row.id)
    set(observation(s, watch) ?? row)
  }
  function close() {
    set(null)
    if (report && id === 'due') location.hash = 'report'
  }
  async function submit(ev) {
    const type = report ? 'metrics' : modal.id ? 'settle' : 'fee'
    const fields = formValues(ev, report ? ['startAt', 'endAt', 'captured'] : [])
    const copy = ev.nativeEvent.submitter?.value === 'copy'
    if (modal.watch) {
      Object.assign(fields, {
        watch: modal.watch,
        episode: modal.episode,
        platform: modal.platform,
        url: modal.url,
        window: modal.window,
      })
      if (modal.association && !window.confirm('已有相同链接和窗口的观察，确认核对数值并关联到本次发布？'))
        return
    }
    if (report && modal.id) {
      fields.episode = modal.episode
      if (!copy) fields.expectedUpdated = modal.updated
      if (copy && !window.confirm('保留原观察，另存为不同链接或窗口的新观察？')) return
    }
    if (await run({ type, id: copy ? undefined : modal.id, ...fields }, '已保存到本机')) close()
  }
  return (
    <>
      <div className="section toolbar">
        <Select
          value={e?.id || ''}
          aria-label="筛选项目"
          onChange={(ev) => (location.hash = (report ? 'report' : 'fees') + '/' + ev.target.value)}
          empty="全部项目"
          options={s.episodes}
        />
        {!single && (
          <Action
            primary
            disabled={!s.episodes.length}
            onClick={() => {
              change('待对账')
              set({})
            }}
            icon={Plus}
          >
            {report ? '记录数据' : '登记费用'}
          </Action>
        )}
      </div>
      {!report && (
        <div className="numbers">
          {[
            [Wallet, '已结算', costs.spent],
            [Clock3, '在途及待对账', costs.held],
            [ReceiptText, '计划支出', costs.planned],
          ].map(([Icon, label, n]) => (
            <Panel key={label}>
              <Icon size={19} />
              {label}
              <strong>{money(n, s.options.currency)}</strong>
            </Panel>
          ))}
        </div>
      )}
      {!report && <WorkTotal rows={e ? forEpisode(s.production.sessions, e.id) : s.production.sessions} />}
      {report && !e && (
        <Windows open={(w) => set(observation(s, w))} postId={id === 'post' ? detail : null} />
      )}
      {single && (
        <Link text href="#report">查看全部项目和观察</Link>
      )}
      {!single && !e && report && <CalibrationPanel />}
      {!single && !e && (
        <Imported key={report} view={report ? 'report' : 'fees'}>
          {!report && <ImportedTiming />}
          <ImportedRecords report={report} />
        </Imported>
      )}
      {report && <PossibleDuplicates rows={rows} />}
      <div className={report ? 'panel table metrics-list' : 'panel table'}>
        {rows.length ? (
          <table>
            <thead>
              <tr>
                <th>{report ? '作品 / 窗口' : '项目与任务'}</th>
                {columns.map(([label]) => (
                  <th key={label}>{label}</th>
                ))}
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((x) => (
                <tr key={x.id}>
                  <td>
                    <strong>{findId(s.episodes, x.episode)?.title}</strong>
                    {report ? (
                      <External href={x.url}>
                        {x.platform} {x.window}
                        <ArrowUpRight size={14} />
                      </External>
                    ) : (
                      <>
                        <small>{x.title}</small>
                        <small>{x.task}</small>
                      </>
                    )}
                  </td>
                  {columns.map(([label, render]) => (
                    <td key={label} data-title={report ? label : undefined}>
                      {render(x) ?? '—'}
                    </td>
                  ))}
                  <td>
                    {!report && x.status === '已结算' ? (
                      '已核实'
                    ) : (
                      <Action link onClick={() => update(x)}>
                        {report ? '更新' : '对账'}
                      </Action>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <Empty
            text={
              report ? '暂无项目复盘。可按 ' + s.options.windows.join('、') + ' 记录数据。' : '暂无费用记录'
            }
          />
        )}
      </div>
      <Hint>
        {report
          ? '按作品链接和观察窗口保存。账号净增按期末减期初计算，不能跨作品相加。缺失数据留空。'
          : '台账只记录费用，不会扣款。订单不明先查原单，每次付费生成及返工都需单独确认。'}
      </Hint>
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
          onSubmit={submit}
        >
          {modal.watch && (
            <>
              <p>
                {findId(s.episodes, modal.episode)?.title} · {modal.platform} · {modal.window}
              </p>
              <small>
                发布于 {new Date(modal.published).toLocaleString()} · {modal.url}
              </small>
              {modal.association && <Hint>已有同链接同窗口的观察。请核对数据和采集时间，保存后关联。</Hint>}
              <DateField name="captured" required label="实际采集时间（本地）" value={modal.captured} />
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
              options={s.episodes}
              value={modal.episode || e?.id}
            />
          )}
          {report ? (
            <ObservationFields modal={modal} />
          ) : modal.id ? (
            <>
              <p>
                {modal.title} · 预估 {money(modal.estimate, s.options.currency)}
              </p>
              <Amount name="actual" label="账单实付" />
            </>
          ) : (
            <>
              <Field name="title" label="费用说明" required placeholder="模型、时长、规格或返工原因" />
              <Field name="task" label="任务编号（如有）" />
              <Pair>
                <Amount name="estimate" label="预估" />
                <Field name="status" label="状态" options={feeStates} value={status} onValue={change} />
              </Pair>
              {status === '已结算' && <Amount name="actual" label="账单实付" />}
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
        </Modal>
      )}
    </>
  )
}

function ObservationFields({ modal }) {
  const { s } = useApp()
  return (
    <>
      {!modal.watch && (
        <>
          <Field
            name="platform"
            maxLength={60}
            label="发布平台"
            value={modal.platform || s.profile.platform}
          />
          <Field name="url" type="url" required label="已发布作品链接" value={modal.url} />
          <Field
            name="window"
            options={modal.window ? [...new Set([...s.options.windows, modal.window])] : s.options.windows}
            label="观察窗口"
            value={modal.window}
          />
        </>
      )}
      <Pair>
        {metricFields.map(([name, label, unit]) =>
          name === 'retention' && modal.short && modal.retention == null ? null : (
            <Field
              key={name}
              name={name}
              label={unit ? label + '（' + unit + '）' : label}
              type="number"
              min="0"
              step={unit ? 0.01 : 1}
              max={unit === '%' ? 100 : undefined}
              value={modal[name]}
            />
          ),
        )}
      </Pair>
      <Fold title="账号粉丝总数" open={modal.startTotal != null || modal.endTotal != null}>
        <Hint>可选。填写真实采集时间，不知道的数值留空。</Hint>
        {['start', 'end'].map((key, i) => (
          <Pair key={key}>
            <Field
              name={key + 'Total'}
              type="number"
              min="0"
              step="1"
              label={(i ? '期末' : '期初') + '粉丝数'}
              value={modal[key + 'Total']}
            />
            <DateField
              name={key + 'At'}
              label={(i ? '期末' : '期初') + '采集时间'}
              value={modal[key + 'At']}
            />
          </Pair>
        ))}
      </Fold>
    </>
  )
}

function CalibrationPanel() {
  const { s } = useApp()
  const report = React.useMemo(() => buildCalibration(s), [s.topics, s.episodes, s.topicScores, s.metrics])
  return (
    <Fold
      tool
      title={
        <>
          评分校准回测 · 已评 {report.scoredTopics} 个选题 · 匹配 {report.matchedWorks} 条作品 ·{' '}
          {report.observationCount} 条可回测观察记录
        </>
      }
    >
      <Hint>
        仅用创建项目时锁定的 V2 评分。每个项目在同一窗口取最近更新的一条记录。各指标至少需要 5
        个有效样本才能计算相关性。
      </Hint>
      {!report.windows.length ? (
        <small>
          暂无可回测数据。先为候选选题保存 V2 评分，并在作品发布后按相同观察窗口记录播放与新增关注。
        </small>
      ) : (
        <div className="calibration-list">
          {report.windows.map((w) => (
            <div className="calibration-window" key={w.window}>
              <div className="screening-head">
                <strong>窗口 {w.window}</strong>
                <Badge tone={w.sufficient ? 'green' : 'amber'}>
                  {w.sampleCount} 条作品 · {w.sufficient ? '有指标达标' : '样本不足'}
                </Badge>
              </div>
              <small>
                有效样本 · 播放 {w.validCounts.plays} · 完播 {w.validCounts.finish} · 千播涨粉{' '}
                {w.validCounts.per1k}
              </small>
              <div className="score-dims">
                {[
                  ['S/A 高分', w.highTier],
                  ['B/C/D', w.restTier],
                ].map(([label, t]) => (
                  <span key={label}>
                    {label}（{t.count} 条）均播 <b>{t.avgPlays ?? '—'}</b> · 完播{' '}
                    <b>{t.avgFinish != null ? t.avgFinish + '%' : '—'}</b> · 千播涨粉{' '}
                    <b>{t.avgPer1k ?? '—'}</b>
                  </span>
                ))}
              </div>
              {w.highPlayLowFollow.length > 0 && (
                <small>高播放低涨粉：{w.highPlayLowFollow.map((x) => x.title).join('、')}</small>
              )}
              {w.sufficient && w.correlations.length > 0 && (
                <div className="corr-grid">
                  {w.correlations.map((c) => (
                    <span key={c.key}>
                      {c.label}：播放 {c.plays ?? '—'} / 完播 {c.finish ?? '—'} / 涨粉 {c.per1k ?? '—'}
                    </span>
                  ))}
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </Fold>
  )
}

function ImportedTiming() {
  const { s } = useApp()
  const { events = [], samples = [] } = s.production || {}
  if (!events.length && !samples.length) return null
  return (
    <Fold
      tool
      title={
        <>
          工具计时与导出实测 · {events.length} 条事件 · {samples.length} 次导出
        </>
      }
    >
      <Hint>保留原记录的时间。缺少配对事件时不推算工时。</Hint>
      {events.map((x) => (
        <p key={x.asset + x.position}>
          {x.recorded.replace('T', ' ')} · {x.production} · {x.stage} · {x.event}
        </p>
      ))}
      {samples.map((x) => (
        <p key={x.asset + x.run}>
          第 {x.run} 次 · {x.seconds} 秒 · {x.frames} 帧 · {(x.bytes / 1048576).toFixed(2)} MiB · {x.result}
        </p>
      ))}
    </Fold>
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
const legacyMetrics = [
  ['播放量', 'plays', '', '播放'],
  ['2 秒跳出', 'skip_2s', '%'],
  ['5 秒完播', 'complete_5s', '%', false],
  ['平均观看', 'mean_watch', ' 秒', false],
  ['全片完播', 'finish', '%'],
  ['新增关注', 'followers'],
]
function Observation({ row: r }) {
  return (
    <>
      <small>{r.published_day} {r.published_time} · {r.observation} · 时长 {val(r.seconds, ' 秒')}</small>
      <div className="catalog-numbers">
        {legacyMetrics.map(([label, key, unit]) => (
          <div key={key}>
            <small>{label}</small>
            <strong>{val(r[key], unit)}</strong>
          </div>
        ))}
      </div>
      <Hint>
        赞 {val(r.likes)} · 赞率 {pct(r.like_rate)} · 评论 {val(r.comments)} · 收藏 {val(r.saves)} ·
        当时账号粉丝 {val(r.account_followers)}
      </Hint>
    </>
  )
}

function Generation({ row: r }) {
  const wait = r.visible_seconds != null ? '提交到可见 ' + r.visible_seconds + ' 秒'
    : r.waiting_min_seconds != null ? '已等待至少 ' + r.waiting_min_seconds + ' 秒' : '等待时间未知'
  return (
    <>
      <small>{r.service} · {r.submitted} · {r.precision}</small>
      <p>{val(r.credits, ' 积分')}　{wait}　{r.result}</p>
    </>
  )
}

function ImportedRecords({ report }) {
  const { s, edit } = useApp()
  const [detail, open] = useState(null)
  const rows = report ? s.observations : s.generationRuns
  if (!rows?.length) return null
  const credits = !report && rows.every((x) => x.credits != null) ? rows.reduce((sum, x) => sum + x.credits, 0) : null
  function cite(r) {
    const evidence = legacyMetrics.flatMap(([label, key, unit, caption = label]) =>
      caption ? [caption + ' ' + val(r[key], unit)] : [],
    )
    edit({ asset: r.asset || '', source: r.title + ' · ' + r.observation, evidence: evidence.join('，') })
  }
  function record(r) {
    const key = r.task || [r.title, r.published_day, r.published_time, r.observation].join('/')
    return (
      <article key={key}>
        <div className="catalog-pair">
          <strong>{report ? r.title : r.production + ' · ' + r.model + ' · ' + val(r.requested_seconds, ' 秒')}</strong>
          <Actions>
            {r.asset && <Link text href={'#assets/' + r.asset}>{report ? '查看作品' : '查看原片'}</Link>}
            {report ? <Action soft onClick={() => cite(r)}>引用到选题</Action>
              : <Action onClick={() => open(r)}>任务详情</Action>}
          </Actions>
        </div>
        {report ? <Observation row={r} /> : <Generation row={r} />}
      </article>
    )
  }
  return (
    <section className="panel imported">
      <Section>
        <h3>{report ? '作品观测记录' : '视频生成耗时'}</h3>
        <small>{report ? '按原始观察窗口展示' : rows.length + ' 次任务 · ' + val(credits, ' 积分')}</small>
      </Section>
      {!report && <Hint>积分单独统计。未提供单价，未折算为人民币。平台未给出的时间显示为「—」。</Hint>}
      <Batch rows={rows}>{record}</Batch>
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
