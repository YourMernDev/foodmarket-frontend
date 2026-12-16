import { useEffect, useRef, useState } from 'react'
import { deleteFinanceDocument, fetchFinanceDocumentFile, fetchFinanceDocuments, uploadFinanceDocument } from '../api.js'
import { documentUploadHint, formatFileSize, prepareDocumentFile } from '../documentUpload.js'

// finance.php accepts up to 10 MB per document (other upload screens stay at 5 MB).
const FINANCE_DOCUMENT_MB = 10
import DocumentUploadDialog from './DocumentUploadDialog.jsx'
import ConfirmModal from './ConfirmModal.jsx'

// Names offered in the "Document name" dropdown. Ids must match
// FINANCE_DOCUMENT_TYPES in finance.php; a typed name is stored as 'custom'
// and offered again under "Names added before".
export const FINANCE_DOCUMENT_TYPES = [
  { id: 'invoice', label: 'Invoice' },
  { id: 'statement', label: 'Statement' },
  { id: 'credit_memo', label: 'Credit Memo' },
  { id: 'check_copy', label: 'Check Copy' },
  { id: 'payment_receipt', label: 'Payment Receipt' },
  { id: 'ach_confirmation', label: 'ACH / Wire Confirmation' },
  { id: 'packing_slip', label: 'Packing Slip' },
  { id: 'delivery_receipt', label: 'Delivery Receipt' },
]

function formatUploaded(value) {
  const d = new Date(String(value || '').replace(' ', 'T'))
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })
}

