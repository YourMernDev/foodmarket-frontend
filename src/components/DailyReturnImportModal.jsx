import { Fragment, useCallback, useEffect, useMemo, useState } from 'react'
import { analyzeDailyReturnImport, importDailyReturns, fetchDailyReturnImportBatches, fetchDailyReturnImportBatchRows, rollbackDailyReturnImportBatch } from '../api.js'
import ConfirmModal from './ConfirmModal.jsx'

// Credit Memo → Daily Return → "Import Daily Return Excel" (Admin/Owner only).
// Upload → Analyze → Preview → Confirm. Analyze is read-only on the server.
// Confirm Import sends the same file again; the server re-analyzes it and
// writes the whole batch in one transaction. Imported rows are ordinary Daily
// Return records. The history below lists every batch and can roll one back.

const PAGE_SIZE = 50

const FILTERS = [
  { key: 'all', label: 'All rows', test: () => true },
  { key: 'ready', label: 'Ready to Import', test: r => r.ready },
  { key: 'not_ready', label: 'Not ready (blocked)', test: r => !r.ready },
  { key: 'inv_review', label: 'Inventory Match Required', test: r => r.product.status !== 'MATCHED' },
  { key: 'vendor_review', label: 'Vendor Match Required', test: r => r.vendor_match.status === 'NEEDS_REVIEW' },
  { key: 'vendor_blank', label: 'No vendor in sheet', test: r => r.vendor_match.status === 'BLANK' },
  { key: 'missing_upc', label: 'Missing UPC', codes: ['MISSING_UPC'] },
  { key: 'missing_cost', label: 'Missing Cost', codes: ['MISSING_COST'] },
  { key: 'missing_amount', label: 'Missing Amount', codes: ['MISSING_AMOUNT', 'AMOUNT_ERROR'] },
  { key: 'invalid_date', label: 'Invalid Date', codes: ['INVALID_DATE', 'INVALID_EXPIRATION_DATE', 'INVALID_RECEIVE_DATE'] },
  { key: 'amount_mismatch', label: 'Amount Mismatch', codes: ['AMOUNT_MISMATCH'] },
  { key: 'legacy_cr', label: 'Legacy CR Reference', codes: ['LEGACY_CREDIT_DATA'] },
  { key: 'duplicates', label: 'Duplicate / Already Imported', codes: ['ALREADY_IMPORTED', 'ALREADY_IMPORTED_ROW', 'DUPLICATE_IN_FILE', 'POSSIBLE_EXISTING_RECORD'] },
  { key: 'quantity_invalid', label: 'Units not a number', codes: ['QUANTITY_INVALID'] },
  { key: 'condition_missing', label: 'No Issue / condition', codes: ['CONDITION_MISSING'] },
]

function rowMatches(row, filter) {
  if (filter.test) return filter.test(row)
  return row.flags.some(f => filter.codes.includes(f.code))
}

const SUMMARY_CARDS = [
  ['total_rows', 'Total Rows', 'all'],
  ['ready', 'Ready to Import', 'ready'],
  ['inventory_matched', 'Inventory Matched', null],
  ['inventory_match_required', 'Inventory Match Required', 'inv_review'],
  ['vendor_matched', 'Vendor Matched', null],
  ['vendor_match_required', 'Vendor Match Required', 'vendor_review'],
  ['missing_upc', 'Missing UPC', 'missing_upc'],
  ['missing_cost', 'Missing Cost', 'missing_cost'],
  ['missing_amount', 'Missing Amount', 'missing_amount'],
  ['invalid_date', 'Invalid Date', 'invalid_date'],
  ['amount_mismatch', 'Amount Mismatch', 'amount_mismatch'],
  ['legacy_cr', 'Rows With Legacy CR Reference', 'legacy_cr'],
  ['duplicates', 'Duplicate / Already Imported', 'duplicates'],
]

