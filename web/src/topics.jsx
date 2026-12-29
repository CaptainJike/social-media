import { latestScoreFor } from './versions.mjs'
import { scope } from './scope'
import { collectionIssue } from '../../modules/topics/dates.mjs'
import { Overview } from './overview'
import React, { useState } from 'react'
import {
  ArrowUpRight,
  Rss,
  ExternalLink,
  Check,
  ChevronRight,
  RotateCcw,
  Pencil,
  SkipForward,
  ArrowRight,
  Play,
  Layers3,
  ReceiptText,
} from 'lucide-react'
import {
  deferred,
  NewTopicButton,
  TabButton,
  useApp,
  money,
  clock,
  IconTile,
  Badge,
  Empty,
  Jump,
  Modal,
  Field,
  Brief,
  projectFor,
  CanvasLink,
  versions,
  totals,
  latestExports,
  nextReview,
  deliveryStage,
  reviewLabel,
  isFirstProject,
} from './ui'
const Screening = deferred(() => import('./production'), 'Screening')
const ScriptCheck = deferred(() => import('./production'), 'ScriptCheck')
const TopicScorePanel = deferred(() => import('./production'), 'TopicScorePanel')
const TemplatePicker = deferred(() => import('./distill'), 'TemplatePicker')
const Research = deferred(() => import('./research'), 'Research')

