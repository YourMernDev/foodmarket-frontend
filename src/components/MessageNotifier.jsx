// New-message alerts for the whole portal (Messages section):
//  • polls GET /availability/unread-summary (45 s while the tab is visible,
//    every 90 s in the background) and reports the unread count for the menu badge;
//  • a new message → a pop-up card (click opens the conversation) + a soft sound,
//    or a browser notification when the portal tab is in the background.
// MessagesTab fires 'orv-messages-changed' after reading/sending so the badge updates at once.
import { useCallback, useEffect, useRef, useState } from 'react'
import { fetchMessagesUnread } from '../api.js'
import { appPath } from '../frontEnd.js'

function chime() {
  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)()
    const tone = (f, at, len) => {
      const o = ctx.createOscillator(); const g = ctx.createGain()
      o.type = 'sine'; o.frequency.value = f
      g.gain.setValueAtTime(0.0001, ctx.currentTime + at)
      g.gain.exponentialRampToValueAtTime(0.18, ctx.currentTime + at + 0.02)
      g.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + at + len)
      o.connect(g); g.connect(ctx.destination); o.start(ctx.currentTime + at); o.stop(ctx.currentTime + at + len + 0.05)
    }
    tone(660, 0, 0.18); tone(990, 0.14, 0.26)
    setTimeout(() => ctx.close?.(), 800)
  } catch {}
}

export default function MessageNotifier({ token, userKey, enabled, onMessagesPage, onCount, onOpen }) {
  const [cards, setCards] = useState([])
  const seenKey = `orv_msg_seen_${userKey || 'me'}`
  const seen = useRef(null)
  const onPage = useRef(onMessagesPage)
  onPage.current = onMessagesPage
  const busy = useRef(false)
  const tick = useRef(0)

  const remember = useCallback(ids => {
    ids.forEach(id => seen.current.add(id))
    try { sessionStorage.setItem(seenKey, JSON.stringify([...seen.current].slice(-80))) } catch {}
  }, [seenKey])

  const addCard = useCallback(card => {
    setCards(list => [...list.filter(c => c.id !== card.id), card].slice(-3))
    setTimeout(() => setCards(list => list.filter(c => c.id !== card.id)), 9000)
  }, [])

  const poll = useCallback(async () => {
    if (!enabled || !token || busy.current) return
    busy.current = true
    const res = await fetchMessagesUnread(token)
    busy.current = false
    if (!res.ok) return
    onCount?.(res.total || 0)
    const items = res.latest || []
    if (seen.current === null) {
      // First check this page load: no pop-ups for what was already waiting —
      // except one summary card per browser session.
      let stored = []
      try { stored = JSON.parse(sessionStorage.getItem(seenKey) || '[]') } catch {}
      seen.current = new Set(stored)
      const fresh = items.filter(i => !seen.current.has(i.id))
      remember(items.map(i => i.id))
      if (fresh.length && res.total > 0 && !onPage.current) {
        addCard({ id: 'summary', from: res.total === 1 ? 'You have a new message' : `You have ${res.total} new messages`, body: fresh[0] ? `${fresh[0].from}: ${fresh[0].body}` : '', open: res.total === 1 && fresh[0] ? fresh[0].open : '' })
      }
      return
    }
    const fresh = items.filter(i => !seen.current.has(i.id)).reverse()
    if (!fresh.length) return
    remember(fresh.map(i => i.id))
    try { window.dispatchEvent(new Event('orv-messages-new')) } catch {}
    if (document.visibilityState !== 'visible') {
      if ('Notification' in window && Notification.permission === 'granted') {
        const f = fresh[fresh.length - 1]
        try {
          const n = new Notification(fresh.length === 1 ? `New message from ${f.from}` : `${fresh.length} new messages`, { body: f.body, icon: appPath('/icons/icon-192.png'), tag: 'orv-message' })
          n.onclick = () => { window.focus(); onOpen?.(f.open); n.close() }
        } catch {}
      }
      return
    }
    chime()
    if (onPage.current) return   // the Messages page refreshes itself
    fresh.slice(-3).forEach(f => addCard({ id: f.id, from: `New message from ${f.from}`, body: f.body, open: f.open }))
  }, [enabled, token, seenKey, remember, addCard, onCount, onOpen])

  useEffect(() => {
    if (!enabled || !token) { onCount?.(0); return undefined }
    poll()
    const id = setInterval(() => {
      tick.current++
      if (document.visibilityState === 'visible' || tick.current % 2 === 0) poll()
    }, 45000)
    let t = null
    const soon = () => { clearTimeout(t); t = setTimeout(poll, 400) }
    const onVis = () => { if (document.visibilityState === 'visible') soon() }
    window.addEventListener('orv-messages-changed', soon)
    document.addEventListener('visibilitychange', onVis)
    return () => { clearInterval(id); clearTimeout(t); window.removeEventListener('orv-messages-changed', soon); document.removeEventListener('visibilitychange', onVis) }
  }, [enabled, token]) // eslint-disable-line react-hooks/exhaustive-deps

  if (!cards.length) return null
  return (
    <div className="msgn-stack" aria-live="polite">
      {cards.map(c => (
        <div key={c.id} role="button" tabIndex={0} className="msgn-card"
          onClick={() => { setCards(l => l.filter(x => x.id !== c.id)); onOpen?.(c.open) }}
          onKeyDown={e => { if (e.key === 'Enter') { setCards(l => l.filter(x => x.id !== c.id)); onOpen?.(c.open) } }}>
          <span className="msgn-icon">💬</span>
          <span className="msgn-main">
            <strong>{c.from}</strong>
            {c.body && <span>{c.body}</span>}
            <em>Tap to open</em>
          </span>
          <button type="button" className="msgn-x" aria-label="Dismiss" onClick={e => { e.stopPropagation(); setCards(l => l.filter(x => x.id !== c.id)) }}>✕</button>
        </div>
      ))}
    </div>
  )
}
