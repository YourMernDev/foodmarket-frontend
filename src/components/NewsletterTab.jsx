import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import DataTable, { useTableColumns } from './DataTable.jsx'
import { useConfirm } from './ConfirmModal.jsx'
import {
  fetchNewsletterOverview, fetchNewsletterCampaigns, fetchNewsletterCampaign, createNewsletterCampaign, saveNewsletterCampaign,
  deleteNewsletterCampaign, newsletterCampaignAction, fetchNewsletterReport, previewNewsletter, searchNewsletterProducts,
  fetchNewsletterProductsByUpc, fetchNewsletterPriceDrops, uploadNewsletterImage, fetchNewsletterTemplates, saveNewsletterTemplate,
  deleteNewsletterTemplate, fetchNewsletterContacts, fetchNewsletterContact, addNewsletterContact, updateNewsletterContact,
  syncNewsletterContacts, fetchNewsletterSettings, saveNewsletterSettings, newsletterImageUrl, newsletterApiBase, fetchNewsletterPeople, fillNewsletterShopPhotos,
} from '../api.js'
import { BLOCK_TYPES, FORMATS, FORMAT_NAMES, SEGMENTS, FIELD_TAGS, BADGES, PRICE_TILES, DEPT_TILES, makeBlock, newId } from './newsletterFormats.js'

// Newsletter — customer promotional emails from the store mailbox (staff-api/newsletter.php).
// Emails = campaigns built from blocks (newsletterFormats.js), previewed by the same server
// renderer that sends them. Sending is throttled (daily cap) and can be paused / canceled.

