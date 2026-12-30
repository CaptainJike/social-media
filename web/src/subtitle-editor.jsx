import { scope } from './scope'
import { useEffect, useRef } from 'react'
import { useApp } from './ui'
import { mountEditor } from '../../modules/editor/editor.js'
import markup from '../../modules/editor/editor.html?raw'
import controls from './controls.css?inline'
import css from '../../modules/editor/editor.css?inline'

// Parse the static shell once. User content is assigned only through DOM properties.
const shell = document.createElement('template')
shell.innerHTML = markup
const style = document.createElement('style')
style.textContent = controls + css

export function SubtitleEditor({ draft, episodeId, reviewId }) {
  const host = useRef(null)
  const { s, refresh, notify } = useApp()
  const initial = useRef({ episodes: s.episodes, captionVersions: s.captionVersions, notes: s.notes })
  useEffect(() => {
    const root = host.current.shadowRoot || host.current.attachShadow({ mode: 'open' })
    root.replaceChildren(style.cloneNode(true), shell.content.cloneNode(true))
    const { episodes, captionVersions, notes } = initial.current
    const feedback = captionVersions.some(v => v.key === reviewId && v.draft === draft && v.episodeId === episodeId)
      ? notes.filter(n => !n.resolved && n.version === reviewId && n.episode === episodeId).sort((a, b) => a.time - b.time)
      : []
    return mountEditor(root, {
      id: draft, base: scope + '/api/captions', account: s.account.name,
      episodes, episodeId, reviewId, feedback, refresh, onError: e => notify(e.message, true),
    })
  }, [draft, episodeId, reviewId, refresh, notify, s.account.name])
  return <div ref={host} data-editor="subtitles" />
}
