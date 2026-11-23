import { useEffect, useRef, useState } from 'react'

// Signs the session out after `idleMs` without a tap, key, scroll or wheel; a box
// counts down the last `warningMs`. Times come from Date.now(), so a sleeping device
// or a background tab still signs out on time. Background polling doesn't count as
// activity, so an open but unattended tab still ends.
// `storageKey` keeps the last activity in sessionStorage so the scheduled page
// reload doesn't restart the countdown.
const ACTIVITY_EVENTS = ['pointerdown', 'keydown', 'wheel', 'touchstart', 'scroll']
const STORAGE_WRITE_EVERY_MS = 15 * 1000

// Shared front end devices: the server backstop is FRONT_END_IDLE_SECONDS (5 min).
export const FRONT_END_IDLE = { idleMs: 3 * 60 * 1000, warningMs: 30 * 1000 }
// Email/PIN sessions: matches the server's 4h AUTH_SESSION_IDLE_SECONDS.
export const PORTAL_IDLE = { idleMs: 4 * 60 * 60 * 1000, warningMs: 2 * 60 * 1000, storageKey: 'orv_last_activity' }

function readStoredActivity(storageKey) {
  if (!storageKey) return null
  try {
    const value = Number(sessionStorage.getItem(storageKey))
    return Number.isFinite(value) && value > 0 && value <= Date.now() ? value : null
  } catch {
    return null
  }
}

function storeActivity(storageKey, timestamp) {
  if (!storageKey) return
  try { sessionStorage.setItem(storageKey, String(timestamp)) } catch {}
}

export function clearStoredActivity(storageKey = PORTAL_IDLE.storageKey) {
  try { sessionStorage.removeItem(storageKey) } catch {}
}

export default function IdleGuard({ idleMs, warningMs, storageKey, message, signOutLabel, stayLabel, onTimeout }) {
  const lastActivity = useRef(readStoredActivity(storageKey) ?? Date.now())
  const lastStored = useRef(0)
  const [secondsLeft, setSecondsLeft] = useState(null)   // null = no warning showing
  const onTimeoutRef = useRef(onTimeout)
  onTimeoutRef.current = onTimeout
  const secondsLeftRef = useRef(null)
  secondsLeftRef.current = secondsLeft

  function markActive(timestamp) {
    lastActivity.current = timestamp
    if (timestamp - lastStored.current >= STORAGE_WRITE_EVERY_MS) {
      lastStored.current = timestamp
      storeActivity(storageKey, timestamp)
    }
  }

  useEffect(() => {
    storeActivity(storageKey, lastActivity.current)
    // While the warning is up, only its button counts as "still here".
    const onActivity = () => { if (secondsLeftRef.current === null) markActive(Date.now()) }
    ACTIVITY_EVENTS.forEach(eventName => window.addEventListener(eventName, onActivity, { capture: true, passive: true }))
    const timer = setInterval(() => {
      const left = idleMs - (Date.now() - lastActivity.current)
      if (left <= 0) { clearInterval(timer); onTimeoutRef.current(); return }
      setSecondsLeft(left <= warningMs ? Math.ceil(left / 1000) : null)
    }, 1000)
    return () => {
      clearInterval(timer)
      ACTIVITY_EVENTS.forEach(eventName => window.removeEventListener(eventName, onActivity, { capture: true }))
    }
  }, [idleMs, warningMs, storageKey])

  if (secondsLeft === null) return null

  function stillHere() {
    lastStored.current = 0
    markActive(Date.now())
    setSecondsLeft(null)
  }

  return (
    <div className="cm-backdrop">
      <div className="cm-modal" role="alertdialog" aria-live="assertive">
        <div className="cm-icon">⏱️</div>
        <p className="cm-message">
          <strong>Still there?</strong><br />
          {message(secondsLeft)}
        </p>
        <div className="cm-actions">
          <button className="cm-btn-cancel" onClick={() => onTimeoutRef.current()}>{signOutLabel}</button>
          <button className="cm-btn-confirm" autoFocus onClick={stillHere}>{stayLabel}</button>
        </div>
      </div>
    </div>
  )
}
