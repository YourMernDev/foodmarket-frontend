import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { fetchResources, uploadResource, saveResource, deleteResource, markResourceViewed, fetchResourceViewers, resourceFileUrl } from '../api.js'
import ConfirmModal from './ConfirmModal.jsx'

// Resources = how-to videos, guides (PDF), pictures and links, grouped by topic.
// Each one is "For staff" (everyone with Resources) or "For managers"
// (resources.viewManager). Managers with resources.manage add / edit / remove
// and see who watched. Videos count as watched once played to 90 % (or the end);
// PDFs, pictures and links when opened. Server: resources.php.

const TAB_KEY = 'orv_resources_tab'
const KIND_ICON = { video: '▶', pdf: 'PDF', image: '🖼', link: '🔗' }
const KIND_LABEL = { video: 'Video', pdf: 'Guide (PDF)', image: 'Picture', link: 'Link' }

const fmtDur = s => (s == null ? '' : `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, '0')}`)
const fmtSize = b => (b >= 1048576 ? `${(b / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`)
const fmtDate = d => {
  if (!d) return ''
  const t = new Date(String(d).replace(' ', 'T'))
  return isNaN(t) ? d : t.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })
}
const fmtDateTime = d => {
  if (!d) return ''
  const t = new Date(String(d).replace(' ', 'T'))
  return isNaN(t) ? d : t.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
}

// A still picture (JPEG) + length from a video file, made in the browser before upload.
function videoPosterAndDuration(file) {
  return new Promise(resolve => {
    const url = URL.createObjectURL(file)
    const v = document.createElement('video')
    let done = false
    const finish = out => { if (done) return; done = true; URL.revokeObjectURL(url); resolve(out) }
    v.muted = true
    v.playsInline = true
    v.preload = 'auto'
    v.src = url
    setTimeout(() => finish({ poster: null, duration: v.duration || null }), 8000)
    v.onloadedmetadata = () => { v.currentTime = Math.min(2, (v.duration || 0) / 3) }
    v.onseeked = () => {
      try {
        const w = Math.min(640, v.videoWidth || 640)
        const h = Math.round(w * (v.videoHeight || 360) / (v.videoWidth || 640))
        const c = document.createElement('canvas')
        c.width = w; c.height = h
        c.getContext('2d').drawImage(v, 0, 0, w, h)
        c.toBlob(b => finish({ poster: b, duration: v.duration || null }), 'image/jpeg', 0.8)
      } catch { finish({ poster: null, duration: v.duration || null }) }
    }
    v.onerror = () => finish({ poster: null, duration: null })
  })
}

