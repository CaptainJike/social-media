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
import { Galaxy } from './galaxy'

export function Overview() {
  const { s } = useApp()
  const latest = latestExports(versions(s))
  const next = s.episodes.find((e) => !latest.has(e.id))
  const reviews = [...latest.values()].filter((v) => v.result !== '通过')
  const stats = [
    [Lightbulb, '候选选题', s.topics.filter((t) => t.status === '候选').length, 'topics'],
    [Clapperboard, '制作项目', s.episodes.length, 'projects'],
    [MonitorPlay, '待验收', reviews.length, 'review'],
    [ChartNoAxesCombined, '复盘记录', s.metrics.length, 'report'],
  ]
  return (
    <section className="overview">
      <div className="skyline">
        <Galaxy />
        <div className="sky-copy">
          <div className="sky-label">
            <Orbit size={17} /> 创作星图
          </div>
          <h2>
            {reviews.length
              ? '待验收 · ' + reviews[0].episode.title
              : next
                ? '继续制作 · ' + next.title
                : '从一条灵感开始'}
          </h2>
          <div className="actions">
            {reviews.length || next ? (
              <a
                className="btn primary"
                href={reviews.length ? '#review/' + reviews[0].key : '#projects/' + next.id}
              >
                {reviews.length ? '进入审片' : '打开项目'}
                <ArrowUpRight />
              </a>
            ) : null}
            <a className="btn" href="#knowledge/draw">
              <Shuffle />
              抽灵感
            </a>
            <a className="btn" href="#atlas">
              探索星图 <ArrowUpRight />
            </a>
          </div>
        </div>
      </div>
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
