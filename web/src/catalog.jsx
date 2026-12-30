import { Batch } from './collections'
import { useVideoOptions, VideoResult } from './footage'
import { findId } from './versions.mjs'
import { useVideoTask } from './task'
import React, { useState } from 'react'
import { scope } from './scope'
import { Link, Actions, SearchBox, textMatch, Select, Action, Alert, useApp, Hint } from './ui'
import './catalog.css?lazy'

export const previewUrl = (a) => (a.format === 'mov' ? scope + '/api/assets/' + a.id + '/preview' : a.url)

const sort = new Intl.Collator('zh').compare
const choices = (items, select) => [...new Set(items.flatMap(select))].sort(sort)
const groups = (a) =>
  a.categories?.length
    ? a.categories
    : [a.preset ? '修复成片' : a.id?.startsWith('node-') ? 'OpenTV' : '其他素材']

const matchAsset = textMatch((a) => [
  a.title,
  a.desc,
  ...groups(a),
  ...(a.collections || []),
  ...(a.aliases || []),
  ...(a.parts || []).flatMap((p) => [p.code, p.label, p.use_case]),
])

export function CatalogTools({ items, children }) {
  const [query, search] = useState(''),
    [collection, group] = useState(''),
    [category, pick] = useState('')
  const collections = React.useMemo(() => choices(items, (a) => a.collections || []), [items])
  const subset = React.useMemo(
    () => (collection ? items.filter((a) => a.collections?.includes(collection)) : items),
    [items, collection],
  )
  const options = React.useMemo(() => choices(subset, groups), [subset])
  const term = query.trim().toLowerCase()
  const filtered = React.useMemo(
    () =>
      term || category
        ? subset.filter((a) => (!category || groups(a).includes(category)) && matchAsset(a, term))
        : subset,
    [subset, term, category],
  )
  if (!items.length) return null
  return (
    <>
      <div className="catalog-bar catalog-filter">
        <SearchBox label="搜索素材" placeholder="搜索名称、表情、口型或用途" value={query} change={search} />
        {collections.length > 0 && (
          <Select
            aria-label="按作品或资料组筛选"
            value={collection}
            onChange={(e) => {
              group(e.target.value)
              pick('')
            }}
            empty="全部作品与资料"
            options={collections}
          />
        )}
        <Select
          aria-label="筛选素材分类"
          value={category}
          onValue={pick}
          empty="全部分类"
          options={options}
        />
        <small>
          {filtered.length} / {items.length} 项
        </small>
        {(query || category || collection) && (
          <button
            onClick={() => {
              pick('')
              group('')
              search('')
            }}
          >
            重置
          </button>
        )}
      </div>
      {filtered.length ? (
        <Batch key={JSON.stringify([term, category, collection])} rows={filtered} className="assetgrid" media size={15}>
          {children}
        </Batch>
      ) : (
        <p className="info">没有符合条件的素材，请调整筛选条件。</p>
      )}
    </>
  )
}
export function AssetActions({ asset: a, close, show }) {
  const { s, edit } = useApp()
  const [target, select] = useState('')
  const { url, error, busy, run, reset } = useVideoTask()
  const sources = useVideoOptions(null, true, a.usage === 'overlay')
  const face = a.parts || []
  const render = () => run('overlay', { target, asset: a.id })
  const indexed = !!findId(s.assets, a.id)
  return (
    <div className="asset-actions">
      <Hint>
        {[
          a.collections?.join(' · '),
          a.categories?.join(' · ') || a.desc,
          a.format?.toUpperCase(),
          a.bytes ? (a.bytes / 1048576).toFixed(2) + ' MiB' : '',
        ]
          .filter(Boolean)
          .join(' · ')}
      </Hint>
      {face.map((p) => {
        const full = p.full === a.id
        const other = findId(s.assets, full ? p.layer : p.full)
        return (
          <div key={p.kind + p.number} className="catalog-pair">
            <span>{[p.kind, p.label, p.use_case].filter(Boolean).join(' · ')}</span>
            {other && (
              <Action link onClick={() => show(other)}>
                查看{full ? '透明层' : '完整图'}
              </Action>
            )}
          </div>
        )
      })}
      <Actions>
        {indexed && (
          <Action
            primary
            onClick={() => {
              close()
              edit({ asset: a.id, source: a.title })
            }}
          >
            用于新选题
          </Action>
        )}
        {a.type === 'video' && (!a.format || a.format.toLowerCase() === 'mp4') && (
          <Link soft href={'#captions/asset-' + a.id}>
            {a.usage === 'h3' && s.options.repair ? '带入母图修复' : '带入视频增强与字幕'}
          </Link>
        )}
        <Link
          href={a.url}
          download={
            a.title + (!a.format || a.title.toLowerCase().endsWith('.' + a.format) ? '' : '.' + a.format)
          }
        >
          下载原件
        </Link>
      </Actions>
      {a.usage === 'overlay' && (
        <div className="asset-tail">
          <strong>叠加到视频结尾</strong>
          <Hint>选择同画幅的 MP4，最长 5 分钟。保持时长，沿用原音轨。合成后可下载，关闭窗口即释放预览。</Hint>
          <div className="catalog-bar">
            <Select
              aria-label="选择叠加目标"
              value={target}
              disabled={busy}
              onChange={(e) => {
                select(e.target.value)
                reset()
              }}
              empty="选择本账号的视频"
              options={sources}
            />
            <Action primary disabled={busy || !target} onClick={render}>
              {busy ? '正在合成…' : '合成预览'}
            </Action>
          </div>
          <Alert>{error}</Alert>
          <VideoResult url={url} />
        </div>
      )}
    </div>
  )
}