export default function ResourcesTab({ session, toast }) {
  const token = session.token
  const [data, setData] = useState(null)
  const [error, setError] = useState('')
  const [audience, setAudience] = useState(() => { try { return localStorage.getItem(TAB_KEY) === 'managers' ? 'managers' : 'staff' } catch { return 'staff' } })
  const [topic, setTopic] = useState('')
  const [search, setSearch] = useState('')
  const [open, setOpen] = useState(null)        // resource being watched
  const [editing, setEditing] = useState(null)  // {} = new, resource = edit
  const [removing, setRemoving] = useState(null)

  async function load() {
    const r = await fetchResources(token)
    if (!r.ok) { setError(r.error); return }
    setError('')
    setData(r)
  }
  useEffect(() => { load() }, []) // eslint-disable-line react-hooks/exhaustive-deps

  const canManage = !!data?.canManage
  const canManagers = !!data?.canViewManagers
  const aud = canManagers ? audience : 'staff'
  function pickAudience(a) {
    setAudience(a); setTopic('')
    try { localStorage.setItem(TAB_KEY, a) } catch {}
  }

  const all = data?.resources || []
  const inAudience = all.filter(r => r.audience === aud)
  const counts = { staff: all.filter(r => r.audience === 'staff').length, managers: all.filter(r => r.audience === 'managers').length }
  const q = search.trim().toLowerCase()
  const matches = inAudience.filter(r => !q || `${r.title} ${r.description} ${r.topic}`.toLowerCase().includes(q))
  const topicCounts = useMemo(() => {
    const m = new Map()
    for (const r of matches) m.set(r.topic, (m.get(r.topic) || 0) + 1)
    return [...m.entries()].sort((a, b) => a[0].localeCompare(b[0]))
  }, [matches])
  const shown = matches.filter(r => !topic || r.topic === topic)
  const groups = useMemo(() => {
    const m = new Map()
    for (const r of shown) { if (!m.has(r.topic)) m.set(r.topic, []); m.get(r.topic).push(r) }
    return [...m.entries()].sort((a, b) => a[0].localeCompare(b[0]))
  }, [shown])

  function openResource(r) {
    if (r.kind === 'link') {
      window.open(r.linkUrl, '_blank', 'noopener')
      noteViewed(r)
      return
    }
    if (r.kind === 'pdf' && window.innerWidth <= 768) {
      // Phones show PDFs best in their own viewer.
      window.open(resourceFileUrl(r.fileUrl), '_blank', 'noopener')
      noteViewed(r)
      return
    }
    setOpen(r)
    if (r.kind !== 'video') noteViewed(r)
  }
  async function noteViewed(r) {
    const res = await markResourceViewed(token, r.id)
    if (res.ok) setData(d => d && ({ ...d, resources: d.resources.map(x => x.id === r.id ? { ...x, watchedAt: res.watchedAt, viewCount: x.watchedAt || x.viewCount == null ? x.viewCount : x.viewCount + 1 } : x) }))
  }

  async function doRemove() {
    const r = removing
    setRemoving(null)
    const res = await deleteResource(token, r.id)
    if (!res.ok) { toast?.error?.(res.error); return }
    toast?.success?.(`Removed “${r.title}”`)
    setOpen(null)
    load()
  }

  if (error && !data) return <div className="cm-empty">{error}</div>
  if (!data) return <div className="cm-empty">Loading resources…</div>

  return (
    <div className="rsc-page">
      <div className="rsc-head">
        <div>
          <h2 className="rsc-title">Resources</h2>
          <div className="rsc-sub">How-to videos and guides. Tap one to watch.</div>
        </div>
        {canManage && <button className="rsc-add" onClick={() => setEditing({ audience: aud, topic: topic || '' })}>+ Add resource</button>}
      </div>

      {canManagers && (
        <div className="rsc-aud" role="tablist">
          <button role="tab" aria-selected={aud === 'staff'} className={aud === 'staff' ? 'on' : ''} onClick={() => pickAudience('staff')}>For staff <span>{counts.staff}</span></button>
          <button role="tab" aria-selected={aud === 'managers'} className={aud === 'managers' ? 'on' : ''} onClick={() => pickAudience('managers')}>For managers <span>{counts.managers}</span></button>
        </div>
      )}

      <div className="rsc-tools">
        <input className="rsc-search" type="search" placeholder="Search videos and guides" value={search} onChange={e => setSearch(e.target.value)} />
      </div>
      {topicCounts.length > 1 && (
        <div className="rsc-topics">
          <button className={!topic ? 'on' : ''} onClick={() => setTopic('')}>All topics</button>
          {topicCounts.map(([t, n]) => (
            <button key={t} className={topic === t ? 'on' : ''} onClick={() => setTopic(topic === t ? '' : t)}>{t} <span>{n}</span></button>
          ))}
        </div>
      )}

      {groups.length === 0 && (
        <div className="rsc-empty">
          {inAudience.length === 0
            ? (aud === 'managers' ? 'No manager resources yet.' : 'No resources yet.') + (canManage ? ' Tap “+ Add resource” to add a video, PDF guide or link.' : '')
            : 'Nothing matches your search.'}
        </div>
      )}

      {groups.map(([t, items]) => (
        <section key={t} className="rsc-group">
          <h3 className="rsc-group-title">{t} <span>{items.length}</span></h3>
          <div className="rsc-grid">
            {items.map(r => (
              <div key={r.id} className="rsc-card">
                <button className="rsc-thumb" onClick={() => openResource(r)} aria-label={`Open ${r.title}`}>
                  {r.posterUrl
                    ? <img src={resourceFileUrl(r.posterUrl)} alt="" loading="lazy" />
                    : r.kind === 'image'
                      ? <img src={resourceFileUrl(r.fileUrl)} alt="" loading="lazy" />
                      : <span className={`rsc-thumb-icon k-${r.kind}`}>{KIND_ICON[r.kind]}</span>}
                  {r.kind === 'video' && <span className="rsc-play">▶</span>}
                  {r.duration != null && <span className="rsc-dur">{fmtDur(r.duration)}</span>}
                  {r.watchedAt && <span className="rsc-watched">✓ {r.kind === 'video' ? 'Watched' : 'Opened'}</span>}
                </button>
                <div className="rsc-card-body">
                  <button className="rsc-card-title" onClick={() => openResource(r)}>{r.title}</button>
                  {r.description && <div className="rsc-card-desc">{r.description}</div>}
                  <div className="rsc-card-meta">
                    <span>{KIND_LABEL[r.kind]}</span>
                    {canManage && r.viewCount != null && <span>· {r.kind === 'video' ? 'Watched' : 'Opened'} by {r.viewCount}</span>}
                  </div>
                </div>
                {canManage && (
                  <div className="rsc-card-actions">
                    <button onClick={() => setEditing(r)}>Edit</button>
                    <button className="danger" onClick={() => setRemoving(r)}>Remove</button>
                  </div>
                )}
              </div>
            ))}
          </div>
        </section>
      ))}

      {open && <ResourceViewer token={token} r={open} canManage={canManage} onWatched={() => noteViewed(open)} onClose={() => setOpen(null)} />}
      {editing && (
        <ResourceEditor
          token={token} toast={toast} item={editing} topics={data.topics || []} maxUpload={data.maxUpload}
          onClose={() => setEditing(null)}
          onSaved={r => { setEditing(null); if (r?.audience && canManagers) pickAudience(r.audience); load() }}
        />
      )}
      {removing && (
        <ConfirmModal
          danger confirmLabel="Remove"
          message={`Remove “${removing.title}”? ${removing.kind === 'link' ? '' : 'The file is deleted from the server. '}This can't be undone.`}
          onConfirm={doRemove} onCancel={() => setRemoving(null)}
        />
      )}
    </div>
  )
}

