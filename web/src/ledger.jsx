import { ImportedTiming } from './production'
import { ImportedRecords } from './catalog'
import React, { useState } from 'react'
import { Plus, ArrowUpRight, ReceiptText, Wallet, Clock3 } from 'lucide-react'
import { useApp, Badge, day, money, totals, Field, Empty, Submit, Modal } from './ui'
export function Ledger({ id, report = false }) {
  const { s, run } = useApp()
  const [modal, set] = useState(null),
    [status, change] = useState('待对账')
  const e = s.episodes.find((x) => x.id === id)
  const rows = (report ? s.metrics : s.fees).filter((x) => !e || x.episode === e.id)
  const costs = report ? null : totals(rows)
  const projects = s.episodes.map((x) => [x.id, x.title])
  async function submit(ev) {
    ev.preventDefault()
    const type = report ? 'metrics' : modal.id ? 'settle' : 'fee'
    if (
      await run(
        { type, id: modal.id, ...Object.fromEntries(new FormData(ev.currentTarget)) },
        '已保存到本机',
      )
    )
      set(null)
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
              <strong>{money(n)}</strong>
            </div>
          ))}
        </div>
      )}
      {!e && !report && <ImportedTiming />}
      {!e && <ImportedRecords report={report} />}
      <div className="panel table">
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
                      '新增关注',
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
                        {x.window}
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
                      <td>{x.plays ?? '—'}</td>
                      <td>{x.retention != null ? x.retention + '%' : '—'}</td>
                      <td>{x.finish != null ? x.finish + '%' : '—'}</td>
                      <td>{x.followers ?? '—'}</td>
                      <td>
                        {x.plays && x.followers != null
                          ? ((1000 * x.followers) / x.plays).toFixed(2)
                          : '—'}
                      </td>
                      <td>{x.hours != null ? x.hours + ' h' : '—'}</td>
                      <td>
                        <button className="link" onClick={() => set(x)}>
                          更新
                        </button>
                      </td>
                    </>
                  ) : (
                    <>
                      <td>{day(x.created)}</td>
                      <td>{money(x.estimate)}</td>
                      <td>{x.actual == null ? '—' : money(x.actual)}</td>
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
          <Empty text={report ? '暂无项目的 24 小时或 72 小时复盘。' : '暂无人民币费用记录'} />
        )}
      </div>
      <p className="helper">
        {report
          ? '按作品链接和观察窗口保存。缺失数据留空，不用公开点赞数推算。'
          : '台账只记录费用，不会扣款。订单不明先查原单，每次付费生成及返工都需单独确认。'}
      </p>
      {modal && (
        <Modal
          title={report ? '记录抖音表现' : modal.id ? '核对实际账单' : '登记费用'}
          close={() => set(null)}
        >
          <form onSubmit={submit}>
            {(report || !modal.id) && (
              <Field
                name="episode"
                label="制作项目"
                options={projects}
                value={modal.episode || e?.id}
              />
            )}
            {report ? (
              <>
                <Field name="url" type="url" required label="已发布作品链接" value={modal.url} />
                <Field
                  name="window"
                  options={['24h', '72h']}
                  label="观察窗口"
                  value={modal.window}
                />
                <div className="pair">
                  {[
                    ['plays', '播放量'],
                    ['followers', '新增关注'],
                    ['retention', '5 秒留存率（%）'],
                    ['finish', '完播率（%）'],
                    ['hours', '制作耗时（小时）'],
                  ].map(([name, label], i) => (
                    <Field
                      key={name}
                      name={name}
                      label={label}
                      type="number"
                      min="0"
                      step={i < 2 ? 1 : 0.01}
                      value={modal[name]}
                    />
                  ))}
                </div>
              </>
            ) : modal.id ? (
              <>
                <p>
                  {modal.title} · 预估 {money(modal.estimate)}
                </p>
                <Field
                  type="number"
                  min="0"
                  step=".01"
                  name="actual"
                  label="账单实付（元）"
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
                    label="预估（元）"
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
                    label="账单实付（元）"
                    required
                  />
                )}
              </>
            )}
            <footer>
              <Submit />
            </footer>
          </form>
        </Modal>
      )}
    </>
  )
}