// Documents box on the Finance invoice form. A saved invoice uploads straight
// away; a new one keeps the picked files in `queued` (owned by the form), which
// the form uploads right after the invoice is saved.
export default function FinanceDocuments({ token, invoiceId, invoiceNumber, canEdit, customNames, onCustomName, queued, setQueued, onCountChange }) {
  const [docs, setDocs] = useState([])
  // Files attached on the Inventory receiving invoice this entry came from —
  // shown here read-only (they're added/removed in Invoice Tracker).
  const [recDocs, setRecDocs] = useState([])
  const [loading, setLoading] = useState(!!invoiceId)
  const [error, setError] = useState('')
  const [prepared, setPrepared] = useState(null)
  const [uploadError, setUploadError] = useState('')
  const [busy, setBusy] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(null)
  const fileRef = useRef(null)

  useEffect(() => {
    if (!invoiceId) return
    let cancelled = false
    fetchFinanceDocuments(token, invoiceId).then(res => {
      if (cancelled) return
      if (res.ok) { setDocs(res.documents || []); setRecDocs(res.receivingDocuments || []) }
      else setError(res.error || 'Could not load documents')
      setLoading(false)
    })
    return () => { cancelled = true }
  }, [token, invoiceId])

  async function pickFile(e) {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    setError('')
    const result = await prepareDocumentFile(file, { maxMb: FINANCE_DOCUMENT_MB })
    if (!result.ok) { setError(result.error); return }
    setUploadError('')
    setPrepared(result)
  }

  async function attach({ type, docLabel, file }) {
    if (type.id === 'custom') onCustomName(docLabel)
    if (!invoiceId) {
      setQueued(q => [...q, { key: `${Date.now()}-${q.length}`, file, docType: type.id, docLabel }])
      setPrepared(null)
      return
    }
    setBusy(true)
    setUploadError('')
    const res = await uploadFinanceDocument(token, invoiceId, file, type.id, docLabel)
    setBusy(false)
    if (!res.ok) { setUploadError(res.error || 'Upload failed'); return }
    const next = [res.document, ...docs]
    setDocs(next)
    onCountChange?.(next.length + recDocs.length)
    setPrepared(null)
  }

  async function view(doc, fromReceiving = false) {
    // Open the tab synchronously in the click so pop-up blockers allow it.
    const tab = window.open('', '_blank')
    if (tab) tab.document.write('<p style="font-family:sans-serif;padding:24px">Loading document…</p>')
    const res = await fetchFinanceDocumentFile(token, invoiceId, doc.id, fromReceiving)
    if (!res.ok) {
      tab?.close()
      setError(res.error)
      return
    }
    if (tab) tab.location.href = res.url
    else {
      const a = document.createElement('a')
      a.href = res.url
      a.download = doc.name
      a.click()
    }
    setTimeout(() => URL.revokeObjectURL(res.url), 60000)
  }

  async function remove(doc) {
    setConfirmDelete(null)
    const res = await deleteFinanceDocument(token, invoiceId, doc.id)
    if (!res.ok) { setError(res.error || 'Could not delete'); return }
    const next = docs.filter(d => d.id !== doc.id)
    setDocs(next)
    onCountChange?.(next.length + recDocs.length)
  }

  const empty = !loading && docs.length === 0 && recDocs.length === 0 && queued.length === 0

  return (
    <div className="emp-docs fin-docs">
      <div className="emp-docs-head">
        <div>
          <strong>Documents</strong>
          <small>Invoice copy, statement, check copy… · {documentUploadHint(FINANCE_DOCUMENT_MB)}</small>
        </div>
        {canEdit && <button type="button" className="inv-btn primary fin-docs-add" onClick={() => fileRef.current?.click()}>+ Attach document</button>}
        <input ref={fileRef} type="file" accept="application/pdf,image/*" hidden onChange={pickFile} />
      </div>
      {error && <div className="emp-docs-error">{error}</div>}
      {loading ? (
        <div className="emp-docs-empty">Loading…</div>
      ) : empty ? (
        <div className="emp-docs-empty">No documents attached yet.</div>
      ) : (
        <ul className="emp-docs-list">
          {queued.map(q => (
            <li key={q.key}>
              <span className="emp-docs-type">{q.docLabel}</span>
              <span className="emp-docs-name fin-docs-queued">{q.file.name}</span>
              <span className="emp-docs-meta">{formatFileSize(q.file.size)} · uploads when you save</span>
              <span className="emp-docs-actions">
                <button type="button" className="settings-secondary-btn emp-docs-delete" onClick={() => setQueued(list => list.filter(x => x.key !== q.key))}>Remove</button>
              </span>
            </li>
          ))}
          {docs.map(doc => (
            <li key={doc.id}>
              <span className="emp-docs-type">{doc.label}</span>
              <button type="button" className="emp-docs-name" onClick={() => view(doc)} title="Open in a new tab">{doc.name}</button>
              <span className="emp-docs-meta">
                {formatFileSize(doc.size)}
                {doc.uploadedAt && ` · ${formatUploaded(doc.uploadedAt)}`}
                {doc.uploadedBy && ` · ${doc.uploadedBy}`}
              </span>
              <span className="emp-docs-actions">
                <button type="button" className="settings-secondary-btn" onClick={() => view(doc)}>View</button>
                {canEdit && <button type="button" className="settings-secondary-btn emp-docs-delete" onClick={() => setConfirmDelete(doc)}>Delete</button>}
              </span>
            </li>
          ))}
          {recDocs.map(doc => (
            <li key={`rec-${doc.id}`}>
              <span className="emp-docs-type">From receiving</span>
              <button type="button" className="emp-docs-name" onClick={() => view(doc, true)} title="Open in a new tab">{doc.name}</button>
              <span className="emp-docs-meta">
                {doc.size ? formatFileSize(doc.size) : 'File missing'}
                {doc.uploadedAt && ` · ${formatUploaded(doc.uploadedAt)}`}
                {doc.uploadedBy && ` · ${doc.uploadedBy}`}
                {' · remove it in Invoice Tracker'}
              </span>
              <span className="emp-docs-actions">
                <button type="button" className="settings-secondary-btn" onClick={() => view(doc, true)} disabled={!doc.size}>View</button>
              </span>
            </li>
          ))}
        </ul>
      )}

      {prepared && (
        <DocumentUploadDialog
          pickName
          prepared={prepared}
          types={FINANCE_DOCUMENT_TYPES}
          customNames={customNames}
          ownTypeId="custom"
          nameSuffix={invoiceNumber ? `- ${invoiceNumber}` : ''}
          busy={busy}
          error={uploadError}
          onCancel={() => { if (!busy) setPrepared(null) }}
          onConfirm={attach}
        />
      )}
      {confirmDelete && (
        <ConfirmModal
          message={`Delete "${confirmDelete.name}"? The file is removed permanently.`}
          confirmLabel="Delete"
          danger
          onConfirm={() => remove(confirmDelete)}
          onCancel={() => setConfirmDelete(null)}
        />
      )}
    </div>
  )
}
