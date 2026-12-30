import { findId, pendingPost, byStatus, pendingReviews, ready, watchState } from './versions.mjs'
import NumberFlow, { useCanAnimate } from '@number-flow/react'

import {
  ArrowUpRight,
  Orbit,
  Shuffle,
  Lightbulb,
  Clapperboard,
  MonitorPlay,
  ChartNoAxesCombined,
} from 'lucide-react'
import { Link, Actions, useApp, versions, latestExports } from './ui'
import { scope } from './scope'
import { Agenda } from './agenda'
import { Galaxy } from './galaxy'

const roll = { duration: 360, easing: 'cubic-bezier(.2,.72,.24,1)' }
const fade = { duration: 140, easing: 'ease-out' }
const integer = { useGrouping: false }

// Only the hovered surface needs the pointer position. Never repaint the canvas or rerender the desk.
function followPointer({ currentTarget: el, pointerType, clientX, clientY }) {
  if (pointerType !== 'mouse') return
  const rect = el.getBoundingClientRect()
  el.style.setProperty('--pointer-x', (clientX - rect.left) / rect.width)
  el.style.setProperty('--pointer-y', (clientY - rect.top) / rect.height)
}

function continueWork(s, latest, reviews, topic) {
  const timer = s.production?.sessions.find((entry) => entry.ended == null)
  const active = timer && findId(s.episodes, timer.episode)
  if (active)
    return {
      title: timer.stage + '计时中 · ' + active.title,
      href: '#projects/' + active.id,
      action: '回到计时项目',
    }
  if (s.watches.some((w) => watchState(w, Date.now()) === '已到期'))
    return { title: '有作品到了复盘时间', href: '#report/due', action: '填入数据' }
  if (s.publications.some(pendingPost))
    return { title: '核对计划与实际发布', href: '#publish/plan', action: '查看发布计划' }
  if (ready(s).length) return { title: '定稿后，确认作品去向', href: '#publish/next', action: '登记发布去向' }
  const review = reviews.find((v) => v.episode.stage !== '暂停')
  if (review)
    return {
      title: (review.result === '需修改' ? '继续修改' : '待定稿') + ' · ' + review.episode.title,
      href: '#review/' + review.key,
      action: '进入审片',
    }
  const next = s.episodes.find((e) => e.stage !== '暂停' && !latest.has(e.id))
  if (next) return { title: '继续制作 · ' + next.title, href: '#projects/' + next.id, action: '打开项目' }
  if (topic) return { title: '备选灵感 · ' + topic.title, href: '#topics/' + topic.id, action: '查看选题' }
}

export function Overview() {
  const { s } = useApp()
  const animate = useCanAnimate()
  const track = animate ? followPointer : undefined
  const latest = latestExports(versions(s))
  const reviews = pendingReviews(versions(s))
  const topics = byStatus(s.topics).get('候选') ?? []
  const next = continueWork(s, latest, reviews, topics[0])
  const stats = [
    [Lightbulb, '候选选题', topics.length, 'topics'],
    [Clapperboard, '制作项目', s.episodes.length, 'projects'],
    [MonitorPlay, '待定稿', reviews.length, 'review'],
    [ChartNoAxesCombined, '复盘记录', s.metrics.length, 'report'],
  ]
  return (
    <section className="overview">
      <div className="skyline" onPointerMove={track}>
        <Galaxy />
        <div className="sky-copy">
          <div className="sky-label">
            <Orbit size={17} /> 我的创作
          </div>
          <h2>{next?.title || '今天想做什么内容？'}</h2>
          <Actions>
            {next && (
              <Link primary href={next.href}>
                {next.action}
                <ArrowUpRight />
              </Link>
            )}
            {!next && (
              <Link href="#knowledge/draw">
                <Shuffle />
                抽灵感
              </Link>
            )}
          </Actions>
        </div>
      </div>
      {scope && <Agenda />}
      <div className="overview-stats">
        {stats.map(([Icon, label, count, to]) => (
          <a href={'#' + to} key={to} className="panel" aria-label={label + ' ' + count} onPointerMove={track}>
            <Icon size={19} />
            {label}
            <strong aria-hidden="true">
              <NumberFlow
                value={count}
                format={integer}
                animated={animate}
                isolate
                transformTiming={roll}
                opacityTiming={fade}
              />
            </strong>
          </a>
        ))}
      </div>
    </section>
  )
}
