// Messages section — manager ↔ employee conversations (one per person) and
// groups (only managers make them; every member can post).
// Backend: staff-api/messages.php (+ the /availability/me|people/:key/messages
// routes in availability.php). Direct messages also email the other side.
// Every message can be replied to (quote), reacted to (6 emojis), carry photos /
// PDFs, and be edited or deleted by its writer (managers can delete any).
// Chats can be pinned, muted, marked read/unread and deleted (managers delete a
// direct chat for everyone; staff hide a chat for themselves).
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useLocation } from 'react-router-dom'
import {
  fetchMessagesInbox, sendBroadcastMessage,
  fetchMyAvailabilityMessages, sendMyAvailabilityMessage,
  fetchPersonAvailabilityMessages, sendPersonAvailabilityMessage, messageThreadAction,
  toggleMessageReaction, createMessageGroup, fetchMessageGroup, postGroupMessage, updateMessageGroup, deleteMessageGroup,
  messageChatAction, editChatMessage, deleteChatMessage, searchMessages, uploadMessageFile, fetchMessageFileUrl,
} from '../api.js'
import { prepareDocumentFile, formatFileSize } from '../documentUpload.js'
import { useConfirm } from './ConfirmModal.jsx'

const REACTIONS = ['👍', '❤️', '😂', '😮', '😢', '🙏']
const MAX_FILES = 5

// "Emailed ✓" / "Email failed" … under your own messages (staff_message_emails).
function emailLabel(m) {
  const e = m.email
  if (!e) return (Date.now() - new Date(m.createdAt).getTime()) < 3 * 60 * 1000 ? { text: 'Emailing…', tone: 'wait' } : null
  switch (e.status) {
    case 'sent': return { text: 'Emailed ✓', tone: 'ok' }
    case 'grouped': return { text: 'Emailed ✓ (with the earlier email)', tone: 'ok' }
    case 'portal_only': return null   // sent in the portal only (the normal case since 2026-11-26)
    case 'opted_out': return { text: 'Not emailed — emails turned off', tone: 'warn' }
    case 'skipped': return { text: `Not emailed — ${(e.error || 'no email on file').replace(/^No /, 'no ')}`, tone: 'warn' }
    case 'failed': return { text: 'Email failed', tone: 'bad', title: e.error }
    default: return null
  }
}

const MY = '__me__'
const isGroupKey = k => typeof k === 'string' && k.startsWith('g:')

// Tell the menu badge (MessageNotifier) to re-check right away.
const pingUnread = () => { try { window.dispatchEvent(new Event('orv-messages-changed')) } catch {} }

// Computers send with Enter (Shift+Enter = new line); phones use the Send button.
const enterSends = () => { try { return window.matchMedia('(hover: hover) and (pointer: fine)').matches } catch { return false } }

function initials(name) {
  const parts = String(name || '?').trim().split(/\s+/)
  return ((parts[0]?.[0] || '') + (parts.length > 1 ? parts[parts.length - 1][0] : '')).toUpperCase() || '?'
}

function timeAgo(iso) {
  if (!iso) return ''
  const d = new Date(iso)
  const s = (Date.now() - d.getTime()) / 1000
  if (s < 60) return 'now'
  if (s < 3600) return `${Math.floor(s / 60)}m`
  if (s < 86400) return `${Math.floor(s / 3600)}h`
  if (s < 7 * 86400) return d.toLocaleDateString('en-US', { weekday: 'short' })
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
}

function stamp(iso) {
  return new Date(iso).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
}

function useVisibleInterval(fn, ms) {
  const ref = useRef(fn)
  ref.current = fn
  useEffect(() => {
    const id = setInterval(() => { if (document.visibilityState === 'visible') ref.current() }, ms)
    return () => clearInterval(id)
  }, [ms])
}

// Close a little menu on any outside click.
function useOutsideClose(open, close) {
  useEffect(() => {
    if (!open) return undefined
    const t = setTimeout(() => document.addEventListener('click', close), 0)
    return () => { clearTimeout(t); document.removeEventListener('click', close) }
  }, [open, close])
}

