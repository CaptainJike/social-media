import React, { useState } from 'react'
import { useApp } from './ui'
import { legacyLabels, v2Labels } from '../../modules/topics/preflight.mjs'
import './catalog.css'

export const scores = v2Labels
export const legacyScores = legacyLabels
function evidence(r) {
  if (r.batch === '候选')
    return [
      r.grade && '证据等级 ' + r.grade,
      r.format && '形式 ' + r.format,
      r.needs_quota == null ? '' : r.needs_quota ? '需要额度' : '无需额度',
      ...Object.entries(legacyScores).map(([key, name]) =>
        r[key] == null ? '' : name + ' ' + r[key],
      ),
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
export function Research() {
  const { s, edit } = useApp()
  const rows = s.research || []
  const [filter, select] = useState(''),
    [query, search] = useState('')
  if (!rows.length) return null
  const list = rows.filter(
    (r) =>
      (!filter || r.batch === filter) &&
      [r.title, r.author, r.platform_id, r.collected, r.batch]
        .join(' ')
        .toLowerCase()
        .includes(query.trim().toLowerCase()),
  )
  const candidates = rows.filter((r) => r.batch === '候选').length
  return (
    <details className="panel history">
      <summary>
        历史选题与采样　{candidates} 条候选 · {rows.length - candidates} 条采样
      </summary>
      <p className="helper">
        以下为采集当日的记录，可能含跨榜重复作品。使用前请核实来源、当前热度与额度。
      </p>
      <div className="catalog-bar">
        <input
          type="search"
          aria-label="搜索历史选题"
          placeholder="搜标题、作者、作品 ID 或日期"
          value={query}
          onChange={(e) => search(e.target.value)}
        />
        <select aria-label="选择采样来源" value={filter} onChange={(e) => select(e.target.value)}>
          <option value="">全部来源</option>
          {[...new Set(rows.map((r) => r.batch))].map((x) => (
            <option key={x}>{x}</option>
          ))}
        </select>
        <small>{list.length} 条</small>
      </div>
      <div className="history-items">
        {list.map((r) => {
          const url = /^https?:\/\//i.test(r.source_url || '') ? r.source_url : ''
          const meta = [r.collected, r.batch, r.author, r.platform_id].filter(Boolean).join(' · ')
          const title = r.title || '原始记录无标题'
          return (
            <article key={r.asset + '-' + r.position}>
              <small>{meta}</small>
              <strong>{title}</strong>
              <p className="helper">{evidence(r)}</p>
              <div className="actions">
                <button
                  className="soft"
                  onClick={() =>
                    edit({
                      asset: r.asset,
                      research: { asset: r.asset, position: r.position },
                      source: url || meta,
                      title: (r.title || '').slice(0, 90),
                      timing: r.collected + ' 历史采样，需重新核实',
                      evidence: [meta, evidence(r), title].join('\n').slice(0, 1500),
                    })
                  }
                >
                  引用为新选题
                </button>
                <a className="textlink" href={'#assets/' + r.asset}>
                  查看采集原文
                </a>
                {url && (
                  <a className="textlink" href={url} target="_blank" rel="noopener noreferrer">
                    原始链接
                  </a>
                )}
              </div>
            </article>
          )
        })}
      </div>
    </details>
  )
}
