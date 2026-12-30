import { Batch, Imported } from './collections'
import { Pencil, Check, SkipForward, RotateCcw, ArrowRight } from 'lucide-react'
import { useTask } from './task'
import { byStatus, latestScoreFor } from './versions.mjs'
import { api } from './scope'
import { useMemo, useState } from 'react'
import {
  Link,
  Actions,
  Brief,
  Modal,
  SearchBox,
  textMatch,
  Badge,
  Field,
  Select,
  Action,
  External,
  useApp,
  Fold,
  Hint,
} from './ui'
import {
  evaluateCandidate,
  legacyLabels,
  localDay,
  rankedCandidates,
  topicDimensions,
} from '../../modules/topics/preflight.mjs'
import './catalog.css?lazy'
import './production.css?lazy'

function evidence(r) {
  if (r.batch === '候选')
    return [
      r.grade && '证据等级 ' + r.grade,
      r.format && '形式 ' + r.format,
      r.needs_quota == null ? '' : r.needs_quota ? '需要额度' : '无需额度',
      ...Object.entries(legacyLabels).map(([key, name]) => (r[key] == null ? '' : name + ' ' + r[key])),
    ]
      .filter(Boolean)
      .join(' · ')
  return [
    ['赞', r.likes],
    ['评论', r.comments],
    ['收藏', r.saves],
    ['分享', r.shares],
  ]
    .filter(([, v]) => v != null)
    .map(([key, v]) => key + ' ' + v)
    .join(' · ')
}
const reference = (r) => ({
  title: (r.title || '').slice(0, 90),
  asset: r.asset,
  research: { asset: r.asset, position: r.position },
})
const matchRow = textMatch((r) => [r.title, r.author, r.platform_id, r.collected, r.batch])
export function Research({ children }) {
  const [opened, open] = useState(false)
  return (
    <>
      <Imported view="topics">
        <Samples />
      </Imported>
      {children}
      <Fold tool title="候选评分与证据核对（V2）" onToggle={(e) => e.currentTarget.open && open(true)}>
        {opened && (
          <Imported view="topics">
            <Screening />
          </Imported>
        )}
      </Fold>
    </>
  )
}

function Samples() {
  const { s, edit } = useApp()
  const rows = s.research || []
  const [filter, select] = useState(''),
    [query, search] = useState('')
  const { candidates, batches } = useMemo(
    () => ({
      candidates: rows.filter((r) => r.batch === '候选').length,
      batches: [...new Set(rows.map((r) => r.batch))],
    }),
    [rows],
  )
  if (!rows.length) return null
  const term = query.trim().toLowerCase()
  const list =
    filter || term ? rows.filter((r) => (!filter || r.batch === filter) && matchRow(r, term)) : rows
  return (
    <Fold
      className="panel history"
      title={
        <>
          历史选题与采样　{candidates} 条候选 · {rows.length - candidates} 条采样
        </>
      }
    >
      <Hint>以下为采集当日的记录，可能含跨榜重复作品。使用前请核实来源、当前热度与额度。</Hint>
      <div className="catalog-bar">
        <SearchBox
          label="搜索历史选题"
          placeholder="搜标题、作者、作品 ID 或日期"
          value={query}
          change={search}
        />
        <Select
          aria-label="选择采样来源"
          value={filter}
          onValue={select}
          empty="全部来源"
          options={batches}
        />
        <small>{list.length} 条</small>
      </div>
      <Batch scroll className="history-items" rows={list} key={JSON.stringify([query, filter])}>
        {(r) => {
          const url = /^https?:\/\//i.test(r.source_url || '') ? r.source_url : ''
          const meta = [r.collected, r.batch, r.author, r.platform_id].filter(Boolean).join(' · ')
          const title = r.title || '原始记录无标题'
          return (
            <article key={r.asset + '-' + r.position}>
              <small>{meta}</small>
              <strong>{title}</strong>
              <Hint>{evidence(r)}</Hint>
              <Actions>
                <Action
                  soft
                  onClick={() =>
                    edit({
                      ...reference(r),
                      source: url || meta,
                      timing: r.collected + ' 历史采样，需重新核实',
                      evidence: [meta, evidence(r), title].join('\n').slice(0, 1500),
                    })
                  }
                >
                  引用为新选题
                </Action>
                <Link text href={'#assets/' + r.asset}>
                  查看采集原文
                </Link>
                {url && <External href={url}>原始链接</External>}
              </Actions>
            </article>
          )
        }}
      </Batch>
    </Fold>
  )
}

function topicResearch(s, topic) {
  if (!topic?.researchAsset) return null
  return s.research.find((r) => r.asset === topic.researchAsset && r.position === topic.researchPosition)
}

