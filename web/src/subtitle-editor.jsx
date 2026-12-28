import { scope } from './scope'
import React, { useEffect, useRef } from 'react'
import { useApp } from './ui'
import { mountEditor } from '../../modules/editor/editor.js'
import markup from '../../modules/editor/editor.html?raw'
import controls from './controls.css?inline'
import css from '../../modules/editor/editor.css?inline'

// Reuse the local renderer and editor. Scoped styles keep its dark video workspace
// isolated from the workbench's light theme without loading a second page.
export function SubtitleEditor({ draft, episodeId, reviewId }) {
  const host = useRef(null)
  const { s, refresh, notify } = useApp()
  const initial = useRef(s.episodes)
  const feedback = useRef(
    s.captionVersions.some(
      (v) => v.key === reviewId && v.draft === draft && v.episodeId === episodeId,
    )
      ? s.notes
          .filter((n) => !n.resolved && n.version === reviewId && n.episode === episodeId)
          .sort((a, b) => a.time - b.time)
      : [],
  )
  useEffect(() => {
    const root = host.current.shadowRoot || host.current.attachShadow({ mode: 'open' })
    const style = document.createElement('style')
    style.textContent = controls + css.replace(':root', ':host').replace(/\bbody\s*\{/g, ':host {')
    const contents = new DOMParser().parseFromString(markup, 'text/html')
    root.replaceChildren(style, ...contents.body.childNodes)
    const owner = root.getElementById('editor-account')
    owner.textContent = s.account.name
    owner.title = s.account.name
    const destination = document.createElement('div')
    destination.textContent = '保存到「' + s.account.name + '」'
    root.querySelector('.note').prepend(destination)
    const back = root.getElementById('back')
    const board = reviewId === 'board' && initial.current.some((e) => e.id === episodeId)
    const backLabel = board ? '脚本与分镜' : feedback.current.length ? '审片室' : '视频增强与字幕'
    back.append(backLabel)
    back.setAttribute('aria-label', '返回' + backLabel)
    const project = document.createElement('select')
    project.setAttribute('aria-label', '成片所属项目')
    project.title = '导出到制作项目，或独立保存在工作台'
    project.append(new Option('独立成片', ''))
    for (const e of initial.current) project.append(new Option(e.title, e.id))
    const entry = initial.current.find((e) => e.id === episodeId)
    project.value = entry?.id || ''
    project.onchange = () => {
      const dest = project.value || '_'
      history.replaceState(history.state, '', '#captions/' + dest + '/' + draft)
      root.getElementById('feedback').hidden = true
      back.lastChild.textContent = '视频增强与字幕'
      back.setAttribute('aria-label', '返回视频增强与字幕')
      back.href = project.value ? '#captions/' + project.value : '#captions'
    }
    root.getElementById('project-target').append(project)
    const studio = {
      episode: () => project.value,
      notes: feedback.current,
      async completed(st, report, links) {
        report.textContent = st.episode
          ? '成片已保存到制作项目，可以进入审片室。'
          : '已保存到工作台的「视频增强与字幕 → 导出记录」。'
        await refresh()
        const link = document.createElement('a')
        link.href = st.episode ? '#review/' + st.version : '#captions'
        link.textContent = st.episode ? '进入审片室' : '查看导出记录'
        links.append(link)
      },
    }
    return mountEditor(root, {
      id: draft,
      base: scope + '/api/captions',
      back: board
        ? '#projects/' + episodeId + '/board'
        : feedback.current.length
          ? '#review/' + reviewId
          : entry
            ? '#captions/' + entry.id
            : '#captions',
      studio,
      onError: (e) => notify(e.message, true),
    })
  }, [draft, episodeId, reviewId, refresh, notify, s.account.name])
  return <div ref={host} data-editor="subtitles" />
}
