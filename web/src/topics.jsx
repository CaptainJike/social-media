import { byStatus, findId, forEpisode, latestScoreFor } from './versions.mjs'
import {
  Action,
  deferred,
  NewTopicButton,
  useApp,
  money,
  clock,
  IconTile,
  Badge,
  Empty,
  Jump,
  Modal,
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
  Heading,
  Hint,
  Tabs,
} from './ui'
import { collectionIssue } from '../../modules/topics/dates.mjs'
import { Overview } from './overview'
import { useState } from 'react'
import {
  ArrowUpRight,
  Rss,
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
const Screening = deferred(() => import('./production'), 'Screening')
const ScriptCheck = deferred(() => import('./production'), 'ScriptCheck')
const TopicScorePanel = deferred(() => import('./production'), 'TopicScorePanel')
const Research = deferred(() => import('./research'), 'Research')

const forms = () => import('./topic-forms')
export const Editor = deferred(forms, 'Editor')
const Feed = deferred(forms, 'Feed')
export function Topics({ home = false, id }) {
  const { s, run, edit, busy } = useApp()
  const [scan, showScan] = useState(false)
  const [status, tab] = useState(findId(s.topics, id)?.status || '候选'),
    [chosen, view] = useState(id || null)
  const groups = byStatus(s.topics)
  const topics = groups.get(status) || []
  const t = findId(s.topics, chosen)
  async function act(type, id) {
    const next = await run(
      { type, id },
      type === 'choose' ? '已创建制作项目' : type === 'skip' ? '已跳过，可在选题池恢复' : '已恢复到候选',
    )
    if (!next) return
    view(null)
    if (type === 'choose') location.hash = 'projects/' + next.episodes[0].id
  }
  return (
    <div className="topics">
      {home ? (
        <Heading
          title={
            <>
              最近候选 <span className="count">{Math.min(topics.length, 3)}</span>
            </>
          }
        >
          <Jump to="topics">全部选题</Jump>
        </Heading>
      ) : (
        <Tabs
          options={['候选', '已选', '已跳过']}
          value={status}
          change={tab}
          label={(x) => x + ' ' + (groups.get(x)?.length || 0)}
        >
          <button className="feedbtn" onClick={() => showScan(true)}>
            <Rss size={16} />
            热点线索
          </button>
        </Tabs>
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
                          tone={scored.eligible && !collectionIssue(scored.collected) ? 'green' : 'amber'}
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
                  <Action soft onClick={() => view(item.id)}>
                    选这条 <ChevronRight size={14} />
                  </Action>
                  <Action link disabled={busy} onClick={() => act('skip', item.id)}>
                    跳过
                  </Action>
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
        <Hint>
          本地提案来自已有素材。
          <a className="textlink" href="#topics">
            去选题池查看热点线索
          </a>
        </Hint>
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
                <Action primary disabled={busy} onClick={() => act('choose', t.id)} icon={Check}>
                  确认选题
                </Action>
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
      <Heading title="审片室">
        <Jump to="review">查看全部</Jump>
      </Heading>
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
          <Empty text={s.episodes.length ? '导出后，在这里检查成片并定稿。' : '确认选题后即可开始制作。'}>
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
      <Heading title="制作进度">
        <Jump to="projects">全部项目</Jump>
      </Heading>
      <div className="panel">
        {s.episodes.slice(0, 3).map((e) => {
          const p = projectFor(s, e),
            current = latest.get(e.id),
            fees = forEpisode(s.fees, e.id),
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
                    {p ? p.nodes.length + ' 个节点 · ' + p.exports.length + ' 个导出版本' : '本地制作'}
                  </small>
                </span>
              </a>
              <Badge tone={current?.result === '通过' ? 'green' : 'blue'}>{deliveryStage(e, current)}</Badge>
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