function formatScoreSummary(result, row) {
  return [
    'V2 评分 ' + result.score + '（' + result.grade + ' 级 · ' + result.action + '）',
    row.grade ? '证据等级 ' + row.grade : '',
    ...topicDimensions.map((d) => d.label + ' ' + row[d.key]),
  ]
    .filter(Boolean)
    .join(' · ')
}

function buildInitialValues(row) {
  if (!row) return {}
  const next = {
    title: (row.title || '').slice(0, 90),
    source_url: row.source_url || '',
    grade: (row.version === 'v2' ? row.evidence_grade : row.grade) || '',
    format: row.format || '',
    material_ready: row.material_ready ? '1' : '0',
    quota_approved: row.quota_approved ? '1' : '0',
    banned: Boolean(row.banned),
    note: row.note || '',
    quota: row.needs_quota == null ? '' : String(Number(Boolean(row.needs_quota))),
    collected: row.collected || '',
  }
  for (const d of topicDimensions) {
    if (row[d.key] != null) next[d.key] = String(row[d.key])
  }
  return next
}

const unverified = { material_ready: '0', quota_approved: '0' }

function scoreForm(values, set, previous) {
  function change(name, value) {
    const reset = name === 'source_url' || name === 'collected' ? unverified : null
    set({ ...values, ...reset, [name]: value })
  }
  function field(name, label, props) {
    return <Field plain label={label} value={values[name]} onValue={(v) => change(name, v)} {...props} />
  }
  const row = {
    title: values.title || '',
    source_url: values.source_url?.trim() || '',
    grade: values.grade || '',
    collected: values.collected || null,
    format: previous?.format === 'A' ? 'A' : values.format || null,
    material_ready: values.material_ready === '1',
    banned: Boolean(values.banned || previous?.banned),
    needs_quota: previous?.needs_quota ? 1 : values.quota ? Number(values.quota) : null,
    quota_approved: values.quota_approved === '1',
    score_version: 2,
  }
  for (const d of topicDimensions) {
    row[d.key] = values[d.key] ? Number(values[d.key]) : null
  }
  const { title, grade, ...inputs } = row
  return {
    change,
    field,
    row,
    result: evaluateCandidate(row),
    scorePayload: { ...inputs, evidence_grade: grade || null, note: values.note || '' },
  }
}

function scoreLabel({ score, flags, grade, label }) {
  return (score ?? '—') + (flags.length && grade ? ' · ' + grade + ' 级' : '') + ' · ' + label
}

