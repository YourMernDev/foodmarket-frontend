import { useEffect, useRef, useState } from 'react'
import { deleteEmployeeDocument, fetchEmployeeDocumentFile, fetchEmployeeDocuments, uploadEmployeeDocument } from '../api.js'
import { DOCUMENT_UPLOAD_HINT, formatFileSize, prepareDocumentFile } from '../documentUpload.js'
import DocumentUploadDialog from './DocumentUploadDialog.jsx'
import ConfirmModal from './ConfirmModal.jsx'

// Types offered when attaching a document to an employee (Time Clock → Employees).
// Ids must match the server's list in index.php (/timeclock-employees/:id/documents).
export const EMPLOYEE_DOCUMENT_TYPES = [
  { id: 'resume', label: 'Resume' },
  { id: 'ssn_card', label: 'SSN Card Copy' },
  { id: 'photo_id', label: "ID / Driver's License" },
  { id: 'work_authorization', label: 'Work Authorization (I-9)' },
  { id: 'tax_form', label: 'Tax Form (W-4)' },
  { id: 'application', label: 'Job Application' },
  { id: 'certification', label: 'Certification / License' },
  { id: 'other', label: 'Other' },
]

const typeLabel = id => EMPLOYEE_DOCUMENT_TYPES.find(t => t.id === id)?.label || 'Other'

function formatUploaded(value) {
  const d = new Date(String(value || '').replace(' ', 'T'))
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })
}

// File cabinet on the Edit Employee form: attach (name + type), view in a new tab, delete.
export default function EmployeeDocuments({ token, employeeRowId, employeeName }) {
  const [docs, setDocs] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [prepared, setPrepared] = useState(null)
  const [uploadError, setUploadError] = useState('')
  const [busy, setBusy] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(null)
  const fileRef = useRef(null)

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setError('')
    fetchEmployeeDocuments(token, employeeRowId).then(res => {
      if (cancelled) return
      if (res.ok) setDocs(res.documents || [])
      else setError(res.error || 'Could not load documents')
      setLoading(false)
    })
    return () => { cancelled = true }
  }, [token, employeeRowId])

  async function pickFile(e) {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    setError('')
    const result = await prepareDocumentFile(file)
    if (!result.ok) { setError(result.error); return }
    setUploadError('')
    setPrepared(result)
  }

  async function upload({ type, file }) {
    setBusy(true)
    setUploadError('')
    const res = await uploadEmployeeDocument(token, employeeRowId, file, type.id)
    setBusy(false)
    if (!res.ok) { setUploadError(res.error || 'Upload failed'); return }
    setDocs(prev => [res.document, ...prev])
    setPrepared(null)
  }

  async function view(doc) {
    // Open the tab synchronously in the click so pop-up blockers allow it.
    const tab = window.open('', '_blank')
    if (tab) tab.document.write('<p style="font-family:sans-serif;padding:24px">Loading document…</p>')
    const res = await fetchEmployeeDocumentFile(token, employeeRowId, doc.id)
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
    const res = await deleteEmployeeDocument(token, employeeRowId, doc.id)
    if (!res.ok) { setError(res.error || 'Could not delete'); return }
    setDocs(prev => prev.filter(d => d.id !== doc.id))
  }

  return (
    <div className="emp-docs">
      <div className="emp-docs-head">
        <div>
          <strong>Documents</strong>
          <small>Resume, SSN card copy, ID, I-9, W-4… · {DOCUMENT_UPLOAD_HINT}</small>
        </div>
        <button type="button" className="btn-primary-sm" onClick={() => fileRef.current?.click()}>+ Attach document</button>
        <input ref={fileRef} type="file" accept="application/pdf,image/*" hidden onChange={pickFile} />
      </div>
      {error && <div className="emp-docs-error">{error}</div>}
      {loading ? (
        <div className="emp-docs-empty">Loading…</div>
      ) : docs.length === 0 ? (
        <div className="emp-docs-empty">No documents attached to {employeeName || 'this employee'} yet.</div>
      ) : (
        <ul className="emp-docs-list">
          {docs.map(doc => (
            <li key={doc.id}>
              <span className={`emp-docs-type emp-docs-type-${doc.type}`}>{typeLabel(doc.type)}</span>
              <button type="button" className="emp-docs-name" onClick={() => view(doc)} title="Open in a new tab">{doc.name}</button>
              <span className="emp-docs-meta">
                {formatFileSize(doc.size)}
                {doc.uploadedAt && ` · ${formatUploaded(doc.uploadedAt)}`}
                {doc.uploadedBy && ` · ${doc.uploadedBy}`}
              </span>
              <span className="emp-docs-actions">
                <button type="button" className="settings-secondary-btn" onClick={() => view(doc)}>View</button>
                <button type="button" className="settings-secondary-btn emp-docs-delete" onClick={() => setConfirmDelete(doc)}>Delete</button>
              </span>
            </li>
          ))}
        </ul>
      )}

      {prepared && (
        <DocumentUploadDialog
          prepared={prepared}
          types={EMPLOYEE_DOCUMENT_TYPES}
          busy={busy}
          error={uploadError}
          onCancel={() => { if (!busy) setPrepared(null) }}
          onConfirm={upload}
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
