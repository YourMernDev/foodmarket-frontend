import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { formatFileSize, renameDocumentFile, documentFileName, MAX_DOCUMENT_MB } from '../documentUpload.js'

// Types offered when attaching an invoice document (Inventory → Invoices).
export const RECEIVING_DOCUMENT_TYPES = [
  { id: 'invoice', label: 'Invoice' },
  { id: 'balance_sheet', label: 'Balance Sheet' },
  { id: 'credit_memo', label: 'Credit Memo' },
  { id: 'packing_slip', label: 'Packing Slip' },
  { id: 'delivery_receipt', label: 'Delivery Receipt' },
  { id: 'purchase_order', label: 'Purchase Order' },
  { id: 'other', label: 'Other' },
]

const stripExtension = fileName => String(fileName || '').replace(/\.[^.]+$/, '')

// A small form shown after a document is picked, before it is uploaded:
//   • Attachment name (required) — pre-filled from the file's own name; this is
//     exactly what the attachment is called in the list afterwards.
//   • Document type (required) — Invoice, Balance Sheet, …
// Picking a type suggests a name ("Balance Sheet - <file name>") until the user has
// typed their own, so it never overwrites something they wrote.
//
// `remaining` (optional) is how many more documents are queued behind this one.
// `prepared` is the result of prepareDocumentFile() ({ file, originalSize, compressed }).
// `types` items are { id, label, category? } — `category` is what the caller sends
// to a server that has its own fixed list; it defaults to `id`.
//
// Name dropdown mode (`pickName`, Finance): the name is picked from `types` instead
// of typed, with `customNames` (names typed before) and "Type my own name…" under
// it — no separate type field. `nameSuffix` (e.g. the invoice number) is added to
// the file name. onConfirm then also gets `docLabel`, the picked/typed name alone.
const OWN_NAME = '__own__'
export default function DocumentUploadDialog({ prepared, types, busy = false, error = '', remaining = 0, onCancel, onConfirm, pickName = false, customNames = [], nameSuffix = '', ownTypeId = 'other' }) {
  if (pickName) return <NamePickerDialog {...{ prepared, types, busy, error, remaining, onCancel, onConfirm, customNames, nameSuffix, ownTypeId }} />
  return <TypedNameDialog {...{ prepared, types, busy, error, remaining, onCancel, onConfirm }} />
}

function FileSummary({ file, originalSize, compressed, maxMb = MAX_DOCUMENT_MB }) {
  return (
    <div className="doc-upload-file">
      <strong>{file.name}</strong>
      <small>
        {compressed
          ? `${formatFileSize(originalSize)} → compressed to ${formatFileSize(file.size)}`
          : formatFileSize(file.size)}
        {` · max ${maxMb} MB`}
      </small>
    </div>
  )
}

