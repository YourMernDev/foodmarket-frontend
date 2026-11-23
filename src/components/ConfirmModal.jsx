import { useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'

export default function ConfirmModal({ message, confirmLabel = 'Confirm', cancelLabel = 'Cancel', danger = false, onConfirm, onCancel }) {
  const confirmRef = useRef(null)

  useEffect(() => {
    confirmRef.current?.focus()
    function onKey(e) {
      if (e.key === 'Escape') onCancel()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onCancel])

  return (
    <div className="cm-backdrop" onClick={onCancel}>
      <div className="cm-modal" onClick={e => e.stopPropagation()}>
        <div className="cm-icon">{danger ? '⚠️' : '💬'}</div>
        <p className="cm-message" style={{ whiteSpace: 'pre-line' }}>{message}</p>
        <div className="cm-actions">
          <button className="cm-btn-cancel" onClick={onCancel}>{cancelLabel}</button>
          <button
            ref={confirmRef}
            className={`cm-btn-confirm ${danger ? 'danger' : ''}`}
            onClick={onConfirm}
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  )
}

// Promise-based drop-in for window.confirm using the app's own dialog:
//   const { confirm, confirmModal } = useConfirm()
//   if (!await confirm('Delete this?', { confirmLabel: 'Delete', danger: true })) return
//   ...and render {confirmModal} somewhere in the component.
export function useConfirm() {
  const [state, setState] = useState(null)
  const confirm = useCallback((message, options = {}) => new Promise(resolve => setState({ message, options, resolve })), [])
  const close = useCallback(result => {
    setState(s => { s?.resolve(result); return null })
  }, [])
  const confirmModal = state ? createPortal(
    <ConfirmModal
      message={state.message}
      confirmLabel={state.options.confirmLabel}
      cancelLabel={state.options.cancelLabel}
      danger={state.options.danger}
      onConfirm={() => close(true)}
      onCancel={() => close(false)}
    />
  , document.body) : null
  return { confirm, confirmModal }
}