// ⋮ menu button + its items [{ label, sub, onClick, danger }].
function MenuButton({ items, label = '⋮', title = 'More', className = 'msg-actions-btn', align = 'right', children }) {
  const [open, setOpen] = useState(false)
  const close = useCallback(() => setOpen(false), [])
  useOutsideClose(open, close)
  if (!items.length) return null
  return (
    <div className="msg-actions" onClick={e => e.stopPropagation()}>
      <button type="button" className={className} title={title} aria-label={title} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(v => !v)}>{children || label}</button>
      {open && (
        <div className={`msg-menu${align === 'left' ? ' left' : ''}`} role="menu">
          {items.map(it => (
            <button key={it.label} type="button" role="menuitem" className={it.danger ? 'danger' : ''} onClick={() => { setOpen(false); it.onClick() }}>
              <strong>{it.label}</strong>{it.sub && <small>{it.sub}</small>}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

export default function MessagesTab({ session, config, toast }) {
  const token = session?.token
  const location = useLocation()
  const [inbox, setInbox] = useState(null)
  const [error, setError] = useState('')
  // ?to=<person key | g:<group id> | __me__> (Schedule → Team "Message …", pop-ups) opens that conversation.
  const toParam = useMemo(() => { try { return new URLSearchParams(location.search).get('to') || null } catch { return null } }, [location.search])
  const [active, setActive] = useState(toParam)
  useEffect(() => { if (toParam) setActive(toParam) }, [toParam])
  const [focus, setFocus] = useState(null)   // { chat, id } from a search result
  const [query, setQuery] = useState('')
  const [found, setFound] = useState(null)   // message search results
  const [filter, setFilter] = useState('all')   // all | unread | groups
  const [composeOpen, setComposeOpen] = useState(false)
  const [groupModal, setGroupModal] = useState(null)   // null | { mode: 'new' } | { mode: 'edit', group, members }
  const { confirm, confirmModal } = useConfirm()

  const loadInbox = useCallback(async () => {
    const res = await fetchMessagesInbox(token)
    if (!res.ok) { setError(res.error || 'Could not load messages'); return }
    setError('')
    setInbox(res)
  }, [token])
  useEffect(() => { loadInbox() }, [loadInbox])
  useVisibleInterval(loadInbox, 60000)
  // The menu notifier saw a new message → refresh the list now.
  useEffect(() => { window.addEventListener('orv-messages-new', loadInbox); return () => window.removeEventListener('orv-messages-new', loadInbox) }, [loadInbox])

  // Search inside messages (2+ letters), after a short pause in typing.
  useEffect(() => {
    const q = query.trim()
    if (q.length < 2) { setFound(null); return undefined }
    const t = setTimeout(async () => { const res = await searchMessages(token, q); setFound(res.ok ? res.results : []) }, 300)
    return () => clearTimeout(t)
  }, [query, token])

  const deptName = useCallback(id => (config?.departments || []).find(d => d.id === id)?.name || id || '', [config])
  const isManager = !!inbox?.canMessageTeam
  const meKey = inbox?.meKey || ''
  const groups = inbox?.groups || []
  const showList = isManager || groups.length > 0
  const peopleByKey = useMemo(() => new Map((inbox?.people || []).map(p => [p.key, p])), [inbox])

  // Staff with no groups: straight into their own conversation.
  useEffect(() => { if (inbox && !showList && !active) setActive(MY) }, [inbox, showList, active])

  const allItems = useMemo(() => {
    if (!inbox) return []
    const items = []
    for (const g of groups) items.push({ key: `g:${g.id}`, group: true, name: g.name, sub: `Group · ${g.members} people`, unread: g.unread, pinned: g.pinned, muted: g.muted, last: g.last ? { ...g.last, you: g.last.mine } : null })
    const meHas = inbox.me?.last || inbox.me?.unread
    if (meHas || !isManager) items.push({ key: MY, name: 'My messages', sub: 'With your managers', unread: inbox.me?.unread || 0, pinned: inbox.me?.pinned, muted: inbox.me?.muted, last: inbox.me?.last ? { ...inbox.me.last, you: inbox.me.last.sender === 'staff' } : null, mine: true })
    for (const c of inbox.conversations || []) items.push({ key: c.key, name: c.name, sub: deptName(c.departmentId), unread: c.unread, pinned: c.pinned, muted: c.muted, last: c.last ? { ...c.last, you: c.last.sender === 'manager' } : null })
    // 📌 pinned first, then newest activity.
    items.sort((a, b) => (Number(!!b.pinned) - Number(!!a.pinned)) || String(b.last?.at || '').localeCompare(String(a.last?.at || '')))
    return items
  }, [inbox, groups, isManager, deptName])

  const list = useMemo(() => {
    const q = query.trim().toLowerCase()
    return allItems.filter(i => (!q || i.name.toLowerCase().includes(q) || (i.sub || '').toLowerCase().includes(q))
      && (filter !== 'unread' || i.unread > 0) && (filter !== 'groups' || i.group))
  }, [allItems, query, filter])

  const totalUnread = allItems.reduce((n, i) => n + (i.unread || 0), 0)
  const activeItem = !active ? null
    : allItems.find(i => i.key === active)
      || (active === MY ? { key: MY, name: 'My messages', sub: 'With your managers', mine: true }
        : isGroupKey(active) ? { key: active, group: true, name: groups.find(g => `g:${g.id}` === active)?.name || 'Group' }
          : (() => { const p = peopleByKey.get(active); return p ? { key: p.key, name: p.name, sub: deptName(p.departmentId) } : { key: active, name: active } })())

  function markRead(key) {
    setInbox(d => {
      if (!d) return d
      if (key === MY) return { ...d, me: { ...d.me, unread: 0 } }
      if (isGroupKey(key)) return { ...d, groups: d.groups.map(g => (`g:${g.id}` === key ? { ...g, unread: 0 } : g)) }
      return { ...d, conversations: d.conversations.map(c => (c.key === key ? { ...c, unread: 0 } : c)) }
    })
    pingUnread()
  }

  // Pin / mute / read / unread / delete for one chat.
  async function chatAction(item, action) {
    if (action === 'delete') {
      const everyone = isManager && !item.group && !item.mine
      if (item.group && isManager) {
        if (!await confirm(`Delete the group “${item.name}”? Its messages will be removed for everyone in it.`, { confirmLabel: 'Delete group', danger: true })) return
        const res = await deleteMessageGroup(token, Number(item.key.slice(2)))
        if (!res.ok) { toast?.error?.(res.error || 'Could not delete'); return }
        toast?.success?.('Group deleted')
      } else {
        const msg = everyone
          ? `Delete your whole conversation with ${item.name}? It's removed for you, the other managers and ${item.name.split(' ')[0]}. This can't be undone.`
          : `Delete “${item.name}” from your list? Only you stop seeing these messages — it comes back if a new message arrives.`
        if (!await confirm(msg, { confirmLabel: everyone ? 'Delete for everyone' : 'Delete chat', danger: true })) return
        const res = await messageChatAction(token, item.key, 'delete')
        if (!res.ok) { toast?.error?.(res.error || 'Could not delete'); return }
        toast?.success?.(everyone ? 'Conversation deleted' : 'Chat deleted')
      }
      if (active === item.key) setActive(showList ? null : MY)
      loadInbox(); pingUnread()
      return
    }
    const res = await messageChatAction(token, item.key, action)
    if (!res.ok) { toast?.error?.(res.error || 'Could not do that'); return }
    if (action === 'unread' && active === item.key) setActive(null)   // opening it would mark it read again
    const msg = { pin: 'Pinned to the top', unpin: 'Unpinned', mute: 'Muted — no pop-ups for this chat', unmute: 'Unmuted', read: 'Marked as read', unread: 'Marked as unread' }[action]
    if (msg) toast?.success?.(msg)
    loadInbox(); pingUnread()
  }

  const chatMenuItems = item => {
    if (!item) return []
    const out = [
      { label: item.pinned ? 'Unpin' : '📌 Pin to top', sub: item.pinned ? 'Back to the normal order' : 'Keep this chat at the top of your list', onClick: () => chatAction(item, item.pinned ? 'unpin' : 'pin') },
      { label: item.muted ? '🔔 Unmute' : '🔕 Mute', sub: item.muted ? 'Pop-ups and sound again' : 'No pop-ups or sound (the count still shows)', onClick: () => chatAction(item, item.muted ? 'unmute' : 'mute') },
      item.unread > 0
        ? { label: 'Mark as read', sub: 'Clear the unread count', onClick: () => chatAction(item, 'read') }
        : { label: 'Mark as unread', sub: 'Keep it flagged so you come back to it', onClick: () => chatAction(item, 'unread') },
    ]
    if (item.group && isManager) out.push({ label: '🗑 Delete group', sub: 'Removes it for everyone in it', danger: true, onClick: () => chatAction(item, 'delete') })
    else if (!item.group && !item.mine && isManager) out.push({ label: '🗑 Delete chat for everyone', sub: 'Removes all messages for both sides', danger: true, onClick: () => chatAction(item, 'delete') })
    else out.push({ label: '🗑 Delete chat', sub: 'Only from your list — it comes back with a new message', danger: true, onClick: () => chatAction(item, 'delete') })
    return out
  }

  const openFound = r => { setActive(r.chat); setFocus({ chat: r.chat, id: r.id, at: Date.now() }) }
  const focusId = focus && activeItem && focus.chat === activeItem.key ? focus.id : null

  return (
    <div className="msg-page">
      <div className="msg-head">
        <div>
          <h2>Messages</h2>
          <p>{isManager ? 'Talk with your team, one person or a group. Tick “Also email” when a message should reach their inbox too.' : 'Messages with your managers and your groups.'}</p>
        </div>
        {isManager && (
          <div className="msg-head-btns">
            <button type="button" className="msg-btn-ghost" onClick={() => setGroupModal({ mode: 'new' })}>👥 New group</button>
            <button type="button" className="msg-new-btn" onClick={() => setComposeOpen(true)}>＋ New message</button>
          </div>
        )}
      </div>
      {error && <div className="msg-error">{error}</div>}
      {!inbox && !error && <div className="msg-loading">Loading messages…</div>}
      {inbox && (
        <div className={`msg-wrap${showList ? '' : ' single'}${active ? ' has-active' : ''}`}>
          {showList && (
            <aside className="msg-list">
              <div className="msg-list-tools">
                <input type="search" placeholder="Search names or words in messages…" value={query} onChange={e => setQuery(e.target.value)} />
                <div className="msg-chips">
                  <button type="button" className={filter === 'all' ? 'on' : ''} onClick={() => setFilter('all')}>All</button>
                  <button type="button" className={filter === 'unread' ? 'on' : ''} onClick={() => setFilter('unread')}>Unread{totalUnread ? ` (${totalUnread})` : ''}</button>
                  {groups.length > 0 && <button type="button" className={filter === 'groups' ? 'on' : ''} onClick={() => setFilter('groups')}>Groups</button>}
                </div>
              </div>
              <div className="msg-items">
                {list.map(i => (
                  <div key={i.key} className={`msg-item${active === i.key ? ' on' : ''}${i.unread ? ' unread' : ''}`} role="button" tabIndex={0}
                    onClick={() => setActive(i.key)} onKeyDown={e => { if (e.key === 'Enter') setActive(i.key) }}>
                    <span className={`msg-avatar${i.mine ? ' me' : ''}${i.group ? ' group' : ''}`}>{i.mine ? '✉' : i.group ? '👥' : initials(i.name)}</span>
                    <span className="msg-item-main">
                      <span className="msg-item-top"><strong>{i.name}</strong><small>{i.pinned && <span title="Pinned">📌</span>}{i.muted && <span title="Muted">🔕</span>}{timeAgo(i.last?.at)}</small></span>
                      <span className="msg-item-sub">{i.sub}</span>
                      {i.last && <span className="msg-item-last">{i.last.you ? 'You: ' : i.group && i.last.senderName ? `${i.last.senderName.split(' ')[0]}: ` : ''}{i.last.body}</span>}
                    </span>
                    {i.unread > 0 && <span className={`msg-unread${i.muted ? ' muted' : ''}`}>{i.unread}</span>}
                    <MenuButton items={chatMenuItems(i)} className="msg-item-menu" title="Chat options" />
                  </div>
                ))}
                {list.length === 0 && !found?.length && (
                  <div className="msg-empty-list">{query || filter !== 'all' ? 'No chats match.' : isManager ? 'No conversations yet. Click “New message” or “New group” to start one.' : 'No messages yet.'}</div>
                )}
                {found && (
                  <div className="msg-found">
                    <div className="msg-found-head">Messages {found.length ? `(${found.length})` : ''}</div>
                    {found.length === 0 && <div className="msg-empty-list">No messages contain “{query.trim()}”.</div>}
                    {found.map(r => (
                      <button key={`${r.kind}${r.id}`} type="button" className="msg-found-item" onClick={() => openFound(r)}>
                        <span className="msg-item-top"><strong>{r.chatName}</strong><small>{timeAgo(r.at)}</small></span>
                        <span className="msg-item-last">{r.senderName ? `${r.senderName.split(' ')[0]}: ` : ''}<Highlight text={r.body} q={query.trim()} /></span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </aside>
          )}
          <section className="msg-thread-col">
            {activeItem ? (
              isGroupKey(activeItem.key) ? (
                <GroupThread key={activeItem.key} token={token} groupId={Number(activeItem.key.slice(2))} isManager={isManager} meKey={meKey}
                  canPost={inbox.canReply !== false || isManager} deptName={deptName} focusId={focusId} focusAt={focus?.at}
                  onBack={showList ? () => setActive(null) : null} chatMenu={chatMenuItems(activeItem).filter(x => !/Delete group/.test(x.label))}
                  onSeen={() => markRead(activeItem.key)} onSent={loadInbox} toast={toast}
                  onEdit={(group, members) => setGroupModal({ mode: 'edit', group, members })}
                  onDelete={() => chatAction(activeItem, 'delete')} />
              ) : (
                <Thread key={activeItem.key} token={token} item={activeItem} isMine={activeItem.key === MY} isManager={isManager} meKey={meKey}
                  canSend={activeItem.key === MY ? inbox.canReply !== false : true} focusId={focusId} focusAt={focus?.at}
                  emailOff={activeItem.key !== MY && peopleByKey.get(activeItem.key)?.emailOff}
                  onBack={showList ? () => setActive(null) : null} chatMenu={chatMenuItems(activeItem)}
                  onSeen={() => markRead(activeItem.key)} onSent={loadInbox} toast={toast} />
              )
            ) : (
              <div className="msg-placeholder">
                <span className="msg-placeholder-icon">💬</span>
                <strong>Pick a conversation</strong>
                <span>{isManager ? 'or start a new one with one person, a whole team, or a group.' : 'Your messages and groups are on the left.'}</span>
              </div>
            )}
          </section>
        </div>
      )}
      {composeOpen && (
        <ComposeModal token={token} people={inbox?.people || []} departments={inbox?.departments || []} deptName={deptName}
          onClose={() => setComposeOpen(false)}
          onSent={(keys) => { setComposeOpen(false); loadInbox(); if (keys.length === 1) setActive(keys[0]); toast?.success?.(keys.length === 1 ? 'Message sent' : `Message sent to ${keys.length} people`) }} />
      )}
      {groupModal && (
        <GroupModal token={token} mode={groupModal.mode} group={groupModal.group} members={groupModal.members}
          people={inbox?.people || []} departments={inbox?.departments || []} deptName={deptName}
          onClose={() => setGroupModal(null)}
          onSaved={(id, created) => { setGroupModal(null); loadInbox(); setActive(`g:${id}`); toast?.success?.(created ? 'Group made' : 'Group saved'); if (!created) window.dispatchEvent(new CustomEvent('orv-group-changed', { detail: id })) }} />
      )}
      {confirmModal}
    </div>
  )
}

function Highlight({ text, q }) {
  if (!q) return text
  const i = text.toLowerCase().indexOf(q.toLowerCase())
  if (i < 0) return text
  return <>{text.slice(0, i)}<mark>{text.slice(i, i + q.length)}</mark>{text.slice(i + q.length)}</>
}

// ── Photos / files ────────────────────────────────────────────────────────────
const fileUrlCache = new Map()
function useFileUrl(token, id) {
  const [url, setUrl] = useState(() => fileUrlCache.get(id) || null)
  useEffect(() => {
    if (!id || fileUrlCache.has(id)) return
    let live = true
    fetchMessageFileUrl(token, id).then(u => { if (u) fileUrlCache.set(id, u); if (live) setUrl(u) })
    return () => { live = false }
  }, [token, id])
  return url
}

function FileView({ token, f, onOpenImage }) {
  const url = useFileUrl(token, f.id)
  if (f.isImage) {
    return (
      <button type="button" className="msg-photo" onClick={e => { e.stopPropagation(); if (url) onOpenImage(url, f.name) }} title={f.name}>
        {url ? <img src={url} alt={f.name} loading="lazy" /> : <span className="msg-photo-wait">Loading photo…</span>}
      </button>
    )
  }
  return (
    <button type="button" className="msg-file" onClick={e => { e.stopPropagation(); if (url) window.open(url, '_blank', 'noopener') }} title="Open">
      <span className="msg-file-icon">PDF</span>
      <span className="msg-file-main"><strong>{f.name}</strong><small>{formatFileSize(f.size)} · tap to open</small></span>
    </button>
  )
}

function Lightbox({ image, onClose }) {
  useEffect(() => {
    if (!image) return undefined
    const k = e => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', k)
    return () => window.removeEventListener('keydown', k)
  }, [image, onClose])
  if (!image) return null
  return createPortal(
    <div className="msg-lightbox" onClick={onClose}>
      <img src={image.url} alt={image.name} onClick={e => e.stopPropagation()} />
      <div className="msg-lightbox-bar" onClick={e => e.stopPropagation()}>
        <span>{image.name}</span>
        <a href={image.url} download={image.name}>Download</a>
        <button type="button" onClick={onClose}>Close ✕</button>
      </div>
    </div>, document.body)
}

// Composer: text, reply bar, 📎 photos/files, Enter to send.
function Composer({ token, placeholder, hint, emailOption, reply, onCancelReply, onSend, inputRef, toast }) {
  const [text, setText] = useState('')
  const [files, setFiles] = useState([])   // { key, id?, name, isImage, preview, uploading, error }
  const [sending, setSending] = useState(false)
  const [alsoEmail, setAlsoEmail] = useState(false)
  const pickRef = useRef(null)
  const uploading = files.some(f => f.uploading)
  const readyIds = files.filter(f => f.id).map(f => f.id)
  const canSend = (text.trim() || readyIds.length) && !uploading && !sending
  const desktop = useMemo(enterSends, [])

  async function addFiles(list) {
    const room = MAX_FILES - files.length
    if (room <= 0) { toast?.error?.(`Up to ${MAX_FILES} photos or files per message`); return }
    for (const raw of Array.from(list).slice(0, room)) {
      const key = `${Date.now()}-${Math.random()}`
      const isImage = (raw.type || '').startsWith('image/')
      setFiles(fs => [...fs, { key, name: raw.name, isImage, preview: isImage ? URL.createObjectURL(raw) : null, uploading: true }])
      const prepared = await prepareDocumentFile(raw)
      if (!prepared.ok) { setFiles(fs => fs.filter(f => f.key !== key)); toast?.error?.(prepared.error); continue }
      const res = await uploadMessageFile(token, prepared.file)
      if (!res.ok) { setFiles(fs => fs.filter(f => f.key !== key)); toast?.error?.(res.error || 'Could not upload'); continue }
      setFiles(fs => fs.map(f => (f.key === key ? { ...f, id: res.attachment.id, name: res.attachment.name, uploading: false } : f)))
    }
  }

  async function submit(e) {
    e?.preventDefault()
    if (!canSend) return
    setSending(true)
    const ok = await onSend(text.trim(), readyIds, !!(emailOption && !emailOption.disabled && alsoEmail))
    setSending(false)
    if (ok) { files.forEach(f => f.preview && URL.revokeObjectURL(f.preview)); setFiles([]); setText(''); setAlsoEmail(false) }
  }

  return (
    <form className="msg-composer" onSubmit={submit}
      onDragOver={e => { if (e.dataTransfer?.types?.includes('Files')) e.preventDefault() }}
      onDrop={e => { if (e.dataTransfer?.files?.length) { e.preventDefault(); addFiles(e.dataTransfer.files) } }}>
      {reply && (
        <div className="msg-replying">
          <div><strong>Replying to {reply.name}</strong><span>{reply.body || '📎 Photo or file'}</span></div>
          <button type="button" className="msg-replying-x" aria-label="Cancel reply" onClick={onCancelReply}>✕</button>
        </div>
      )}
      {files.length > 0 && (
        <div className="msg-pending">
          {files.map(f => (
            <span key={f.key} className={`msg-pending-item${f.uploading ? ' wait' : ''}`} title={f.name}>
              {f.preview ? <img src={f.preview} alt="" /> : <i>PDF</i>}
              {f.uploading && <em>…</em>}
              <button type="button" className="msg-pending-x" aria-label={`Remove ${f.name}`} onClick={() => setFiles(fs => fs.filter(x => x.key !== f.key))}>✕</button>
            </span>
          ))}
        </div>
      )}
      <div className="msg-composer-row">
        <button type="button" className="msg-attach" title="Add a photo or PDF" aria-label="Add a photo or PDF" onClick={() => pickRef.current?.click()}>📎</button>
        <input ref={pickRef} type="file" accept="image/*,application/pdf" multiple hidden onChange={e => { addFiles(e.target.files); e.target.value = '' }} />
        <textarea ref={inputRef} rows={2} maxLength={1000} placeholder={placeholder} value={text} onChange={e => setText(e.target.value)}
          onPaste={e => { const imgs = Array.from(e.clipboardData?.files || []).filter(f => f.type.startsWith('image/')); if (imgs.length) { e.preventDefault(); addFiles(imgs) } }}
          onKeyDown={e => {
            if (e.key === 'Enter' && !e.shiftKey && (desktop || e.ctrlKey || e.metaKey)) { e.preventDefault(); submit(e) }
            if (e.key === 'Escape' && reply) onCancelReply()
          }} />
      </div>
      <div className="msg-composer-foot">
        <span>{hint}{desktop ? ' · Enter to send, Shift+Enter for a new line' : ''}</span>
        <div className="msg-send-area">
          {emailOption && (
            <label className={`msg-also-email${emailOption.disabled ? ' off' : ''}${alsoEmail ? ' on' : ''}`} title={emailOption.title || ''}>
              <input type="checkbox" checked={alsoEmail && !emailOption.disabled} disabled={emailOption.disabled} onChange={e => setAlsoEmail(e.target.checked)} />
              <span>✉️ {emailOption.label}</span>
            </label>
          )}
          <button type="submit" className="msg-send-main solo" disabled={!canSend}>{sending ? 'Sending…' : uploading ? 'Uploading…' : (alsoEmail && emailOption && !emailOption.disabled ? 'Send + email' : 'Send')}</button>
        </div>
      </div>
    </form>
  )
}

// ── One message bubble: reply quote, body, photos/files, reactions, tools ────
function Bubble({ token, m, mine, name, meta, canEdit, canDelete, onReply, onReact, onJump, onSaveEdit, onDelete, onOpenImage, footer, domId }) {
  const [tray, setTray] = useState(false)
  const [tools, setTools] = useState(false)   // phones: tap a bubble to show the buttons
  const [more, setMore] = useState(false)
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState('')
  const closeTray = useCallback(() => { setTray(false); setMore(false) }, [])
  useOutsideClose(tray || more, closeTray)
  const reactions = m.reactions || []
  const files = m.attachments || []

  if (m.deleted) {
    return (
      <div id={domId} className={`msg-bubble-row${mine ? ' mine' : ''}`}>
        <div className="msg-bubble-wrap"><div className="msg-bubble msg-bubble-deleted">
          <div className="msg-bubble-meta">{name} · {stamp(m.createdAt)}</div>
          <div className="msg-bubble-body">🚫 Message deleted</div>
        </div></div>
      </div>
    )
  }

  async function saveEdit() {
    const body = draft.trim()
    if (!body) return
    if (body === m.body) { setEditing(false); return }
    if (await onSaveEdit(body)) setEditing(false)
  }

  return (
    <div id={domId} className={`msg-bubble-row${mine ? ' mine' : ''}${tools ? ' tools-on' : ''}`}>
      <div className="msg-bubble-wrap">
        <div className={`msg-bubble${files.length && !m.body ? ' only-files' : ''}`} onClick={() => !editing && setTools(v => !v)}>
          <div className="msg-bubble-meta">{name} · {stamp(m.createdAt)}{m.editedAt && <span className="msg-edited" title={`Edited ${stamp(m.editedAt)}`}> · edited</span>}{meta}</div>
          {m.replyTo && (
            <button type="button" className="msg-quote" onClick={e => { e.stopPropagation(); onJump?.(m.replyTo.id) }} title="Show the message this replies to">
              <strong>{m.replyTo.senderName || 'Message'}</strong>
              <span>{m.replyTo.body || '📎 Photo or file'}</span>
            </button>
          )}
          {files.length > 0 && (
            <div className={`msg-files${files.filter(f => f.isImage).length > 1 ? ' grid' : ''}`}>
              {files.map(f => <FileView key={f.id} token={token} f={f} onOpenImage={(url, n) => onOpenImage({ url, name: n })} />)}
            </div>
          )}
          {editing ? (
            <div className="msg-edit" onClick={e => e.stopPropagation()}>
              <textarea autoFocus rows={3} maxLength={1000} value={draft} onChange={e => setDraft(e.target.value)}
                onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey && enterSends()) { e.preventDefault(); saveEdit() } if (e.key === 'Escape') setEditing(false) }} />
              <div className="msg-edit-btns">
                <button type="button" onClick={() => setEditing(false)}>Cancel</button>
                <button type="button" className="save" onClick={saveEdit} disabled={!draft.trim()}>Save</button>
              </div>
            </div>
          ) : m.body ? <div className="msg-bubble-body">{m.body}</div> : null}
          {footer}
        </div>
        {reactions.length > 0 && (
          <div className="msg-reacts">
            {reactions.map(r => (
              <button key={r.emoji} type="button" className={`msg-react${r.mine ? ' mine' : ''}`} title={r.names.join(', ')} onClick={() => onReact(r.emoji)}>
                <span>{r.emoji}</span>{r.count > 1 && <b>{r.count}</b>}
              </button>
            ))}
          </div>
        )}
        {!editing && (
          <div className={`msg-tools${tray || more ? ' open' : ''}`}>
            <button type="button" aria-label="React" title="React" onClick={e => { e.stopPropagation(); setMore(false); setTray(v => !v) }}>☺</button>
            {onReply && <button type="button" aria-label="Reply" title="Reply" onClick={() => { setTools(false); onReply() }}>↩</button>}
            {(canEdit || canDelete) && <button type="button" aria-label="More" title="Edit or delete" onClick={e => { e.stopPropagation(); setTray(false); setMore(v => !v) }}>⋯</button>}
            {tray && (
              <div className="msg-tray" role="menu" onClick={e => e.stopPropagation()}>
                {REACTIONS.map(e => (
                  <button key={e} type="button" role="menuitem" className={reactions.some(r => r.emoji === e && r.mine) ? 'mine' : ''} onClick={() => { setTray(false); onReact(e) }}>{e}</button>
                ))}
              </div>
            )}
            {more && (
              <div className="msg-menu msg-bubble-menu" role="menu" onClick={e => e.stopPropagation()}>
                {canEdit && m.body && <button type="button" role="menuitem" onClick={() => { setMore(false); setTools(false); setDraft(m.body); setEditing(true) }}><strong>✏️ Edit</strong><small>Fix your message (shows “edited”)</small></button>}
                {canDelete && <button type="button" role="menuitem" className="danger" onClick={() => { setMore(false); onDelete() }}><strong>🗑 Delete message</strong><small>{mine ? 'Shows “Message deleted” for everyone' : 'Remove it for everyone (manager)'}</small></button>}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  )
}

// Scroll to a message and flash it (reply quotes, search results).
function jumpTo(domId) {
  const el = document.getElementById(domId)
  if (!el) return false
  el.scrollIntoView({ behavior: 'smooth', block: 'center' })
  el.classList.remove('msg-flash'); void el.offsetWidth; el.classList.add('msg-flash')
  return true
}

function dayRows(items) {
  const rows = []
  let lastDay = ''
  for (const m of items || []) {
    const day = new Date(m.createdAt).toLocaleDateString('en-US', { weekday: 'long', month: 'short', day: 'numeric' })
    if (day !== lastDay) { rows.push({ divider: day }); lastDay = day }
    rows.push(m)
  }
  return rows
}

// Keep the same list (no jump/scroll) unless something actually changed.
const listSig = list => (list || []).map(m => `${m.id}:${m.readAt ? 1 : 0}:${m.email?.status || ''}:${m.deleted ? 'd' : ''}:${m.editedAt || ''}:${(m.seenBy || []).length}:${(m.reactions || []).map(r => r.emoji + r.count + (r.mine ? 1 : 0)).join('')}`).join(',')

// Scroll to the bottom on open / new message (not on a reaction); jump to a search hit when asked.
function useThreadScroll(items, endRef, prefix, focusId, focusAt) {
  const lastCount = useRef(0)
  const focused = useRef(null)
  useEffect(() => {
    const n = items?.length || 0
    const wantFocus = focusId && focused.current !== `${focusId}:${focusAt}`
    if (wantFocus && items?.some(m => m.id === focusId)) {
      focused.current = `${focusId}:${focusAt}`
      lastCount.current = n
      setTimeout(() => jumpTo(`${prefix}${focusId}`), 60)
      return
    }
    if (n !== lastCount.current) { lastCount.current = n; endRef.current?.scrollIntoView({ block: 'end' }) }
  }, [items, focusId, focusAt]) // eslint-disable-line react-hooks/exhaustive-deps
}

function Thread({ token, item, isMine, isManager, meKey, canSend, emailOff, focusId, focusAt, onBack, onSeen, onSent, chatMenu, toast }) {
  const [items, setItems] = useState(null)
  const [error, setError] = useState('')
  const [reply, setReply] = useState(null)   // { id, name, body }
  const [image, setImage] = useState(null)
  const inputRef = useRef(null)
  const endRef = useRef(null)
  const { confirm, confirmModal } = useConfirm()
  const mySide = isMine ? 'staff' : 'manager'

  async function resend() {
    const res = await messageThreadAction(token, item.key, 'resend')
    if (!res.ok) { toast?.error?.(res.error || 'Could not do that'); return }
    const st = res.email?.status
    if (st === 'sent') toast?.success?.('Emailed again')
    else toast?.error?.(st === 'opted_out' ? 'Not emailed — emails are turned off for this person' : `Not emailed — ${res.email?.error || 'unknown reason'}`)
    load()
  }

  const load = useCallback(async () => {
    const res = isMine ? await fetchMyAvailabilityMessages(token) : await fetchPersonAvailabilityMessages(token, item.key)
    if (!res.ok) { setError(res.error || 'Could not load messages'); return }
    setError('')
    setItems(prev => { const next = res.messages || []; return prev && listSig(prev) === listSig(next) ? prev : next })
    onSeen?.()
  }, [token, item.key, isMine]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { load() }, [load])
  useVisibleInterval(load, 30000)
  useThreadScroll(items, endRef, 'msg-dm-', focusId, focusAt)

  async function send(body, attachments, noEmail = false) {
    const opts = { noEmail, replyTo: reply?.id || 0, attachments }
    const res = isMine ? await sendMyAvailabilityMessage(token, body, opts) : await sendPersonAvailabilityMessage(token, item.key, body, opts)
    if (!res.ok) { toast?.error?.(res.error || 'Could not send'); return false }
    setReply(null)
    setItems(res.messages || [])
    onSent?.()
    return true
  }

  async function react(m, emoji) {
    const res = await toggleMessageReaction(token, 'dm', m.id, emoji)
    if (!res.ok) { toast?.error?.(res.error || 'Could not react'); return }
    setItems(list => list.map(x => (x.id === m.id ? { ...x, reactions: res.reactions } : x)))
  }
  async function saveEdit(m, body) {
    const res = await editChatMessage(token, 'dm', m.id, body)
    if (!res.ok) { toast?.error?.(res.error || 'Could not save'); return false }
    load(); return true
  }
  async function remove(m) {
    if (!await confirm('Delete this message? Everyone in the chat will see “Message deleted”.', { confirmLabel: 'Delete', danger: true })) return
    const res = await deleteChatMessage(token, 'dm', m.id)
    if (!res.ok) { toast?.error?.(res.error || 'Could not delete'); return }
    load(); onSent?.()
  }

  const nameOf = r => (r.sender === mySide ? 'You' : (r.senderName || (r.sender === 'manager' ? 'Manager' : item.name)))
  const rows = dayRows(items)
  const headerMenu = [...(!isMine ? [{ label: '✉️ Email the latest message again', sub: 'Sends your last message to their email right now', onClick: resend }] : []), ...(chatMenu || [])]

  return (
    <div className="msg-thread">
      <div className="msg-thread-head">
        {onBack && <button type="button" className="msg-back" onClick={onBack} aria-label="Back to conversations">‹</button>}
        <span className={`msg-avatar${isMine ? ' me' : ''}`}>{isMine ? '✉' : initials(item.name)}</span>
        <div className="msg-thread-title">
          <strong>{item.name}{item.muted && <span className="msg-title-flag" title="Muted"> 🔕</span>}</strong>
          <span>{item.sub}{emailOff ? ' · emails turned off' : ''}</span>
        </div>
        <MenuButton items={headerMenu} title="Chat options"><>⋮ <span>Actions</span></></MenuButton>
      </div>
      <div className="msg-bubbles">
        {error && <div className="msg-error">{error}</div>}
        {!items && !error && <div className="msg-loading">Loading…</div>}
        {items && items.length === 0 && (
          <div className="msg-empty-thread">{isMine ? 'No messages yet. Your managers can message you here, and you can reply.' : `No messages with ${item.name.split(' ')[0]} yet. Write the first one below.`}</div>
        )}
        {rows.map((r, idx) => {
          if (r.divider) return <div key={`d${idx}`} className="msg-day"><span>{r.divider}</span></div>
          const mine = r.sender === mySide
          const writer = !!meKey && r.senderKey === meKey
          return (
            <Bubble key={r.id} token={token} m={r} mine={mine} name={nameOf(r)} domId={`msg-dm-${r.id}`}
              canEdit={writer} canDelete={writer || (isManager && !isMine)}
              onJump={id => jumpTo(`msg-dm-${id}`)} onOpenImage={setImage}
              onReply={canSend ? () => { setReply({ id: r.id, name: nameOf(r), body: (r.body || '').slice(0, 160) }); inputRef.current?.focus() } : null}
              onReact={e => react(r, e)} onSaveEdit={b => saveEdit(r, b)} onDelete={() => remove(r)}
              footer={mine ? (() => {
                const em = emailLabel(r)
                return (
                  <div className="msg-bubble-read">
                    {r.readAt ? 'Seen' : 'Sent'}
                    {em && <> · <span className={`msg-email-st ${em.tone}`} title={em.title || ''}>{em.text}</span></>}
                  </div>
                )
              })() : null} />
          )
        })}
        <div ref={endRef} />
      </div>
      {canSend ? (
        <Composer token={token} inputRef={inputRef} toast={toast} reply={reply} onCancelReply={() => setReply(null)}
          placeholder="Write a message…"
          hint={isMine ? 'Your managers see it here.' : `${item.name.split(' ')[0]} sees it here.`}
          emailOption={isMine
            ? { label: 'Also email my managers' }
            : emailOff ? { label: 'Also email', disabled: true, title: 'Emails are turned off for this person' } : { label: `Also email ${item.name.split(' ')[0]}` }}
          onSend={(body, files, email) => send(body, files, !email)} />
      ) : <div className="msg-readonly">You can read messages here. Replying isn’t turned on for your access level.</div>}
      <Lightbox image={image} onClose={() => setImage(null)} />
      {confirmModal}
    </div>
  )
}

// ── A group conversation ──────────────────────────────────────────────────────
function GroupThread({ token, groupId, isManager, meKey, canPost, deptName, focusId, focusAt, onBack, onSeen, onSent, onEdit, onDelete, chatMenu, toast }) {
  const [data, setData] = useState(null)   // { group, members, posts }
  const [error, setError] = useState('')
  const [showMembers, setShowMembers] = useState(false)
  const [reply, setReply] = useState(null)
  const [image, setImage] = useState(null)
  const [seenOpen, setSeenOpen] = useState(null)
  const inputRef = useRef(null)
  const endRef = useRef(null)
  const { confirm, confirmModal } = useConfirm()

  const load = useCallback(async () => {
    const res = await fetchMessageGroup(token, groupId)
    if (!res.ok) { setError(res.error || 'Could not load this group'); return }
    setError('')
    setData(prev => (prev && listSig(prev.posts) === listSig(res.posts) && prev.group.name === res.group.name && prev.members.length === res.members.length ? prev : res))
    onSeen?.()
  }, [token, groupId]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { load() }, [load])
  useVisibleInterval(load, 30000)
  useEffect(() => { const h = e => { if (Number(e.detail) === groupId) load() }; window.addEventListener('orv-group-changed', h); return () => window.removeEventListener('orv-group-changed', h) }, [groupId, load])
  useThreadScroll(data?.posts, endRef, 'msg-g-', focusId, focusAt)

  async function send(body, attachments, email = false) {
    const res = await postGroupMessage(token, groupId, body, { replyTo: reply?.id || 0, email, attachments })
    if (!res.ok) { toast?.error?.(res.error || 'Could not send'); return false }
    setReply(null)
    setData(res)
    if (email) toast?.success?.('Sent — emailing the group')
    onSent?.()
    return true
  }

  async function react(p, emoji) {
    const res = await toggleMessageReaction(token, 'group', p.id, emoji)
    if (!res.ok) { toast?.error?.(res.error || 'Could not react'); return }
    setData(d => ({ ...d, posts: d.posts.map(x => (x.id === p.id ? { ...x, reactions: res.reactions } : x)) }))
  }
  async function saveEdit(p, body) {
    const res = await editChatMessage(token, 'group', p.id, body)
    if (!res.ok) { toast?.error?.(res.error || 'Could not save'); return false }
    load(); return true
  }
  async function remove(p) {
    if (!await confirm('Delete this message? Everyone in the group will see “Message deleted”.', { confirmLabel: 'Delete', danger: true })) return
    const res = await deleteChatMessage(token, 'group', p.id)
    if (!res.ok) { toast?.error?.(res.error || 'Could not delete'); return }
    load(); onSent?.()
  }

  const g = data?.group
  const nameOf = p => (p.mine ? 'You' : p.senderName || 'Someone')
  const rows = dayRows(data?.posts)
  const menu = [
    ...(g?.canManage ? [{ label: '✏️ Edit group', sub: 'Change the name or who’s in it', onClick: () => onEdit(g, data.members) }] : []),
    ...(chatMenu || []),
    ...(g?.canManage ? [{ label: '🗑 Delete group', sub: 'Removes it for everyone in it', danger: true, onClick: onDelete }] : []),
  ]

  return (
    <div className="msg-thread">
      <div className="msg-thread-head">
        {onBack && <button type="button" className="msg-back" onClick={onBack} aria-label="Back to conversations">‹</button>}
        <span className="msg-avatar group">👥</span>
        <div className="msg-thread-title">
          <strong>{g?.name || 'Group'}</strong>
          {data && <button type="button" className="msg-members-link" onClick={() => setShowMembers(v => !v)}>{data.members.length} people{g?.createdBy ? ` · made by ${g.createdBy}` : ''} {showMembers ? '▴' : '▾'}</button>}
        </div>
        <MenuButton items={menu} title="Group options"><>⋮ <span>Group</span></></MenuButton>
      </div>
      {showMembers && data && (
        <div className="msg-members">
          {data.members.map(m => <span key={m.key} className="msg-member"><i>{initials(m.name)}</i>{m.name}{m.departmentId ? <small>{deptName(m.departmentId)}</small> : null}</span>)}
        </div>
      )}
      <div className="msg-bubbles">
        {error && <div className="msg-error">{error}</div>}
        {!data && !error && <div className="msg-loading">Loading…</div>}
        {data && data.posts.length === 0 && <div className="msg-empty-thread">No messages in this group yet. Say hello below 👋</div>}
        {rows.map((r, idx) => {
          if (r.divider) return <div key={`d${idx}`} className="msg-day"><span>{r.divider}</span></div>
          const writer = r.mine || (!!meKey && r.senderKey === meKey)
          const others = (data?.members?.length || 1) - 1
          const seen = r.seenBy || []
          return (
            <Bubble key={r.id} token={token} m={r} mine={r.mine} name={nameOf(r)} domId={`msg-g-${r.id}`}
              canEdit={writer} canDelete={writer || isManager}
              onJump={id => jumpTo(`msg-g-${id}`)} onOpenImage={setImage}
              onReply={canPost ? () => { setReply({ id: r.id, name: nameOf(r), body: (r.body || '').slice(0, 160) }); inputRef.current?.focus() } : null}
              onReact={e => react(r, e)} onSaveEdit={b => saveEdit(r, b)} onDelete={() => remove(r)}
              footer={r.mine && !r.deleted ? (
                <div className="msg-bubble-read">
                  <button type="button" className="msg-seen" onClick={e => { e.stopPropagation(); setSeenOpen(seenOpen === r.id ? null : r.id) }}
                    title={seen.length ? `Seen by ${seen.join(', ')}` : 'Nobody has seen it yet'}>
                    {seen.length === 0 ? 'Sent' : seen.length >= others ? `Seen by everyone ✓✓` : `Seen by ${seen.length} ✓`}
                  </button>
                  {seenOpen === r.id && <div className="msg-seen-list">{seen.length ? seen.join(', ') : 'Nobody yet'}</div>}
                </div>
              ) : null} />
          )
        })}
        <div ref={endRef} />
      </div>
      {canPost ? (
        <Composer token={token} inputRef={inputRef} toast={toast} reply={reply} onCancelReply={() => setReply(null)}
          placeholder={`Message ${g?.name || 'the group'}…`}
          hint="Everyone in the group sees it here."
          emailOption={isManager ? { label: 'Also email everyone', title: 'For important news — each member also gets an email' } : null}
          onSend={(body, files, email) => send(body, files, !!email)} />
      ) : <div className="msg-readonly">You can read this group. Writing isn’t turned on for your access level.</div>}
      <Lightbox image={image} onClose={() => setImage(null)} />
      {confirmModal}
    </div>
  )
}

// ── People picker (New message / New group) ───────────────────────────────────
function PeoplePicker({ people, departments, deptName, picked, setPicked }) {
  const [dept, setDept] = useState('all')
  const [query, setQuery] = useState('')
  const shown = people.filter(p => (dept === 'all' || p.departmentId === dept) && (!query.trim() || p.name.toLowerCase().includes(query.trim().toLowerCase())))
  const allShownPicked = shown.length > 0 && shown.every(p => picked.has(p.key))
  const toggle = key => setPicked(s => { const n = new Set(s); if (n.has(key)) n.delete(key); else n.add(key); return n })
  const toggleAll = () => setPicked(s => { const n = new Set(s); shown.forEach(p => (allShownPicked ? n.delete(p.key) : n.add(p.key))); return n })
  return (
    <>
      <div className="msg-modal-filters">
        <input type="search" placeholder="Search people…" value={query} onChange={e => setQuery(e.target.value)} />
        {departments.length > 1 && (
          <select value={dept} onChange={e => setDept(e.target.value)}>
            <option value="all">All departments</option>
            {departments.map(d => <option key={d.id} value={d.id}>{d.name}</option>)}
          </select>
        )}
      </div>
      <div className="msg-pick-list">
        {shown.length > 1 && (
          <label className="msg-pick all"><input type="checkbox" checked={allShownPicked} onChange={toggleAll} /> Select everyone shown ({shown.length})</label>
        )}
        {shown.map(p => (
          <label key={p.key} className="msg-pick">
            <input type="checkbox" checked={picked.has(p.key)} onChange={() => toggle(p.key)} />
            <span className="msg-pick-name">{p.name}</span>
            <span className="msg-pick-dept">{deptName(p.departmentId)}{p.emailOff ? ' · no emails' : ''}</span>
          </label>
        ))}
        {shown.length === 0 && <div className="msg-empty-list">Nobody matches.</div>}
      </div>
    </>
  )
}

function ComposeModal({ token, people, departments, deptName, onClose, onSent }) {
  const [picked, setPicked] = useState(() => new Set())
  const [text, setText] = useState('')
  const [alsoEmail, setAlsoEmail] = useState(false)
  const [sending, setSending] = useState(false)
  const [error, setError] = useState('')

  async function send(e) {
    e.preventDefault()
    const keys = [...picked]
    if (!keys.length) { setError('Pick at least one person'); return }
    if (!text.trim()) { setError('Write a message first'); return }
    setSending(true); setError('')
    const res = keys.length === 1 ? await sendPersonAvailabilityMessage(token, keys[0], text.trim(), { noEmail: !alsoEmail }) : await sendBroadcastMessage(token, keys, text.trim(), { noEmail: !alsoEmail })
    setSending(false)
    if (!res.ok) { setError(res.error || 'Could not send'); return }
    onSent(keys)
  }

  return (
    <div className="msg-modal-overlay" onClick={onClose}>
      <form className="msg-modal" onClick={e => e.stopPropagation()} onSubmit={send}>
        <div className="msg-modal-head">
          <strong>New message</strong>
          <button type="button" onClick={onClose} aria-label="Close">✕</button>
        </div>
        <div className="msg-modal-body">
          <span className="msg-label">To {picked.size > 0 && <em>{picked.size} selected</em>}</span>
          <PeoplePicker people={people} departments={departments} deptName={deptName} picked={picked} setPicked={setPicked} />
          <label className="msg-label" htmlFor="msg-compose-text">Message</label>
          <textarea id="msg-compose-text" rows={4} maxLength={1000} value={text} onChange={e => setText(e.target.value)}
            placeholder={picked.size > 1 ? 'Each person gets this in their own conversation.' : 'Write your message…'} />
          <label className={`msg-also-email big${alsoEmail ? ' on' : ''}`}>
            <input type="checkbox" checked={alsoEmail} onChange={e => setAlsoEmail(e.target.checked)} />
            <span>✉️ Also send it by email{picked.size > 1 ? ' to each person' : ''}</span>
          </label>
          {error && <div className="msg-error">{error}</div>}
        </div>
        <div className="msg-modal-foot">
          <button type="button" className="msg-btn-ghost" onClick={onClose}>Cancel</button>
          <button type="submit" className="msg-btn" disabled={sending}>{sending ? 'Sending…' : `${picked.size > 1 ? `Send to ${picked.size} people` : 'Send'}${alsoEmail ? ' + email' : ''}`}</button>
        </div>
      </form>
    </div>
  )
}

// New group / Edit group (managers only).
function GroupModal({ token, mode, group, members, people, departments, deptName, onClose, onSaved }) {
  const editing = mode === 'edit'
  const peopleKeys = useMemo(() => new Set(people.map(p => p.key)), [people])
  const [name, setName] = useState(editing ? group?.name || '' : '')
  const [picked, setPicked] = useState(() => new Set(editing ? (members || []).map(m => m.key).filter(k => peopleKeys.has(k)) : []))
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  // Members I can't see (another department, or me) stay in the group.
  const hidden = editing ? (members || []).filter(m => !peopleKeys.has(m.key)) : []

  async function save(e) {
    e.preventDefault()
    if (!name.trim()) { setError('Give the group a name'); return }
    if (!picked.size) { setError('Add at least one person'); return }
    setSaving(true); setError('')
    const res = editing ? await updateMessageGroup(token, group.id, { name: name.trim(), members: [...picked] }) : await createMessageGroup(token, name.trim(), [...picked])
    setSaving(false)
    if (!res.ok) { setError(res.error || 'Could not save'); return }
    onSaved(editing ? group.id : res.id, !editing)
  }

  return (
    <div className="msg-modal-overlay" onClick={onClose}>
      <form className="msg-modal" onClick={e => e.stopPropagation()} onSubmit={save}>
        <div className="msg-modal-head">
          <strong>{editing ? 'Edit group' : 'New group'}</strong>
          <button type="button" onClick={onClose} aria-label="Close">✕</button>
        </div>
        <div className="msg-modal-body">
          <label className="msg-label" htmlFor="msg-group-name">Group name</label>
          <input id="msg-group-name" className="msg-input" maxLength={80} placeholder="e.g. Morning cashiers" value={name} onChange={e => setName(e.target.value)} autoFocus={!editing} />
          <span className="msg-label">People {picked.size > 0 && <em>{picked.size} selected</em>}</span>
          <PeoplePicker people={people} departments={departments} deptName={deptName} picked={picked} setPicked={setPicked} />
          <p className="msg-hint">Everyone in the group can read, post, reply and react. Only managers can make groups or change them. {editing ? '' : 'You’re added automatically.'}
            {hidden.length > 0 && <> Also in it: {hidden.map(m => m.name).join(', ')}.</>}</p>
          {error && <div className="msg-error">{error}</div>}
        </div>
        <div className="msg-modal-foot">
          <button type="button" className="msg-btn-ghost" onClick={onClose}>Cancel</button>
          <button type="submit" className="msg-btn" disabled={saving}>{saving ? 'Saving…' : editing ? 'Save' : `Make group${picked.size ? ` (${picked.size + 1})` : ''}`}</button>
        </div>
      </form>
    </div>
  )
}