function NamePickerDialog({ prepared, types, busy, error, remaining, onCancel, onConfirm, customNames, nameSuffix, ownTypeId }) {
  const { file } = prepared
  const [choice, setChoice] = useState('') // a type id, "c:<custom name>" or OWN_NAME
  const [ownName, setOwnName] = useState('')
  const ownRef = useRef(null)
  const presetLabels = new Set(types.map(t => t.label.toLowerCase()))
  const used = customNames.filter(n => n && !presetLabels.has(n.toLowerCase()))

  useEffect(() => {
    function onKey(e) { if (e.key === 'Escape' && !busy) onCancel() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onCancel, busy])
  useEffect(() => { if (choice === OWN_NAME) ownRef.current?.focus() }, [choice])

  const preset = types.find(t => t.id === choice) || null
  const docLabel = (preset ? preset.label : choice === OWN_NAME ? ownName : choice.startsWith('c:') ? choice.slice(2) : '').replace(/\s+/g, ' ').trim()
  const typeId = preset ? preset.id : ownTypeId
  const fullName = docLabel && nameSuffix ? `${docLabel} ${nameSuffix}` : docLabel
  const canSubmit = !!docLabel && !busy

  function submit(e) {
    e.preventDefault()
    e.stopPropagation() // React bubbles through portals — keep this out of any parent <form>
    if (!canSubmit) return
    const type = preset || { id: typeId, label: docLabel }
    onConfirm({ type, category: type.category || type.id, label: fullName, docLabel, file: renameDocumentFile(file, fullName) })
  }

  return createPortal(
    <div className="doc-upload-overlay" onClick={e => { if (e.target === e.currentTarget && !busy) onCancel() }}>
      <form className="doc-upload-box" onSubmit={submit}>
        <div className="doc-upload-head">
          Attach document
          {remaining > 0 && <span className="doc-upload-remaining">{remaining} more after this one</span>}
        </div>
        <div className="doc-upload-body">
          <FileSummary {...prepared} />
          <label className="doc-upload-field">
            <span>Document name <em className="doc-upload-required">*</em></span>
            <select className="inv-input" value={choice} onChange={e => setChoice(e.target.value)} required disabled={busy} autoFocus>
              <option value="">Select a name…</option>
              {types.map(t => <option key={t.id} value={t.id}>{t.label}</option>)}
              {used.length > 0 && (
                <optgroup label="Names added before">
                  {used.map(n => <option key={n} value={`c:${n}`}>{n}</option>)}
                </optgroup>
              )}
              <option value={OWN_NAME}>+ Type my own name…</option>
            </select>
          </label>
          {choice === OWN_NAME && (
            <label className="doc-upload-field">
              <span>Your name for it <em className="doc-upload-required">*</em></span>
              <input
                ref={ownRef}
                className="inv-input"
                value={ownName}
                onChange={e => setOwnName(e.target.value)}
                placeholder="e.g. Fuel surcharge letter"
                maxLength={80}
                required
                disabled={busy}
              />
              <small className="doc-upload-note">It will be in this list next time.</small>
            </label>
          )}
          {fullName && <div className="doc-upload-preview">Will be saved as: <strong>{documentFileName(fullName, file)}</strong></div>}
          {error && <div className="doc-upload-error">{error}</div>}
        </div>
        <div className="doc-upload-foot">
          <button type="button" className="inv-btn" onClick={onCancel} disabled={busy}>Cancel</button>
          <button type="submit" className="inv-btn primary" disabled={!canSubmit}>{busy ? 'Uploading…' : 'Attach'}</button>
        </div>
      </form>
    </div>,
    document.body
  )
}

function TypedNameDialog({ prepared, types, busy, error, remaining, onCancel, onConfirm }) {
  const { file } = prepared
  const originalName = stripExtension(file.name)

  const [name, setName] = useState(originalName)
  const [nameEdited, setNameEdited] = useState(false)
  const [typeId, setTypeId] = useState('')
  const nameRef = useRef(null)

  // Land on the name field with its text selected, so typing replaces it.
  useEffect(() => { nameRef.current?.select() }, [])

  useEffect(() => {
    function onKey(e) { if (e.key === 'Escape' && !busy) onCancel() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onCancel, busy])

  const type = types.find(t => t.id === typeId) || null
  const label = name.trim()
  const canSubmit = !!type && !!label && !busy

  function chooseType(id) {
    setTypeId(id)
    const chosen = types.find(t => t.id === id)
    if (!nameEdited && chosen) setName(chosen.id === 'other' ? originalName : `${chosen.label} - ${originalName}`)
  }

  function submit(e) {
    e.preventDefault()
    e.stopPropagation() // React bubbles through portals — keep this out of any parent <form>
    if (!canSubmit) return
    onConfirm({ type, category: type.category || type.id, label, file: renameDocumentFile(file, label) })
  }

  return createPortal(
    <div className="doc-upload-overlay" onClick={e => { if (e.target === e.currentTarget && !busy) onCancel() }}>
      <form className="doc-upload-box" onSubmit={submit}>
        <div className="doc-upload-head">
          Attach document
          {remaining > 0 && <span className="doc-upload-remaining">{remaining} more after this one</span>}
        </div>
        <div className="doc-upload-body">
          <FileSummary {...prepared} />

          <label className="doc-upload-field">
            <span>Attachment name <em className="doc-upload-required">*</em></span>
            <input
              ref={nameRef}
              className="inv-input"
              value={name}
              onChange={e => { setName(e.target.value); setNameEdited(true) }}
              placeholder="e.g. Invoice 35489 - Sept 2026"
              maxLength={100}
              required
              disabled={busy}
            />
          </label>

          <label className="doc-upload-field">
            <span>Document type <em className="doc-upload-required">*</em></span>
            <select className="inv-input" value={typeId} onChange={e => chooseType(e.target.value)} required disabled={busy}>
              <option value="">Select document type…</option>
              {types.map(t => <option key={t.id} value={t.id}>{t.label}</option>)}
            </select>
          </label>

          {label && <div className="doc-upload-preview">Will be saved as: <strong>{documentFileName(label, file)}</strong></div>}
          {error && <div className="doc-upload-error">{error}</div>}
        </div>
        <div className="doc-upload-foot">
          <button type="button" className="inv-btn" onClick={onCancel} disabled={busy}>Cancel</button>
          <button type="submit" className="inv-btn primary" disabled={!canSubmit}>{busy ? 'Uploading…' : 'Attach'}</button>
        </div>
      </form>
    </div>,
    document.body
  )
}
