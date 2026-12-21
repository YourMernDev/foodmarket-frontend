import { useState, useEffect, useCallback } from 'react'
import {
  fetchBalanceSheets,
  submitBalanceSheet,
  updateBalanceSheet,
  fetchBalanceSheetHistory
} from '../api.js'
import { useRegisterGlobalSave } from '../globalSave.js'
import { loadPdfLogo, drawPdfLogo } from '../pdfLogo.js'
import { usePersistedView } from '../persistedView.js'

const DENOMINATIONS = [
  { key: 'pennies',  label: 'Pennies',    value: 0.01, type: 'coin' },
  { key: 'nickels',  label: 'Nickels',    value: 0.05, type: 'coin' },
  { key: 'dimes',    label: 'Dimes',      value: 0.10, type: 'coin' },
  { key: 'quarters', label: 'Quarters',   value: 0.25, type: 'coin' },
  { key: 'ones',     label: '$1 Bills',   value: 1,    type: 'bill' },
  { key: 'fives',    label: '$5 Bills',   value: 5,    type: 'bill' },
  { key: 'tens',     label: '$10 Bills',  value: 10,   type: 'bill' },
  { key: 'twenties', label: '$20 Bills',  value: 20,   type: 'bill' },
  { key: 'fifties',  label: '$50 Bills',  value: 50,   type: 'bill' },
  { key: 'hundreds', label: '$100 Bills', value: 100,  type: 'bill' },
]

const EMPTY_COUNTS = Object.fromEntries(DENOMINATIONS.map(d => [d.key, '']))

function fieldForCount(type, key) {
  return type === 'opening' ? `opening_${key}` : key
}

// Opening count may differ from yesterday's closing by this much before staff must call a manager
const OPENING_MISMATCH_LIMIT = 5

function hasOpeningCount(sheet) {
  return sheet?.opening_cash_total !== null && sheet?.opening_cash_total !== undefined
}

function hasClosingCount(sheet) {
  return sheet?.cash_total !== null && sheet?.cash_total !== undefined && !!sheet?.submitted_at
}

function calcTotal(counts) {
  return Math.round(
    DENOMINATIONS.reduce((sum, d) => sum + (parseInt(counts[d.key] || 0) * d.value), 0) * 100
  ) / 100
}

function fmt(n) {
  if (n === null || n === undefined || n === '') return '—'
  return '$' + Number(n).toFixed(2)
}

function diffColor(diff, settings) {
  if (diff === null || diff === undefined) return ''
  const abs = Math.abs(diff)
  if (abs === 0) return 'bs-diff-green'
  const red = settings?.redThreshold ?? 5
  if (abs > red) return 'bs-diff-red'
  return 'bs-diff-yellow'
}

function diffLabel(diff, settings) {
  if (diff === null || diff === undefined) return '—'
  const abs = Math.abs(diff)
  if (abs === 0) return '✓ On Target'
  const red = settings?.redThreshold ?? 5
  const label = diff > 0 ? `+${fmt(diff)} Over` : `${fmt(diff)} Short`
  if (abs > red) return `⚠ ${label}`
  return `⚡ ${label}`
}

function todayDate() {
  const d = new Date()
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0')
}

function formatDateLabel(dateStr) {
  if (!dateStr) return ''
  const d = new Date(dateStr + 'T12:00:00')
  return d.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' })
}

function shortDateLabel(dateStr) {
  if (!dateStr) return ''
  const d = new Date(dateStr + 'T12:00:00')
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
}

function dateRange(startDate, endDate) {
  const start = new Date((startDate || endDate) + 'T12:00:00')
  const end = new Date((endDate || startDate) + 'T12:00:00')
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) return [todayDate()]
  const from = start <= end ? start : end
  const to = start <= end ? end : start
  const dates = []
  const cursor = new Date(from)
  while (cursor <= to && dates.length < 31) {
    dates.push(cursor.toISOString().split('T')[0])
    cursor.setDate(cursor.getDate() + 1)
  }
  return dates
}

function formatRangeLabel(startDate, endDate) {
  if (startDate === endDate) return startDate === todayDate() ? 'Today' : formatDateLabel(startDate)
  return `${shortDateLabel(startDate)} - ${shortDateLabel(endDate)}`
}

function sheetClosing(sheet) {
  if (!sheet) return null
  if (sheet.closing_balance !== null && sheet.closing_balance !== undefined) return Number(sheet.closing_balance)
  if (sheet.deposit !== null && sheet.deposit !== undefined) return Math.round((Number(sheet.cash_total || 0) - Number(sheet.deposit || 0)) * 100) / 100
  return null
}

function sheetOpeningDiff(sheet) {
  if (!sheet || sheet.opening_cash_total === null || sheet.opening_cash_total === undefined) return null
  if (sheet.opening_expected === null || sheet.opening_expected === undefined) return null
  return Math.round((Number(sheet.opening_cash_total || 0) - Number(sheet.opening_expected || 0)) * 100) / 100
}

