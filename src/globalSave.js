// Global "Save All Changes" registry.
// Tabs register their pending save action; the Dashboard topbar button
// triggers every registered pending save. No save logic lives here —
// each tab keeps its own handler and simply exposes it.
import { createContext, useContext, useEffect, useId, useRef } from 'react'

export const GlobalSaveContext = createContext(null)

// hasChanges: whether this saver currently has something to save
// onSave: the tab's existing save function (latest instance is always used)
export function useRegisterGlobalSave(hasChanges, onSave) {
  const ctx = useContext(GlobalSaveContext)
  const id = useId()
  const saveRef = useRef(onSave)
  saveRef.current = onSave

  useEffect(() => {
    if (!ctx) return
    ctx.register(id, { hasChanges: !!hasChanges, onSave: () => saveRef.current() })
    return () => ctx.unregister(id)
  }, [ctx, id, hasChanges])
}
