import { WorkClock, Markers, ScriptCheck } from './production'
import { Footage } from './footage'
import { AssetActions, CatalogTools, previewUrl } from './catalog'
import { uploadAsset } from './asset-upload'
import { scope } from './scope'
import React, { useState } from 'react'
import {
  ExternalLink,
  ArrowUpRight,
  Copy,
  ChevronRight,
  FileText,
  Headphones,
  ImageIcon,
  Play,
  Layers3,
  Captions,
} from 'lucide-react'
import {
  useApp,
  projectFor,
  CanvasLink,
  Brief,
  CostLine,
  Jump,
  Field,
  Badge,
  Modal,
  Submit,
  Empty,
  day,
  versions,
  versionLabel,
  latestExports,
  deliveryStage,
  reviewLabel,
  topicVideo,
  clock,
} from './ui'
function Destinations({ episode }) {
  const { s, refresh, notify } = useApp()
  const [saving, save] = useState(false)
  if (!s.returns) return null
  const { routes, outputs, status } = s.returns
  const linked = routes.filter((r) => r.episode === episode.id)
  const available = s.connections.filter(
    (c) => c.kind === 'concat' && c.available && !routes.some((r) => r.path === c.path),
  )
  const native = outputs.filter((o) => o.episode === episode.id)
  const open = episode.project || native.some((o) => o.kind === 'opentv')
  const cut = linked.length || native.some((o) => o.kind === 'concat')
  if (!open && !cut && !available.length) return null
  async function route(path, remove) {
    if (saving) return
    save(true)
    try {
      const r = await fetch(scope + '/api/concat-route', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ episode: episode.id, path, remove }),
      })
      if (!r.ok) throw Error((await r.json()).error)
      await refresh()
      notify(remove ? '已停止回传，历史版本保留' : '已关联，开始检查工程中的成片')
    } catch (err) {
      notify(err.message, true)
    } finally {
      save(false)
    }
  }
  return (
    <>
      {!!(open || cut) && (
        <p className="helper">
          自动回传已开启。{open && 'OpenTV 读取标记为成片的视频和「导出」目录。'}
          {!!cut && 'Concat 请导出至工程根目录或「导出」目录。'} 相同内容只收一次。
        </p>
      )}
      {linked.map((r) => (
        <div key={r.path} className="actions">
          <span title={r.path}>Concat · {s.connections.find((c) => c.path === r.path)?.name}</span>
          <button className="link" disabled={saving} onClick={() => route(r.path, true)}>
            停止回传
          </button>
        </div>
      ))}
      {available.length > 0 && (
        <details>
          <summary>关联已有 Concat 工程</summary>
          <p className="helper">
            仅选择属于本项目的工程。将接收工程目录中已有及后续导出的 MP4、MOV 和
            WebM，跳过素材箱引用的源片。
          </p>
          <form
            className="actions"
            onSubmit={(ev) => {
              ev.preventDefault()
              route(new FormData(ev.currentTarget).get('path'), false)
            }}
          >
            <Field
              name="path"
              label="回传工程"
              required
              options={[
                ['', '选择工程'],
                ...available.map((c) => [c.path, c.name + ' · ' + c.path]),
              ]}
            />
            <button disabled={saving} type="submit">
              关联并自动回传
            </button>
          </form>
        </details>
      )}
      {status.pending.includes(episode.id) && <p className="helper">等待导出完成并核对文件…</p>}
      {(status.failed || status.issues.includes(episode.id)) && (
        <p className="warn">
          部分回传未完成，请检查工程位置、成片完整性、磁盘空间和 FFprobe。工作台会自动重试。
        </p>
      )}
    </>
  )
}
function ProjectBrief({ episode }) {
  const { s, run } = useApp()
  const current = s.briefs.find((x) => x.episode === episode)
  return (
    <details className="production-tools">
      <summary>制作简报{current?.body ? ' · 已补充' : ''}</summary>
      <form
        onSubmit={(ev) => {
          ev.preventDefault()
          run(
            { type: 'brief', episode, body: new FormData(ev.currentTarget).get('body') },
            '制作简报已保存',
          )
        }}
      >
        <Field
          name="body"
          label="补充开场、受众、时效或画面证据，保留立项原稿和评分"
          multi
          maxLength={3000}
          value={current?.body}
        />
        <Submit>保存简报</Submit>
      </form>
    </details>
  )
}
export function Projects({ id }) {
  const { s, run, notify } = useApp()
  const [modal, set] = useState(null)
  const e = id ? s.episodes.find((x) => x.id === id) : s.episodes[0]
  const t = s.topics.find((x) => x.id === e?.topic),
    p = projectFor(s, e)
  const free = s.projects.filter((x) => !s.episodes.some((ep) => ep.project === x.id))
  if (!e)
    return (
      <div className="panel">
        {id ? (
          <Empty text="当前账号没有这个项目">
            <Jump to="projects">返回项目列表</Jump>
          </Empty>
        ) : (
          <Empty text="尚未选定题目">
            <Jump to="topics">去选题</Jump>
          </Empty>
        )}
      </div>
    )
  const all = versions(s),
    latest = latestExports(all)
  const list = all.filter((v) => v.episode.id === e.id)
  const current = list[0],
    video = topicVideo(s, e)
  const notes = s.notes.filter((n) => n.episode === e.id && !n.resolved)
  async function copy() {
    const brief = [
      '请接续账号「' + s.account.name + '」的项目「' + e.title + '」。',
      '请读取 Social Media 工作台 ' +
        location.origin +
        scope +
        '/api/queue 中项目 ' +
        e.id +
        ' 的最新记录。',
      '只处理本账号本期。核对该账号平台、受众和风格。每次付费、发送样音都要先单独确认，不发布。',
    ].join('\n')
    try {
      await navigator.clipboard.writeText(brief)
      notify('接续说明已复制，粘贴到当前 Codex 会话即可')
    } catch {
      set({ brief })
    }
  }
  return (
    <div className="projectgrid">
      <div className="panel projectlist">
        {s.episodes.map((x) => (
          <a className={e.id === x.id ? 'selected' : ''} key={x.id} href={'#projects/' + x.id}>
            <strong>{x.title}</strong>
            <small>
              {day(x.created)} · {deliveryStage(x, latest.get(x.id))}
            </small>
          </a>
        ))}
      </div>
      <section className="panel detail">
        <div className="section">
          <h2>{e.title}</h2>
          <Badge tone={current?.result === '通过' ? 'green' : 'blue'}>
            {deliveryStage(e, current)}
          </Badge>
        </div>
        <div className="actions">
          <a
            className={current || p ? 'btn soft' : 'btn primary'}
            href={'#projects/' + e.id + '/board'}
          >
            <Layers3 size={16} />
            脚本与分镜
          </a>
          <CanvasLink p={p} />
          {current && (
            <a className="btn primary" href={'#review/' + current.key}>
              <Play size={16} />
              {current.result === '通过' ? '查看已定稿成片' : '审看最新版'}
            </a>
          )}
          <a className="btn soft" href={'#captions/' + e.id}>
            <Captions size={16} /> {video ? '带入选题视频' : '视频增强与字幕'}
          </a>
          {s.options.codex && (
            <button onClick={copy}>
              <Copy size={15} />
              复制接续说明
            </button>
          )}
          <button onClick={() => set('stage')}>更新进度</button>
        </div>
        {(e.progress || (current && e.stage !== '待编排')) && (
          <div className="info">
            制作进度 · {e.stage}　{e.progress}
          </div>
        )}
        {!p && (!current || e.project || free.length > 0) && (
          <div className="info">
            {!current &&
              (video
                ? '已选用「' + video.title + '」，点击「带入选题视频」继续，可随时换片。'
                : '有脚本或多段素材，进入「脚本与分镜」编排。已有整条 MP4 可直接选「视频增强与字幕」。')}
            {!current && s.options.codex && ' 如需 Codex 辅助，可复制接续说明到本机会话。'}
            {e.project && (
              <button
                className="link"
                onClick={() =>
                  run(
                    { type: 'unbind', episode: e.id, project: e.project },
                    '已解除该项目的画布绑定',
                  )
                }
              >
                解除失效画布绑定
              </button>
            )}
            {!e.project && free.length > 0 && (
              <form
                className="actions"
                onSubmit={(ev) => {
                  ev.preventDefault()
                  run(
                    {
                      type: 'bind',
                      episode: e.id,
                      project: new FormData(ev.currentTarget).get('project'),
                    },
                    '已关联画布',
                  )
                }}
              >
                <Field
                  name="project"
                  label="未关联画布"
                  options={free.map((x) => [x.id, x.name])}
                />
                <Submit>关联 OpenTV</Submit>
              </form>
            )}
          </div>
        )}
        {t ? (
          <Brief t={t} />
        ) : (
          <p className="helper">{s.profile.style || '请在账号设置中填写本账号的创作要求。'}</p>
        )}
        <ProjectBrief key={'brief-' + e.id} episode={e.id} />
        {s.production && <WorkClock key={e.id} episode={e} />}
        <div className="section">
          <h3>单期费用</h3>
          <Jump to={'fees/' + e.id}>费用明细</Jump>
        </div>
        <CostLine e={e} />
        {p && (
          <>
            <div className="section">
              <h3>
                画布素材与任务 <span className="count">{p.nodes.length}</span>
              </h3>
              <button
                className="link"
                onClick={() =>
                  run(
                    { type: 'unbind', episode: e.id, project: e.project },
                    '已解除画布绑定，外部工程保持不变',
                  )
                }
              >
                解除画布绑定
              </button>
            </div>
            {p.nodes.map((x) => (
              <div key={x.id} className="assetrow">
                <span className="tile">
                  {x.type === 'audio' ? (
                    <Headphones size={18} />
                  ) : x.type === 'image' ? (
                    <ImageIcon size={18} />
                  ) : (
                    <Layers3 size={18} />
                  )}
                </span>
                <div className="grow">
                  <strong>{x.label?.replace(/ · 待确认$/, '') || x.type}</strong>
                  <small>
                    {[
                      x.model,
                      x.duration ? x.duration + ' 秒' : '',
                      x.takes ? x.takes + ' 个版本' : '',
                    ]
                      .filter(Boolean)
                      .join(' · ') || '参考素材'}
                  </small>
                </div>
                <Badge tone={x.status === 'completed' ? 'green' : ''}>
                  {x.status === 'completed' ? '已完成' : x.status || '未运行'}
                </Badge>
                {x.media && (
                  <a href={x.media} target="_blank" rel="noreferrer" className="textlink">
                    原件 <ArrowUpRight size={15} />
                  </a>
                )}
              </div>
            ))}
            {p.orders.map((o) => (
              <p className="helper" key={o.id}>
                订单 {o.id} · {o.status === 'saved' ? '已保存' : o.status}
              </p>
            ))}
          </>
        )}
        <div>
          <h3>导出与定稿</h3>
          <Destinations key={e.id} episode={e} />
          {list.map((v) => (
            <a key={v.key} href={'#review/' + v.key} className="assetrow">
              <Play size={17} />
              <span className="grow">
                {versionLabel(v)} · {clock(v.duration)}
              </span>
              <Badge>{reviewLabel(v.result)}</Badge>
              <ChevronRight size={16} />
            </a>
          ))}
          {!list.length && <p className="helper">暂未导出。</p>}
          {notes.map((n) => (
            <p className="info" key={n.id}>
              {n.version !== current?.key && '其他版本 · '}
              {n.file} · {clock(n.time)}　{n.text}
            </p>
          ))}
        </div>
        {modal === 'stage' && (
          <Modal title="更新制作进度" close={() => set(null)}>
            <form
              onSubmit={async (ev) => {
                ev.preventDefault()
                if (
                  await run(
                    {
                      type: 'stage',
                      episode: e.id,
                      ...Object.fromEntries(new FormData(ev.currentTarget)),
                    },
                    '进度已更新',
                  )
                )
                  set(null)
              }}
            >
              <Field
                label="当前环节"
                name="stage"
                value={e.stage}
                options={[
                  '待编排',
                  '调研中',
                  '写稿中',
                  '分镜中',
                  '制作中',
                  '验证中',
                  '待核实',
                  '暂停',
                ]}
              />
              <Field
                label="做到哪了，下一步要做什么？"
                name="progress"
                value={e.progress}
                multi
                maxLength={1000}
              />
              <footer>
                <Submit />
              </footer>
            </form>
          </Modal>
        )}
        {modal?.brief && (
          <Modal title="接续说明" close={() => set(null)}>
            <textarea readOnly rows={7} value={modal.brief} />
          </Modal>
        )}
      </section>
    </div>
  )
}
export function Assets({ id }) {
  const { s, refresh, notify } = useApp()
  const picker = React.useRef()
  const [pending, busy] = useState(false)
  async function upload(event) {
    const file = event.target.files[0]
    event.target.value = ''
    if (!file) return
    if (file.size > 512 * 1024 ** 2)
      return notify('素材库单个文件上限 512 MiB。较大 MP4 可直接在视频增强与字幕中处理。', true)
    busy(true)
    try {
      const value = await uploadAsset(file)
      await refresh()
      notify(value.reused ? '当前账号已有这份素材' : '已导入 ' + s.account.name)
    } catch (e) {
      notify(e.message, true)
    } finally {
      busy(false)
    }
  }
  const player = React.useRef()
  const [asset, show] = useState(null)
  React.useEffect(() => {
    show(s.assets.find((x) => x.id === id) || null)
  }, [id])
  const close = () => {
    show(null)
    if (id) location.hash = 'assets'
  }
  const items = [
    ...s.assets,
    ...s.projects.flatMap((p) =>
      p.nodes
        .filter((n) => n.type === 'audio' && n.media)
        .map((n) => ({
          title: n.label || p.name,
          desc: p.name + ' · OpenTV 音频',
          type: 'audio',
          url: n.media,
          id: 'node-' + p.id + '-' + n.id,
        })),
    ),
  ]
  return (
    <>
      <div className="section">
        <h2>{s.account.name} · 专属素材</h2>
        <input
          hidden
          ref={picker}
          type="file"
          accept=".mp4,.png,.jpg,.jpeg,.webp,.mp3,.wav,.m4a"
          onChange={upload}
        />
        <button className="primary" disabled={pending} onClick={() => picker.current.click()}>
          {pending ? '正在导入' : '导入素材'}
        </button>
      </div>
      {!items.length && (
        <Empty text="这个账号还没有素材。可导入图片、音频或 MP4，单个文件不超过 512 MiB。" />
      )}
      <CatalogTools items={items}>
        {(filtered) => (
          <div className="assetgrid">
            {filtered.map((a) => (
              <button className="panel asset" key={a.id} onClick={() => show(a)}>
                <span className={'thumb ' + a.id}>
                  {a.type === 'image' ? (
                    <img loading="lazy" src={a.url} alt="" />
                  ) : a.type === 'video' ? (
                    <video
                      muted
                      preload={a.format === 'mov' ? 'none' : 'metadata'}
                      playsInline
                      src={previewUrl(a) + '#t=0.2'}
                    />
                  ) : a.type === 'audio' ? (
                    <Headphones size={38} />
                  ) : (
                    <FileText size={36} />
                  )}
                  {a.usage === 'overlay' && <b>透明 · MOV</b>}
                </span>
                <strong>{a.title}</strong>
                {a.collections?.length > 0 && <small>{a.collections.join(' · ')}</small>}
                <small>
                  {[a.categories?.join(' · ') || a.desc, a.format?.toUpperCase()]
                    .filter(Boolean)
                    .join(' · ')}
                </small>
              </button>
            ))}
          </div>
        )}
      </CatalogTools>
      {s.concat?.length > 0 && (
        <>
          <h3>Concat · 已关联的外部工程</h3>
          {s.concat.map((project, i) => (
            <div key={i} className="panel assetrow linked-project">
              <span className="project-mark" aria-hidden="true">
                <Layers3 size={19} />
              </span>
              <div>
                <strong>{project.name}</strong>
                <small>
                  {project.unavailable
                    ? '请检查外部工程目录'
                    : project.width +
                      ' × ' +
                      project.height +
                      ' · ' +
                      project.tracks +
                      ' 条轨道 · ' +
                      project.items +
                      ' 个片段 · 只读'}
                </small>
              </div>
            </div>
          ))}
        </>
      )}
      {asset && (
        <Modal title={asset.title} close={close}>
          <div className="viewer">
            {asset.type === 'image' ? (
              <img src={asset.url} />
            ) : asset.type === 'video' ? (
              <video controls playsInline ref={player} src={previewUrl(asset)} />
            ) : asset.type === 'audio' ? (
              <audio controls src={asset.url} />
            ) : asset.hasMarkers ? (
              <details>
                <summary>查看时间线原文</summary>
                <Document key={asset.id} url={asset.url} />
              </details>
            ) : (
              <Document
                item={asset}
                key={asset.id}
                url={asset.url}
                word={asset.format === 'docx' && asset.id}
              />
            )}
          </div>
          {asset.type === 'video' && (!asset.format || asset.format === 'mp4') && (
            <Footage key={'check' + asset.id} source={asset} player={player} />
          )}
          {asset.hasMarkers && <Markers key={'markers-' + asset.id} asset={asset} />}
          {asset.related?.length > 0 && (
            <details className="production-tools">
              <summary>文内关联素材 · {asset.related.length}</summary>
              <div className="actions">
                {asset.related
                  .map((key) => s.assets.find((a) => a.id === key))
                  .filter(Boolean)
                  .map((a) => (
                    <button key={a.id} className="soft" onClick={() => show(a)}>
                      {a.title}
                    </button>
                  ))}
              </div>
            </details>
          )}
          <AssetActions key={asset.id} asset={asset} close={close} show={show} />
          <a className="textlink" href={asset.url} target="_blank" rel="noreferrer">
            打开原件 <ExternalLink size={15} />
          </a>
        </Modal>
      )}
    </>
  )
}
function Document({ url, word, item }) {
  const [text, set] = useState('')
  React.useEffect(() => {
    fetch(word ? scope + '/api/assets/' + word + '/text' : url)
      .then(async (r) => {
        if (!r.ok) throw Error()
        return word ? (await r.json()).body : r.text()
      })
      .then(set)
      .catch(() => set('文件读取失败，请刷新。'))
  }, [url, word])
  const script =
    item &&
    text &&
    text.length <= 12000 &&
    !text.startsWith('文件读取失败') &&
    (['srt', 'txt'].includes(item.format) ||
      (item.categories?.some((x) => /口播稿|文案|脚本|分镜/.test(x)) &&
        ['docx', 'md'].includes(item.format)))
  const lines =
    item?.format === 'srt'
      ? text
          .replace(/^\d+\r?\n(?=\d\d:\d\d:)/gm, '')
          .replace(/^.*-->.*$/gm, '')
          .split(/\r?\n/)
          .filter(Boolean)
          .join('\n')
      : text
  return (
    <>
      <pre>{text}</pre>
      {script && <ScriptCheck initial={lines} name={item.title} asset={item.id} />}
    </>
  )
}
