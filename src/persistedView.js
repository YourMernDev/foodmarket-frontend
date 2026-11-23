// View state (which inner tab/station is open) that survives the topbar
// Refresh button and a full page reload. Stored per browser tab in
// sessionStorage, so two open tabs don't fight over it and a fresh login
// window starts clean.
import { useEffect, useState } from 'react'

export function usePersistedView(key, initial) {
  const storageKey = `orv_view_${key}`
  const [value, setValue] = useState(() => {
    try {
      const saved = sessionStorage.getItem(storageKey)
      if (saved !== null) return JSON.parse(saved)
    } catch {}
    return typeof initial === 'function' ? initial() : initial
  })
  useEffect(() => {
    try { sessionStorage.setItem(storageKey, JSON.stringify(value)) } catch {}
  }, [storageKey, value])
  return [value, setValue]
}
