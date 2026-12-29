import React from 'react'
import {
  ArrowUpRight,
  Orbit,
  Shuffle,
  Lightbulb,
  Clapperboard,
  MonitorPlay,
  ChartNoAxesCombined,
} from 'lucide-react'
import { useApp, versions, latestExports } from './ui'
import { scope } from './scope'
import { Agenda } from './agenda'
import { ready, watchState } from './versions.mjs'
import { Galaxy } from './galaxy'

function continueWork(s, latest, reviews, topic) {
  const timer = s.production?.sessions.find((entry) => entry.ended == null)
  const active = timer && s.episodes.find((e) => e.id === timer.episode)
  if (active)
    return {
      title: timer.stage + '计时中 · ' + active.title,
      href: '#projects/' + active.id,
      action: '回到计时项目',
    }
  if (s.watches.some((w) => watchState(w, Date.now()) === '已到期'))
    return { title: '有作品到了复盘时间', href: '#report/due', action: '填入数据' }
  if (s.publications.some((p) => ['计划中', '待核对'].includes(p.phase)))
    return { title: '核对计划与实际发布', href: '#publish/plan', action: '查看发布计划' }
  if (ready(s).length)
    return { title: '定稿后，确认作品去向', href: '#publish/next', action: '登记发布去向' }
  const review = reviews.find((v) => v.episode.stage !== '暂停')
  if (review)
    return {
      title: (review.result === '需修改' ? '继续修改' : '待定稿') + ' · ' + review.episode.title,
      href: '#review/' + review.key,
      action: '进入审片',
    }
  const next = s.episodes.find((e) => e.stage !== '暂停' && !latest.has(e.id))
  if (next)
    return { title: '继续制作 · ' + next.title, href: '#projects/' + next.id, action: '打开项目' }
  if (topic)
    return { title: '备选灵感 · ' + topic.title, href: '#topics/' + topic.id, action: '查看选题' }
}

export function Overview() {
  const { s } = useApp()
  const latest = latestExports(versions(s))
  const reviews = [...latest.values()].filter((v) => v.result !== '通过')
  const topics = s.topics.filter((t) => t.status === '候选')
  const next = continueWork(s, latest, reviews, topics[0])
  const stats = [
    [Lightbulb, '候选选题', topics.length, 'topics'],
    [Clapperboard, '制作项目', s.episodes.length, 'projects'],
    [MonitorPlay, '待定稿', reviews.length, 'review'],
    [ChartNoAxesCombined, '复盘记录', s.metrics.length, 'report'],
  ]
  return (
    <section className="overview">
      <div className="skyline">
        <Galaxy />
        <div className="sky-copy">
          <div className="sky-label">
            <Orbit size={17} /> 我的创作
          </div>
          <h2>{next?.title || '今天想做什么内容？'}</h2>
          <div className="actions">
            {next && (
              <a className="btn primary" href={next.href}>
                {next.action}
                <ArrowUpRight />
              </a>
            )}
            {!next && (
              <a className="btn" href="#knowledge/draw">
                <Shuffle />
                抽灵感
              </a>
            )}
          </div>
        </div>
      </div>
      {scope && <Agenda />}
      <div className="overview-stats">
        {stats.map(([Icon, label, count, to]) => (
          <a href={'#' + to} key={to} className="panel">
            <Icon size={19} />
            {label}
            <strong>{count}</strong>
          </a>
        ))}
      </div>
    </section>
  )
}