export function Editor({ topic: t = {}, close }) {
  const { run, s, busy } = useApp()
  const [draft, setDraft] = useState({ ...t, audience: t.audience ?? s.profile.audience })
  const bind = (name) => ({
    controlled: true,
    value: draft[name] ?? '',
    onChange: (e) => setDraft({ ...draft, [name]: e.target.value }),
  })
  function apply(values) {
    if (
      ['title', 'hook', 'source', 'evidence'].some((k) => draft[k]) &&
      !window.confirm('替换标题、开场、受众、出处与证据栏，并关联所选知识卡？')
    )
      return
    setDraft({ ...draft, ...values })
  }
  return (
    <Modal title={t.id ? '编辑选题' : '新建选题'} close={close}>
      <form
        onSubmit={async (ev) => {
          ev.preventDefault()
          const createProject = ev.nativeEvent.submitter?.value === 'createProject'
          const fields = Object.fromEntries(new FormData(ev.currentTarget))
          const next = await run(
            {
              type: 'topic',
              id: t.id,
              ...fields,
              createProject,
              pendingScore: t.pendingScore,
              research: t.research,
              knowledge: draft.knowledge,
            },
            createProject ? '选题已保存，已创建制作项目' : '选题已保存',
          )
          if (next) {
            close()
            if (createProject) location.hash = 'projects/' + next.episodes[0].id
          }
        }}
      >
        {!t.id && !t.pendingScore && !t.research && <TemplatePicker apply={apply} />}
        {s.assets.length > 0 && (
          <Field
            label="引用账号素材"
            name="asset"
            options={[['', '暂不引用'], ...s.assets.map((a) => [a.id, a.title])]}
            value={t.asset}
          />
        )}
        {t.reference && <input type="hidden" name="reference" value={t.reference} />}
        <Field
          name="title"
          label="选题标题 *"
          required
          maxLength={90}
          placeholder="这期帮观众做什么决定？"
          {...bind('title')}
        />
        <div className="pair">
          <Field
            name="kind"
            label="栏目"
            options={
              t.id && !s.options.kinds.includes(t.kind)
                ? [t.kind, ...s.options.kinds]
                : s.options.kinds
            }
            value={
              t.kind ||
              (s.account.preset === 'standard' && s.options.kinds.includes('经验分享')
                ? '经验分享'
                : s.options.kinds[0])
            }
          />
          <Field
            name="budget"
            label={'预算上限（' + s.options.currency + '）'}
            type="number"
            required
            min="0"
            step="0.01"
            value={t.budget ?? s.options.budget}
          />
        </div>
        <details open={!!(t.id || t.source || t.evidence || t.hook || draft.knowledge)}>
          <summary>补充开场、受众与来源</summary>
          <Field
            name="hook"
            label="开场一句话"
            {...bind('hook')}
            placeholder="先说结果、反差或实际影响"
            maxLength={240}
          />
          <div className="pair">
            <Field name="audience" label="受影响的人" {...bind('audience')} />
            <Field name="timing" label="时效与截止日期" value={t.timing} maxLength={80} />
          </div>
          <Field
            name="source"
            label="原始出处"
            readOnly={Boolean(t.pendingScore)}
            placeholder="官方链接、第三方实测或本地资料名称"
            {...bind('source')}
            maxLength={900}
          />
          <Field
            name="evidence"
            label="可以展示的证据"
            multi
            {...bind('evidence')}
            placeholder="录屏、截图、图表或待核实的事实"
            maxLength={1500}
          />
        </details>
        <footer>
          <button type="button" onClick={close}>
            取消
          </button>
          <button type="submit" disabled={busy}>
            保存选题
          </button>
          <button type="submit" className="primary" value="createProject" disabled={busy}>
            保存并创建项目
          </button>
        </footer>
      </form>
    </Modal>
  )
}
export function Topics({ home = false, id }) {
  const { s, run, edit, busy } = useApp()
  const [scan, showScan] = useState(false)
  const [status, tab] = useState(s.topics.find((x) => x.id === id)?.status || '候选'),
    [chosen, view] = useState(id || null)
  const topics = s.topics.filter((t) => t.status === status)
  const t = s.topics.find((t) => t.id === chosen)
  async function act(type, id) {
    const next = await run(
      { type, id },
      type === 'choose'
        ? '已创建制作项目'
        : type === 'skip'
          ? '已跳过，可在选题池恢复'
          : '已恢复到候选',
    )
    if (!next) return
    view(null)
    if (type === 'choose') location.hash = 'projects/' + next.episodes[0].id
  }
  return (
    <div className="topics">
      {home ? (
        <div className="section">
          <h2>
            最近候选 <span className="count">{Math.min(topics.length, 3)}</span>
          </h2>
          <Jump to="topics">全部选题</Jump>
        </div>
      ) : (
        <div className="tabs">
          {['候选', '已选', '已跳过'].map((x) => (
            <TabButton key={x} onClick={() => tab(x)} active={status === x}>
              {x} {s.topics.filter((t) => t.status === x).length}
            </TabButton>
          ))}
          <button className="feedbtn" onClick={() => showScan(true)}>
            <Rss size={16} />
            热点线索
          </button>
        </div>
      )}
      {scan && <Feed close={() => showScan(false)} />}
      {!home && (
        <>
          <Research />
          <ScriptCheck />
          <Screening />
        </>
      )}
      <div className="panel topiclist">
        {(home ? topics.slice(0, 3) : topics).map((item) => {
          const scored = latestScoreFor(s, item.id)
          return (
            <div className="topic" key={item.id}>
              <button className="topicmain" onClick={() => view(item.id)}>
                <IconTile kind={item.kind} />
                <span className="grow">
                  <span className="topicmeta">
                    {item.kind} <i /> {item.timing || '时效待核'} <i /> 预算{' '}
                    {money(item.budget, s.options.currency).replace('.00', '')}
                    {scored && (
                      <>
                        {' '}
                        <Badge
                          tone={
                            scored.eligible && !collectionIssue(scored.collected)
                              ? 'green'
                              : 'amber'
                          }
                        >
                          {scored.grade} · {scored.total}
                          {collectionIssue(scored.collected) && ' · 时效待核'}
                        </Badge>
                      </>
                    )}
                  </span>
                  <strong>{item.title}</strong>
                  <span className="hook">{item.hook || item.source || '待调研'}</span>
                </span>
              </button>
              {status === '候选' ? (
                <div className="choice">
                  <button className="soft" onClick={() => view(item.id)}>
                    选这条 <ChevronRight size={14} />
                  </button>
                  <button className="link" disabled={busy} onClick={() => act('skip', item.id)}>
                    跳过
                  </button>
                </div>
              ) : (
                <button onClick={() => view(item.id)}>查看</button>
              )}
            </div>
          )
        })}
        {!topics.length && <Empty text={'暂无' + status + '选题'} />}
      </div>
      {home && topics.some((x) => x.origin === '本地提案') && (
        <p className="helper">
          本地提案来自已有素材。
          <a className="textlink" href="#topics">
            去选题池查看热点线索
          </a>
        </p>
      )}
      {t && (
        <Modal
          title="选题详情"
          close={() => {
            view(null)
            if (id) location.hash = 'topics'
          }}
        >
          <h3>{t.title}</h3>
          <Brief t={t} />
          {t.status === '候选' ? (
            <>
              <TopicScorePanel key={t.id} topic={t} />
              <div className="info">
                确认后在本机创建制作项目，即可添加视频与字幕。
                {s.options.codex && '也可复制项目说明交给 Codex 接续。'}
              </div>
              <footer>
                <button
                  onClick={() => {
                    view(null)
                    edit(t)
                  }}
                >
                  <Pencil size={15} />
                  编辑
                </button>
                <button disabled={busy} onClick={() => act('skip', t.id)}>
                  <SkipForward size={15} />
                  跳过
                </button>
                <button className="primary" disabled={busy} onClick={() => act('choose', t.id)}>
                  <Check size={16} />
                  确认选题
                </button>
              </footer>
            </>
          ) : t.status === '已跳过' ? (
            <footer>
              <button onClick={() => act('restore', t.id)}>
                <RotateCcw size={15} />
                恢复到候选
              </button>
            </footer>
          ) : (
            <footer>
              <a className="btn" href={'#projects/' + s.episodes.find((e) => e.topic === t.id)?.id}>
                查看制作项目 <ArrowRight size={16} />
              </a>
            </footer>
          )}
        </Modal>
      )}
    </div>
  )
}
function Spotlight() {
  const { s } = useApp()
  const list = versions(s),
    v = nextReview(list)
  return (
    <section className="spot">
      <div className="section">
        <h2>审片室</h2>
        <Jump to="review">查看全部</Jump>
      </div>
      {v ? (
        <a className="hero" href={'#review/' + v.key}>
          <video src={v.url + '#t=0.15'} muted playsInline preload="auto" />
          <div className="shade" />
          <span className="tag">
            <i />
            {reviewLabel(v.result)}
          </span>
          <span className="play">
            <Play size={24} fill="currentColor" />
          </span>
          <div className="herodesc">
            <strong>{v.episode.title}</strong>
            <div>
              {clock(v.duration)} <i /> {v.width} × {v.height} <i /> {v.fps} fps
            </div>
          </div>
          <span className="heroarrow">
            <ArrowUpRight size={20} />
          </span>
        </a>
      ) : (
        <div className="panel">
          <Empty
            text={s.episodes.length ? '导出后，在这里检查成片并定稿。' : '确认选题后即可开始制作。'}
          >
            {s.episodes.length > 0 && <Jump to={'projects/' + s.episodes[0].id}>继续制作</Jump>}
          </Empty>
        </div>
      )}
    </section>
  )
}
export function Pipeline() {
  const { s } = useApp()
  const latest = latestExports(versions(s))
  return (
    <section className="pipe">
      <div className="section">
        <h2>制作进度</h2>
        <Jump to="projects">全部项目</Jump>
      </div>
      <div className="panel">
        {s.episodes.slice(0, 3).map((e) => {
          const p = projectFor(s, e),
            current = latest.get(e.id),
            fees = s.fees.filter((f) => f.episode === e.id),
            cost = totals(fees)
          return (
            <div className="production" key={e.id}>
              <a className="prodtitle" href={'#projects/' + e.id}>
                <span className="tile">
                  <Layers3 size={21} />
                </span>
                <span>
                  <strong>{e.title}</strong>
                  <small>
                    {p
                      ? p.nodes.length + ' 个节点 · ' + p.exports.length + ' 个导出版本'
                      : '本地制作'}
                  </small>
                </span>
              </a>
              <Badge tone={current?.result === '通过' ? 'green' : 'blue'}>
                {deliveryStage(e, current)}
              </Badge>
              <span className="prodstat">
                <ReceiptText size={16} />
                {cost.held
                  ? money(cost.held, s.options.currency) + ' 待核账'
                  : money(cost.spent, s.options.currency) + ' 已结算'}
              </span>
              <CanvasLink p={p} />
              <a className="icon" title="查看项目" aria-label="查看项目" href={'#projects/' + e.id}>
                <ChevronRight size={19} />
              </a>
            </div>
          )
        })}
        {!s.episodes.length && <Empty text="选定一个题目后在这里跟进制作" />}
      </div>
    </section>
  )
}
export function Home() {
  return (
    <>
      <Overview />
      <Dashboard />
    </>
  )
}
function Dashboard() {
  const { s } = useApp()
  if (isFirstProject(s))
    return (
      <section className="panel first-project">
        <h2>制作第一条视频</h2>
        <p>一个人就能从选题做到定稿。草稿保存在本机，随时回来接着做。</p>
        <ol>
          <li>
            <strong>确定选题</strong>填好标题，点「保存并创建项目」。也可以只保存选题，稍后再选。
          </li>
          <li>
            <strong>制作视频</strong>
            从「脚本与分镜」编排多段素材，或直接为 MP4 添加字幕。
          </li>
          <li>
            <strong>审片定稿</strong>记下要改的时间点，修改后另存新版。定稿不会自动发布。
          </li>
        </ol>
        <div className="actions">
          <NewTopicButton />
          <Jump to="captions">直接给 MP4 加字幕</Jump>
        </div>
      </section>
    )
  return (
    <>
      <div className="homegrid">
        <Topics home />
        <Spotlight />
      </div>
      <Pipeline />
    </>
  )
}
function Feed({ close }) {
  const { s, edit } = useApp()
  const [data, save] = useState(null),
    [busy, loading] = useState(false),
    [error, fail] = useState('')
  async function scan() {
    loading(true)
    fail('')
    try {
      const r = await fetch(scope + '/api/feed', { headers: { 'X-Social-Media': 'read' } })
      const result = await r.json()
      if (!r.ok) throw Error(result.error)
      save(result)
    } catch (err) {
      fail(err.message)
    } finally {
      loading(false)
    }
  }
  return (
    <Modal title="热点线索" close={close}>
      <p className="info">
        {s.options.feed
          ? '读取近 48 小时的公开 RSS，缓存 5 分钟。只向 ' +
            new URL(s.options.feed).hostname +
            ' 请求订阅文件，不发送账号素材。'
          : '已关闭订阅。可在账号设置的创作规则中填写 RSS 地址。'}
      </p>
      {error && <p className="warn">{error}</p>}
      {!data ? (
        <footer>
          <button className="primary" onClick={scan} disabled={busy || !s.options.feed}>
            <Rss size={15} />
            {busy ? '正在读取…' : '读取公开订阅'}
          </button>
        </footer>
      ) : (
        <>
          <p className="helper">
            {new Date(data.at).toLocaleString('zh-CN')} 读取 · 共 {data.items.length} 条
          </p>
          {data.items.map((x) => {
            const exists = s.topics.some((t) => t.source === x.link || x.title === t.title)
            return (
              <div className="assetrow" key={x.link}>
                <div className="grow">
                  <strong>{x.title}</strong>
                  <small>
                    {new Date(x.date).toLocaleString('zh-CN')}　
                    <a className="textlink" target="_blank" rel="noreferrer" href={x.link}>
                      查看线索 <ExternalLink size={13} />
                    </a>
                  </small>
                </div>
                <button
                  className="soft"
                  disabled={exists}
                  onClick={() => {
                    close()
                    edit({
                      title: x.title.slice(0, 90),
                      source: x.link,
                      timing: '线索日期 ' + new Date(x.date).toLocaleDateString('zh-CN'),
                      evidence:
                        new URL(s.options.feed).hostname + ' 聚合线索，待核对原始出处和使用条件。',
                    })
                  }}
                >
                  {exists ? '已收录' : '拟选题'}
                </button>
              </div>
            )
          })}
        </>
      )}
    </Modal>
  )
}