const money = v => (v == null || v === '' || isNaN(v) ? '' : `$${Number(v).toFixed(2)}`)
const pct = (a, b) => (b ? `${Math.round((a / b) * 100)}%` : '—')
function when(iso, withTime = true) {
  if (!iso) return ''
  const d = new Date(iso)
  return d.toLocaleString('en-US', withTime ? { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' } : { month: 'short', day: 'numeric', year: 'numeric' })
}
function ago(iso) {
  if (!iso) return ''
  const sec = (Date.now() - new Date(iso).getTime()) / 1000
  if (sec < 60) return 'just now'
  if (sec < 3600) return `${Math.round(sec / 60)} min ago`
  if (sec < 86400) return `${Math.round(sec / 3600)} hr ago`
  return when(iso, false)
}
const fmtDay = s => (s ? new Date(`${s.slice(0, 10)}T12:00:00`).toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) : '')
const mapsUrl = address => (address ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(address)}` : '')

const STATUS = {
  draft: { label: 'Draft', cls: 'is-draft' },
  scheduled: { label: 'Scheduled', cls: 'is-scheduled' },
  sending: { label: 'Sending', cls: 'is-sending' },
  paused: { label: 'Paused', cls: 'is-paused' },
  sent: { label: 'Sent', cls: 'is-sent' },
  canceled: { label: 'Canceled', cls: 'is-canceled' },
}
const StatusPill = ({ status }) => <span className={`nws-pill ${STATUS[status]?.cls || ''}`}>{STATUS[status]?.label || status}</span>

function shrinkImage(file, max = 1200) {
  return new Promise((resolve, reject) => {
    if (!file.type.startsWith('image/')) { reject(new Error('That file is not a picture')); return }
    const img = new Image()
    const url = URL.createObjectURL(file)
    img.onload = () => {
      const scale = Math.min(1, max / img.width)
      const c = document.createElement('canvas')
      c.width = Math.round(img.width * scale)
      c.height = Math.round(img.height * scale)
      const g = c.getContext('2d')
      g.fillStyle = '#ffffff'
      g.fillRect(0, 0, c.width, c.height)
      g.drawImage(img, 0, 0, c.width, c.height)
      URL.revokeObjectURL(url)
      resolve(c.toDataURL('image/jpeg', 0.82))
    }
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('That picture could not be opened')) }
    img.src = url
  })
}

function Modal({ title, onClose, children, wide, footer }) {
  useEffect(() => {
    const k = e => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', k)
    return () => window.removeEventListener('keydown', k)
  }, [onClose])
  return createPortal(
    <div className="nws-modal-back" onMouseDown={e => { if (e.target === e.currentTarget) onClose() }}>
      <div className={`nws-modal ${wide ? 'is-wide' : ''}`} role="dialog" aria-label={title}>
        <div className="nws-modal-head"><h3>{title}</h3><button type="button" className="inv-drawer-close" onClick={onClose} aria-label="Close">✕</button></div>
        <div className="nws-modal-body">{children}</div>
        {footer && <div className="nws-modal-foot">{footer}</div>}
      </div>
    </div>,
    document.body,
  )
}

// ─────────────────────────────────────────────────────────── person in charge
// Every email (test or real) must have a named staff member in charge before anything is sent.
// Only staff whose access level can send newsletters can be picked, and only senders can change it.
let peopleCache = null
function usePeople(token) {
  const [people, setPeople] = useState(peopleCache)
  useEffect(() => {
    if (peopleCache) return
    fetchNewsletterPeople(token).then(r => { if (r.ok) { peopleCache = r; setPeople(r) } })
  }, [token])
  return people
}
function OwnerPicker({ token, c, ov, toast, onChange, compact }) {
  const people = usePeople(token)
  const [busy, setBusy] = useState(false)
  const finished = ['sent', 'canceled'].includes(c.status)
  const canChange = ov?.can?.send && !finished
  const items = people?.items || []
  const meIn = people?.me && items.some(p => p.id === people.me)
  async function pick(ownerId) {
    setBusy(true)
    const r = await newsletterCampaignAction(token, c.id, 'owner', { ownerId })
    setBusy(false)
    if (!r.ok) { toast?.error?.(r.error); return }
    onChange(r.campaign)
    if (ownerId) toast?.success?.(`${r.campaign.owner_name} is in charge of this email`)
  }
  const missing = !c.owner_id
  return (
    <div className={`nws-owner ${missing ? 'is-missing' : ''} ${compact ? 'is-compact' : ''}`}>
      <span className="nws-owner-label">👤 Person in charge</span>
      {canChange ? (
        <select value={c.owner_id || ''} disabled={busy || !people} onChange={e => pick(e.target.value)} aria-label="Person in charge of this email">
          <option value="">{people ? '— Pick someone —' : 'Loading…'}</option>
          {c.owner_id && !items.some(p => p.id === c.owner_id) && <option value={c.owner_id}>{c.owner_name} (can’t send anymore)</option>}
          {items.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
      ) : <b>{c.owner_name || 'Nobody yet'}</b>}
      {canChange && missing && meIn && <button type="button" className="rcp-link" disabled={busy} onClick={() => pick(people.me)}>Put me in charge</button>}
      {!compact && (
        <span className="rcp-muted rcp-small nws-owner-note">
          {missing
            ? (ov?.can?.send ? 'Nothing is sent — not even a test — until someone is in charge.' : 'Nothing can be sent until a manager who can send newsletters puts someone in charge.')
            : c.owner_set_by ? `Set by ${c.owner_set_by}${c.owner_set_at ? ` ${ago(c.owner_set_at)}` : ''}` : ''}
        </span>
      )}
      {canChange && people && !items.length && <span className="nws-warn-text rcp-small">Nobody’s access level can send newsletters — turn on “Send newsletters” in Settings → Access levels.</span>}
    </div>
  )
}

// ─────────────────────────────────────────────────────────── main
export default function NewsletterTab({ session, toast }) {
  const token = session.token
  const [view, setView] = useState('emails')
  const [ov, setOv] = useState(null)
  const [editId, setEditId] = useState(null)
  const [reportId, setReportId] = useState(null)
  const [picker, setPicker] = useState(null) // null | { items?: [] }
  const loadOv = useCallback(async () => {
    const r = await fetchNewsletterOverview(token)
    if (r.ok) setOv(r)
    else toast?.error?.(r.error)
  }, [token, toast])
  useEffect(() => { loadOv() }, [loadOv])

  const s = ov?.settings
  const fmtCtx = useMemo(() => ({
    brandColor: s?.brandColor || '#377b48', accentColor: s?.accentColor || '#c0392b', shopUrl: s?.shopUrl || s?.websiteUrl || '', mapsUrl: mapsUrl(s?.address),
  }), [s])

  async function createFrom({ format, template, items }) {
    let body
    if (template) {
      body = { name: template.name, format: template.format, subject: template.subject, preheader: template.preheader, design: template.design, audience: { segment: 'all' } }
    } else {
      const built = format.build(fmtCtx)
      let blocks = built.blocks
      let fill = items
      if (!fill && format.autoFill) {
        const r = await fetchNewsletterPriceDrops(token, 30)
        if (r.ok) {
          // Only items on the shelf now, one card per product name.
          const ok = i => !i.starts_later && (i.qoh == null || i.qoh > 0)
          const drops = r.items.filter(i => i.kind === 'drop' && ok(i))
          const sales = r.items.filter(i => i.kind === 'sale' && ok(i))
          const seen = new Set()
          fill = (format.autoFill === 'drops' ? [...drops, ...sales] : [...sales, ...drops])
            .filter(i => { const k = (i.name || '').toLowerCase().trim(); if (seen.has(k)) return false; seen.add(k); return true })
            .slice(0, format.autoFill === 'drops' ? 8 : 6).map(dropToItem)
        }
      }
      if (fill?.length && ov?.can?.edit) {
        // Pictures from the online shop for the ones that have none (the email is made either way).
        await fillNewsletterShopPhotos(token, fill.filter(i => !i.image).map(i => i.upc), found => {
          fill = fill.map(i => (i.image || !found[i.upc] ? i : { ...i, image: found[i.upc] }))
        })
      }
      if (fill?.length) {
        let done = false
        blocks = blocks.map(b => (!done && b.type === 'products' ? ((done = true), { ...b, items: fill }) : b))
        if (format.id === 'price_drop') {
          blocks = blocks.map(b => (b.type === 'hero' ? { ...b, headline: `Lower prices on ${fill.length} item${fill.length === 1 ? '' : 's'}` } : b))
        }
      }
      body = {
        name: `${format.name} — ${new Date().toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}`,
        format: format.id, subject: built.subject, preheader: built.preheader, design: { blocks, theme: {} }, audience: format.audience || { segment: 'all' },
      }
    }
    const r = await createNewsletterCampaign(token, body)
    if (!r.ok) { toast?.error?.(r.error); return }
    setPicker(null)
    setEditId(r.campaign.id)
  }

  if (editId) {
    return <CampaignEditor token={token} session={session} id={editId} ov={ov} toast={toast} fmtCtx={fmtCtx}
      onClose={() => { setEditId(null); loadOv() }} onSent={id => { setEditId(null); setReportId(id); loadOv() }} />
  }
  if (reportId) {
    return <CampaignReport token={token} id={reportId} ov={ov} toast={toast} onClose={() => { setReportId(null); loadOv() }}
      onEdit={id => { setReportId(null); setEditId(id) }} onCopy={id => { setReportId(null); setEditId(id) }} />
  }

  const tabs = [
    { id: 'emails', label: 'Emails' },
    { id: 'drops', label: 'Price drops' },
    ...(ov?.can?.contacts ? [{ id: 'contacts', label: 'Customer list' }] : []),
    { id: 'settings', label: 'Settings' },
  ]
  return (
    <div className="rcp-page nws-page">
      <div className="exp-head">
        <div className="exp-head-text">
          <h2>Newsletter</h2>
          <p>Deals, price drops, coupons and news to your customers — sent from the store email, a little at a time so it stays out of spam.</p>
        </div>
        {ov?.can?.edit && <button type="button" className="rcp-btn rcp-btn-primary" onClick={() => setPicker({})}>＋ New email</button>}
      </div>
      <StatusStrip ov={ov} />
      <div className="nws-tabs" role="tablist">
        {tabs.map(t => <button key={t.id} type="button" role="tab" aria-selected={view === t.id} className={`nws-tab ${view === t.id ? 'active' : ''}`} onClick={() => setView(t.id)}>{t.label}</button>)}
      </div>
      {view === 'emails' && <EmailsList token={token} ov={ov} toast={toast} onEdit={setEditId} onReport={setReportId} onNew={() => setPicker({})} />}
      {view === 'drops' && <PriceDrops token={token} toast={toast} canEdit={ov?.can?.edit} onCreate={items => createFrom({ format: FORMATS.find(f => f.id === 'price_drop'), items })} />}
      {view === 'contacts' && <Contacts token={token} toast={toast} ov={ov} onChange={loadOv} />}
      {view === 'settings' && <SettingsPanel token={token} toast={toast} canSave={ov?.can?.send} onSaved={loadOv} ov={ov} />}
      {picker && <FormatPicker token={token} toast={toast} onClose={() => setPicker(null)} onPick={createFrom} />}
    </div>
  )
}

function StatusStrip({ ov }) {
  if (!ov) return <div className="rcp-loading"><span className="rcp-spinner" aria-hidden="true" /> Loading…</div>
  const subs = ov.contacts?.subscribed || 0
  const left = Math.max(0, ov.dailyCap - ov.sent24)
  return (
    <>
      <div className="nws-stats">
        <div><b>{subs.toLocaleString()}</b><span>customers on the list</span></div>
        <div><b>{(ov.contacts?.unsubscribed || 0).toLocaleString()}</b><span>unsubscribed</span></div>
        <div><b>{ov.sent24.toLocaleString()} / {ov.dailyCap.toLocaleString()}</b><span>sent in the last 24 hours (daily limit)</span></div>
        <div><b>{ov.queued.toLocaleString()}</b><span>{ov.queued ? `waiting to send (~${Math.max(1, Math.ceil(ov.queued / Math.max(1, left || ov.dailyCap)))} day${Math.ceil(ov.queued / Math.max(1, left || ov.dailyCap)) > 1 ? 's' : ''})` : 'waiting to send'}</span></div>
      </div>
      {!ov.smtpReady && <div className="rcp-alert">⚠ The store mailbox (SMTP) is not set up, so nothing can be sent yet. Set it in Settings → Email / SMTP.</div>}
      {!ov.addressReady && <div className="rcp-alert">⚠ Add the store’s mailing address in the Newsletter Settings tab — the law (CAN-SPAM) needs it in every promotional email.</div>}
      {ov.backoffUntil && <div className="rcp-alert">⏸ The mail server asked us to slow down. Sending continues at {when(ov.backoffUntil)}.{ov.lastError ? ` (${ov.lastError})` : ''}</div>}
      {ov.localBase && <div className="nws-note">ℹ This copy of the portal runs on this computer ({ov.publicBase}), so unsubscribe links, “view in browser”, open and click counts in emails only work here. Pictures are attached inside the email so test emails still look right.</div>}
    </>
  )
}

// ─────────────────────────────────────────────────────────── emails list
function EmailsList({ token, ov, toast, onEdit, onReport, onNew }) {
  const [items, setItems] = useState(null)
  const [filter, setFilter] = useState('all')
  const { confirm, confirmModal } = useConfirm()
  const load = useCallback(async () => {
    const r = await fetchNewsletterCampaigns(token)
    if (r.ok) setItems(r.items)
    else toast?.error?.(r.error)
  }, [token, toast])
  useEffect(() => { load() }, [load])
  useEffect(() => {
    if (!items?.some(i => i.status === 'sending')) return
    const t = setInterval(load, 15000)
    return () => clearInterval(t)
  }, [items, load])

  async function dup(c) {
    const r = await newsletterCampaignAction(token, c.id, 'duplicate')
    if (!r.ok) { toast?.error?.(r.error); return }
    toast?.success?.('Copied — edit the copy')
    onEdit(r.campaign.id)
  }
  async function del(c) {
    if (!await confirm(`Delete the draft “${c.name}”?`, { confirmLabel: 'Delete', danger: true })) return
    const r = await deleteNewsletterCampaign(token, c.id)
    if (!r.ok) { toast?.error?.(r.error); return }
    load()
  }

  if (!items) return <div className="rcp-loading"><span className="rcp-spinner" aria-hidden="true" /> Loading emails…</div>
  const groups = { all: items, drafts: items.filter(i => ['draft', 'scheduled'].includes(i.status)), sending: items.filter(i => ['sending', 'paused'].includes(i.status)), sent: items.filter(i => ['sent', 'canceled'].includes(i.status)) }
  const shown = groups[filter]
  return (
    <div className="nws-list">
      <div className="exp-filter-row rcp-chips">
        {[['all', 'All'], ['drafts', 'Drafts & scheduled'], ['sending', 'Sending'], ['sent', 'Sent']].map(([id, label]) => (
          <button key={id} type="button" className={`rcp-chip ${filter === id ? 'active' : ''}`} onClick={() => setFilter(id)}>{label}<span>{groups[id].length}</span></button>
        ))}
      </div>
      {!items.length && (
        <div className="nws-empty">
          <div className="nws-empty-emoji">✉️</div>
          <h3>No emails yet</h3>
          <p>Start with a ready-made format — weekly deals, a price drop alert, a coupon, clearance, a feedback survey and more.</p>
          {ov?.can?.edit && <button type="button" className="rcp-btn rcp-btn-primary" onClick={onNew}>＋ New email</button>}
        </div>
      )}
      {shown.map(c => {
        const sent = c.sent || 0
        const progress = c.total ? Math.round(((sent + (c.failed || 0) + (c.skipped || 0)) / c.total) * 100) : 0
        const editable = ['draft', 'scheduled'].includes(c.status)
        return (
          <div key={c.id} className="nws-card">
            <div className="nws-card-main" onClick={() => (editable ? onEdit(c.id) : onReport(c.id))} role="button" tabIndex={0} onKeyDown={e => { if (e.key === 'Enter') (editable ? onEdit(c.id) : onReport(c.id)) }}>
              <div className="nws-card-top"><StatusPill status={c.status} /><span className="rcp-muted rcp-small">{FORMAT_NAMES[c.format] || 'Custom'}</span></div>
              <div className="nws-card-name">{c.name}</div>
              <div className="nws-card-subject">{c.subject || <span className="rcp-muted">No subject yet</span>}</div>
              <div className="rcp-muted rcp-small">
                {c.status === 'scheduled' && <>Goes out {when(c.scheduled_at)} · </>}
                {c.started_at ? <>Started {when(c.started_at)}{c.sent_by ? ` by ${c.sent_by}` : ''}</> : <>Edited {ago(c.updated_at)}{c.updated_by ? ` by ${c.updated_by}` : ''}</>}
                {' · '}{SEGMENTS.find(x => x.id === c.audience?.segment)?.label || 'Everyone'}
              </div>
              <div className={`rcp-small nws-card-owner ${c.owner_id ? '' : 'is-missing'}`}>{c.owner_id ? <>👤 In charge: <b>{c.owner_name}</b></> : '⚠ Nobody in charge — can’t be sent'}</div>
              {c.hold_note && <div className="rcp-small nws-warn-text">{c.hold_note}</div>}
              {['sending', 'paused'].includes(c.status) && <div className="nws-progress"><div style={{ width: `${progress}%` }} /></div>}
            </div>
            {c.total > 0 && (
              <div className="nws-card-stats">
                <div><b>{sent.toLocaleString()}</b><span>of {c.total.toLocaleString()} sent</span></div>
                <div><b>{pct(c.opened || 0, sent)}</b><span>opened</span></div>
                <div><b>{pct(c.clicked || 0, sent)}</b><span>clicked</span></div>
                <div><b>{c.unsubscribed || 0}</b><span>unsubscribed</span></div>
              </div>
            )}
            <div className="nws-card-actions">
              {editable && ov?.can?.edit && <button type="button" className="rcp-btn" onClick={() => onEdit(c.id)}>Edit</button>}
              {!editable && <button type="button" className="rcp-btn" onClick={() => onReport(c.id)}>Results</button>}
              {ov?.can?.edit && <button type="button" className="rcp-btn" onClick={() => dup(c)}>Copy</button>}
              {c.status === 'draft' && ov?.can?.edit && <button type="button" className="rcp-btn rf-delete-btn" onClick={() => del(c)}>Delete</button>}
            </div>
          </div>
        )
      })}
      {confirmModal}
    </div>
  )
}

// ─────────────────────────────────────────────────────────── format picker
function FormatPicker({ token, toast, onClose, onPick }) {
  const [templates, setTemplates] = useState([])
  const [busy, setBusy] = useState(null)
  const { confirm, confirmModal } = useConfirm()
  useEffect(() => { fetchNewsletterTemplates(token).then(r => { if (r.ok) setTemplates(r.items) }) }, [token])
  async function pick(arg, key) {
    setBusy(key)
    await onPick(arg)
    setBusy(null)
  }
  async function delTemplate(t) {
    if (!await confirm(`Delete the template “${t.name}”?`, { confirmLabel: 'Delete', danger: true })) return
    const r = await deleteNewsletterTemplate(token, t.id)
    if (!r.ok) { toast?.error?.(r.error); return }
    setTemplates(ts => ts.filter(x => x.id !== t.id))
  }
  return (
    <Modal title="Pick a format" onClose={onClose} wide>
      <p className="rcp-muted" style={{ marginTop: 0 }}>Each format is a ready-made email you can change any way you like. Price drop and Weekly deals fill in products from Markt POS for you.</p>
      <div className="nws-formats">
        {FORMATS.map(f => (
          <button key={f.id} type="button" className="nws-format" disabled={!!busy} onClick={() => pick({ format: f }, f.id)}>
            <span className="nws-format-emoji">{busy === f.id ? '⏳' : f.emoji}</span>
            <b>{f.name}</b>
            <span>{f.description}</span>
            {f.like && <small>Like: {f.like}</small>}
          </button>
        ))}
      </div>
      {templates.length > 0 && (
        <>
          <h4 className="nws-h4">Your saved templates</h4>
          <div className="nws-formats">
            {templates.map(t => (
              <div key={t.id} className="nws-format is-template">
                <button type="button" className="nws-format-pick" disabled={!!busy} onClick={() => pick({ template: t }, `t${t.id}`)}>
                  <span className="nws-format-emoji">{busy === `t${t.id}` ? '⏳' : '📁'}</span>
                  <b>{t.name}</b>
                  <span>{t.subject || 'No subject'}</span>
                  <small>Saved by {t.created_by || '—'} · {when(t.created_at, false)}</small>
                </button>
                <button type="button" className="rcp-link nws-format-del" onClick={() => delTemplate(t)}>Delete</button>
              </div>
            ))}
          </div>
        </>
      )}
      {confirmModal}
    </Modal>
  )
}

function dropToItem(d) {
  return {
    id: newId(), upc: d.upc, name: d.name, size: d.size || '', price: d.price, wasPrice: d.was ?? (d.on_sale ? d.normal_price : ''),
    unit: d.unit || '', image: d.image || '', badge: d.kind === 'drop' ? 'Price drop' : d.kind === 'sale' || d.on_sale ? 'Sale' : '',
    note: d.sale_ends ? `Sale ends ${fmtDay(d.sale_ends)}` : '', url: '',
  }
}

// ─────────────────────────────────────────────────────────── editor
function CampaignEditor({ token, session, id, ov, toast, fmtCtx, onClose, onSent }) {
  const [c, setC] = useState(null)
  const [dirty, setDirty] = useState(false)
  const [saving, setSaving] = useState(false)
  const [savedAt, setSavedAt] = useState(null)
  const [prev, setPrev] = useState(null)
  const [pane, setPane] = useState('content')
  const [openBlock, setOpenBlock] = useState(null)
  const [device, setDevice] = useState('desktop')
  const [showText, setShowText] = useState(false)
  const [addAt, setAddAt] = useState(null)
  const [testOpen, setTestOpen] = useState(false)
  const [sendOpen, setSendOpen] = useState(false)
  const [tplOpen, setTplOpen] = useState(false)
  const [mobilePreview, setMobilePreview] = useState(false)
  const editable = c && ['draft', 'scheduled'].includes(c.status) && ov?.can?.edit
  const settings = ov?.settings || {}

  useEffect(() => {
    fetchNewsletterCampaign(token, id).then(r => {
      if (!r.ok) { toast?.error?.(r.error); onClose(); return }
      setC(r.campaign)
      setOpenBlock(r.campaign.design.blocks.find(b => b.type !== 'header')?.id || null)
    })
  }, [token, id]) // eslint-disable-line react-hooks/exhaustive-deps

  const update = useCallback(fn => { setC(cur => fn(cur)); setDirty(true) }, [])
  const setField = (k, v) => update(cur => ({ ...cur, [k]: v }))
  const setBlocks = fn => update(cur => ({ ...cur, design: { ...cur.design, blocks: fn(cur.design.blocks) } }))
  const setBlock = (bid, patch) => setBlocks(bs => bs.map(b => (b.id === bid ? { ...b, ...patch } : b)))
  const setTheme = patch => update(cur => ({ ...cur, design: { ...cur.design, theme: { ...cur.design.theme, ...patch } } }))

  // Autosave.
  const save = useCallback(async (cur) => {
    if (!cur) return null
    setSaving(true)
    const r = await saveNewsletterCampaign(token, cur.id, { name: cur.name, subject: cur.subject, preheader: cur.preheader, design: cur.design, audience: cur.audience })
    setSaving(false)
    if (!r.ok) { toast?.error?.(r.error); return null }
    setDirty(false)
    setSavedAt(new Date().toISOString())
    setC(x => (x ? { ...x, test_sent_at: r.campaign.test_sent_at, edited_at: r.campaign.edited_at, status: r.campaign.status, scheduled_at: r.campaign.scheduled_at } : x))
    return r.campaign
  }, [token, toast])
  useEffect(() => {
    if (!dirty || !editable) return
    const t = setTimeout(() => save(c), 1200)
    return () => clearTimeout(t)
  }, [c, dirty, editable, save])

  // Live preview (same server renderer as the real email).
  const previewKey = c ? JSON.stringify([c.subject, c.preheader, c.design, c.audience]) : ''
  useEffect(() => {
    if (!c) return
    let live = true
    const t = setTimeout(async () => {
      const r = await previewNewsletter(token, { subject: c.subject, preheader: c.preheader, design: c.design, audience: c.audience, base: newsletterApiBase() })
      if (live && r.ok) setPrev(r)
    }, 450)
    return () => { live = false; clearTimeout(t) }
  }, [previewKey, token]) // eslint-disable-line react-hooks/exhaustive-deps

  if (!c) return <div className="rcp-loading"><span className="rcp-spinner" aria-hidden="true" /> Opening email…</div>

  const blocks = c.design.blocks
  const errors = (prev?.checks || []).filter(x => x.level === 'error')
  const warns = (prev?.checks || []).filter(x => x.level !== 'error')
  const testedSinceEdit = c.test_sent_at && (!c.edited_at || c.test_sent_at >= c.edited_at) && !dirty

  function move(i, d) { setBlocks(bs => { const n = [...bs]; const [x] = n.splice(i, 1); n.splice(i + d, 0, x); return n }) }
  function dupBlock(i) { setBlocks(bs => { const n = [...bs]; const copy = { ...structuredClone(bs[i]), id: newId() }; if (copy.items) copy.items = copy.items.map(it => ({ ...it, id: newId() })); n.splice(i + 1, 0, copy); return n }) }
  function removeBlock(i) { setBlocks(bs => bs.filter((_, j) => j !== i)) }
  function addBlock(type, at) {
    const b = makeBlock(type, type === 'tiles' ? { items: PRICE_TILES(fmtCtx.shopUrl) } : type === 'button' ? { url: fmtCtx.shopUrl } : {})
    setBlocks(bs => { const n = [...bs]; n.splice(at, 0, b); return n })
    setOpenBlock(b.id)
    setAddAt(null)
  }

  return (
    <div className="nws-editor">
      <div className="nws-ed-bar">
        <button type="button" className="rcp-btn" onClick={async () => { if (dirty && editable) await save(c); onClose() }}>← Emails</button>
        <input className="nws-ed-name" value={c.name} onChange={e => setField('name', e.target.value)} disabled={!editable} aria-label="Email name (only staff see it)" />
        <StatusPill status={c.status} />
        <span className="rcp-muted rcp-small nws-ed-saved">{!editable ? 'Read only' : saving ? 'Saving…' : dirty ? 'Changes not saved yet' : savedAt ? `Saved ${ago(savedAt)}` : 'Saved'}</span>
        <div className="nws-ed-actions">
          <button type="button" className="rcp-btn nws-only-narrow" onClick={() => setMobilePreview(p => !p)}>{mobilePreview ? 'Edit' : 'Preview'}</button>
          {ov?.can?.edit && <button type="button" className="rcp-btn" onClick={() => setTplOpen(true)}>Save as template</button>}
          {editable && <button type="button" className="rcp-btn" onClick={async () => { if (dirty) await save(c); setTestOpen(true) }}>Send test</button>}
          {editable && ov?.can?.send && (
            c.status === 'scheduled'
              ? <button type="button" className="rcp-btn" onClick={async () => { const r = await newsletterCampaignAction(token, c.id, 'unschedule'); if (r.ok) { setC(x => ({ ...x, status: 'draft', scheduled_at: null })); toast?.success?.('Not scheduled anymore — back to draft') } else toast?.error?.(r.error) }}>Unschedule</button>
              : <button type="button" className="rcp-btn rcp-btn-primary" onClick={async () => { if (dirty) await save(c); setSendOpen(true) }}>Send…</button>
          )}
        </div>
      </div>
      {c.status === 'scheduled' && <div className="nws-note">🕒 Scheduled for {when(c.scheduled_at)}. You can still edit it; changes save automatically.</div>}
      {c.hold_note && <div className="nws-note nws-note-warn">⚠ {c.hold_note}</div>}
      <OwnerPicker token={token} c={c} ov={ov} toast={toast} onChange={camp => setC(x => ({ ...x, ...ownerFields(camp) }))} />

      <div className={`nws-ed-grid ${mobilePreview ? 'show-preview' : ''}`}>
        <div className="nws-ed-left">
          <div className="nws-subtabs">
            {[['content', 'Content'], ['audience', `Who gets it${prev?.audience ? ` (${prev.audience.count.toLocaleString()})` : ''}`], ['checks', `Checks${errors.length ? ` ⚠${errors.length}` : warns.length ? ` (${warns.length})` : ' ✓'}`]].map(([k, l]) => (
              <button key={k} type="button" className={`nws-subtab ${pane === k ? 'active' : ''}`} onClick={() => setPane(k)}>{l}</button>
            ))}
          </div>

          {pane === 'content' && (
            <fieldset className="nws-fs" disabled={!editable}>
              <div className="nws-field">
                <label>Subject line <small className={c.subject.length > 45 ? 'nws-warn-text' : 'rcp-muted'}>{c.subject.length}/45</small></label>
                <input value={c.subject} onChange={e => setField('subject', e.target.value)} placeholder="e.g. Price drop! Lamb chops now $8.99/lb" maxLength={200} />
                <TagButtons onAdd={t => setField('subject', `${c.subject}${c.subject && !c.subject.endsWith(' ') ? ' ' : ''}${t}`)} />
              </div>
              <div className="nws-field">
                <label>Preview text <small className="rcp-muted">shows next to the subject in the inbox</small></label>
                <input value={c.preheader} onChange={e => setField('preheader', e.target.value)} placeholder="Add something new — the deadline or a second deal" maxLength={255} />
              </div>
              <details className="nws-colors">
                <summary>Colors for this email</summary>
                <div className="nws-row3">
                  <ColorField label="Main color" value={c.design.theme?.brandColor || settings.brandColor} onChange={v => setTheme({ brandColor: v })} />
                  <ColorField label="Sale / price color" value={c.design.theme?.accentColor || settings.accentColor} onChange={v => setTheme({ accentColor: v })} />
                  <ColorField label="Background" value={c.design.theme?.bgColor || settings.bgColor} onChange={v => setTheme({ bgColor: v })} />
                </div>
                <button type="button" className="rcp-link" onClick={() => update(cur => ({ ...cur, design: { ...cur.design, theme: {} } }))}>Use store colors</button>
              </details>

              <div className="nws-blocks">
                {blocks.map((b, i) => {
                  const T = BLOCK_TYPES[b.type]
                  const open = openBlock === b.id
                  return (
                    <div key={b.id}>
                      <div className={`nws-block ${open ? 'is-open' : ''}`}>
                        <div className="nws-block-head">
                          <button type="button" className="nws-block-title" onClick={() => setOpenBlock(open ? null : b.id)} aria-expanded={open}>
                            <span className="nws-block-icon">{T?.icon}</span>
                            <span><b>{T?.label || b.type}</b><small>{blockSummary(b)}</small></span>
                          </button>
                          <div className="nws-block-tools">
                            <button type="button" title="Move up" disabled={i === 0} onClick={() => move(i, -1)}>↑</button>
                            <button type="button" title="Move down" disabled={i === blocks.length - 1} onClick={() => move(i, 1)}>↓</button>
                            <button type="button" title="Copy block" onClick={() => dupBlock(i)}>⧉</button>
                            <button type="button" title="Remove block" onClick={() => removeBlock(i)}>✕</button>
                          </div>
                        </div>
                        {open && <div className="nws-block-body"><BlockEditor b={b} set={p => setBlock(b.id, p)} token={token} toast={toast} settings={settings} fmtCtx={fmtCtx} /></div>}
                      </div>
                      <div className="nws-add-between">
                        <button type="button" onClick={() => setAddAt(addAt === i + 1 ? null : i + 1)}>＋ Add block</button>
                      </div>
                      {addAt === i + 1 && <BlockPalette onPick={t => addBlock(t, i + 1)} onClose={() => setAddAt(null)} />}
                    </div>
                  )
                })}
                {!blocks.length && (
                  <>
                    <div className="nws-add-between"><button type="button" onClick={() => setAddAt(0)}>＋ Add block</button></div>
                    {addAt === 0 && <BlockPalette onPick={t => addBlock(t, 0)} onClose={() => setAddAt(null)} />}
                  </>
                )}
              </div>
            </fieldset>
          )}

          {pane === 'audience' && <AudiencePicker audience={c.audience} onChange={a => setField('audience', a)} result={prev?.audience} ov={ov} disabled={!editable} />}
          {pane === 'checks' && <Checks checks={prev?.checks} bytes={prev?.bytes} tested={testedSinceEdit} testAt={c.test_sent_at} testTo={c.test_sent_to} />}
        </div>

        <div className="nws-ed-right">
          <div className="nws-prev-bar">
            <div className="nws-seg">
              <button type="button" className={device === 'desktop' ? 'active' : ''} onClick={() => setDevice('desktop')}>🖥 Computer</button>
              <button type="button" className={device === 'phone' ? 'active' : ''} onClick={() => setDevice('phone')}>📱 Phone</button>
            </div>
            <label className="nws-check"><input type="checkbox" checked={showText} onChange={e => setShowText(e.target.checked)} /> Plain-text version</label>
          </div>
          <div className="nws-inbox-row" aria-label="How it looks in the inbox">
            <span className="nws-inbox-from">{settings.fromName || settings.storeName}</span>
            <span className="nws-inbox-sub"><b>{prev?.subject || c.subject || 'No subject'}</b> <span className="rcp-muted">— {prev?.preheader || c.preheader || '…'}</span></span>
          </div>
          {showText
            ? <pre className="nws-text-prev">{prev?.text || ''}</pre>
            : <div className={`nws-frame-wrap is-${device}`}><iframe title="Email preview" className="nws-frame" srcDoc={prev?.html || '<p style="font-family:sans-serif;color:#888;padding:20px">Loading preview…</p>'} sandbox="allow-same-origin" /></div>}
          <p className="rcp-muted rcp-small">Preview shows “Maria” as the first name and 250 points. Links don’t open here.</p>
        </div>
      </div>

      {testOpen && <TestDialog token={token} session={session} c={c} ov={ov} toast={toast} onClose={() => setTestOpen(false)} onOwner={camp => setC(x => ({ ...x, ...ownerFields(camp) }))} onDone={camp => setC(x => ({ ...x, test_sent_at: camp.test_sent_at, test_sent_to: camp.test_sent_to }))} />}
      {sendOpen && <SendDialog token={token} c={c} ov={ov} prev={prev} tested={testedSinceEdit} toast={toast} onClose={() => setSendOpen(false)} onTest={() => { setSendOpen(false); setTestOpen(true) }} onOwner={camp => setC(x => ({ ...x, ...ownerFields(camp) }))}
        onDone={camp => { setSendOpen(false); if (camp.status === 'scheduled') { setC(x => ({ ...x, status: 'scheduled', scheduled_at: camp.scheduled_at })); toast?.success?.(`Scheduled for ${when(camp.scheduled_at)}`) } else onSent(camp.id) }} />}
      {tplOpen && <TemplateDialog token={token} c={c} toast={toast} onClose={() => setTplOpen(false)} />}
    </div>
  )
}

function blockSummary(b) {
  const cut = s => (s && s.length > 48 ? `${s.slice(0, 48)}…` : s || '')
  switch (b.type) {
    case 'header': return b.tagline || (b.hideNav ? 'Logo only' : 'Logo + menu links')
    case 'banner': return cut(b.text)
    case 'hero': return cut(b.headline)
    case 'coupon': return cut(`${b.amount || ''} ${b.headline || ''}`) + (b.code ? ` · code ${b.code}` : '')
    case 'text': return cut(b.heading || (b.body || '').replace(/\n/g, ' '))
    case 'products': return `${(b.items || []).length} product${(b.items || []).length === 1 ? '' : 's'}${b.heading ? ` · ${cut(b.heading)}` : ''}`
    case 'tiles': return `${(b.items || []).length} tiles${b.heading ? ` · ${cut(b.heading)}` : ''}`
    case 'image': return b.image ? cut(b.alt || 'Picture') : 'No picture yet'
    case 'button': return cut(b.text)
    case 'feedback': return cut(b.question)
    case 'wallet': return cut(b.heading) || 'Add to Apple / Google Wallet'
    case 'spacer': return `${b.size || 24}px`
    case 'fineprint': return cut(b.text)
    default: return BLOCK_TYPES[b.type]?.hint || ''
  }
}

function BlockPalette({ onPick, onClose }) {
  return (
    <div className="nws-palette">
      {Object.entries(BLOCK_TYPES).map(([t, T]) => (
        <button key={t} type="button" onClick={() => onPick(t)}><span>{T.icon}</span><b>{T.label}</b><small>{T.hint}</small></button>
      ))}
      <button type="button" className="nws-palette-close" onClick={onClose}>Cancel</button>
    </div>
  )
}

function TagButtons({ onAdd }) {
  return (
    <div className="nws-tags">
      {FIELD_TAGS.map(t => <button key={t.tag} type="button" onClick={() => onAdd(t.tag)} title={`Adds ${t.tag}`}>＋ {t.label}</button>)}
    </div>
  )
}

function ColorField({ label, value, onChange }) {
  return (
    <label className="nws-color">
      <span>{label}</span>
      <span className="nws-color-row"><input type="color" value={value || '#ffffff'} onChange={e => onChange(e.target.value)} /><code>{value}</code></span>
    </label>
  )
}

function F({ label, hint, children, wide }) {
  return <div className={`nws-field ${wide ? 'is-wide' : ''}`}><label>{label}{hint && <small className="rcp-muted"> {hint}</small>}</label>{children}</div>
}

function LinkInput({ value, onChange, fmtCtx, settings }) {
  const quick = [
    fmtCtx.shopUrl && ['Online shop', fmtCtx.shopUrl],
    settings.websiteUrl && ['Website', settings.websiteUrl],
    fmtCtx.mapsUrl && ['Directions', fmtCtx.mapsUrl],
    settings.phone && ['Call store', `tel:${settings.phone.replace(/[^\d+]/g, '')}`],
  ].filter(Boolean)
  return (
    <>
      <input value={value || ''} onChange={e => onChange(e.target.value)} placeholder="https://…" inputMode="url" />
      {quick.length > 0 && <div className="nws-tags">{quick.map(([l, u]) => <button key={l} type="button" className={value === u ? 'on' : ''} onClick={() => onChange(u)}>{l}</button>)}</div>}
    </>
  )
}

function ImageField({ value, onChange, token, toast, upc, label = 'Picture' }) {
  const [busy, setBusy] = useState(false)
  const inputRef = useRef(null)
  async function pick(e) {
    const f = e.target.files?.[0]
    e.target.value = ''
    if (!f) return
    setBusy(true)
    try {
      const data = await shrinkImage(f)
      const r = await uploadNewsletterImage(token, data, upc)
      if (!r.ok) throw new Error(r.error)
      onChange(r.token)
    } catch (err) { toast?.error?.(err.message) }
    setBusy(false)
  }
  return (
    <div className="nws-img-field">
      {value ? <img src={newsletterImageUrl(value)} alt="" /> : <div className="nws-img-empty">No picture</div>}
      <div className="nws-img-actions">
        <button type="button" className="rcp-btn" onClick={() => inputRef.current?.click()} disabled={busy}>{busy ? 'Uploading…' : value ? `Change ${label.toLowerCase()}` : `Add ${label.toLowerCase()}`}</button>
        {value && <button type="button" className="rcp-link" onClick={() => onChange('')}>Remove</button>}
        <input ref={inputRef} type="file" accept="image/*" hidden onChange={pick} />
      </div>
    </div>
  )
}

function BlockEditor({ b, set, token, toast, settings, fmtCtx }) {
  const txt = (k, label, props = {}) => <F label={label} hint={props.hint}><input value={b[k] ?? ''} onChange={e => set({ [k]: e.target.value })} placeholder={props.placeholder} maxLength={props.max || 300} /></F>
  const area = (k, label, props = {}) => (
    <F label={label} hint={props.hint} wide>
      <textarea value={b[k] ?? ''} onChange={e => set({ [k]: e.target.value })} rows={props.rows || 4} placeholder={props.placeholder} />
      {props.tags && <TagButtons onAdd={t => set({ [k]: `${b[k] || ''}${t}` })} />}
    </F>
  )
  const link = (k, label = 'Button link') => <F label={label}><LinkInput value={b[k]} onChange={v => set({ [k]: v })} fmtCtx={fmtCtx} settings={settings} /></F>
  switch (b.type) {
    case 'header':
      return (
        <>
          {txt('tagline', 'Line under the logo', { placeholder: 'e.g. Fresh food, fair prices' })}
          <label className="nws-check"><input type="checkbox" checked={!b.hideLogo} onChange={e => set({ hideLogo: !e.target.checked })} /> Show the store logo</label>
          <label className="nws-check"><input type="checkbox" checked={!b.hideNav} onChange={e => set({ hideNav: !e.target.checked })} /> Show the menu links ({(settings.navLinks || []).length ? settings.navLinks.map(l => l.label).join(' · ') : 'none set — add them in Settings'})</label>
        </>
      )
    case 'banner':
      return (<>{txt('text', 'Text', { max: 200, placeholder: 'Sale ends Sunday!' })}{link('url', 'Link (optional)')}<ColorField label="Color" value={b.bg || settings.accentColor} onChange={v => set({ bg: v })} /></>)
    case 'hero':
      return (
        <>
          <ImageField value={b.image} onChange={v => set({ image: v })} token={token} toast={toast} label="Picture" />
          {b.image && txt('imageAlt', 'Picture description', { hint: 'shown when pictures are off' })}
          {txt('eyebrow', 'Small line above', { placeholder: 'This week only' })}
          {txt('headline', 'Headline', { max: 160 })}
          {area('text', 'Text', { rows: 3, tags: true })}
          <div className="nws-row2">{txt('buttonText', 'Button text', { placeholder: 'Shop the deals' })}<ColorField label="Background" value={b.bg || '#ffffff'} onChange={v => set({ bg: v })} /></div>
          {link('buttonUrl')}
          <F label="Line up"><select value={b.align || 'center'} onChange={e => set({ align: e.target.value })}><option value="center">Center</option><option value="left">Left</option></select></F>
        </>
      )
    case 'coupon':
      return (
        <>
          <div className="nws-row2">{txt('amount', 'Offer', { placeholder: '$5 OFF / 10% OFF / FREE' })}{txt('code', 'Code (optional)', { placeholder: 'SAVE5', max: 30 })}</div>
          {txt('headline', 'What it’s for', { placeholder: 'your order of $40 or more' })}
          {txt('details', 'More details', { placeholder: 'In store or online' })}
          {txt('instore', 'How to use it', { placeholder: 'Show this email at the register.' })}
          <F label="Ends on"><input type="date" value={b.expires || ''} onChange={e => set({ expires: e.target.value })} /></F>
          <div className="nws-row2">{txt('buttonText', 'Button text (optional)')}</div>
          {link('buttonUrl')}
          <p className="rcp-muted rcp-small">Make sure the code or discount is set up in Markt POS / the cashiers know about it before sending.</p>
        </>
      )
    case 'text':
      return (<>{txt('heading', 'Heading (optional)', { max: 160 })}{area('body', 'Text', { rows: 7, tags: true, hint: '**bold**, *italic*, [link text](https://…), lines starting with - become a list' })}<F label="Line up"><select value={b.align || 'left'} onChange={e => set({ align: e.target.value })}><option value="left">Left</option><option value="center">Center</option></select></F></>)
    case 'products':
      return <ProductsEditor b={b} set={set} token={token} toast={toast} settings={settings} fmtCtx={fmtCtx} />
    case 'tiles':
      return <TilesEditor b={b} set={set} fmtCtx={fmtCtx} settings={settings} />
    case 'image':
      return (<><ImageField value={b.image} onChange={v => set({ image: v })} token={token} toast={toast} />{txt('alt', 'Picture description', { hint: 'shown when pictures are off — required' })}{link('url', 'Link (optional)')}{txt('caption', 'Caption (optional)')}</>)
    case 'button':
      return (<>{txt('text', 'Button text', { max: 60 })}{link('url', 'Link')}<div className="nws-row2"><F label="Line up"><select value={b.align || 'center'} onChange={e => set({ align: e.target.value })}><option value="center">Center</option><option value="left">Left</option></select></F><ColorField label="Color" value={b.color || settings.brandColor} onChange={v => set({ color: v })} /></div></>)
    case 'feedback':
      return (
        <>
          {txt('heading', 'Heading (optional)')}
          {area('question', 'Question', { rows: 2, tags: true })}
          <F label="Look"><select value={b.style || 'stars'} onChange={e => set({ style: e.target.value })}><option value="stars">★ Stars 1–5</option><option value="numbers">Numbers 1–5</option><option value="faces">😞 … 😍 Faces</option></select></F>
          <div className="nws-row2">{txt('lowLabel', 'Label under 1')}{txt('highLabel', 'Label under 5')}</div>
          {area('note', 'Small note (optional)', { rows: 2 })}
          <p className="rcp-muted rcp-small">One tap records the rating; they can add a comment after. Results show in the email’s report.</p>
        </>
      )
    case 'wallet':
      return (
        <>
          {txt('heading', 'Heading')}
          {area('text', 'Text', { rows: 2, tags: true })}
          <p className="rcp-muted rcp-small">Each customer gets their own <b>Add to Apple Wallet</b> / <b>Add to Google Wallet</b> buttons for their Markt POS loyalty card. Customers without a POS card number (website sign-ups) don’t see this block. Set the card up in Customers → Wallet card.</p>
        </>
      )
    case 'social':
      return (<>{txt('heading', 'Heading')}<p className="rcp-muted rcp-small">Links come from Newsletter → Settings ({Object.entries(settings.socials || {}).filter(([, v]) => v).map(([k]) => k).join(', ') || 'none set yet — the block stays hidden until you add one'}).</p></>)
    case 'spacer':
      return <F label="Height"><select value={b.size || 24} onChange={e => set({ size: Number(e.target.value) })}>{[12, 24, 40, 60].map(n => <option key={n} value={n}>{n}px</option>)}</select></F>
    case 'fineprint':
      return area('text', 'Fine print', { rows: 4, hint: 'offer rules, dates, limits' })
    default:
      return <p className="rcp-muted rcp-small">Nothing to set for this block.</p>
  }
}

function ProductsEditor({ b, set, token, toast, settings, fmtCtx }) {
  const items = b.items || []
  const [q, setQ] = useState('')
  const [results, setResults] = useState([])
  const [searching, setSearching] = useState(false)
  const [dropsOpen, setDropsOpen] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const itemsRef = useRef(items)
  itemsRef.current = items
  useEffect(() => {
    if (q.trim().length < 2) { setResults([]); return }
    let live = true
    setSearching(true)
    const t = setTimeout(async () => {
      const r = await searchNewsletterProducts(token, q.trim())
      if (live) { setSearching(false); setResults(r.ok ? r.items : []) }
    }, 300)
    return () => { live = false; clearTimeout(t) }
  }, [q, token])
  const setItems = fn => set({ items: fn(items) })
  const setItem = (id, patch) => setItems(xs => xs.map(x => (x.id === id ? { ...x, ...patch } : x)))
  function add(p) {
    setItems(xs => [...xs, dropToItem({ ...p, kind: p.on_sale ? 'sale' : '', was: p.on_sale ? p.normal_price : '' })])
    setQ('')
    setResults([])
    if (!p.image) {
      fillNewsletterShopPhotos(token, [p.upc], found => {
        if (!found[p.upc]) return
        itemsRef.current = itemsRef.current.map(x => (x.upc === p.upc && !x.image ? { ...x, image: found[p.upc] } : x))
        set({ items: itemsRef.current })
      })
    }
  }
  async function refresh() {
    const upcs = items.map(i => i.upc).filter(Boolean)
    if (!upcs.length) return
    setRefreshing(true)
    const r = await fetchNewsletterProductsByUpc(token, upcs)
    setRefreshing(false)
    if (!r.ok) { toast?.error?.(r.error); return }
    const by = Object.fromEntries(r.items.map(p => [p.upc, p]))
    let changed = 0
    setItems(xs => xs.map(x => {
      const p = by[x.upc]
      if (!p || p.price == null || Math.abs(p.price - Number(x.price)) < 0.005) return x
      changed++
      return { ...x, price: p.price, wasPrice: p.on_sale ? p.normal_price : x.wasPrice }
    }))
    toast?.success?.(changed ? `Updated ${changed} price${changed === 1 ? '' : 's'} from Markt POS` : 'All prices already match Markt POS')
  }
  return (
    <>
      <div className="nws-row2">
        <F label="Heading"><input value={b.heading || ''} onChange={e => set({ heading: e.target.value })} /></F>
        <F label="Per row"><select value={b.columns || 2} onChange={e => set({ columns: Number(e.target.value) })}><option value={1}>1 (big)</option><option value={2}>2</option><option value={3}>3</option></select></F>
      </div>
      <F label="Line under heading (optional)"><input value={b.subheading || ''} onChange={e => set({ subheading: e.target.value })} /></F>

      <div className="nws-prod-search">
        <input value={q} onChange={e => setQ(e.target.value)} placeholder="Add a product — type a name or scan / type a UPC" aria-label="Search products" />
        {searching && <span className="rcp-muted rcp-small">Searching…</span>}
        {results.length > 0 && (
          <div className="nws-results">
            {results.map(p => (
              <button key={p.upc} type="button" onClick={() => add(p)}>
                {p.image ? <img src={newsletterImageUrl(p.image)} alt="" /> : <span className="nws-thumb-empty">🛒</span>}
                <span><b>{p.name}</b><small>{p.upc}{p.size ? ` · ${p.size}` : ''}{p.qoh != null ? ` · ${p.qoh} on hand` : ''}</small></span>
                <span className="nws-res-price">{money(p.price)}{p.unit}{p.on_sale && <small>sale · was {money(p.normal_price)}</small>}</span>
              </button>
            ))}
          </div>
        )}
      </div>
      <div className="nws-tags">
        <button type="button" onClick={() => setDropsOpen(true)}>⬇ Add from price drops</button>
        {items.some(i => i.upc) && <button type="button" onClick={refresh} disabled={refreshing}>{refreshing ? 'Checking…' : '↻ Match prices to Markt POS'}</button>}
        <button type="button" onClick={() => setItems(xs => [...xs, { id: newId(), name: 'New product', price: '', wasPrice: '', unit: '', badge: '', image: '', size: '', note: '', url: '' }])}>＋ Product not in Inventory</button>
      </div>

      <div className="nws-items">
        {items.map((it, i) => (
          <div key={it.id || i} className="nws-item">
            <ImageField value={it.image} onChange={v => setItem(it.id, { image: v })} token={token} toast={toast} upc={it.upc} label="Photo" />
            <div className="nws-item-fields">
              <div className="nws-row2"><F label="Name"><input value={it.name || ''} onChange={e => setItem(it.id, { name: e.target.value })} /></F><F label="Size"><input value={it.size || ''} onChange={e => setItem(it.id, { size: e.target.value })} placeholder="1 lb / 400g" /></F></div>
              <div className="nws-row4">
                <F label="Price"><input type="number" step="0.01" min="0" value={it.price ?? ''} onChange={e => setItem(it.id, { price: e.target.value === '' ? '' : Number(e.target.value) })} /></F>
                <F label="Was"><input type="number" step="0.01" min="0" value={it.wasPrice ?? ''} onChange={e => setItem(it.id, { wasPrice: e.target.value === '' ? '' : Number(e.target.value) })} placeholder="—" /></F>
                <F label="Per"><select value={it.unit || ''} onChange={e => setItem(it.id, { unit: e.target.value })}><option value="">each</option><option value="/lb">/lb</option><option value="/kg">/kg</option><option value="/pk">/pack</option></select></F>
                <F label="Badge"><select value={it.badge || ''} onChange={e => setItem(it.id, { badge: e.target.value })}>{BADGES.map(x => <option key={x} value={x}>{x || 'None'}</option>)}</select></F>
              </div>
              <div className="nws-row2"><F label="Small note"><input value={it.note || ''} onChange={e => setItem(it.id, { note: e.target.value })} placeholder="Limit 2 · Sale ends Sun" /></F><F label="Link (optional)"><input value={it.url || ''} onChange={e => setItem(it.id, { url: e.target.value })} placeholder="https://…" /></F></div>
              {it.upc && <small className="rcp-muted">UPC {it.upc}</small>}
            </div>
            <div className="nws-item-tools">
              <button type="button" disabled={i === 0} onClick={() => setItems(xs => { const n = [...xs]; [n[i - 1], n[i]] = [n[i], n[i - 1]]; return n })} title="Move up">↑</button>
              <button type="button" disabled={i === items.length - 1} onClick={() => setItems(xs => { const n = [...xs]; [n[i + 1], n[i]] = [n[i], n[i + 1]]; return n })} title="Move down">↓</button>
              <button type="button" onClick={() => setItems(xs => xs.filter(x => x.id !== it.id))} title="Remove">✕</button>
            </div>
          </div>
        ))}
        {!items.length && <div className="rcp-muted rcp-small">No products yet — search above or add from price drops.</div>}
      </div>
      <label className="nws-check"><input type="checkbox" checked={!b.hideSavings} onChange={e => set({ hideSavings: !e.target.checked })} /> Show “Save $X (Y%)” when there’s a was-price</label>
      <div className="nws-row2"><F label="Button under the products (optional)"><input value={b.buttonText || ''} onChange={e => set({ buttonText: e.target.value })} placeholder="Shop all deals" /></F></div>
      <F label="Button link"><LinkInput value={b.buttonUrl} onChange={v => set({ buttonUrl: v })} fmtCtx={fmtCtx} settings={settings} /></F>
      {dropsOpen && (
        <Modal title="Add from price drops" onClose={() => setDropsOpen(false)} wide>
          <PriceDrops token={token} toast={toast} canEdit picking onCreate={picked => { setItems(xs => [...xs, ...picked]); setDropsOpen(false) }} />
        </Modal>
      )}
    </>
  )
}

function TilesEditor({ b, set, fmtCtx, settings }) {
  const items = b.items || []
  const setItems = fn => set({ items: fn(items) })
  return (
    <>
      <div className="nws-row2">
        <F label="Heading"><input value={b.heading || ''} onChange={e => set({ heading: e.target.value })} /></F>
        <F label="Per row"><select value={b.columns || 2} onChange={e => set({ columns: Number(e.target.value) })}><option value={2}>2</option><option value={3}>3</option><option value={4}>4</option></select></F>
      </div>
      <div className="nws-tags">
        <button type="button" onClick={() => set({ items: PRICE_TILES(fmtCtx.shopUrl), heading: b.heading || 'Shop by price' })}>Use price ranges</button>
        <button type="button" onClick={() => set({ items: DEPT_TILES(fmtCtx.shopUrl), heading: b.heading || 'Shop by department' })}>Use departments</button>
        <button type="button" onClick={() => setItems(xs => [...xs, { label: 'New tile', sub: '', url: fmtCtx.shopUrl, bg: '#e8f2ea' }])}>＋ Tile</button>
      </div>
      <div className="nws-items">
        {items.map((it, i) => (
          <div key={i} className="nws-tile-row">
            <input value={it.label || ''} onChange={e => setItems(xs => xs.map((x, j) => (j === i ? { ...x, label: e.target.value } : x)))} placeholder="$10 & under" aria-label="Tile text" />
            <input value={it.sub || ''} onChange={e => setItems(xs => xs.map((x, j) => (j === i ? { ...x, sub: e.target.value } : x)))} placeholder="Small line" aria-label="Small line" />
            <input value={it.url || ''} onChange={e => setItems(xs => xs.map((x, j) => (j === i ? { ...x, url: e.target.value } : x)))} placeholder={settings.shopUrl || 'https://…'} aria-label="Link" />
            <input type="color" value={it.bg || '#e8f2ea'} onChange={e => setItems(xs => xs.map((x, j) => (j === i ? { ...x, bg: e.target.value } : x)))} aria-label="Color" />
            <button type="button" onClick={() => setItems(xs => xs.filter((_, j) => j !== i))} title="Remove">✕</button>
          </div>
        ))}
      </div>
      {!fmtCtx.shopUrl && <p className="rcp-muted rcp-small">Tip: add your online shop link in Settings so tiles and buttons link there automatically.</p>}
    </>
  )
}

function AudiencePicker({ audience, onChange, result, ov, disabled }) {
  const a = { segment: 'all', days: 30, month: new Date().getMonth() + 1, percent: 20, minPoints: 100, excludeRecentDays: 0, ...(audience || {}) }
  const seg = SEGMENTS.find(s => s.id === a.segment) || SEGMENTS[0]
  const set = patch => onChange({ ...a, ...patch })
  const cap = ov?.dailyCap || 300
  const days = result ? Math.max(1, Math.ceil(result.count / cap)) : null
  return (
    <fieldset className="nws-fs" disabled={disabled}>
      <div className="nws-segs">
        {SEGMENTS.map(s => (
          <label key={s.id} className={`nws-seg-opt ${a.segment === s.id ? 'active' : ''}`}>
            <input type="radio" name="nws-seg" checked={a.segment === s.id} onChange={() => set({ segment: s.id, days: s.id === 'lapsed' ? 60 : a.days })} />
            <span><b>{s.label}</b><small>{s.hint}</small></span>
          </label>
        ))}
      </div>
      <div className="nws-row2">
        {seg.days && <F label="Days"><select value={a.days} onChange={e => set({ days: Number(e.target.value) })}>{[7, 14, 30, 60, 90, 180, 365].map(n => <option key={n} value={n}>{n} days</option>)}</select></F>}
        {seg.percent && <F label="Top"><select value={a.percent} onChange={e => set({ percent: Number(e.target.value) })}>{[5, 10, 20, 30, 50].map(n => <option key={n} value={n}>{n}%</option>)}</select></F>}
        {seg.points && <F label="At least"><input type="number" min="0" value={a.minPoints} onChange={e => set({ minPoints: Number(e.target.value) })} /></F>}
        {seg.month && <F label="Month"><select value={a.month} onChange={e => set({ month: Number(e.target.value) })}>{Array.from({ length: 12 }, (_, i) => <option key={i + 1} value={i + 1}>{new Date(2000, i, 1).toLocaleString('en-US', { month: 'long' })}</option>)}</select></F>}
        <F label="Skip people emailed in the last"><select value={a.excludeRecentDays} onChange={e => set({ excludeRecentDays: Number(e.target.value) })}>{[[0, 'Don’t skip anyone'], [2, '2 days'], [3, '3 days'], [7, '7 days'], [14, '14 days']].map(([n, l]) => <option key={n} value={n}>{l}</option>)}</select></F>
      </div>
      {result ? (
        <div className="nws-aud-result">
          <b>{result.count.toLocaleString()}</b> customer{result.count === 1 ? '' : 's'} will get this email.
          <div className="rcp-muted rcp-small">{result.note}</div>
          {result.sample?.length > 0 && <div className="rcp-small nws-sample">e.g. {result.sample.join(', ')}{result.count > result.sample.length ? '…' : ''}</div>}
          {result.count > 0 && <div className="rcp-small">At {cap.toLocaleString()} emails a day this takes {days === 1 ? 'less than a day' : `about ${days} days`} to finish.</div>}
        </div>
      ) : <div className="rcp-muted">Counting…</div>}
      <p className="rcp-muted rcp-small">Unsubscribed, bounced and not-yet-confirmed addresses are always left out.</p>
    </fieldset>
  )
}

function Checks({ checks, bytes, tested, testAt, testTo }) {
  if (!checks) return <div className="rcp-muted">Checking…</div>
  const icon = { error: '⛔', warn: '⚠️', tip: '💡' }
  return (
    <div className="nws-checks">
      <div className={`nws-check-row ${tested ? 'is-ok' : 'is-warn'}`}>{tested ? '✅' : '⚠️'} {tested ? `Test sent ${ago(testAt)} to ${testTo}` : testAt ? 'Changed since the last test — send another test and open it on your phone.' : 'Send yourself a test and open it on your phone before sending.'}</div>
      {checks.length === 0 && <div className="nws-check-row is-ok">✅ Looks good — subject, preview text, address, unsubscribe link and button are all there.</div>}
      {checks.map((x, i) => <div key={i} className={`nws-check-row is-${x.level}`}>{icon[x.level]} {x.text}</div>)}
      {bytes > 90000 && <div className="nws-check-row is-warn">⚠️ The email is {Math.round(bytes / 1024)} KB of code — Gmail cuts emails over ~100 KB. Remove some blocks.</div>}
      <div className="nws-check-row is-ok">✅ Every email gets the store address, why they get it, and a one-click unsubscribe link (also in the email header for Gmail / Yahoo).</div>
    </div>
  )
}

const ownerFields = k => ({ owner_id: k.owner_id, owner_name: k.owner_name, owner_set_by: k.owner_set_by, owner_set_at: k.owner_set_at, hold_note: k.hold_note })

function TestDialog({ token, session, c, ov, toast, onClose, onDone, onOwner }) {
  const defaults = [...(ov?.settings?.testEmails || []), session?.employee?.email].filter(Boolean)
  const [emails, setEmails] = useState([...new Set(defaults)].join(', '))
  const [busy, setBusy] = useState(false)
  const [results, setResults] = useState(null)
  async function send() {
    setBusy(true)
    const r = await newsletterCampaignAction(token, c.id, 'test', { emails })
    setBusy(false)
    if (!r.ok) { toast?.error?.(r.error); return }
    setResults(r.results)
    onDone(r.campaign)
    if (r.results.every(x => x.ok)) toast?.success?.('Test sent — check your inbox (and Promotions / spam)')
  }
  return (
    <Modal title="Send a test email" onClose={onClose}
      footer={<><button type="button" className="rcp-btn" onClick={onClose}>Close</button><button type="button" className="rcp-btn rcp-btn-primary" onClick={send} disabled={busy || !emails.trim() || !c.owner_id}>{busy ? 'Sending…' : 'Send test'}</button></>}>
      <OwnerPicker token={token} c={c} ov={ov} toast={toast} onChange={onOwner} />
      <F label="Send to" hint="up to 5 addresses, separated by commas"><input value={emails} onChange={e => setEmails(e.target.value)} placeholder="you@example.com" /></F>
      <p className="rcp-muted rcp-small">The subject starts with [TEST]. If an address is on the customer list, their real name and points fill in. Open it on a phone and in Gmail to check how it looks.</p>
      {results && <div className="nws-checks">{results.map(r => <div key={r.email} className={`nws-check-row ${r.ok ? 'is-ok' : 'is-error'}`}>{r.ok ? '✅' : '⛔'} {r.email}{r.ok ? ' — sent' : ` — ${r.error}`}</div>)}</div>}
    </Modal>
  )
}

function SendDialog({ token, c, ov, prev, tested, toast, onClose, onTest, onDone, onOwner }) {
  const [when_, setWhen] = useState('now')
  const [at, setAt] = useState(() => { const d = new Date(Date.now() + 3600e3); d.setMinutes(0, 0, 0); return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16) })
  const [ok, setOk] = useState(false)
  const [busy, setBusy] = useState(false)
  const errors = (prev?.checks || []).filter(x => x.level === 'error')
  const warns = (prev?.checks || []).filter(x => x.level === 'warn')
  const count = prev?.audience?.count ?? 0
  const cap = ov?.dailyCap || 300
  async function go() {
    setBusy(true)
    const r = await newsletterCampaignAction(token, c.id, 'send', when_ === 'schedule' ? { when: 'schedule', at: new Date(at).toISOString() } : { when: 'now' })
    setBusy(false)
    if (!r.ok) { toast?.error?.(r.error); return }
    onDone(r.campaign)
  }
  return (
    <Modal title="Send to customers" onClose={onClose}
      footer={<><button type="button" className="rcp-btn" onClick={onClose}>Cancel</button>
        <button type="button" className="rcp-btn rcp-btn-primary" disabled={busy || errors.length > 0 || !ok || !count || !c.owner_id} onClick={go}>{busy ? 'Starting…' : when_ === 'schedule' ? `Schedule for ${count.toLocaleString()} customers` : `Send to ${count.toLocaleString()} customers`}</button></>}>
      <OwnerPicker token={token} c={c} ov={ov} toast={toast} onChange={onOwner} />
      <div className="nws-send-sum">
        <div><span className="rcp-muted">Subject</span><b>{c.subject || '—'}</b></div>
        <div><span className="rcp-muted">Who</span><b>{SEGMENTS.find(s => s.id === c.audience?.segment)?.label || 'Everyone'} — {count.toLocaleString()} customers</b></div>
        <div><span className="rcp-muted">Speed</span><b>{cap.toLocaleString()} a day, {ov?.batchSize || 20} at a time — {Math.ceil(count / cap) <= 1 ? 'done today' : `about ${Math.ceil(count / cap)} days`}</b></div>
      </div>
      {errors.length > 0 && <div className="nws-checks">{errors.map((x, i) => <div key={i} className="nws-check-row is-error">⛔ {x.text}</div>)}</div>}
      {warns.length > 0 && <details className="nws-warn-details"><summary>{warns.length} thing{warns.length === 1 ? '' : 's'} to double-check</summary>{warns.map((x, i) => <div key={i} className="nws-check-row is-warn">⚠️ {x.text}</div>)}</details>}
      {!tested && <div className="nws-check-row is-warn">⚠️ No test since your last change. <button type="button" className="rcp-link" onClick={onTest}>Send a test first</button></div>}
      <div className="nws-seg nws-when">
        <button type="button" className={when_ === 'now' ? 'active' : ''} onClick={() => setWhen('now')}>Send now</button>
        <button type="button" className={when_ === 'schedule' ? 'active' : ''} onClick={() => setWhen('schedule')}>Schedule</button>
      </div>
      {when_ === 'schedule' && <F label="Send at"><input type="datetime-local" value={at} onChange={e => setAt(e.target.value)} /></F>}
      <p className="rcp-muted rcp-small">Tip: Tuesday–Thursday mornings and Saturday mornings usually get the most opens for grocery deals. You can pause or cancel while it’s sending.</p>
      <label className="nws-check"><input type="checkbox" checked={ok} onChange={e => setOk(e.target.checked)} /> I checked the test email — prices, dates and the coupon code are right.</label>
    </Modal>
  )
}

function TemplateDialog({ token, c, toast, onClose }) {
  const [name, setName] = useState(c.name)
  const [busy, setBusy] = useState(false)
  async function save() {
    setBusy(true)
    const r = await saveNewsletterTemplate(token, { name, format: c.format, subject: c.subject, preheader: c.preheader, design: c.design })
    setBusy(false)
    if (!r.ok) { toast?.error?.(r.error); return }
    toast?.success?.('Saved — it shows under “Your saved templates” when you start a new email')
    onClose()
  }
  return (
    <Modal title="Save as template" onClose={onClose} footer={<><button type="button" className="rcp-btn" onClick={onClose}>Cancel</button><button type="button" className="rcp-btn rcp-btn-primary" onClick={save} disabled={busy || !name.trim()}>{busy ? 'Saving…' : 'Save template'}</button></>}>
      <F label="Template name"><input value={name} onChange={e => setName(e.target.value)} maxLength={160} /></F>
      <p className="rcp-muted rcp-small">Saves the subject, preview text, colors and all blocks (with products and pictures) so you can start the next email from it.</p>
    </Modal>
  )
}

// ─────────────────────────────────────────────────────────── report
function CampaignReport({ token, id, ov, toast, onClose, onEdit, onCopy }) {
  const [d, setD] = useState(null)
  const [status, setStatus] = useState('')
  const [rows, setRows] = useState([])
  const [prevHtml, setPrevHtml] = useState(null)
  const [busy, setBusy] = useState(false)
  const { confirm, confirmModal } = useConfirm()
  const load = useCallback(async (offset = 0) => {
    const r = await fetchNewsletterReport(token, id, { status, offset })
    if (!r.ok) { toast?.error?.(r.error); return }
    setD(r)
    setRows(x => (offset ? [...x, ...r.recipients] : r.recipients))
  }, [token, id, status, toast])
  useEffect(() => { load(0) }, [load])
  useEffect(() => {
    if (!d || !['sending', 'scheduled'].includes(d.campaign.status)) return
    const t = setInterval(() => load(0), 10000)
    return () => clearInterval(t)
  }, [d, load])

  async function act(a) {
    if (a === 'cancel' && !await confirm('Stop sending? Customers who haven’t gotten it yet won’t get it. This can’t be undone.', { confirmLabel: 'Stop sending', danger: true })) return
    setBusy(true)
    const r = await newsletterCampaignAction(token, id, a)
    setBusy(false)
    if (!r.ok) { toast?.error?.(r.error); return }
    load(0)
  }
  async function copy() {
    const r = await newsletterCampaignAction(token, id, 'duplicate')
    if (!r.ok) { toast?.error?.(r.error); return }
    onCopy(r.campaign.id)
  }
  async function showEmail() {
    const k = d.campaign
    const r = await previewNewsletter(token, { subject: k.subject, preheader: k.preheader, design: k.design, base: newsletterApiBase() })
    if (r.ok) setPrevHtml(r.html)
  }

  if (!d) return <div className="rcp-loading"><span className="rcp-spinner" aria-hidden="true" /> Loading results…</div>
  const k = d.campaign
  const sent = k.sent || 0
  const done = sent + (k.failed || 0) + (k.skipped || 0)
  const fb = d.feedback
  const canSend = ov?.can?.send
  return (
    <div className="rcp-page nws-page">
      <div className="nws-ed-bar">
        <button type="button" className="rcp-btn" onClick={onClose}>← Emails</button>
        <h2 className="nws-rep-title">{k.name}</h2>
        <StatusPill status={k.status} />
        <div className="nws-ed-actions">
          <button type="button" className="rcp-btn" onClick={showEmail}>View email</button>
          {ov?.can?.edit && <button type="button" className="rcp-btn" onClick={copy}>Copy to new email</button>}
          {['draft', 'scheduled'].includes(k.status) && ov?.can?.edit && <button type="button" className="rcp-btn" onClick={() => onEdit(k.id)}>Edit</button>}
          {canSend && k.status === 'sending' && <button type="button" className="rcp-btn" disabled={busy} onClick={() => act('pause')}>⏸ Pause</button>}
          {canSend && k.status === 'paused' && <button type="button" className="rcp-btn rcp-btn-primary" disabled={busy} onClick={() => act('resume')}>▶ Resume</button>}
          {canSend && ['sending', 'paused', 'scheduled'].includes(k.status) && <button type="button" className="rcp-btn rf-delete-btn" disabled={busy} onClick={() => act('cancel')}>Stop sending</button>}
        </div>
      </div>
      <div className="rcp-muted rcp-small">“{k.subject}” · {SEGMENTS.find(s => s.id === k.audience?.segment)?.label || 'Everyone'}{k.started_at ? ` · started ${when(k.started_at)}${k.sent_by ? ` by ${k.sent_by}` : ''}` : ''}{k.finished_at ? ` · finished ${when(k.finished_at)}` : ''}{k.status === 'scheduled' ? ` · goes out ${when(k.scheduled_at)}` : ''}</div>
      {k.hold_note && <div className="nws-note nws-note-warn">⚠ {k.hold_note}</div>}
      <OwnerPicker token={token} c={k} ov={ov} toast={toast} onChange={() => load(0)} />

      {['sending', 'paused'].includes(k.status) && (
        <div className="nws-sending">
          <div className="nws-progress big"><div style={{ width: `${k.total ? Math.round((done / k.total) * 100) : 0}%` }} /></div>
          <div className="rcp-small">{done.toLocaleString()} of {k.total.toLocaleString()} done · {(k.queued || 0).toLocaleString()} waiting · sending {d.batchSize} at a time, up to {d.dailyCap.toLocaleString()} a day ({d.sent24.toLocaleString()} sent in the last 24 hours){k.status === 'paused' ? ' · PAUSED' : ''}</div>
        </div>
      )}

      <div className="nws-stats">
        <div><b>{(k.total || 0).toLocaleString()}</b><span>customers</span></div>
        <div><b>{sent.toLocaleString()}</b><span>delivered to the mail server</span></div>
        <div><b>{pct(k.opened || 0, sent)}</b><span>{(k.opened || 0).toLocaleString()} opened*</span></div>
        <div><b>{pct(k.clicked || 0, sent)}</b><span>{(k.clicked || 0).toLocaleString()} clicked</span></div>
        <div><b>{(k.unsubscribed || 0).toLocaleString()}</b><span>unsubscribed ({pct(k.unsubscribed || 0, sent)})</span></div>
        <div><b>{(k.failed || 0).toLocaleString()}</b><span>failed / bounced</span></div>
      </div>
      <p className="rcp-muted rcp-small">*Opens are rough — Apple Mail opens every email automatically and some apps block the counter. Clicks are the number to trust. Healthy: unsubscribes under 0.5%, bounces under 2%.</p>

      {fb.count > 0 && (
        <section className="nws-section">
          <h4 className="nws-h4">Feedback — {fb.average} ★ average from {fb.count} rating{fb.count === 1 ? '' : 's'}</h4>
          <div className="nws-fb-bars">
            {[5, 4, 3, 2, 1].map(n => <div key={n}><span>{n} ★</span><div className="nws-progress"><div style={{ width: `${fb.count ? (fb.dist[n] / fb.count) * 100 : 0}%` }} /></div><span>{fb.dist[n]}</span></div>)}
          </div>
          {fb.items.filter(f => f.comment).slice(0, 30).map((f, i) => <div key={i} className="nws-fb-comment"><b>{'★'.repeat(f.score)}</b> “{f.comment}” <span className="rcp-muted rcp-small">— {f.name || f.email}, {ago(f.at)}</span></div>)}
        </section>
      )}

      {d.links.length > 0 && (
        <section className="nws-section">
          <h4 className="nws-h4">What people clicked</h4>
          <table className="nws-table"><thead><tr><th>Link</th><th>People</th><th>Clicks</th></tr></thead>
            <tbody>{d.links.map(l => <tr key={l.url}><td className="nws-url">{l.url}</td><td>{l.people}</td><td>{l.clicks}</td></tr>)}</tbody></table>
        </section>
      )}

      <section className="nws-section">
        <h4 className="nws-h4">Customers</h4>
        <div className="exp-filter-row rcp-chips">
          {[['', 'All'], ['sent', 'Sent'], ['queued', 'Waiting'], ['opened', 'Opened'], ['clicked', 'Clicked'], ['unsubscribed', 'Unsubscribed'], ['failed', 'Failed'], ['skipped', 'Skipped']].map(([sv, l]) => (
            <button key={sv} type="button" className={`rcp-chip ${status === sv ? 'active' : ''}`} onClick={() => setStatus(sv)}>{l}</button>
          ))}
        </div>
        <table className="nws-table">
          <thead><tr><th>Customer</th><th>Status</th><th>Sent</th><th>Opened</th><th>Clicked</th></tr></thead>
          <tbody>
            {rows.map(r => (
              <tr key={r.id}>
                <td><b>{r.name || r.email}</b>{r.name && <div className="rcp-muted rcp-small">{r.email}</div>}</td>
                <td>{r.unsubscribed_at ? <span className="nws-pill is-canceled">Unsubscribed</span> : <span className={`nws-pill is-${r.status}`}>{{ sent: 'Sent', queued: 'Waiting', failed: 'Failed', skipped: 'Skipped' }[r.status] || r.status}</span>}{r.error && <div className="rcp-muted rcp-small">{r.error}</div>}</td>
                <td className="rcp-small">{when(r.sent_at)}</td>
                <td className="rcp-small">{r.opened_at ? `${when(r.opened_at)}${r.open_count > 1 ? ` (${r.open_count}×)` : ''}` : ''}</td>
                <td className="rcp-small">{r.clicked_at ? `${when(r.clicked_at)}${r.click_count > 1 ? ` (${r.click_count}×)` : ''}` : ''}</td>
              </tr>
            ))}
            {!rows.length && <tr><td colSpan={5} className="rcp-muted">Nobody here.</td></tr>}
          </tbody>
        </table>
        {rows.length < d.recipientsTotal && <div className="rcp-more-rows"><span className="rcp-muted">Showing {rows.length} of {d.recipientsTotal.toLocaleString()}</span><button type="button" className="rcp-btn" onClick={() => load(rows.length)}>Show more</button></div>}
      </section>
      {prevHtml && <Modal title="The email" onClose={() => setPrevHtml(null)} wide><div className="nws-frame-wrap is-desktop"><iframe title="Email" className="nws-frame" srcDoc={prevHtml} sandbox="allow-same-origin" /></div></Modal>}
      {confirmModal}
    </div>
  )
}

// ─────────────────────────────────────────────────────────── price drops
function PriceDrops({ token, toast, canEdit, onCreate, picking }) {
  const [days, setDays] = useState(30)
  const [kind, setKind] = useState('all')
  const [data, setData] = useState(null)
  const [sel, setSel] = useState({})
  const [photos, setPhotos] = useState({})
  const [fetching, setFetching] = useState(0)   // items still to look up on the online shop
  useEffect(() => {
    let live = true
    setData(null)
    setFetching(0)
    fetchNewsletterPriceDrops(token, days).then(async r => {
      if (!live) return
      if (!r.ok) { toast?.error?.(r.error); return }
      setData(r.items)
      if (!canEdit) return
      const missing = r.items.filter(i => !i.image).map(i => i.upc)
      if (!missing.length) return
      setFetching(missing.length)
      const error = await fillNewsletterShopPhotos(token, missing, (found, left) => {
        if (!live) return false
        setPhotos(p => ({ ...found, ...p }))   // a picture added by hand stays
        setFetching(left)
      })
      if (!live) return
      setFetching(0)
      if (error) toast?.error?.(error)
    })
    return () => { live = false }
  }, [token, days, toast, canEdit])
  const items = (data || []).filter(i => kind === 'all' || i.kind === kind)
  const chosen = (data || []).filter(i => sel[i.upc]).map(i => dropToItem({ ...i, image: photos[i.upc] ?? i.image }))
  const counts = { all: data?.length || 0, drop: (data || []).filter(i => i.kind === 'drop').length, sale: (data || []).filter(i => i.kind === 'sale').length }
  return (
    <div className="nws-drops">
      {!picking && <p className="rcp-muted" style={{ margin: 0 }}>Lower prices found by the Markt POS sync (Inventory → Price Changes) plus items on sale in Markt POS right now. Tick the ones to announce, then make a price drop email.</p>}
      <div className="exp-filter-row rcp-chips">
        {[['all', 'All'], ['drop', 'Price went down'], ['sale', 'On sale in POS']].map(([id, l]) => <button key={id} type="button" className={`rcp-chip ${kind === id ? 'active' : ''}`} onClick={() => setKind(id)}>{l}<span>{counts[id]}</span></button>)}
        <select value={days} onChange={e => setDays(Number(e.target.value))} aria-label="How far back">{[7, 14, 30, 60, 90, 180].map(n => <option key={n} value={n}>Drops in the last {n} days</option>)}</select>
      </div>
      {!data && <div className="rcp-loading"><span className="rcp-spinner" aria-hidden="true" /> Finding price drops…</div>}
      {fetching > 0 && <div className="rcp-muted rcp-small" role="status"><span className="rcp-spinner" aria-hidden="true" /> Getting pictures from the online shop… {fetching} to check</div>}
      {data && !items.length && <div className="nws-empty"><div className="nws-empty-emoji">🔎</div><p>No price drops or POS sale prices in this range. Lower a price in Markt POS (or set a sale price) and it shows up here after the next POS sync.</p></div>}
      {items.length > 0 && (
        <div className="nws-tags">
          <button type="button" onClick={() => setSel(Object.fromEntries(items.slice(0, 8).map(i => [i.upc, true])))}>Tick the top 8</button>
          <button type="button" onClick={() => setSel({})}>Clear</button>
        </div>
      )}
      <div className="nws-drop-grid">
        {items.map(i => (
          <div key={i.upc} className={`nws-drop ${sel[i.upc] ? 'is-on' : ''}`}>
            <input type="checkbox" checked={!!sel[i.upc]} onChange={e => setSel(x => ({ ...x, [i.upc]: e.target.checked }))} aria-label={`Pick ${i.name}`} />
            <div className="nws-drop-img">
              <ImageField value={photos[i.upc] ?? i.image} onChange={v => setPhotos(p => ({ ...p, [i.upc]: v }))} token={token} toast={toast} upc={i.upc} label="Photo" />
            </div>
            <div className="nws-drop-info" onClick={() => setSel(x => ({ ...x, [i.upc]: !x[i.upc] }))}>
              <span className={`nws-pill ${i.kind === 'drop' ? 'is-sending' : 'is-scheduled'}`}>{i.kind === 'drop' ? '⬇ Price drop' : 'Sale'}</span>
              <b>{i.name}</b>
              <small className="rcp-muted">{i.upc}{i.size ? ` · ${i.size}` : ''}{i.qoh != null ? ` · ${i.qoh} on hand` : ''}</small>
              <div className="nws-drop-price"><span className="nws-was">{money(i.was)}</span> → <b>{money(i.price)}{i.unit}</b> <span className="nws-save">−{i.pct}%</span></div>
              <small className="rcp-muted">{i.kind === 'drop' ? `Lowered ${ago(i.since)}` : i.starts_later ? `Sale starts ${fmtDay(i.since)}` : i.sale_ends ? `Sale ends ${fmtDay(i.sale_ends)}` : 'Sale, no end date'}{i.qoh != null && i.qoh <= 0 ? ' · ⚠ none on hand' : ''}</small>
            </div>
          </div>
        ))}
      </div>
      {canEdit && chosen.length > 0 && (
        <div className="nws-sticky-bar">
          <span>{chosen.length} selected</span>
          <button type="button" className="rcp-btn rcp-btn-primary" onClick={() => onCreate(chosen)}>{picking ? `Add ${chosen.length} to the email` : `Make a price drop email with ${chosen.length}`}</button>
        </div>
      )}
    </div>
  )
}

// ─────────────────────────────────────────────────────────── contacts
const SOURCE = { pos: 'Markt POS', signup: 'Sign-up form', manual: 'Added by staff' }
const CSTATUS = { subscribed: 'Subscribed', unsubscribed: 'Unsubscribed', pending: 'Waiting to confirm', bounced: 'Bounced' }

function Contacts({ token, toast, ov, onChange }) {
  const [search, setSearch] = useState('')
  const [q, setQ] = useState('')
  const [status, setStatus] = useState('')
  const [source, setSource] = useState('')
  const [data, setData] = useState(null)
  const [items, setItems] = useState([])
  const [loading, setLoading] = useState(true)
  const [openId, setOpenId] = useState(null)
  const [adding, setAdding] = useState(false)
  const [syncing, setSyncing] = useState(false)
  const reqId = useRef(0)
  useEffect(() => { const t = setTimeout(() => setQ(search.trim()), 300); return () => clearTimeout(t) }, [search])
  const load = useCallback(async (offset = 0) => {
    const my = ++reqId.current
    if (!offset) setLoading(true)
    const r = await fetchNewsletterContacts(token, { q, status, source, offset })
    if (my !== reqId.current) return
    setLoading(false)
    if (!r.ok) { toast?.error?.(r.error); return }
    setData(r)
    setItems(x => (offset ? [...x, ...r.items] : r.items))
  }, [token, q, status, source, toast])
  useEffect(() => { load(0) }, [load])
  async function sync() {
    setSyncing(true)
    const r = await syncNewsletterContacts(token)
    setSyncing(false)
    if (!r.ok) { toast?.error?.(r.error); return }
    if (r.warning) toast?.error?.(r.warning)
    toast?.success?.(r.added ? `Added ${r.added} new customer${r.added === 1 ? '' : 's'} from Markt POS` : 'No new customers with an email in Markt POS')
    load(0); onChange?.()
  }
  const cols = useTableColumns('newsletter-contacts', [
    { id: 'name', label: 'Customer', locked: true, render: c => <span><b>{c.name || <span className="rcp-muted">(no name)</span>}</b><div className="rcp-muted rcp-small">{c.email}</div></span> },
    { id: 'status', label: 'Status', width: 150, render: c => <span className={`nws-pill is-c-${c.status}`}>{CSTATUS[c.status] || c.status}</span> },
    { id: 'source', label: 'From', width: 130, render: c => SOURCE[c.source] || c.source },
    { id: 'sent', label: 'Emails sent', width: 100, align: 'right', render: c => c.sent_count || <span className="rcp-muted">0</span> },
    { id: 'last', label: 'Last opened / clicked', width: 170, render: c => (c.last_click_at ? `clicked ${ago(c.last_click_at)}` : c.last_open_at ? `opened ${ago(c.last_open_at)}` : <span className="rcp-muted">—</span>) },
    { id: 'visit', label: 'Last visit', width: 120, render: c => (c.last_visit ? when(c.last_visit, false) : <span className="rcp-muted">—</span>) },
    { id: 'points', label: 'Points', width: 80, align: 'right', render: c => c.points ?? <span className="rcp-muted">—</span> },
  ])
  const chips = data?.chips || {}
  return (
    <div className="nws-contacts">
      <div className="exp-filters">
        <div className="exp-filter-row">
          <div className="rcp-search"><input type="search" value={search} onChange={e => setSearch(e.target.value)} placeholder="Search name or email" aria-label="Search customers" /></div>
          <select value={source} onChange={e => setSource(e.target.value)} aria-label="Where from"><option value="">From anywhere</option><option value="pos">Markt POS</option><option value="signup">Sign-up form</option><option value="manual">Added by staff</option></select>
          {cols.menu}
          <button type="button" className="rcp-btn" onClick={sync} disabled={syncing}>{syncing ? 'Checking…' : '↻ Get new customers from POS'}</button>
          <button type="button" className="rcp-btn rcp-btn-primary" onClick={() => setAdding(true)}>＋ Add a customer</button>
        </div>
        <div className="exp-filter-row rcp-chips">
          {[['', 'All', chips.n], ['subscribed', 'Subscribed', chips.subscribed], ['unsubscribed', 'Unsubscribed', chips.unsubscribed], ['pending', 'Waiting to confirm', chips.pending], ['bounced', 'Bounced', chips.bounced]].map(([sv, l, n]) => (
            <button key={sv} type="button" className={`rcp-chip ${status === sv ? 'active' : ''}`} onClick={() => setStatus(sv)}>{l}{n !== undefined && <span>{n.toLocaleString()}</span>}</button>
          ))}
        </div>
      </div>
      <SignupBox ov={ov} toast={toast} />
      {data?.lastSync && <div className="rcp-muted rcp-small">Customers with an email are copied from Markt POS automatically (last {ago(data.lastSync)}). People who unsubscribe stay unsubscribed — the POS never adds them back.</div>}
      <DataTable columns={cols.columns} rows={items} rowKey="id" selectedKey={openId} onRowClick={c => setOpenId(c.id)} loading={loading && !items.length} className="orv-fixed" emptyMessage={q ? 'Nobody matches that search.' : 'Nobody here.'} />
      {data && items.length < data.total && <div className="rcp-more-rows"><span className="rcp-muted">Showing {items.length.toLocaleString()} of {data.total.toLocaleString()}</span><button type="button" className="rcp-btn" onClick={() => load(items.length)}>Show more</button></div>}
      {openId && <ContactDrawer token={token} id={openId} toast={toast} onClose={() => setOpenId(null)} onChanged={() => { load(0); onChange?.() }} />}
      {adding && <AddContact token={token} toast={toast} onClose={() => setAdding(false)} onDone={() => { setAdding(false); load(0); onChange?.() }} />}
    </div>
  )
}

function SignupBox({ ov, toast }) {
  const [open, setOpen] = useState(false)
  if (!ov?.signupUrl) return null
  const url = ov.signupUrl
  const embed = `<form method="post" action="${url}" style="max-width:420px;font-family:Arial,sans-serif">
  <input type="text" name="first_name" placeholder="First name" style="width:100%;padding:10px;margin:0 0 8px;box-sizing:border-box">
  <input type="email" name="email" required placeholder="Email" style="width:100%;padding:10px;margin:0 0 8px;box-sizing:border-box">
  <input type="text" name="website" tabindex="-1" autocomplete="off" style="position:absolute;left:-5000px" aria-hidden="true">
  <label style="display:block;font-size:13px;margin:0 0 10px"><input type="checkbox" name="consent" value="1" required> Yes, email me deals and price drops. I can unsubscribe any time.</label>
  <button type="submit" style="background:${ov.settings?.brandColor || '#377b48'};color:#fff;border:0;padding:12px 20px;border-radius:6px;font-weight:bold">Sign me up</button>
</form>`
  const copy = async (text, what) => { try { await navigator.clipboard.writeText(text); toast?.success?.(`${what} copied`) } catch { toast?.error?.('Could not copy — select it and copy by hand') } }
  return (
    <details className="nws-signup" open={open} onToggle={e => setOpen(e.target.open)}>
      <summary>📝 Sign-up form — let customers join the list {ov.settings?.signupEnabled ? '' : '(turned off in Settings)'}</summary>
      <p className="rcp-small">Share this link (on receipts, a QR code at the register, Instagram bio) or paste the form into your website. {ov.settings?.doubleOptIn ? 'New people get an email to confirm first, so nobody can sign up someone else.' : ''}</p>
      <div className="nws-copy-row"><code>{url}</code><button type="button" className="rcp-btn" onClick={() => copy(url, 'Link')}>Copy link</button><a className="rcp-btn" href={url} target="_blank" rel="noreferrer">Open</a></div>
      <details><summary className="rcp-small">Website form code</summary><textarea readOnly rows={8} value={embed} className="nws-code" onFocus={e => e.target.select()} /><button type="button" className="rcp-btn" onClick={() => copy(embed, 'Form code')}>Copy code</button></details>
    </details>
  )
}

function AddContact({ token, toast, onClose, onDone }) {
  const [f, setF] = useState({ email: '', first_name: '', last_name: '', note: '', consent: false })
  const [busy, setBusy] = useState(false)
  async function save() {
    setBusy(true)
    const r = await addNewsletterContact(token, f)
    setBusy(false)
    if (!r.ok) { toast?.error?.(r.error); return }
    toast?.success?.('Added to the list')
    onDone()
  }
  return (
    <Modal title="Add a customer to the list" onClose={onClose} footer={<><button type="button" className="rcp-btn" onClick={onClose}>Cancel</button><button type="button" className="rcp-btn rcp-btn-primary" disabled={busy || !f.email || !f.consent} onClick={save}>{busy ? 'Adding…' : 'Add'}</button></>}>
      <F label="Email"><input type="email" value={f.email} onChange={e => setF({ ...f, email: e.target.value })} /></F>
      <div className="nws-row2"><F label="First name"><input value={f.first_name} onChange={e => setF({ ...f, first_name: e.target.value })} /></F><F label="Last name"><input value={f.last_name} onChange={e => setF({ ...f, last_name: e.target.value })} /></F></div>
      <F label="Where they said yes (optional)"><input value={f.note} onChange={e => setF({ ...f, note: e.target.value })} placeholder="At the register / by phone" /></F>
      <label className="nws-check"><input type="checkbox" checked={f.consent} onChange={e => setF({ ...f, consent: e.target.checked })} /> The customer said yes to getting deals by email.</label>
    </Modal>
  )
}

function ContactDrawer({ token, id, toast, onClose, onChanged }) {
  const [d, setD] = useState(null)
  const [busy, setBusy] = useState(false)
  const { confirm, confirmModal } = useConfirm()
  const load = useCallback(() => fetchNewsletterContact(token, id).then(r => { if (r.ok) setD(r); else toast?.error?.(r.error) }), [token, id, toast])
  useEffect(() => { load() }, [load])
  async function setStatus(status) {
    if (status === 'subscribed' && !await confirm('Only re-subscribe a customer who asked for it. Did they ask?', { confirmLabel: 'Yes, they asked' })) return
    if (status === 'unsubscribed' && !await confirm('Unsubscribe this customer? They won’t get any more promotional emails.', { confirmLabel: 'Unsubscribe', danger: true })) return
    setBusy(true)
    const r = await updateNewsletterContact(token, id, { status, consent: true })
    setBusy(false)
    if (!r.ok) { toast?.error?.(r.error); return }
    load(); onChanged?.()
  }
  const c = d?.contact
  return createPortal(
    <div className="inv-drawer-overlay" onClick={e => { if (e.target === e.currentTarget) onClose() }}>
      <div className="inv-drawer nws-drawer" role="dialog" aria-label="Customer">
        <div className="inv-drawer-header">
          <div><h3 style={{ margin: 0 }}>{c ? c.name || c.email : 'Customer'}</h3>{c && <div className="rcp-muted rcp-small">{c.email}</div>}</div>
          <button type="button" className="inv-drawer-close" onClick={onClose} aria-label="Close">✕</button>
        </div>
        <div className="rcp-drawer-body">
          {!d && <div className="rcp-loading"><span className="rcp-spinner" aria-hidden="true" /> Loading…</div>}
          {c && (
            <>
              <dl className="rcp-facts">
                <div><dt>Status</dt><dd><span className={`nws-pill is-c-${c.status}`}>{CSTATUS[c.status]}</span></dd></div>
                <div><dt>From</dt><dd>{SOURCE[c.source] || c.source}</dd></div>
                <div><dt>On the list since</dt><dd>{when(c.created_at, false)}</dd></div>
                <div><dt>Emails sent</dt><dd>{c.sent_count}</dd></div>
                <div className="cus-wide"><dt>Why they’re on the list</dt><dd>{c.consent_note || '—'}</dd></div>
                {c.status === 'unsubscribed' && <div className="cus-wide"><dt>Unsubscribed</dt><dd>{when(c.unsubscribed_at)}{c.unsub_reason ? ` — ${c.unsub_reason}` : ''}</dd></div>}
                {c.bounce_count > 0 && <div><dt>Bounces</dt><dd>{c.bounce_count}</dd></div>}
              </dl>
              <div className="nws-tags">
                {c.status === 'subscribed' && <button type="button" disabled={busy} onClick={() => setStatus('unsubscribed')}>Unsubscribe</button>}
                {c.status !== 'subscribed' && <button type="button" disabled={busy} onClick={() => setStatus('subscribed')}>Re-subscribe (customer asked)</button>}
              </div>
              <h4 className="nws-h4">Emails</h4>
              {!d.history.length && <div className="rcp-muted">No emails sent to this customer yet.</div>}
              {d.history.map((h, i) => (
                <div key={i} className="nws-hist">
                  <b>{h.name}</b><div className="rcp-muted rcp-small">{h.subject}</div>
                  <div className="rcp-small">{h.status === 'sent' ? `Sent ${when(h.sent_at)}` : h.status}{h.opened_at ? ` · opened ${when(h.opened_at)}` : ''}{h.clicked_at ? ` · clicked ${when(h.clicked_at)}` : ''}{h.unsubscribed_at ? ' · unsubscribed from this email' : ''}{h.error ? ` · ${h.error}` : ''}</div>
                </div>
              ))}
            </>
          )}
        </div>
      </div>
      {confirmModal}
    </div>,
    document.body,
  )
}

// ─────────────────────────────────────────────────────────── settings
function SettingsPanel({ token, toast, canSave, onSaved, ov }) {
  const [s, setS] = useState(null)
  const [busy, setBusy] = useState(false)
  useEffect(() => { fetchNewsletterSettings(token).then(r => { if (r.ok) setS({ ...r.settings, testEmails: (r.settings.testEmails || []).join(', ') }); else toast?.error?.(r.error) }) }, [token, toast])
  if (!s) return <div className="rcp-loading"><span className="rcp-spinner" aria-hidden="true" /> Loading settings…</div>
  const set = patch => setS(x => ({ ...x, ...patch }))
  async function save() {
    setBusy(true)
    const r = await saveNewsletterSettings(token, s)
    setBusy(false)
    if (!r.ok) { toast?.error?.(r.error); return }
    setS({ ...r.settings, testEmails: (r.settings.testEmails || []).join(', ') })
    toast?.success?.('Newsletter settings saved')
    onSaved?.()
  }
  const nav = s.navLinks || []
  return (
    <fieldset className="nws-fs nws-settings" disabled={!canSave}>
      {!canSave && <div className="rcp-alert">Only people who can send emails to customers can change these settings.</div>}
      <section className="nws-section">
        <h4 className="nws-h4">Who the email is from</h4>
        <div className="nws-row2">
          <F label="From name" hint="shown in the inbox"><input value={s.fromName} onChange={e => set({ fromName: e.target.value })} /></F>
          <F label="Replies go to"><input type="email" value={s.replyTo} onChange={e => set({ replyTo: e.target.value })} placeholder="info@…" /></F>
        </div>
        <p className="rcp-muted rcp-small">Sent from the store mailbox {ov?.storeEmail ? <b>{ov.storeEmail}</b> : ''} (Settings → Email / SMTP). Tip: a separate mailbox like news@yourdomain keeps promotions apart from order and receipt emails.</p>
      </section>
      <section className="nws-section">
        <h4 className="nws-h4">Store details in every email (required by law)</h4>
        <div className="nws-row2">
          <F label="Store name"><input value={s.storeName} onChange={e => set({ storeName: e.target.value })} /></F>
          <F label="Phone"><input value={s.phone} onChange={e => set({ phone: e.target.value })} /></F>
        </div>
        <F label="Mailing address" hint="CAN-SPAM needs a real postal address"><input value={s.address} onChange={e => set({ address: e.target.value })} /></F>
        <F label="Note at the bottom"><input value={s.footerNote} onChange={e => set({ footerNote: e.target.value })} /></F>
      </section>
      <section className="nws-section">
        <h4 className="nws-h4">Links</h4>
        <div className="nws-row2">
          <F label="Online shop"><input value={s.shopUrl} onChange={e => set({ shopUrl: e.target.value })} placeholder="https://shop.…" /></F>
          <F label="Website"><input value={s.websiteUrl} onChange={e => set({ websiteUrl: e.target.value })} placeholder="https://…" /></F>
        </div>
        <F label="Menu links under the logo" hint="up to 6 — like Produce · Meat · Bakery · Deals">
          <div className="nws-items">
            {nav.map((l, i) => (
              <div key={i} className="nws-tile-row is-2">
                <input value={l.label} onChange={e => set({ navLinks: nav.map((x, j) => (j === i ? { ...x, label: e.target.value } : x)) })} placeholder="Deals" aria-label="Menu text" />
                <input value={l.url} onChange={e => set({ navLinks: nav.map((x, j) => (j === i ? { ...x, url: e.target.value } : x)) })} placeholder="https://…" aria-label="Menu link" />
                <button type="button" onClick={() => set({ navLinks: nav.filter((_, j) => j !== i) })} title="Remove">✕</button>
              </div>
            ))}
            {nav.length < 6 && <div className="nws-tags"><button type="button" onClick={() => set({ navLinks: [...nav, { label: '', url: s.shopUrl || '' }] })}>＋ Menu link</button></div>}
          </div>
        </F>
        <div className="nws-row3">
          {Object.keys(s.socials || {}).map(k => <F key={k} label={k[0].toUpperCase() + k.slice(1)}><input value={s.socials[k]} onChange={e => set({ socials: { ...s.socials, [k]: e.target.value } })} placeholder="https://…" /></F>)}
        </div>
      </section>
      <section className="nws-section">
        <h4 className="nws-h4">Look</h4>
        <div className="nws-row3">
          <ColorField label="Main color" value={s.brandColor} onChange={v => set({ brandColor: v })} />
          <ColorField label="Sale / price color" value={s.accentColor} onChange={v => set({ accentColor: v })} />
          <ColorField label="Background" value={s.bgColor} onChange={v => set({ bgColor: v })} />
        </div>
        <p className="rcp-muted rcp-small">The logo comes from Settings → Business logo.</p>
      </section>
      <section className="nws-section">
        <h4 className="nws-h4">Sending speed</h4>
        <div className="nws-row2">
          <F label="Most emails in 24 hours" hint="stay under your mailbox’s daily limit"><input type="number" min="1" max="20000" value={s.dailyCap} onChange={e => set({ dailyCap: Number(e.target.value) })} /></F>
          <F label="Emails per batch" hint="one batch a minute at most"><input type="number" min="1" max="100" value={s.batchSize} onChange={e => set({ batchSize: Number(e.target.value) })} /></F>
        </div>
        <p className="rcp-muted rcp-small">Hostinger mailboxes allow a limited number of emails a day (check your plan). Start low (100–300 a day) for the first two weeks, then raise it slowly — never more than double at once. Emails go out while someone has the portal open; to keep sending overnight, add a Hostinger cron job every 5 minutes that opens <code>{(ov?.publicBase || '') + '/newsletter-run?secret=…'}</code> (the cronSecret from config.json).</p>
      </section>
      <section className="nws-section">
        <h4 className="nws-h4">Tracking, tests and sign-ups</h4>
        <label className="nws-check"><input type="checkbox" checked={s.trackOpens} onChange={e => set({ trackOpens: e.target.checked })} /> Count opens (tiny invisible picture)</label>
        <label className="nws-check"><input type="checkbox" checked={s.trackClicks} onChange={e => set({ trackClicks: e.target.checked })} /> Count clicks (links go through the portal first)</label>
        <label className="nws-check"><input type="checkbox" checked={s.signupEnabled} onChange={e => set({ signupEnabled: e.target.checked })} /> Sign-up form is on</label>
        <label className="nws-check"><input type="checkbox" checked={s.doubleOptIn} onChange={e => set({ doubleOptIn: e.target.checked })} /> New sign-ups confirm by email first (recommended)</label>
        <div className="nws-row2">
          <F label="Sign-up page title"><input value={s.signupTitle} onChange={e => set({ signupTitle: e.target.value })} /></F>
          <F label="Default test addresses" hint="comma separated, up to 5"><input value={s.testEmails} onChange={e => set({ testEmails: e.target.value })} /></F>
        </div>
        <F label="Sign-up page text"><input value={s.signupText} onChange={e => set({ signupText: e.target.value })} /></F>
        <F label="Pictures in emails"><select value={s.embedImages} onChange={e => set({ embedImages: e.target.value })}><option value="auto">Automatic (attach them when the portal isn’t online)</option><option value="link">Link to the portal (smaller emails — needs the live portal)</option><option value="embed">Always attach them inside the email</option></select></F>
        <F label="Public address for links" hint="leave empty to use this portal’s address"><input value={s.publicBase} onChange={e => set({ publicBase: e.target.value })} placeholder={ov?.publicBase} /></F>
      </section>
      {canSave && <div className="nws-sticky-bar"><span className="rcp-muted">Changes apply to emails sent after saving.</span><button type="button" className="rcp-btn rcp-btn-primary" onClick={save} disabled={busy}>{busy ? 'Saving…' : 'Save settings'}</button></div>}
    </fieldset>
  )
}