function ResourceViewer({ token, r, canManage, onWatched, onClose }) {
  const sent = useRef(false)
  const [viewers, setViewers] = useState(null)
  const url = resourceFileUrl(r.fileUrl)
  useEffect(() => {
    const k = e => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', k)
    return () => window.removeEventListener('keydown', k)
  }, [onClose])
  function onTime(e) {
    const v = e.currentTarget
    if (!sent.current && v.duration && v.currentTime / v.duration >= 0.9) { sent.current = true; onWatched() }
  }
  async function showViewers() {
    setViewers('loading')
    const res = await fetchResourceViewers(token, r.id)
    setViewers(res.ok ? res.viewers : [])
  }
  return createPortal(
    <div className="rsc-modal-back" onClick={onClose}>
      <div className={`rsc-modal rsc-viewer k-${r.kind}`} role="dialog" aria-label={r.title} onClick={e => e.stopPropagation()}>
        <div className="rsc-modal-head">
          <b>{r.title}</b>
          <button className="rsc-modal-x" onClick={onClose} aria-label="Close">×</button>
        </div>
        <div className="rsc-viewer-media">
          {r.kind === 'video' && (
            <video src={url} poster={r.posterUrl ? resourceFileUrl(r.posterUrl) : undefined} controls autoPlay playsInline preload="metadata"
              onTimeUpdate={onTime} onEnded={() => { if (!sent.current) { sent.current = true; onWatched() } }} />
          )}
          {r.kind === 'pdf' && <iframe src={url} title={r.title} />}
          {r.kind === 'image' && <img src={url} alt={r.title} />}
        </div>
        <div className="rsc-viewer-info">
          <div className="rsc-viewer-tags">
            <span className="rsc-tag">{r.topic}</span>
            <span className={`rsc-tag ${r.audience === 'managers' ? 'mgr' : ''}`}>{r.audience === 'managers' ? 'For managers' : 'For staff'}</span>
            {r.duration != null && <span className="rsc-tag">{fmtDur(r.duration)}</span>}
          </div>
          {r.description && <p className="rsc-viewer-desc">{r.description}</p>}
          <div className="rsc-viewer-links">
            {url && <a href={url} target="_blank" rel="noopener noreferrer">Open in a new tab</a>}
            {canManage && <button onClick={showViewers}>Who has {r.kind === 'video' ? 'watched' : 'opened'} it?</button>}
          </div>
          {viewers === 'loading' && <div className="rsc-viewers">Loading…</div>}
          {Array.isArray(viewers) && (
            <div className="rsc-viewers">
              {viewers.length === 0 ? 'Nobody yet.' : viewers.map(v => (
                <div key={v.employeeId} className="rsc-viewer-row">
                  <span>{v.name}</span>
                  <span>{fmtDateTime(v.lastAt)}{v.views > 1 ? ` · ${v.views}×` : ''}</span>
                </div>
              ))}
            </div>
          )}
          <div className="rsc-viewer-by">Added {fmtDate(r.createdAt)}{r.createdBy ? ` by ${r.createdBy}` : ''}{r.fileSize ? ` · ${fmtSize(r.fileSize)}` : ''}</div>
        </div>
      </div>
    </div>,
    document.body
  )
}