function DepositSummary({ sheets, stations, title, deptName, expectedCount, openingCountEnabled }) {
  const [bsCols, setBsCols] = useState({ date: true, station: true, department: true, openingCounted: true, openingDiff: true, closingCounted: true, deposit: true, cashLeft: true, closingSubmitted: true, notes: true })
  const [bsColMenu, setBsColMenu] = useState(false)
  const [bsStationFilter, setBsStationFilter] = useState('all')
  const submitted = sheets
    .map(sheet => ({ sheet, station: stations.find(st => st.id === sheet.station_id) || null }))

  const openingSubmittedCount = submitted.filter(row => hasOpeningCount(row.sheet)).length
  const closingSubmittedCount = submitted.filter(row => hasClosingCount(row.sheet)).length
  const totalOpening = submitted.reduce((sum, row) => sum + Number(row.sheet.opening_cash_total || 0), 0)
  const totalCash = submitted.reduce((sum, row) => sum + Number(row.sheet.cash_total || 0), 0)
  const totalDeposit = submitted.reduce((sum, row) => sum + Number(row.sheet.deposit || 0), 0)
  const totalRemaining = submitted.reduce((sum, row) => sum + Number(sheetClosing(row.sheet) || 0), 0)
  const detailRows = (submitted.length
    ? submitted
    : stations.map(station => ({ station, sheet: null }))
  ).filter(r => bsStationFilter === 'all' || r.sheet?.station_id === bsStationFilter || r.station?.id === bsStationFilter)

  function exportBsCsv() {
    const colDefs = [
      { key: 'date', label: 'Date', val: r => r.sheet?.sheet_date || '' },
      { key: 'station', label: 'Station', val: r => r.sheet?.station_name || r.station?.name || '' },
      { key: 'department', label: 'Department', val: r => r.sheet?.department_name || '' },
      ...(openingCountEnabled ? [
        { key: 'openingCounted', label: 'Opening Counted', val: r => hasOpeningCount(r.sheet) ? fmt(r.sheet.opening_cash_total) : '' },
        { key: 'openingDiff', label: 'Opening Difference', val: r => hasOpeningCount(r.sheet) ? fmt(sheetOpeningDiff(r.sheet)) : '' },
      ] : []),
      { key: 'closingCounted', label: 'Closing Counted', val: r => hasClosingCount(r.sheet) ? fmt(r.sheet.cash_total) : '' },
      { key: 'deposit', label: 'Deposit Taken', val: r => hasClosingCount(r.sheet) ? fmt(r.sheet.deposit) : '' },
      { key: 'cashLeft', label: 'Cash Left', val: r => hasClosingCount(r.sheet) ? fmt(sheetClosing(r.sheet)) : '' },
      { key: 'closingSubmitted', label: 'Closing Submitted', val: r => hasClosingCount(r.sheet) ? 'Done' : 'Pending' },
      { key: 'notes', label: 'Notes', val: r => r.sheet?.count_notes || r.sheet?.notes || '' },
    ].filter(c => bsCols[c.key])
    const rows = [colDefs.map(c => c.label), ...detailRows.map(r => colDefs.map(c => c.val(r)))]
    const csv = rows.map(row => row.map(cell => `"${String(cell ?? '').replace(/"/g, '""')}"`).join(',')).join('\n')
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = `balance-sheet-${detailRows[0]?.sheet?.sheet_date || 'export'}.csv`
    document.body.appendChild(link)
    link.click()
    document.body.removeChild(link)
    URL.revokeObjectURL(url)
  }

  async function exportBsPdf() {
    const { jsPDF } = await import('jspdf')
    const logo = await loadPdfLogo()
    const doc = new jsPDF({ unit: 'mm', format: 'a4', orientation: 'landscape' })
    const pageW = doc.internal.pageSize.getWidth()
    const pageH = doc.internal.pageSize.getHeight()
    const margin = 14
    const usableW = pageW - margin * 2
    const colDefs = [
      { key: 'date', label: 'DATE', w: 28, val: r => r.sheet?.sheet_date || '' },
      { key: 'station', label: 'STATION', w: 30, val: r => r.sheet?.station_name || r.station?.name || '' },
      { key: 'department', label: 'DEPT', w: 22, val: r => r.sheet?.department_name || '' },
      ...(openingCountEnabled ? [
        { key: 'openingCounted', label: 'OPEN', w: 22, val: r => hasOpeningCount(r.sheet) ? fmt(r.sheet.opening_cash_total) : '—' },
        { key: 'openingDiff', label: 'OPEN DIFF', w: 22, val: r => hasOpeningCount(r.sheet) ? fmt(sheetOpeningDiff(r.sheet)) : '—' },
      ] : []),
      { key: 'closingCounted', label: 'CLOSING', w: 24, val: r => hasClosingCount(r.sheet) ? fmt(r.sheet.cash_total) : '—' },
      { key: 'deposit', label: 'DEPOSIT', w: 24, val: r => hasClosingCount(r.sheet) ? fmt(r.sheet.deposit) : '—' },
      { key: 'cashLeft', label: 'CASH LEFT', w: 24, val: r => hasClosingCount(r.sheet) ? fmt(sheetClosing(r.sheet)) : '—' },
      { key: 'closingSubmitted', label: 'STATUS', w: 22, val: r => hasClosingCount(r.sheet) ? 'Done' : 'Pending' },
      { key: 'notes', label: 'NOTES', w: 35, val: r => r.sheet?.count_notes || r.sheet?.notes || '' },
    ].filter(c => bsCols[c.key])
    const totalBase = colDefs.reduce((s, c) => s + c.w, 0)
    const scale = usableW / totalBase
    colDefs.forEach(c => { c.w = c.w * scale })

    doc.setFillColor(4, 75, 84); doc.rect(0, 0, pageW, 22, 'F')
    doc.setFillColor(22, 194, 163); doc.rect(0, 22, pageW, 2.5, 'F')
    doc.setFont('times', 'bold'); doc.setFontSize(16); doc.setTextColor(255, 255, 255)
    doc.text('Balance Sheet — Deposit Detail', margin, 15)
    doc.setFont('times', 'normal'); doc.setFontSize(9); doc.setTextColor(194, 228, 222)
    doc.text(detailRows[0]?.sheet?.sheet_date || '', pageW - margin, 15, { align: 'right' })
    drawPdfLogo(doc, logo, { pageW, bandH: 22, maxH: 13 })

    let y = 30
    doc.setFillColor(4, 75, 84); doc.rect(margin, y, usableW, 10, 'F')
    doc.setFont('times', 'bold'); doc.setFontSize(7); doc.setTextColor(255, 255, 255)
    let cx = margin
    colDefs.forEach(c => { doc.text(c.label, cx + 2, y + 7); cx += c.w })
    y += 10

    detailRows.forEach((row, idx) => {
      if (y + 8 > pageH - 12) { doc.addPage(); y = 14 }
      const bg = idx % 2 === 0 ? [243, 245, 249] : [255, 255, 255]
      doc.setFillColor(...bg); doc.rect(margin, y, usableW, 8, 'F')
      doc.setFont('times', 'normal'); doc.setFontSize(8); doc.setTextColor(30, 30, 30)
      cx = margin
      colDefs.forEach(c => {
        const txt = c.val(row)
        doc.text(txt.length > 18 ? txt.slice(0, 16) + '…' : txt, cx + 2, y + 5.5)
        cx += c.w
      })
      y += 8
    })

    doc.setFontSize(7); doc.setTextColor(150, 150, 150)
    doc.text(`Generated ${new Date().toLocaleString()}`, margin, pageH - 6)
    doc.save(`balance-sheet-${detailRows[0]?.sheet?.sheet_date || 'export'}.pdf`)
  }

  return (
    <div className="bs-office-summary">
      <div className="bs-office-head">
        <div>
          <div className="bs-section-title">{title}</div>
        </div>
      </div>

      <div className="bs-office-totals">
        {openingCountEnabled && (
          <div className="bs-total-card opening">
            <div className="bs-total-icon">O</div>
            <span>Total Opening Counted</span>
            <strong>{fmt(totalOpening)}</strong>
            <small>Starting cash physically counted</small>
          </div>
        )}
        <div className="bs-total-card cash">
          <div className="bs-total-icon">$</div>
          <span>Total Closing Counted</span>
          <strong>{fmt(totalCash)}</strong>
          <small>Ending cash physically counted</small>
        </div>
        <div className="bs-total-card deposit">
          <div className="bs-total-icon">D</div>
          <span>Total Deposits Taken</span>
          <strong>{fmt(totalDeposit)}</strong>
          <small>Cash removed for deposit</small>
        </div>
        <div className="bs-total-card remaining">
          <div className="bs-total-icon">R</div>
          <span>Cash Left In Registers</span>
          <strong>{fmt(totalRemaining)}</strong>
          <small>Counted cash minus deposit</small>
        </div>
        <div className="bs-total-card submitted">
          <div className="bs-total-icon">#</div>
          <span>Submitted Counts</span>
          <strong>{closingSubmittedCount}/{expectedCount || stations.length}</strong>
          <small>{openingCountEnabled ? `Open ${openingSubmittedCount}/${expectedCount || stations.length} / ` : ''}Close {closingSubmittedCount}/{expectedCount || stations.length}</small>
        </div>
      </div>

      <details className="bs-office-details">
        <summary>View station deposit detail</summary>
        <div className="bs-detail-toolbar">
          <select className="bs-station-filter" value={bsStationFilter} onChange={e => setBsStationFilter(e.target.value)}>
            <option value="all">All Stations</option>
            {stations.map(st => <option key={st.id} value={st.id}>{st.name}</option>)}
          </select>
          <button className="bs-export-btn" onClick={exportBsCsv}>Export CSV</button>
          <button className="bs-export-btn" onClick={exportBsPdf}>Export PDF</button>
          <div style={{position:'relative'}}>
            <button className="tc-col-menu-btn" type="button" onClick={() => setBsColMenu(!bsColMenu)} onBlur={() => setTimeout(() => setBsColMenu(false), 200)} title="Columns">⋮</button>
            {bsColMenu && <div className="tc-col-menu" style={{right:0,top:42,maxHeight:250,overflowY:'auto'}} onMouseDown={e => e.preventDefault()}>
              <div className="tc-col-menu-title">Columns</div>
              {[['date','Date'],['station','Station'],['department','Department'],
                ...(openingCountEnabled ? [['openingCounted','Opening Counted'],['openingDiff','Opening Difference']] : []),
                ['closingCounted','Closing Counted'],['deposit','Deposit Taken'],['cashLeft','Cash Left'],['closingSubmitted','Closing Submitted'],['notes','Notes']
              ].map(([key, label]) => (
                <label key={key} className="tc-col-menu-item">
                  <input type="checkbox" checked={bsCols[key]} onChange={() => setBsCols(prev => ({...prev, [key]: !prev[key]}))} />
                  {label}
                </label>
              ))}
            </div>}
          </div>
        </div>
        <div className="bs-office-table-wrap">
          <table className="bs-office-table">
            <thead>
              <tr>
                {bsCols.date && <th>Date</th>}
                {bsCols.station && <th>Station</th>}
                {bsCols.department && <th>Department</th>}
                {openingCountEnabled && bsCols.openingCounted && <th>Opening Counted</th>}
                {openingCountEnabled && bsCols.openingDiff && <th>Opening Difference</th>}
                {bsCols.closingCounted && <th>Closing Counted</th>}
                {bsCols.deposit && <th>Deposit Taken</th>}
                {bsCols.cashLeft && <th>Cash Left</th>}
                {bsCols.closingSubmitted && <th>Closing Submitted</th>}
                {bsCols.notes && <th>Notes</th>}
              </tr>
            </thead>
            <tbody>
              {detailRows.map(({ station, sheet }, index) => (
                <tr key={`${sheet?.id || station?.id || 'empty'}-${index}`} className={!sheet ? 'not-submitted' : ''}>
                  {bsCols.date && <td>{sheet?.sheet_date || '---'}</td>}
                  {bsCols.station && <td><span className="bs-tbl-station">{sheet?.station_name || station?.name || '---'}</span></td>}
                  {bsCols.department && <td><span className="bs-tbl-dept">{sheet?.department_name || deptName(station?.departmentId) || '---'}</span></td>}
                  {openingCountEnabled && bsCols.openingCounted && <td><span className="bs-tbl-cash">{hasOpeningCount(sheet) ? fmt(sheet.opening_cash_total) : '---'}</span></td>}
                  {openingCountEnabled && bsCols.openingDiff && <td>{hasOpeningCount(sheet) ? fmt(sheetOpeningDiff(sheet)) : '---'}</td>}
                  {bsCols.closingCounted && <td><span className="bs-tbl-cash">{hasClosingCount(sheet) ? fmt(sheet.cash_total) : '---'}</span></td>}
                  {bsCols.deposit && <td>{hasClosingCount(sheet) ? fmt(sheet.deposit) : '---'}</td>}
                  {bsCols.cashLeft && <td>
                    {hasClosingCount(sheet)
                      ? <span className={`bs-tbl-left ${Number(sheetClosing(sheet)) > 0 ? 'positive' : 'zero'}`}>{fmt(sheetClosing(sheet))}</span>
                      : '---'}
                  </td>}
                  {bsCols.closingSubmitted && <td>
                    {hasClosingCount(sheet)
                      ? <span className="bs-tbl-submitted">Done {new Date(sheet.submitted_at.replace(' ', 'T') + 'Z').toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', })}</span>
                      : <span className="bs-tbl-pending">Pending</span>}
                  </td>}
                  {bsCols.notes && <td className="bs-tbl-notes">{sheet?.count_notes || sheet?.notes || ''}</td>}
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr>
                <td colSpan={3}><span className="bs-tbl-footer-label">Totals - {detailRows.filter(r => hasClosingCount(r.sheet)).length} of {detailRows.length} closing submitted</span></td>
                {openingCountEnabled && <td><span className="bs-tbl-cash">{fmt(detailRows.reduce((s, r) => s + Number(r.sheet?.opening_cash_total || 0), 0))}</span></td>}
                {openingCountEnabled && <td></td>}
                <td><span className="bs-tbl-cash">{fmt(detailRows.reduce((s, r) => s + Number(r.sheet?.cash_total || 0), 0))}</span></td>
                <td>{fmt(detailRows.reduce((s, r) => s + Number(r.sheet?.deposit || 0), 0))}</td>
                <td><span className="bs-tbl-left positive">{fmt(detailRows.reduce((s, r) => s + Number(r.sheet ? sheetClosing(r.sheet) : 0), 0))}</span></td>
                <td colSpan={2}></td>
              </tr>
            </tfoot>
          </table>
        </div>
      </details>
    </div>
  )
}

// ─── Station Card (manager view) ─────────────────────────────────────────────
function StationCard({ sheet, station, access, token, settings, onUpdated, readOnly, deptName, deptColor, openingCountEnabled }) {
  const [expectedInput, setExpectedInput] = useState(sheet?.expected_cash ?? '')
  const [depositInput, setDepositInput]   = useState(sheet?.deposit ?? '')
  const [notesInput, setNotesInput]       = useState(sheet?.notes ?? '')
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState('')
  const [savedAt, setSavedAt] = useState(null)

  // Sync when sheet changes
  useEffect(() => {
    setExpectedInput(sheet?.expected_cash ?? '')
    setDepositInput(sheet?.deposit ?? '')
    setNotesInput(sheet?.notes ?? '')
  }, [sheet?.id, sheet?.expected_cash, sheet?.deposit, sheet?.notes])

  const openingSubmitted = openingCountEnabled && hasOpeningCount(sheet)
  const closingSubmitted = hasClosingCount(sheet)

  if (!sheet || (!openingSubmitted && !closingSubmitted)) {
    return (
      <div className="bs-station-card bs-not-submitted">
        <div className="bs-station-header">
          <span className="bs-station-name">{station.name}</span>
          <span className="bs-badge bs-badge-pending">Not Submitted</span>
        </div>
        <p className="bs-empty-msg">No opening or closing count submitted yet for this date.</p>
      </div>
    )
  }

  const diff = sheet.difference ?? (
    sheet.expected_cash !== null && sheet.expected_cash !== undefined
      ? Math.round((sheet.cash_total - sheet.expected_cash) * 100) / 100
      : null
  )

  const closing = sheetClosing(sheet)
  const openingDiff = sheetOpeningDiff(sheet)
  const cardDiff = closingSubmitted ? diff : (openingCountEnabled ? openingDiff : null)

  // Opening balance alert
  const openingAlert = openingCountEnabled && openingDiff !== null && Math.abs(openingDiff) > 0.01

  const fromPos = sheet.expected_source === 'pos'
  const toNum = v => (v === '' || v === null || v === undefined ? null : Number(v))
  const dirty =
    (!fromPos && toNum(expectedInput) !== toNum(sheet.expected_cash)) ||
    toNum(depositInput) !== toNum(sheet.deposit) ||
    (notesInput || '') !== (sheet.notes || '')

  // One Save button for everything editable on the card (no silent save on click-out)
  async function saveCard() {
    if (!sheet?.id || saving || !dirty) return
    setSaving(true)
    setSaveError('')
    const updates = {}
    if (!fromPos && toNum(expectedInput) !== toNum(sheet.expected_cash)) updates.expected_cash = toNum(expectedInput)
    if (toNum(depositInput) !== toNum(sheet.deposit)) updates.deposit = toNum(depositInput)
    if ((notesInput || '') !== (sheet.notes || '')) updates.notes = notesInput
    const res = await updateBalanceSheet(token, sheet.id, updates)
    if (res?.ok === false || res?.error) {
      setSaveError(res?.error || 'Could not save. Try again.')
    } else {
      setSavedAt(new Date())
      await onUpdated()
    }
    setSaving(false)
  }

  return (
    <div className={`bs-station-card bs-submitted-card ${diffColor(cardDiff, settings)}`}>
      <div className="bs-station-header">
        <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
          <span className="bs-station-name">{station.name}</span>
          {station.departmentId && (
            <span className="bs-dept-tag" style={{ background: deptColor(station.departmentId) + '22', color: deptColor(station.departmentId), borderColor: deptColor(station.departmentId) + '55' }}>
              {deptName(station.departmentId)}
            </span>
          )}
        </div>
        <span className={`bs-diff-badge ${diffColor(cardDiff, settings)}`}>
          {closingSubmitted ? diffLabel(diff, settings) : 'Awaiting Closing'}
        </span>
      </div>

      {openingAlert && (
        <div className="bs-opening-alert">
          ⚠ Opening mismatch — expected {fmt(sheet.opening_expected)}, counted {fmt(sheet.opening_cash_total)}
        </div>
      )}

      <div className="bs-card-grid">
        <div className="bs-card-field">
          <span className="bs-field-label">Opening Expected</span>
          <span className="bs-field-value">{fmt(sheet.opening_expected)}</span>
        </div>

        {openingCountEnabled && (
          <div className="bs-card-field">
            <span className="bs-field-label">Opening Count</span>
            <span className="bs-field-value">{openingSubmitted ? fmt(sheet.opening_cash_total) : '---'}</span>
            <span className="bs-field-sub">{sheet.opening_submitted_at ? `Submitted ${new Date(sheet.opening_submitted_at.replace(' ', 'T') + 'Z').toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', })}` : ''}</span>
          </div>
        )}

        {openingCountEnabled && (
          <div className="bs-card-field">
            <span className="bs-field-label">Opening Difference</span>
            <span className={`bs-field-value ${diffColor(openingDiff, settings)}`}>{fmt(openingDiff)}</span>
          </div>
        )}

        <div className="bs-card-field">
          <span className="bs-field-label">Closing Count</span>
          <span className="bs-field-value">{closingSubmitted ? fmt(sheet.cash_total) : '---'}</span>
          <span className="bs-field-sub">{sheet.submitted_at ? `Submitted ${new Date(sheet.submitted_at.replace(' ', 'T') + 'Z').toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', })}` : ''}</span>
        </div>

        {!fromPos && !readOnly && access.has('balanceSheet.enterExpected') ? (
          <div className="bs-card-field">
            <span className="bs-field-label">Expected Closing Cash</span>
            <div className="bs-inline-input">
              <span className="bs-dollar">$</span>
              <input
                type="number"
                step="0.01"
                min="0"
                value={expectedInput}
                onChange={e => setExpectedInput(e.target.value)}
                placeholder="0.00"
                disabled={saving}
              />
            </div>
            <span className="bs-field-sub">{sheet.expected_source === 'manual' ? 'Entered by hand. Clear and save to use the POS.' : 'POS not available. Enter by hand.'}</span>
          </div>
        ) : (
          <div className="bs-card-field">
            <span className="bs-field-label">Expected Closing Cash</span>
            <span className="bs-field-value">{fmt(sheet.expected_cash)}</span>
            <span className="bs-field-sub">{fromPos ? 'From POS' : ''}</span>
          </div>
        )}

        <div className="bs-card-field">
          <span className="bs-field-label">Closing Difference</span>
          <span className={`bs-field-value ${diffColor(diff, settings)}`}>{closingSubmitted ? fmt(diff) : '---'}</span>
        </div>

        {!readOnly && access.has('balanceSheet.enterDeposit') ? (
          <div className="bs-card-field">
            <span className="bs-field-label">Deposit Taken</span>
            <div className="bs-inline-input">
              <span className="bs-dollar">$</span>
              <input
                type="number"
                step="0.01"
                min="0"
                value={depositInput}
                onChange={e => setDepositInput(e.target.value)}
                placeholder="0.00"
                disabled={saving}
              />
            </div>
          </div>
        ) : (
          <div className="bs-card-field">
            <span className="bs-field-label">Deposit Taken</span>
            <span className="bs-field-value">{fmt(sheet.deposit)}</span>
          </div>
        )}

        <div className="bs-card-field">
          <span className="bs-field-label">Left In Drawer</span>
          <span className="bs-field-value bs-closing">{closingSubmitted ? fmt(closing) : '---'}</span>
          <span className="bs-field-sub">Count minus deposit</span>
        </div>

        <div className="bs-card-field">
          <span className="bs-field-label">Tomorrow's Opening</span>
          <span className="bs-field-value">{closingSubmitted ? fmt(closing) : '---'}</span>
        </div>
      </div>
      {(!readOnly && access.has('balanceSheet.enterDeposit')) && (
        <div className="bs-notes-row">
          <input
            className="bs-notes-input"
            type="text"
            placeholder="Notes (e.g. $20 fake bill, short on Reg 2…)"
            value={notesInput}
            onChange={e => setNotesInput(e.target.value)}
            disabled={saving}
          />
        </div>
      )}
      {(!readOnly && (access.has('balanceSheet.enterDeposit') || (!fromPos && access.has('balanceSheet.enterExpected')))) && (
        <div className="bs-save-row">
          <button className="bs-submit-btn" onClick={saveCard} disabled={saving || !dirty}>
            {saving ? 'Saving...' : 'Save'}
          </button>
          {saveError && <div className="bs-submit-error">{saveError}</div>}
          {!saveError && !dirty && savedAt && (
            <div className="bs-saved-note">✓ Saved {savedAt.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</div>
          )}
        </div>
      )}

      {readOnly && sheet.notes && (
        <div className="bs-notes-display">{sheet.notes}</div>
      )}
    </div>
  )
}

// ─── Count Entry Form ─────────────────────────────────────────────────────────
function CountEntry({ station, existingSheet, token, session, config, access, sheetDate, countType = 'closing', onSubmitted }) {
  const [counts, setCounts] = useState(() =>
    existingSheet
      ? Object.fromEntries(DENOMINATIONS.map(d => [d.key, existingSheet[fieldForCount(countType, d.key)] || '']))
      : { ...EMPTY_COUNTS }
  )
  const [saving, setSaving] = useState(false)
  const [submitted, setSubmitted] = useState(countType === 'opening' ? hasOpeningCount(existingSheet) : hasClosingCount(existingSheet))
  const [error, setError] = useState('')
  const [countNotes, setCountNotes] = useState(existingSheet?.count_notes || '')
  const [submitConfirm, setSubmitConfirm] = useState(false)
  const [mismatch, setMismatch] = useState(null)
  const mismatchModal = mismatch && (
    <div className="cm-backdrop" onClick={() => setMismatch(null)}>
      <div className="cm-modal" onClick={e => e.stopPropagation()} style={{ maxWidth: 360, textAlign: 'center' }}>
        <div style={{ fontSize: 34, marginBottom: 4 }}>⚠️</div>
        <div style={{ fontSize: 18, fontWeight: 700, marginBottom: 8 }}>This count does not match</div>
        {access?.has('balanceSheet.viewOpeningExpected') ? (
          <div style={{ fontSize: 14, marginBottom: 10 }}>
            Yesterday's closing was <strong>{fmt(mismatch.expected)}</strong>, but you counted <strong>{fmt(mismatch.counted)}</strong>
            {' '}(<strong>{mismatch.diff > 0 ? '+' : '−'}{fmt(Math.abs(mismatch.diff))}</strong> {mismatch.diff > 0 ? 'over' : 'short'}).
          </div>
        ) : (
          <div style={{ fontSize: 14, marginBottom: 10 }}>
            This opening count is off from what was left in the register yesterday.
          </div>
        )}
        <div style={{ fontSize: 14, color: 'var(--text2)', marginBottom: 24 }}>
          Please recount, and if it is still off, call your manager and let them know.
        </div>
        <div className="cm-actions">
          <button className="cm-btn-confirm" onClick={() => setMismatch(null)}>OK, I understand</button>
        </div>
      </div>
    </div>
  )
  const [replacing, setReplacing] = useState(false) // true only after a deliberate Recount
  // Global topbar Save All Changes submits this count if amounts were entered
  const hasEnteredCounts = !submitted && !saving && Object.values(counts).some(v => String(v).trim() !== '')
  useRegisterGlobalSave(hasEnteredCounts, () => handleSubmit())

  useEffect(() => {
    if (existingSheet) {
      setCounts(Object.fromEntries(DENOMINATIONS.map(d => [d.key, existingSheet[fieldForCount(countType, d.key)] || ''])))
      setSubmitted(countType === 'opening' ? hasOpeningCount(existingSheet) : hasClosingCount(existingSheet))
    } else {
      setCounts({ ...EMPTY_COUNTS })
      setSubmitted(false)
    }
  }, [
    existingSheet?.id,
    existingSheet?.opening_cash_total,
    existingSheet?.opening_submitted_at,
    existingSheet?.cash_total,
    existingSheet?.submitted_at,
    sheetDate,
    countType
  ])

  const total = calcTotal(counts)

  function handleChange(key, val) {
    setCounts(prev => ({ ...prev, [key]: val.replace(/[^0-9]/g, '') }))
  }

  // Step 1: ask the user to confirm which register/count they are submitting
  function handleSubmit() {
    if (saving || submitted) return
    setError('')
    setSubmitConfirm(true)
  }

  async function doSubmit() {
    setSubmitConfirm(false)
    setSaving(true)
    setError('')
    const deptId = session?.employee?.departmentId || station.departmentId || ''
    const deptObj = (config?.departments || []).find(d => d.id === deptId)
    const payload = {
      station_id: station.id,
      station_name: station.name,
      sheet_date: sheetDate,
      count_type: countType,
      department_id: deptId,
      department_name: deptObj?.name || '',
      ...Object.fromEntries(DENOMINATIONS.map(d => [d.key, parseInt(counts[d.key] || 0)])),
      count_notes: countNotes,
      replace: replacing,
    }
    const result = await submitBalanceSheet(token, payload)
    setSaving(false)
    if (!result?.ok) {
      setError(result?.error || result?.message || 'Could not save this count to the database.')
      // Someone already submitted this count: reload so the saved one shows
      if (result?.already_counted) await onSubmitted()
      return
    }
    setReplacing(false)
    // Opening should equal what was left yesterday: warn if off by more than the limit
    if (countType === 'opening' && result.opening_difference !== null && result.opening_difference !== undefined
        && Math.abs(Number(result.opening_difference)) > OPENING_MISMATCH_LIMIT) {
      setMismatch({ diff: Number(result.opening_difference), expected: result.opening_expected, counted: result.opening_cash_total })
    }
    await onSubmitted()
  }

  const [recountConfirm, setRecountConfirm] = useState(false)

  function handleRecount() {
    setRecountConfirm(true)
  }

  function confirmRecount() {
    setRecountConfirm(false)
    setReplacing(true)
    setSubmitted(false)
  }

  const submittedAt = countType === 'opening' ? existingSheet?.opening_submitted_at : existingSheet?.submitted_at
  const submittedTotal = countType === 'opening' ? existingSheet?.opening_cash_total : existingSheet?.cash_total
  const countLabel = countType === 'opening' ? 'Opening' : 'Closing'

  if (submitted && existingSheet) {
    const denomBreakdown = DENOMINATIONS.map(d => ({
      ...d,
      count: parseInt(existingSheet[fieldForCount(countType, d.key)] || 0)
    })).filter(d => d.count > 0)
    const savedNotes = existingSheet?.count_notes || ''

    return (
      <div className="bs-submitted-card">
        <div className="bs-submitted-card-header">
          <div className="bs-submitted-icon">✓</div>
          <div>
            <strong>{countLabel} Count</strong>
            <div className="bs-submitted-sub">{station.name}</div>
          </div>
        </div>
        <div className="bs-submitted-card-total">{fmt(submittedTotal)}</div>
        <div className="bs-submitted-card-time">
          {submittedAt ? new Date(submittedAt.replace(' ', 'T') + 'Z').toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', }) : ''}
        </div>
        {denomBreakdown.length > 0 && (
          <div className="bs-submitted-breakdown">
            {denomBreakdown.map(d => (
              <div key={d.key} className="bs-submitted-breakdown-row">
                <span>{d.label}</span>
                <span>{d.count} × {fmt(d.value)}</span>
                <strong>{fmt(d.count * d.value)}</strong>
              </div>
            ))}
          </div>
        )}
        {savedNotes && <div className="bs-submitted-notes"><strong>Notes:</strong> {savedNotes}</div>}
        <button className="bs-recount-btn" onClick={handleRecount}>Recount {countLabel}</button>
        {mismatchModal}
        {recountConfirm && (
          <div className="cm-backdrop" onClick={() => setRecountConfirm(false)}>
            <div className="cm-modal" onClick={e => e.stopPropagation()} style={{ maxWidth: 340, textAlign: 'center' }}>
              <div style={{ fontSize: 18, fontWeight: 700, marginBottom: 8 }}>Recount {countLabel}?</div>
              <div style={{ fontSize: 14, color: 'var(--text2)', marginBottom: 24 }}>
                This will let you re-enter the {countLabel.toLowerCase()} count. The current submission will be replaced when you save.
              </div>
              <div className="cm-actions">
                <button className="cm-btn-cancel" onClick={() => setRecountConfirm(false)}>Cancel</button>
                <button className="cm-btn-confirm" onClick={confirmRecount}>Edit Count</button>
              </div>
            </div>
          </div>
        )}
      </div>
    )
  }

  function handleIncrement(key, delta) {
    setCounts(prev => ({ ...prev, [key]: String(Math.max(0, parseInt(prev[key] || 0) + delta)) }))
  }

  function handleKeyDown(e, key) {
    if (e.key !== 'Enter') return
    e.preventDefault()
    const form = e.currentTarget.closest('.bs-count-form')
    const inputs = Array.from(form?.querySelectorAll('.bs-denom-input') || [])
    const idx = inputs.findIndex(el => el === e.target)
    if (idx >= 0 && idx < inputs.length - 1) {
      inputs[idx + 1].focus()
      inputs[idx + 1].select()
    } else {
      e.target.blur()
      form?.querySelector('.bs-submit-btn')?.focus()
    }
  }

  return (
    <div className="bs-count-form">
        <div className="bs-section-label">COINS</div>
        {DENOMINATIONS.filter(d => d.type === 'coin').map(d => (
          <div className="bs-denom-row" key={d.key}>
            <span className="bs-denom-label">{d.label}</span>
            <span className="bs-denom-each">{fmt(d.value)} each</span>
            <div className="bs-denom-input-wrap">
              <button className="bs-denom-btn" type="button" onClick={() => handleIncrement(d.key, -1)}>−</button>
              <input
                className="bs-denom-input"
                type="number"
                inputMode="numeric"
                pattern="[0-9]*"
                enterKeyHint="next"
                placeholder="0"
                value={counts[d.key]}
                onChange={e => handleChange(d.key, e.target.value)}
                onKeyDown={e => handleKeyDown(e, d.key)}
                onFocus={e => e.target.select()}
              />
              <button className="bs-denom-btn" type="button" onClick={() => handleIncrement(d.key, 1)}>+</button>
            </div>
            <span className="bs-denom-total">{fmt(parseInt(counts[d.key] || 0) * d.value)}</span>
          </div>
        ))}

        <div className="bs-section-label" style={{ marginTop: 16 }}>BILLS</div>
        {DENOMINATIONS.filter(d => d.type === 'bill').map(d => (
          <div className="bs-denom-row" key={d.key}>
            <span className="bs-denom-label">{d.label}</span>
            <span className="bs-denom-each">{fmt(d.value)} each</span>
            <div className="bs-denom-input-wrap">
              <button className="bs-denom-btn" type="button" onClick={() => handleIncrement(d.key, -1)}>−</button>
              <input
                className="bs-denom-input"
                type="number"
                inputMode="numeric"
                pattern="[0-9]*"
                enterKeyHint="next"
                placeholder="0"
                value={counts[d.key]}
                onChange={e => handleChange(d.key, e.target.value)}
                onKeyDown={e => handleKeyDown(e, d.key)}
                onFocus={e => e.target.select()}
              />
              <button className="bs-denom-btn" type="button" onClick={() => handleIncrement(d.key, 1)}>+</button>
            </div>
            <span className="bs-denom-total">{fmt(parseInt(counts[d.key] || 0) * d.value)}</span>
          </div>
        ))}

        <div className="bs-total-row">
          <span>{countType === 'opening' ? 'OPENING CASH' : 'CLOSING CASH'}</span>
          <span className="bs-grand-total">{fmt(total)}</span>
        </div>

        <div className="bs-inline-notes">
          <textarea
            className="bs-side-notes-input"
            rows="2"
            placeholder="Notes (e.g. $20 fake bill, short on Reg 2…)"
            value={countNotes}
            onChange={e => setCountNotes(e.target.value)}
          />
        </div>

        <button className="bs-submit-btn" onClick={handleSubmit} disabled={saving || total === 0}>
          {saving ? 'Submitting...' : `Submit ${countLabel} Count - ${fmt(total)}`}
        </button>
        {error && <div className="bs-submit-error">{error}</div>}
        {mismatchModal}
        {submitConfirm && (
          <div className="cm-backdrop" onClick={() => setSubmitConfirm(false)}>
            <div className="cm-modal" onClick={e => e.stopPropagation()} style={{ maxWidth: 340, textAlign: 'center' }}>
              <div style={{ fontSize: 18, fontWeight: 700, marginBottom: 8 }}>Submit {countLabel} count?</div>
              <div style={{ fontSize: 15, marginBottom: 6 }}>
                <strong>{station.name}</strong> — <strong>{fmt(total)}</strong>
              </div>
              <div style={{ fontSize: 14, color: 'var(--text2)', marginBottom: 24 }}>
                Make sure this is the register you counted.
              </div>
              <div className="cm-actions">
                <button className="cm-btn-cancel" onClick={() => setSubmitConfirm(false)}>Go back</button>
                <button className="cm-btn-confirm" onClick={doSubmit}>Yes, submit</button>
              </div>
            </div>
          </div>
        )}
      </div>
  )
}

// ─── Main Tab ────────────────────────────────────────────────────────────────
export default function BalanceSheetTab({ config, session, token, access }) {
  const allStations = config.balanceSheetStations || []
  const settings    = config.balanceSheetSettings || {}
  const openingCountEnabled = settings.openingCountEnabled === true
  const depts       = config.departments || []
  const canSubmit   = access.has('balanceSheet.submit')
  const canViewAll  = access.has('balanceSheet.viewToday')
  const canHistory  = access.has('balanceSheet.viewHistory')

  // Staff only see stations assigned to their department
  const myDeptId = session?.employee?.departmentId
  const stations = canViewAll
    ? allStations
    : allStations.filter(s => !s.departmentId || s.departmentId === myDeptId)

  function deptName(deptId) {
    return depts.find(d => d.id === deptId)?.name || ''
  }
  function deptColor(deptId) {
    return depts.find(d => d.id === deptId)?.color || '#94a3b8'
  }

  const [fromDate, setFromDate] = useState(todayDate())
  const [selectedDate, setSelectedDate] = useState(todayDate())
  const [sheets, setSheets]         = useState([])
  const [historyDates, setHistDates] = useState([])
  const [activeStation, setActiveStation] = usePersistedView('balance_station', stations[0]?.id || '')
  const [loading, setLoading]       = useState(true)

  const loadSheets = useCallback(async (start = fromDate, end = selectedDate) => {
    setLoading(true)
    const dates = dateRange(start, end)
    const results = await Promise.all(dates.map(date => fetchBalanceSheets(token, date)))
    setSheets(results.flatMap(result => Array.isArray(result) ? result : []))
    setLoading(false)
  }, [fromDate, token, selectedDate])

  useEffect(() => { loadSheets(fromDate, selectedDate) }, [fromDate, loadSheets, selectedDate])

  useEffect(() => {
    if (canHistory) {
      fetchBalanceSheetHistory(token).then(d => setHistDates(Array.isArray(d) ? d : []))
    }
  }, [canHistory, token])

  function changeFromDate(date) {
    const next = date || selectedDate || todayDate()
    setFromDate(next)
    if (next > selectedDate) setSelectedDate(next)
  }

  function changeSelectedDate(date) {
    const next = date || todayDate()
    setSelectedDate(next)
    if (fromDate > next) setFromDate(next)
  }

  function setTodayRange() {
    const today = todayDate()
    setFromDate(today)
    setSelectedDate(today)
  }

  function setLastSevenDays() {
    const end = new Date(todayDate() + 'T12:00:00')
    const start = new Date(end)
    start.setDate(start.getDate() - 6)
    setFromDate(start.toISOString().split('T')[0])
    setSelectedDate(end.toISOString().split('T')[0])
  }

  const selectedDaySheets = sheets.filter(sheet => sheet.sheet_date === selectedDate)
  const rangeDates = dateRange(fromDate, selectedDate)
  const expectedCount = stations.length * rangeDates.length
  const sheetFor = (stationId, src = selectedDaySheets) =>
    src.find(s => s.station_id === stationId) || null
  const isToday = selectedDate === todayDate()
  const selectedDateLabel = isToday ? 'Today' : formatDateLabel(selectedDate)
  const reportDateLabel = formatRangeLabel(fromDate, selectedDate)

  return (
    <div className="bs-wrap">
      <div className="bs-header">
        <div>
          <div className="bs-date-label">{reportDateLabel}</div>
          <div className="bs-subtitle">Balance Sheet</div>
        </div>
      </div>

      <div className="bs-report-bar">
        <div>
          <div className="bs-report-title">Cash Report Date Range</div>
          <div className="bs-report-sub">Totals below are calculated from every balance sheet submitted in this range.</div>
        </div>
        <div className="bs-date-toolbar">
          <label className="bs-work-date-field">
            <span>From Date</span>
            <input
              type="date"
              value={fromDate}
              onChange={e => changeFromDate(e.target.value)}
              list={canHistory ? 'balance-sheet-history-dates' : undefined}
            />
          </label>
          <label className="bs-work-date-field">
            <span>To Date</span>
            <input
              type="date"
              value={selectedDate}
              onChange={e => changeSelectedDate(e.target.value)}
              list={canHistory ? 'balance-sheet-history-dates' : undefined}
            />
          </label>
          <div className="bs-date-shortcuts">
            <button className="bs-history-btn" type="button" onClick={setTodayRange}>Today</button>
            <button className="bs-history-btn" type="button" onClick={setLastSevenDays}>Last 7 Days</button>
          </div>
          {canHistory && (
            <datalist id="balance-sheet-history-dates">
              {historyDates.map(d => (
                <option key={d} value={d}>{formatDateLabel(d)}</option>
              ))}
            </datalist>
          )}
        </div>
      </div>

      {canViewAll && (
        <div className="bs-manager-section">
          <div className="bs-section-title">All Stations - {reportDateLabel}</div>
          <DepositSummary
            sheets={sheets}
            stations={stations}
            title={`Office Deposit Summary - ${reportDateLabel}`}
            deptName={deptName}
            expectedCount={expectedCount}
            openingCountEnabled={openingCountEnabled}
          />
          {loading ? (
            <div className="bs-loading">Loading...</div>
          ) : (
            <div className="bs-cards-grid">
              {stations.map(st => (
                <StationCard
                  key={st.id}
                  station={st}
                  sheet={sheetFor(st.id)}
                  access={access}
                  token={token}
                  settings={settings}
                  onUpdated={() => loadSheets(fromDate, selectedDate)}
                  readOnly={false}
                  deptName={deptName}
                  deptColor={deptColor}
                  openingCountEnabled={openingCountEnabled}
                />
              ))}
            </div>
          )}
        </div>
      )}

      {canSubmit && (
        <div className="bs-entry-section">
          <div className="bs-section-title">Submit Cash Count - {selectedDateLabel}</div>

          <div className="bs-station-layout">
          <div className="bs-station-sidebar">
            {stations.map(st => {
              const sheet = sheetFor(st.id, selectedDaySheets)
              const done = hasClosingCount(sheet)
              const opened = openingCountEnabled && hasOpeningCount(sheet)
              return (
                <button
                  key={st.id}
                  className={`bs-station-sidebar-btn ${activeStation === st.id ? 'active' : ''}`}
                  onClick={() => setActiveStation(st.id)}
                >
                  <span className="bs-station-sidebar-name">{st.name}</span>
                  {done ? <span className="bs-station-sidebar-badge done">Done</span>
                    : opened ? <span className="bs-station-sidebar-badge opened">Opened</span>
                    : <span className="bs-station-sidebar-badge pending">Pending</span>}
                </button>
              )
            })}
          </div>

          <div className="bs-station-content">
          {stations.filter(st => st.id === activeStation).map(st => (
            <div className="bs-count-stack" key={`${st.id}-${selectedDate}`}>
              <div>
                <div className="bs-section-label">OPENING BALANCE COUNT</div>
                {openingCountEnabled ? (
                  <CountEntry
                    station={st}
                    existingSheet={sheetFor(st.id, selectedDaySheets)}
                    token={token}
                    session={session}
                    config={config}
                    access={access}
                    sheetDate={selectedDate}
                    countType="opening"
                    onSubmitted={() => loadSheets(fromDate, selectedDate)}
                  />
                ) : (
                  <div className="bs-count-disabled">
                    <strong>Opening balance count is disabled for the current database.</strong>
                    <span>Use the closing cash count for now. Enable opening counts only after the database migration is applied.</span>
                  </div>
                )}
              </div>
              <div>
                <div className="bs-section-label">CLOSING CASH COUNT</div>
                <CountEntry
                  station={st}
                  existingSheet={sheetFor(st.id, selectedDaySheets)}
                  token={token}
                  session={session}
                  config={config}
                  access={access}
                  sheetDate={selectedDate}
                  countType="closing"
                  onSubmitted={() => loadSheets(fromDate, selectedDate)}
                />
              </div>
            </div>
          ))}
          </div>
          </div>
        </div>
      )}

      {!canSubmit && !canViewAll && (
        <div className="bs-no-access">You don't have access to the Balance Sheet.</div>
      )}
    </div>
  )
}