const METHOD_LABELS = {
  EXACT_UPC: 'Exact UPC',
  GTIN: 'UPC (leading zeros)',
  DESCRIPTION: 'Exact name (no UPC in sheet)',
  DESCRIPTION_UPC_CONFLICT: 'Same name, different UPC',
  AMBIGUOUS_EXACT_UPC: 'Several products share this UPC',
  AMBIGUOUS_GTIN: 'Several products share this UPC',
  AMBIGUOUS_DESCRIPTION: 'Several products share this name',
  NONE: 'No match',
  EXACT: 'Exact name',
  NORMALIZED: 'Same name (case/spacing/punctuation)',
  AMBIGUOUS: 'Duplicate vendor names',
}

function fileToBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result).split(',')[1] || '')
    reader.onerror = () => reject(new Error('Could not read the file.'))
    reader.readAsDataURL(file)
  })
}

function formatBytes(n) {
  return n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.round(n / 1024)} KB`
}

function money(display) {
  if (display === '' || display == null) return <span className="dri-blank">—</span>
  return /^-?\d/.test(display) ? `$${display}` : display
}

function ProductMatchCell({ product }) {
  if (product.status === 'MATCHED') {
    return (
      <div className="dri-match">
        <span className="dri-badge ok">Matched</span>
        <small>{METHOD_LABELS[product.method] || product.method}</small>
        <small className="dri-match-name">#{product.id} {product.name}</small>
      </div>
    )
  }
  return (
    <div className="dri-match">
      <span className="dri-badge review">Needs Review</span>
      <small>{METHOD_LABELS[product.method] || product.method}</small>
      {product.suggestion && <small className="dri-match-name">Suggestion: {product.suggestion}</small>}
    </div>
  )
}

function VendorMatchCell({ match }) {
  if (match.status === 'BLANK') return <span className="dri-blank">No vendor in sheet</span>
  if (match.status === 'MATCHED') {
    return (
      <div className="dri-match">
        <span className="dri-badge ok">Matched Vendor</span>
        <small>{METHOD_LABELS[match.method] || match.method}</small>
        <small className="dri-match-name">{match.name}</small>
      </div>
    )
  }
  return (
    <div className="dri-match">
      <span className="dri-badge review">Needs Review</span>
      {match.suggestion && <small className="dri-match-name">Suggestion: {match.suggestion}</small>}
    </div>
  )
}

function ValidationCell({ row }) {
  return (
    <div className="dri-flags">
      {row.ready
        ? <span className="dri-badge ok">Ready</span>
        : <span className="dri-badge error">Not ready</span>}
      {row.flags.map((f, i) => (
        <span key={i} className={`dri-flag ${f.level}`} title={f.code}>{f.message}</span>
      ))}
    </div>
  )
}

export default function DailyReturnImportModal({ session, onClose, onImported }) {
  const [file, setFile] = useState(null)
  const [analyzing, setAnalyzing] = useState(false)
  const [error, setError] = useState('')
  const [result, setResult] = useState(null)
  const [filterKey, setFilterKey] = useState('all')
  const [search, setSearch] = useState('')
  const [page, setPage] = useState(0)
  const [confirmOpen, setConfirmOpen] = useState(false)
  const [confirmChecked, setConfirmChecked] = useState(false)
  const [importing, setImporting] = useState(false)
  const [importResult, setImportResult] = useState(null)
  const [history, setHistory] = useState([])
  const [historyError, setHistoryError] = useState('')
  const [rollbackTarget, setRollbackTarget] = useState(null)
  const [rollbackBusy, setRollbackBusy] = useState(false)
  const [historyMessage, setHistoryMessage] = useState(null) // { type: 'ok' | 'error', text }
  const [batchRows, setBatchRows] = useState({}) // batchId -> rows that did not import

  const loadHistory = useCallback(async () => {
    try {
      const data = await fetchDailyReturnImportBatches(session.token)
      setHistory(data.batches || [])
      setHistoryError('')
    } catch (err) {
      setHistoryError(err.message || 'Could not load the import history.')
    }
  }, [session.token])

  useEffect(() => { loadHistory() }, [loadHistory])

  async function runImport() {
    if (!file || !result) return
    setImporting(true)
    setError('')
    try {
      const base64 = await fileToBase64(file)
      const data = await importDailyReturns(session.token, file.name, base64, result.summary.ready)
      setImportResult(data)
      onImported?.()
    } catch (err) {
      setError(err.message || 'The import failed.')
    }
    setConfirmOpen(false)
    setConfirmChecked(false)
    setImporting(false)
    loadHistory()
  }

  async function runRollback() {
    const batch = rollbackTarget
    if (!batch) return
    setRollbackBusy(true)
    try {
      const data = await rollbackDailyReturnImportBatch(session.token, batch.id)
      setHistoryMessage({ type: 'ok', text: `Batch #${data.batch_id} rolled back — ${data.removed_records} imported records removed. Native Daily Return records were not touched.` })
      onImported?.()
    } catch (err) {
      setHistoryMessage({ type: 'error', text: err.message || 'Rollback failed.' })
    }
    setRollbackBusy(false)
    setRollbackTarget(null)
    loadHistory()
  }

  async function toggleBatchRows(batchId) {
    if (batchRows[batchId]) {
      setBatchRows(prev => { const next = { ...prev }; delete next[batchId]; return next })
      return
    }
    try {
      const data = await fetchDailyReturnImportBatchRows(session.token, batchId)
      setBatchRows(prev => ({ ...prev, [batchId]: data.rows || [] }))
    } catch (err) {
      setHistoryMessage({ type: 'error', text: err.message })
    }
  }

  async function analyze() {
    if (!file) return
    setError('')
    setResult(null)
    setImportResult(null)
    if (!/\.xlsx$/i.test(file.name)) { setError('Please choose an .xlsx Excel file.'); return }
    if (file.size > 10 * 1024 * 1024) { setError('The file is larger than 10 MB.'); return }
    setAnalyzing(true)
    try {
      const base64 = await fileToBase64(file)
      const data = await analyzeDailyReturnImport(session.token, file.name, base64)
      setResult(data)
      setFilterKey('all')
      setSearch('')
      setPage(0)
    } catch (err) {
      setError(err.message || 'Could not analyze the Excel file.')
    }
    setAnalyzing(false)
  }

  const filter = FILTERS.find(f => f.key === filterKey) || FILTERS[0]
  const needle = search.trim().toLowerCase()
  const filteredRows = useMemo(() => {
    if (!result) return []
    return result.rows.filter(r => {
      if (!rowMatches(r, filter)) return false
      if (!needle) return true
      return `${r.row} ${r.upc} ${r.description} ${r.vendor} ${r.invoice} ${r.legacy_cr} ${r.issue}`.toLowerCase().includes(needle)
    })
  }, [result, filter, needle])
  const pageCount = Math.max(1, Math.ceil(filteredRows.length / PAGE_SIZE))
  const safePage = Math.min(page, pageCount - 1)
  const pageRows = filteredRows.slice(safePage * PAGE_SIZE, safePage * PAGE_SIZE + PAGE_SIZE)

  const step = importResult ? 5 : confirmOpen || importing ? 4 : result ? 3 : analyzing ? 2 : 1
  const summary = result?.summary

  return (
    <div className="cm-backdrop" onClick={onClose}>
      <div className="dri-modal" onClick={e => e.stopPropagation()} role="dialog" aria-label="Import Daily Return Excel">
        <div className="dri-head">
          <div>
            <h3>Import Daily Return Excel</h3>
            <ol className="dri-steps">
              {['Upload File', 'Analyze', 'Preview', 'Confirm Import', 'Done'].map((label, i) => (
                <li key={label} className={i + 1 < step ? 'done' : i + 1 === step ? 'current' : ''}>{label}</li>
              ))}
            </ol>
          </div>
          <button type="button" className="cm-modal-close" onClick={onClose} aria-label="Close">×</button>
        </div>

        <div className="dri-body">
          <details className="dri-history" open={history.length > 0}>
            <summary>Import History ({history.length})</summary>
            {historyError && <div className="form-error">{historyError}</div>}
            {historyMessage && <div className={`dri-banner ${historyMessage.type === 'ok' ? 'ok' : 'error'}`}>{historyMessage.text}</div>}
            {history.length === 0 ? (
              <p className="dri-blank" style={{ margin: '8px 0 0' }}>No Daily Return Excel has been imported yet.</p>
            ) : (
              <div className="tc-table-wrap">
                <table className="tc-table dri-table dri-history-table">
                  <thead>
                    <tr>
                      <th>Batch ID</th><th>File Name</th><th>Imported By</th><th>Imported At</th><th>Rows</th>
                      <th>Successful</th><th>Warnings</th><th>Failed</th><th>Skipped</th><th>Status</th><th></th>
                    </tr>
                  </thead>
                  <tbody>
                    {history.map(b => (
                      <Fragment key={b.id}>
                        <tr>
                          <td data-label="Batch ID">#{b.id}</td>
                          <td data-label="File Name">{b.file_name}</td>
                          <td data-label="Imported By">{b.imported_by_name || '—'}</td>
                          <td data-label="Imported At">{b.created_at}</td>
                          <td data-label="Rows">{b.total_rows}</td>
                          <td data-label="Successful">{b.imported_rows}</td>
                          <td data-label="Warnings">{b.warning_rows}</td>
                          <td data-label="Failed">{b.failed_rows}</td>
                          <td data-label="Skipped">{b.skipped_rows}</td>
                          <td data-label="Status">
                            {b.status === 'ROLLED_BACK'
                              ? <span className="dri-badge error" title={`Rolled back ${b.rolled_back_at || ''}`}>Rolled back</span>
                              : <span className="dri-badge ok">Imported · {b.live_records} live{Number(b.credited_records) ? `, ${b.credited_records} credited` : ''}</span>}
                          </td>
                          <td data-label="">
                            <div className="dri-history-actions">
                              {Number(b.failed_rows) + Number(b.skipped_rows) > 0 && (
                                <button type="button" className="task-activity-link" onClick={() => toggleBatchRows(b.id)}>
                                  {batchRows[b.id] ? 'Hide' : 'Show'} failed/skipped rows
                                </button>
                              )}
                              {b.status === 'IMPORTED' && (
                                <button type="button" className="dri-danger-link" onClick={() => { setHistoryMessage(null); setRollbackTarget(b) }}>Roll back</button>
                              )}
                            </div>
                          </td>
                        </tr>
                        {batchRows[b.id] && (
                          <tr key={`${b.id}-rows`}>
                            <td colSpan={11}>
                              <ul className="dri-failed-list">
                                {batchRows[b.id].map(r => (
                                  <li key={r.source_row}><strong>Excel row {r.source_row}</strong> — {r.import_status === 'FAILED' ? 'Failed' : 'Skipped duplicate'}: {r.error_message}{r.original_description ? ` (${r.original_description})` : ''}</li>
                                ))}
                              </ul>
                            </td>
                          </tr>
                        )}
                      </Fragment>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </details>

          <div className="dri-upload">
            <input
              type="file"
              accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
              onChange={e => { setFile(e.target.files?.[0] || null); setResult(null); setError('') }}
            />
            <button type="button" className="settings-primary-btn" disabled={!file || analyzing} onClick={analyze}>
              {analyzing ? 'Analyzing…' : 'Analyze'}
            </button>
            <small>Reading the file never changes any records. Rows are only written after Confirm Import.</small>
          </div>

          {error && <div className="form-error">{error}</div>}

          {importResult && (
            <div className="dri-results">
              <div className="dri-banner ok">
                Import complete — batch #{importResult.batch_id}. {importResult.results.imported} Daily Return records were created.
                {' '}All {importResult.total_rows} spreadsheet rows are accounted for ({importResult.results.imported} imported + {importResult.results.skipped_duplicates} skipped + {importResult.results.failed} failed = {importResult.accounted}).
              </div>
              <div className="dri-summary">
                {[
                  ['Imported Successfully', importResult.results.imported],
                  ['Skipped Duplicates', importResult.results.skipped_duplicates],
                  ['Inventory Matched', importResult.results.inventory_matched],
                  ['Inventory Needs Review', importResult.results.inventory_needs_review],
                  ['Vendor Matched', importResult.results.vendor_matched],
                  ['Vendor Needs Review', importResult.results.vendor_needs_review],
                  ['No Vendor in Sheet', importResult.results.vendor_blank],
                  ['Amount Warnings', importResult.results.amount_warnings],
                  ['Date Warnings', importResult.results.date_warnings],
                  ['Legacy Credit Data', importResult.results.legacy_credit],
                  ['Failed Rows', importResult.results.failed],
                ].map(([label, value]) => (
                  <div key={label} className="dri-card static"><span>{label}</span><strong>{value}</strong></div>
                ))}
              </div>
              {importResult.new_conditions?.length > 0 && (
                <p className="dri-blank" style={{ margin: 0 }}>Added as custom conditions: {importResult.new_conditions.join(', ')}.</p>
              )}
              {importResult.condition_warning && <div className="dri-banner warn">{importResult.condition_warning}</div>}
              {importResult.failed_rows?.length > 0 && (
                <div>
                  <strong style={{ fontSize: 13 }}>Failed rows (kept in the import audit, not imported):</strong>
                  <ul className="dri-failed-list">
                    {importResult.failed_rows.map(f => <li key={f.row}><strong>Excel row {f.row}</strong> — {f.reason}</li>)}
                  </ul>
                </div>
              )}
            </div>
          )}

          {result && !importResult && <>
            <div className="dri-fileinfo">
              <span><strong>{result.file.name}</strong> · {formatBytes(result.file.size)} · sheet “{result.file.sheet}”</span>
              <span title={result.file.sha256}>File fingerprint (SHA-256): {result.file.sha256.slice(0, 16)}…</span>
            </div>

            {result.already_imported && (
              <div className="dri-banner error">
                Already Imported — this exact file was imported on {result.already_imported.created_at}
                {result.already_imported.imported_by_name ? ` by ${result.already_imported.imported_by_name}` : ''} (batch #{result.already_imported.id},
                {' '}{result.already_imported.imported_rows} records). It cannot be imported again.
              </div>
            )}
            {!result.audit_tables_ready && (
              <div className="dri-banner warn">The import audit tables are missing on this server — run migration-daily-return-import.sql before importing.</div>
            )}

            <div className="dri-summary">
              {SUMMARY_CARDS.map(([key, label, target]) => (
                <button
                  key={key}
                  type="button"
                  className={`dri-card${target && target === filterKey ? ' active' : ''}${target ? '' : ' static'}`}
                  onClick={() => { if (target) { setFilterKey(target); setPage(0) } }}
                  disabled={!target}
                >
                  <span>{label}</span>
                  <strong>{summary[key]}</strong>
                </button>
              ))}
            </div>

            <details className="dri-notes">
              <summary>What happens on import ({summary.not_ready} rows blocked, {Object.keys(summary.new_custom_conditions).length} new conditions)</summary>
              <ul>
                <li><strong>Blocked rows</strong> ({summary.blocked}): Units is blank or text (e.g. “8 CASE”), so there is no valid quantity. They are recorded as <em>Failed</em> rows in the import audit with the reason — not imported, not silently dropped.</li>
                {summary.skipped_duplicates > 0 && <li><strong>Already imported</strong> ({summary.skipped_duplicates}): these rows already exist from an earlier import and will be skipped.</li>}
                <li><strong>Missing Amount</strong> counts {summary.missing_amount - summary.amount_error} blank cells plus {summary.amount_error} Excel <code>#VALUE!</code> errors.</li>
                <li><strong>No vendor in sheet</strong>: {summary.vendor_blank} rows (not counted as “Vendor Match Required”).</li>
                <li><strong>Conditions</strong>: EXPIRED → Expired, Opened → Open, Just Return by Customer → Return from Customer, EXPIRED SOON → Short Dated. These Issues would be added as custom conditions with their exact text:{' '}
                  {Object.entries(summary.new_custom_conditions).map(([name, n]) => `${name} (${n})`).join(', ')}. {summary.condition_missing} rows have no Issue and keep an empty condition.</li>
                <li><strong>Values the database requires</strong>: blank Cost → unit cost 0.00; blank/error Amount → total 0.00; “Returned By” = the importing admin, labelled as the Excel import; department = office. The original blank/error is kept in the import audit and flagged.</li>
                <li><strong>Kept only in the import audit</strong>: original UPC, product name, vendor, Issue, Cost, Amount, Invoice #, Expiration, Receive Date, Status, Legacy CR Reference, Notes, and every raw cell. Migration warnings are never added to the record's Notes.</li>
                <li><strong>Legacy CR values</strong> (“done”, “CR330228”, “may”, “march”) are preserved for review only — no VCM is created and no row is marked credited. Imported rows stay <em>Available</em> and show a “Legacy CR” tag in the Daily Return list.</li>
                <li><strong>Vendor</strong>: only safely matched vendors are linked. Rows with a blank or unmatched vendor keep no vendor (the sheet name is shown as a hint) and are assigned in the normal Daily Return list; they are never auto-filled from POS.</li>
                <li><strong>Cost in Credit Memo</strong>: the sheet's Cost Price is used for imported rows; rows without one need a manual cost, as usual.</li>
              </ul>
            </details>

            <div className="dri-toolbar">
              <label>Show
                <select value={filterKey} onChange={e => { setFilterKey(e.target.value); setPage(0) }}>
                  {FILTERS.map(f => <option key={f.key} value={f.key}>{f.label}</option>)}
                </select>
              </label>
              <label>Search
                <input className="form-input" value={search} placeholder="Row, UPC, product, vendor, invoice…" onChange={e => { setSearch(e.target.value); setPage(0) }} />
              </label>
              <span className="dri-count">{filteredRows.length} row{filteredRows.length === 1 ? '' : 's'}</span>
            </div>

            <div className="tc-table-wrap dri-table-wrap">
              <table className="tc-table dri-table">
                <thead>
                  <tr>
                    <th>Excel Row</th>
                    <th>Date</th>
                    <th>UPC</th>
                    <th>Product</th>
                    <th>Units</th>
                    <th>Cost</th>
                    <th>Amount</th>
                    <th>Vendor</th>
                    <th>Issue</th>
                    <th>Invoice #</th>
                    <th>Legacy CR Reference</th>
                    <th>Inventory Match</th>
                    <th>Vendor Match</th>
                    <th>Validation</th>
                  </tr>
                </thead>
                <tbody>
                  {pageRows.map(r => (
                    <tr key={r.row} className={r.ready ? '' : 'dri-row-blocked'}>
                      <td data-label="Excel Row">{r.row}</td>
                      <td data-label="Date">{r.date || <span className="dri-bad">{r.date_raw || '—'}</span>}</td>
                      <td data-label="UPC" className="dri-mono">{r.upc || <span className="dri-blank">—</span>}</td>
                      <td data-label="Product">{r.description || <span className="dri-blank">—</span>}</td>
                      <td data-label="Units">{r.units || <span className="dri-blank">—</span>}</td>
                      <td data-label="Cost">{money(r.cost)}</td>
                      <td data-label="Amount">
                        {money(r.amount)}
                        {r.expected_amount != null && r.flags.some(f => f.code === 'AMOUNT_MISMATCH') && (
                          <small className="dri-sub">Units × Cost = ${r.expected_amount}</small>
                        )}
                      </td>
                      <td data-label="Vendor">{r.vendor || <span className="dri-blank">—</span>}</td>
                      <td data-label="Issue">
                        {r.issue || <span className="dri-blank">—</span>}
                        {r.condition && r.condition !== r.issue && <small className="dri-sub">→ {r.condition}</small>}
                      </td>
                      <td data-label="Invoice #" className="dri-mono">{r.invoice || <span className="dri-blank">—</span>}</td>
                      <td data-label="Legacy CR Reference">{r.legacy_cr || <span className="dri-blank">—</span>}</td>
                      <td data-label="Inventory Match"><ProductMatchCell product={r.product} /></td>
                      <td data-label="Vendor Match"><VendorMatchCell match={r.vendor_match} /></td>
                      <td data-label="Validation"><ValidationCell row={r} /></td>
                    </tr>
                  ))}
                  {pageRows.length === 0 && (
                    <tr><td colSpan={14} className="dri-blank" style={{ textAlign: 'center', padding: 24 }}>No rows match this filter.</td></tr>
                  )}
                </tbody>
              </table>
            </div>

            <div className="dri-pager">
              <button type="button" className="cm-btn-cancel" disabled={safePage === 0} onClick={() => setPage(safePage - 1)}>‹ Prev</button>
              <span>Page {safePage + 1} of {pageCount}</span>
              <button type="button" className="cm-btn-cancel" disabled={safePage >= pageCount - 1} onClick={() => setPage(safePage + 1)}>Next ›</button>
            </div>
          </>}
        </div>

        <div className="dri-foot">
          {result && !importResult && (
            <span className="dri-foot-note">
              {result.import_enabled
                ? `${summary.ready} of ${summary.total_rows} rows are ready to import.`
                : result.already_imported ? 'Already Imported — this file cannot be imported again.' : 'Nothing can be imported from this file.'}
            </span>
          )}
          <button type="button" className="cm-btn-cancel" onClick={onClose}>{importResult ? 'Done' : 'Close'}</button>
          {!importResult && (
            <button
              type="button"
              className="settings-primary-btn"
              disabled={!result?.import_enabled || importing}
              onClick={() => { setConfirmChecked(false); setConfirmOpen(true) }}
            >Confirm Import</button>
          )}
        </div>
      </div>

      {confirmOpen && result && (
        <div className="cm-backdrop" onClick={e => { e.stopPropagation(); if (!importing) setConfirmOpen(false) }}>
          <div className="cm-modal dri-confirm" onClick={e => e.stopPropagation()} role="alertdialog" aria-label="Confirm import">
            <div className="cm-icon">⚠️</div>
            <p className="cm-message">You are about to import {summary.ready} Daily Return records.</p>
            <ul className="dri-confirm-list">
              <li>From <strong>{result.file.name}</strong> ({summary.total_rows} spreadsheet rows)</li>
              <li>{summary.blocked} row{summary.blocked === 1 ? '' : 's'} will be recorded as Failed (not imported){summary.skipped_duplicates ? `, ${summary.skipped_duplicates} skipped as already imported` : ''}</li>
              <li>{summary.inventory_match_required} need an Inventory match, {summary.vendor_match_required + summary.vendor_blank} have no linked vendor yet</li>
              <li>{summary.legacy_cr} rows keep their legacy CR value — none are marked credited, no VCM is created</li>
            </ul>
            <label className="dri-confirm-check">
              <input type="checkbox" checked={confirmChecked} onChange={e => setConfirmChecked(e.target.checked)} disabled={importing} />
              I reviewed the preview and want to import these {summary.ready} records.
            </label>
            <div className="cm-actions">
              <button className="cm-btn-cancel" onClick={() => setConfirmOpen(false)} disabled={importing}>Cancel</button>
              <button className="cm-btn-confirm" onClick={runImport} disabled={!confirmChecked || importing}>
                {importing ? 'Importing…' : `Import ${summary.ready} records`}
              </button>
            </div>
          </div>
        </div>
      )}

      {rollbackTarget && (
        <div onClick={e => e.stopPropagation()}>
          <ConfirmModal
            danger
            message={rollbackBusy
              ? 'Rolling back…'
              : `Roll back batch #${rollbackTarget.id} (${rollbackTarget.file_name})? This removes the ${rollbackTarget.live_records} Daily Return records created by this import only. Native records are never touched. If any record was already used in a Credit Memo, the rollback is refused.`}
            confirmLabel="Roll back batch"
            onConfirm={() => { if (!rollbackBusy) runRollback() }}
            onCancel={() => { if (!rollbackBusy) setRollbackTarget(null) }}
          />
        </div>
      )}
    </div>
  )
}