function ResourceEditor({ token, toast, item, topics, maxUpload, onClose, onSaved }) {
  const isNew = !item.id
  const [mode, setMode] = useState(item.kind === 'link' ? 'link' : 'file')
  const [file, setFile] = useState(null)
  const [title, setTitle] = useState(item.title || '')
  const [topic, setTopic] = useState(item.topic || '')
  const [audience, setAudience] = useState(item.audience === 'managers' ? 'managers' : 'staff')
  const [description, setDescription] = useState(item.description || '')
  const [link, setLink] = useState(item.linkUrl || '')
  const [busy, setBusy] = useState(false)
  const [progress, setProgress] = useState(null)
  const [err, setErr] = useState('')

  function pickFile(f) {
    setErr('')
    if (!f) { setFile(null); return }
    if (maxUpload && f.size > maxUpload) { setErr(`This file is ${fmtSize(f.size)} — the server takes up to ${fmtSize(maxUpload)}. Use a smaller file, or put it on YouTube / Google Drive and add it as a link.`); return }
    setFile(f)
    if (!title.trim()) setTitle(f.name.replace(/\.[^.]+$/, '').replace(/[-_]+/g, ' ').replace(/\s+/g, ' ').trim())
  }

  async function save() {
    setErr('')
    if (!title.trim()) { setErr('Give it a title'); return }
    if (!topic.trim()) { setErr('Pick or type a topic (for example “Receiving”)'); return }
    setBusy(true)
    let res
    if (isNew) {
      if (mode === 'file' && !file) { setBusy(false); setErr('Choose a file'); return }
      if (mode === 'link' && !/^https?:\/\/\S+$/i.test(link.trim())) { setBusy(false); setErr('Paste a link that starts with https://'); return }
      let extra = {}
      if (mode === 'file' && file.type.startsWith('video/')) {
        setProgress(0)
        extra = await videoPosterAndDuration(file)
      }
      res = await uploadResource(token, {
        title: title.trim(), topic: topic.trim(), audience, description: description.trim(),
        ...(mode === 'file' ? { file, poster: extra.poster || null, duration: extra.duration ? String(extra.duration) : '' } : { link_url: link.trim() }),
      }, p => setProgress(p))
    } else {
      res = await saveResource(token, item.id, { title: title.trim(), topic: topic.trim(), audience, description: description.trim(), ...(item.kind === 'link' ? { linkUrl: link.trim() } : {}) })
    }
    setBusy(false)
    setProgress(null)
    if (!res.ok) { setErr(res.error); return }
    toast?.success?.(isNew ? 'Resource added' : 'Saved')
    onSaved(res.resource)
  }

  return createPortal(
    <div className="rsc-modal-back" onClick={busy ? undefined : onClose}>
      <div className="rsc-modal rsc-editor" role="dialog" aria-label={isNew ? 'Add resource' : 'Edit resource'} onClick={e => e.stopPropagation()}>
        <div className="rsc-modal-head">
          <b>{isNew ? 'Add resource' : 'Edit resource'}</b>
          <button className="rsc-modal-x" onClick={onClose} disabled={busy} aria-label="Close">×</button>
        </div>
        <div className="rsc-modal-body">
          {isNew && (
            <div className="rsc-seg">
              <button className={mode === 'file' ? 'on' : ''} onClick={() => setMode('file')}>Upload a file</button>
              <button className={mode === 'link' ? 'on' : ''} onClick={() => setMode('link')}>Add a link</button>
            </div>
          )}
          {isNew && mode === 'file' && (
            <label className="rsc-field">
              <span>Video, PDF guide or picture</span>
              <input type="file" accept="video/mp4,video/webm,video/quicktime,.mp4,.m4v,.mov,.webm,application/pdf,.pdf,image/jpeg,image/png,image/webp" onChange={e => pickFile(e.target.files?.[0])} />
              {file && <small>{file.name} · {fmtSize(file.size)}</small>}
              {!file && maxUpload ? <small>Up to {fmtSize(maxUpload)}.</small> : null}
            </label>
          )}
          {(mode === 'link' && (isNew || item.kind === 'link')) && (
            <label className="rsc-field">
              <span>Link (YouTube, Google Drive, a website…)</span>
              <input type="url" placeholder="https://" value={link} onChange={e => setLink(e.target.value)} />
            </label>
          )}
          <label className="rsc-field">
            <span>Title</span>
            <input value={title} maxLength={160} onChange={e => setTitle(e.target.value)} placeholder="How to check a delivery" />
          </label>
          <label className="rsc-field">
            <span>Topic</span>
            <input value={topic} maxLength={80} list="rsc-topic-list" onChange={e => setTopic(e.target.value)} placeholder="Receiving, Vouchers, Schedule…" />
            <datalist id="rsc-topic-list">{topics.map(t => <option key={t} value={t} />)}</datalist>
            {topics.length > 0 && (
              <div className="rsc-topic-picks">
                {topics.map(t => <button key={t} type="button" className={topic === t ? 'on' : ''} onClick={() => setTopic(t)}>{t}</button>)}
              </div>
            )}
          </label>
          <div className="rsc-field">
            <span>Who is it for?</span>
            <div className="rsc-seg">
              <button className={audience === 'staff' ? 'on' : ''} onClick={() => setAudience('staff')}>Staff (everyone)</button>
              <button className={audience === 'managers' ? 'on mgr' : ''} onClick={() => setAudience('managers')}>Managers only</button>
            </div>
            <small>{audience === 'staff' ? 'Everyone who can open Resources sees it — managers too.' : 'Only people allowed to see manager resources (Settings → Resources).'}</small>
          </div>
          <label className="rsc-field">
            <span>Notes (optional)</span>
            <textarea rows={3} maxLength={2000} value={description} onChange={e => setDescription(e.target.value)} placeholder="What it shows, who should watch it" />
          </label>
          {progress != null && (
            <div className="rsc-progress"><div style={{ width: `${Math.round(progress * 100)}%` }} /><span>{progress >= 1 ? 'Saving…' : `Uploading ${Math.round(progress * 100)}%`}</span></div>
          )}
          {err && <div className="rsc-err">{err}</div>}
        </div>
        <div className="rsc-modal-foot">
          <button className="rsc-cancel" onClick={onClose} disabled={busy}>Cancel</button>
          <button className="rsc-save" onClick={save} disabled={busy}>{busy ? 'Saving…' : isNew ? 'Add' : 'Save'}</button>
        </div>
      </div>
    </div>,
    document.body
  )
}