function RubricGuide() {
  return (
    <Fold className="rubric-guide" title="查看各维度评分标准（V2 试行）">
      <div className="rubric-list">
        {topicDimensions.map((d) => (
          <div key={d.key}>
            <strong>
              {d.label} · {d.weight}%{d.min != null ? ' · 门槛 ≥' + d.min : ''}
            </strong>
            <small>{d.question}</small>
            <ul>
              {d.rubric.map(([range, desc]) => (
                <li key={range}>
                  <b>{range}</b>：{desc}
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
    </Fold>
  )
}

function Dimensions({ values, change }) {
  return (
    <div className="dimensions">
      {topicDimensions.map((d) => (
        <label key={d.key} title={d.question}>
          <span>
            {d.label}
            <small className="dim-meta">
              {d.weight}%{d.min != null ? ' · ≥' + d.min : ''}
            </small>
          </span>
          <input
            type="number"
            min="0"
            max="100"
            value={values[d.key] ?? ''}
            onChange={(e) => change(d.key, e.target.value)}
          />
        </label>
      ))}
    </div>
  )
}

export function TopicDetail({ topic, act, close, linked }) {
  const { s, busy, edit } = useApp()
  const { title, status, id } = topic
  const candidate = status === '候选'
  return (
    <Modal
      title="选题详情"
      close={() => {
        close()
        if (linked) location.hash = 'topics'
      }}
    >
      <h3>{title}</h3>
      <Brief t={topic} />
      {candidate && (
        <>
          <Imported view={topic.researchAsset && 'topics'}>
            <TopicScorePanel key={id} topic={topic} />
          </Imported>
          <div className="info">
            确认后在本机创建制作项目，即可添加视频与字幕。
            {s.options.codex && '也可复制项目说明交给 Codex 接续。'}
          </div>
        </>
      )}
      <footer>
        {candidate ? (
          <>
            <Action
              icon={Pencil}
              onClick={() => {
                close()
                edit(topic)
              }}
            >
              编辑
            </Action>
            <Action icon={SkipForward} disabled={busy} onClick={() => act('skip', id)}>
              跳过
            </Action>
            <Action primary icon={Check} disabled={busy} onClick={() => act('choose', id)}>
              确认选题
            </Action>
          </>
        ) : status === '已跳过' ? (
          <Action icon={RotateCcw} onClick={() => act('restore', id)}>
            恢复到候选
          </Action>
        ) : (
          <Link href={'#projects/' + s.episodes.find((e) => e.topic === id)?.id}>
            查看制作项目 <ArrowRight size={16} />
          </Link>
        )}
      </footer>
    </Modal>
  )
}

function TopicScorePanel({ topic, seed, clearSeed, open, onToggle }) {
  const { s, edit, refresh, notify } = useApp()
  const [target, pickTopic] = useState('')
  const id = topic?.id || target
  const candidates = topic ? [] : (byStatus(s.topics).get('候选') ?? [])
  const latest = latestScoreFor(s, id)
  const previous = latest ?? topicResearch(s, topic || candidates.find((t) => t.id === id))
  const [values, set] = useState(() =>
    buildInitialValues(topic ? { ...previous, source_url: previous?.source_url ?? topic.source } : seed),
  )
  const research = seed && !seed.demo ? { asset: seed.asset, position: seed.position } : undefined
  const requirements = topic
    ? previous
    : {
        format: seed?.format === 'A' ? 'A' : previous?.format,
        needs_quota: Boolean(seed?.needs_quota || previous?.needs_quota),
        banned: seed?.banned || previous?.banned,
      }
  const { change, field, row, result, scorePayload } = scoreForm(values, set, requirements)

  const { busy: saving, run } = useTask({ notify })
  function save() {
    if (!id) return
    return run(async () => {
      const data = await api('topic-scores', { ...scorePayload, research, topic: id })
      await refresh(true)
      notify(`已保存选题评分快照（${data.grade} 级 · ${data.total}）`)
    })
  }
  const title = topic
    ? 'V2 选题评分 · ' + (latest ? latest.grade + ' 级 ' + latest.total + ' 分' : '未评分')
    : '试评新选题（V2）'
  return (
    <Fold
      className={topic ? 'production-tools' : 'scorecard'}
      title={title}
      open={open}
      onToggle={onToggle ? (e) => onToggle(e.currentTarget.open) : undefined}
    >
      <div className="tool-fields">
        {seed && (
          <Hint>
            {seed.demo && '演示样例仅供试评。'}已带入「{seed.title}
            」的共有字段。请补充「账号匹配」和「涨粉潜力」，并核对时效与来源。
          </Hint>
        )}
        {!topic && field('title', '选题名称', { maxLength: 90 })}
        {field('source_url', '原始链接或台账编号', {
          placeholder: 'https://… 或 ledger:YYYY-MM-DD',
          maxLength: 900,
        })}
        {field('collected', '采集日期（14 天内有效）', { type: 'date', max: localDay() })}
        <div className="catalog-bar">
          <Select
            value={row.grade}
            onValue={(v) => change('grade', v)}
            aria-label="证据等级"
            empty="证据等级"
            options={['A', 'B', 'C']}
          />
          <Select
            value={row.needs_quota ?? ''}
            disabled={!!requirements?.needs_quota}
            onValue={(v) => change('quota', v)}
            aria-label="消耗额度"
            empty="消耗额度"
            options={[
              ['0', '无需额度'],
              ['1', '需要额度'],
            ]}
          />
        </div>
        {row.format === 'A' &&
          field('material_ready', 'A 类素材核实', {
            options: [
              ['0', '待核实'],
              ['1', '已核实素材可用'],
            ],
          })}
        {row.needs_quota === 1 &&
          field('quota_approved', '额度确认（只记录，不扣费）', {
            options: [
              ['0', '待确认'],
              ['1', '我已确认可用额度'],
            ],
          })}
        {!topic && (
          <>
            <RubricGuide />
            <small>
              按 0–100 填写 8 项 V2 维度。核心门槛：需求 ≥60、账号匹配 ≥60、内容价值 ≥50、原创差异化
              ≥50；且需来源有效、证据 A/B、素材和额度要求已核实、综合分 ≥60（C 级储备以上）。
            </small>
          </>
        )}
        <Dimensions values={values} change={change} />
        {field('note', topic ? '评分备注' : '评分依据 / 备注', {
          maxLength: 500,
          placeholder: topic ? '可选，记录打分依据' : '可选，记录打分理由以便复盘校准',
        })}
        {topic ? (
          <strong>{scoreLabel(result)}</strong>
        ) : (
          <div className="score-result">
            <strong>V2 加权分 {scoreLabel(result)}</strong>
            {result.gateFailures.length > 0 && (
              <small className="warn-text">
                未过核心门槛：{result.gateFailures.join('、')}（即使总分高也需先处理）
              </small>
            )}
          </div>
        )}
        {(topic || (open && !seed?.demo && candidates.length > 0)) && (
          <div className={topic ? 'actions' : 'catalog-bar'}>
            {!topic && (
              <Select
                aria-label="关联已有候选选题"
                value={target}
                onChange={(e) => {
                  pickTopic(e.target.value)
                  set({ ...values, ...unverified })
                }}
                empty="选择已有候选选题保存评分…"
                options={candidates}
              />
            )}
            <Action soft disabled={saving || !id || result.score == null} onClick={save}>
              {saving ? '保存中…' : topic && latest ? '更新评分快照' : '保存评分快照'}
            </Action>
          </div>
        )}
        {!topic && (
          <Actions>
            <Action
              soft
              onClick={() => {
                set({})
                pickTopic('')
                clearSeed?.()
              }}
            >
              清空试评
            </Action>
            <Action
              disabled={seed?.demo || !row.title.trim() || !result.eligible}
              onClick={() =>
                edit({
                  title: row.title,
                  budget: 0,
                  source: row.source_url,
                  evidence: formatScoreSummary(result, row),
                  pendingScore: scorePayload,
                  research,
                })
              }
            >
              用试评结果新建选题
            </Action>
          </Actions>
        )}{' '}
      </div>{' '}
    </Fold>
  )
}
function Screening() {
  const { s, edit } = useApp()
  const [sample, select] = useState(false)
  const [seed, setSeed] = useState(null)
  const [cardOpen, setCardOpen] = useState(false)
  const examples = s.production?.examples || []
  const today = localDay()
  const rows = useMemo(
    () => rankedCandidates(sample ? examples.map((x) => ({ ...x, batch: '候选' })) : s.research || []),
    [sample, examples, s.research, today],
  )

  return (
    <>
      <Hint>
        V2 试行权重：需求 20%，账号匹配、情绪传播、内容价值、原创差异化各 15%，涨粉潜力
        10%，时效趋势和互动潜力各 5%。核心门槛：需求 ≥60、账号匹配 ≥60、价值 ≥50、差异化
        ≥50。分级：S（90+）优先制作，A（80+）进入候选，B（70+）优化复评，C（60+）选题储备，D（&lt;60）暂不投入。历史数据保留旧口径并提示补评。
      </Hint>
      <TopicScorePanel
        key={seed ? [seed.demo, seed.asset, seed.position].join('-') : 'new'}
        seed={seed}
        clearSeed={() => setSeed(null)}
        open={cardOpen}
        onToggle={setCardOpen}
      />
      {!!examples.length && (
        <div className="catalog-bar">
          <Select
            aria-label="评分数据来源"
            value={sample ? 'sample' : 'history'}
            onChange={(e) => {
              setSeed(null)
              select(e.target.value === 'sample')
            }}
            options={[
              ['history', '历史候选'],
              ['sample', '工具样例 · 仅供演示'],
            ]}
          />
        </div>
      )}
      {sample && !rows.length && <p>没有样例</p>}
      {!sample && rows.length > 0 && <h4>历史候选 · 需按 V2 补评并核实</h4>}
      <Batch scroll className="history-items" rows={rows} key={sample}>
        {({ row, score, grade, label, manual, legacy, eligible, flags }, i) => (
          <article className="screening" key={row.asset + '-' + row.position}>
            <div className="screening-head">
              <strong>{row.title}</strong>
              <Badge tone={eligible ? 'green' : 'amber'}>
                {manual ? '预置分' : legacy ? '旧口径' : 'V2'}
                {grade ? ' · ' + grade : ''}
              </Badge>
            </div>
            <p>
              {manual ? '原表预置分' : legacy ? '历史加权分' : 'V2 加权分'} {score ?? '—'} · {label}
            </p>
            <small>
              {row.collected || '演示'} · 证据 {row.grade || '未知'}
            </small>
            <Actions>
              <Action
                soft
                onClick={() => {
                  setSeed({ ...row, demo: sample })
                  setCardOpen(true)
                }}
              >
                按 V2 补评
              </Action>
              {!sample && eligible && flags.length === 0 && i < 3 && (
                <Action
                  soft
                  onClick={() =>
                    edit({
                      ...reference(row),
                      budget: 0,
                      source: row.source_url,
                      evidence:
                        (row.collected || '') +
                        ' 评分 ' +
                        score +
                        '（' +
                        grade +
                        ' 级），使用前需重新核实热度和来源',
                    })
                  }
                >
                  引用待复核选题
                </Action>
              )}
            </Actions>
          </article>
        )}
      </Batch>
    </>
  )
}
