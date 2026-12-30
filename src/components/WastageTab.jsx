import DateRangePicker from './DateRangePicker.jsx'
import { useState, useEffect, useCallback, useMemo, useRef } from 'react'
import { useNavigate } from 'react-router-dom'
import { fetchWastageEntries, createWastageEntry, updateWastageEntry, deleteWastageEntry, fetchInventoryProducts, fetchWastageEntryPhotos, addWastageCondition, updateWastageCondition, fetchInventoryVendors } from '../api.js'
import { addToVendorCreditDraft, draftUnitCost } from '../dailyReturnDraft.js'
import { isPerLb } from '../productLookup.js'
import PriceFlag from './PriceFlag.jsx'
import { parseUtcTimestamp } from '../timezone.js'
import { loadPdfLogo, drawPdfLogo } from '../pdfLogo.js'
import ConfirmModal from './ConfirmModal.jsx'
import BarcodeScanner from './BarcodeScanner.jsx'
import DataTable, { useTableColumns } from './DataTable.jsx'
import ExpandableText from './ExpandableText.jsx'
import WastageVendorSummary from './WastageVendorSummary.jsx'
import { formatQuantity } from '../format.js'
import { ALL_VENDORS, filterByVendor, summarizeByVendor, vendorLabel } from '../wastageVendors.js'

// condition_type is stored as plain free text (wastage_entries.condition_type
// VARCHAR(30), no enum/CHECK constraint) — this list is the only place these
// values are defined; existing entries with other/older text still display
// fine since nothing validates against this list on read.
const WASTAGE_CONDITIONS = ['Damaged', 'Open', 'Expired', 'Other', 'Return', 'Return from Customer']
const WASTAGE_CONDITION_ICONS = {
  Damaged: '💥', Open: '📦', Expired: '⏰', Other: '❓', Return: '↩️', 'Return from Customer': '🛍️',
}
// Return / Return from Customer require a written reason before the item can
// be added or saved. The reason is stored in the SAME `notes` field/column
// every other condition already uses (no new field, no new column) — for
// these two conditions the Notes field is simply relabeled, repositioned
// under the condition picker, and made required; for every other condition
// nothing changes.
const RETURN_REASON_LABELS = {
  Return: { label: 'Reason for Return', placeholder: 'Enter why this item is being returned...' },
  'Return from Customer': { label: 'Reason for Customer Return', placeholder: "Enter why the customer returned this item..." },
}
function isReturnCondition(c) {
  return c === 'Return' || c === 'Return from Customer'
}

// "Today" is the store's day, whatever time zone the phone or computer is set to.
function todayISO(timeZone) {
  return new Date().toLocaleDateString('en-CA', { timeZone: timeZone || 'America/New_York' })
}
function monthStartISO(timeZone) {
  return todayISO(timeZone).slice(0, 8) + '01'
}
const isPartQuantity = v => Number(v) > 0 && !Number.isInteger(Number(v))
function money(v) {
  return `$${Number(v || 0).toFixed(2)}`
}
function formatDate(v) {
  if (!v) return ''
  return new Date(`${v}T00:00:00`).toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' })
}
function formatDateTime(v, timeZone = 'America/New_York') {
  if (!v) return ''
  return parseUtcTimestamp(v).toLocaleString([], {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    timeZone: timeZone || 'America/New_York',
  })
}

function downloadCsv(rows, from, to, filePrefix = 'wastage', withReturnDetails = false) {
  const header = ['Date', 'Logged By', 'Item', ...(withReturnDetails ? ['SKU / UPC', 'Returns', 'Vendor'] : []), 'Qty', 'Unit Price', 'Total Cost', 'Notes']
  const csvRows = [header, ...rows.map(r => [
    r.logged_date, r.logged_by, r.item_name,
    ...(withReturnDetails ? [r.barcode || '', r.condition_type || '', r.vendor_name || ''] : []),
    formatQuantity(r.quantity),
    Number(r.unit_price || 0).toFixed(2), Number(r.total_cost || 0).toFixed(2), r.notes || ''
  ])]
  const csv = csvRows.map(r => r.map(c => `"${String(c ?? '').replace(/"/g, '""')}"`).join(',')).join('\n')
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url; a.download = `${filePrefix}-${from}-to-${to}.csv`
  document.body.appendChild(a); a.click()
  document.body.removeChild(a); URL.revokeObjectURL(url)
}

// jsPDF's built-in fonts only cover Latin-1 + a few punctuation marks. Newer
// browsers put a narrow no-break space (U+202F) before AM/PM, and item names
// can carry emoji — both would print as garbage, so normalise them first.
function pdfText(v) {
  return String(v ?? '')
    .replace(/[  ]/g, ' ')
    .replace(/\s*(?:[\ud800-\udbff][\udc00-\udfff]|[️‍])+\s*/g, ' ') // emoji: drop, don't print "??"
    .replace(/[^\x09\x0a\x0d\x20-\x7e\xa1-\xff–—‘’“”•…]/g, '?')
    .trim()
}

// PDF export — mirrors the on-screen Manager Report (grouped by day, with a
// per-day subtotal) in landscape A4. Same hand-drawn jsPDF pattern, header band
// and logo as the Tasks / Balance Sheet exports. Rows wrap instead of truncating
// so long item names and reasons are never cut off.
async function downloadPdf({ rows, from, to, meta, recordType, deptName, vendorName = '', businessName, timeZone }) {
  const { jsPDF } = await import('jspdf')
  const logo = await loadPdfLogo()
  const doc = new jsPDF({ unit: 'mm', format: 'a4', orientation: 'landscape' })
  const pageW = doc.internal.pageSize.getWidth()
  const pageH = doc.internal.pageSize.getHeight()
  const margin = 12
  const usableW = pageW - margin * 2
  const bandH = 24
  const headH = 8
  const lineH = 4
  const padY = 2.2
  const pageLimit = pageH - 14
  const maxNoteLines = 6
  const isReturn = recordType === 'DAILY_RETURN'

  const cols = [
    { key: 'item', label: 'ITEM', w: isReturn ? 80 : 110 },
    ...(isReturn ? [{ key: 'vendor', label: 'VENDOR', w: 40 }] : []),
    { key: 'qty', label: 'QTY', w: 14, right: true },
    { key: 'unit', label: 'UNIT PRICE', w: 22, right: true },
    { key: 'total', label: 'TOTAL LOSS', w: 24, right: true },
    { key: 'by', label: 'LOGGED BY', w: 26 },
    { key: 'time', label: 'TIME', w: 20 },
    { key: 'notes', label: 'NOTES', w: 51 },
  ]
  const scale = usableW / cols.reduce((s, c) => s + c.w, 0)
  let cx0 = margin
  cols.forEach(c => { c.w *= scale; c.x = cx0; cx0 += c.w })
  const cellPad = 3

  const totals = rows.reduce((acc, r) => {
    acc.qty += Number(r.quantity || 0)
    acc.cost += Number(r.total_cost || 0)
    return acc
  }, { qty: 0, cost: 0 })

  const grouped = rows.reduce((acc, r) => {
    (acc[r.logged_date] = acc[r.logged_date] || []).push(r)
    return acc
  }, {})
  const days = Object.entries(grouped).sort(([a], [b]) => b.localeCompare(a))

  function drawPageHeader() {
    doc.setFillColor(4, 75, 84)
    doc.rect(0, 0, pageW, bandH, 'F')
    doc.setFillColor(22, 194, 163)
    doc.rect(0, bandH, pageW, 3, 'F')
    doc.setFont('times', 'normal')
    doc.setFontSize(9)
    doc.setTextColor(194, 228, 222)
    doc.text(pdfText(businessName || 'Staff Portal').toUpperCase(), margin, 10)
    doc.setFont('times', 'bold')
    doc.setFontSize(16)
    doc.setTextColor(255, 255, 255)
    doc.text(pdfText(`${meta.label} History`), margin, 18.5)
    doc.setFont('times', 'normal')
    doc.setFontSize(9)
    doc.setTextColor(194, 228, 222)
    doc.text(`Exported ${formatDate(todayISO())}`, pageW - margin, 14, { align: 'right' })
    drawPdfLogo(doc, logo, { pageW, bandH })
    return bandH + 3 + 6
  }

  function drawFirstPageSummary(y) {
    doc.setFont('times', 'normal')
    doc.setFontSize(10)
    doc.setTextColor(60, 60, 60)
    const vendorPart = vendorName ? `     Vendor: ${vendorName}` : ''
    doc.text(pdfText(`Period: ${formatDate(from)} to ${formatDate(to)}     Department: ${deptName}${vendorPart}`), margin, y + 2)
    y += 7
    const gap = 6
    const boxW = (usableW - gap * 2) / 3
    const boxH = 17
    const items = [
      ['TOTAL ENTRIES', String(rows.length)],
      ['TOTAL QTY', formatQuantity(totals.qty)],
      ['TOTAL LOSS', money(totals.cost)],
    ]
    items.forEach(([label, value], i) => {
      const bx = margin + i * (boxW + gap)
      doc.setFillColor(243, 245, 249)
      doc.setDrawColor(22, 194, 163)
      doc.setLineWidth(0.4)
      doc.roundedRect(bx, y, boxW, boxH, 1.5, 1.5, 'FD')
      doc.setFont('times', 'bold')
      doc.setFontSize(7.5)
      doc.setTextColor(22, 150, 130)
      doc.text(label, bx + 4, y + 5.5)
      doc.setFontSize(15)
      doc.setTextColor(4, 75, 84)
      doc.text(value, bx + 4, y + 13)
    })
    return y + boxH + 7
  }

  function drawTableHeader(y) {
    doc.setFillColor(4, 75, 84)
    doc.rect(margin, y, usableW, headH, 'F')
    doc.setFont('times', 'bold')
    doc.setFontSize(7.5)
    doc.setTextColor(255, 255, 255)
    cols.forEach(c => {
      if (c.right) doc.text(c.label, c.x + c.w - cellPad, y + 5.3, { align: 'right' })
      else doc.text(c.label, c.x + cellPad, y + 5.3)
    })
    return y + headH
  }

  function wrap(text, width, font, size, maxLines) {
    doc.setFont('times', font)
    doc.setFontSize(size)
    let lines = doc.splitTextToSize(pdfText(text), width)
    if (maxLines && lines.length > maxLines) {
      lines = lines.slice(0, maxLines)
      lines[maxLines - 1] = lines[maxLines - 1].replace(/\s*\S?$/, '') + '…'
    }
    return lines
  }

  function measureRow(r) {
    const w = key => cols.find(c => c.key === key)?.w - cellPad * 2
    const itemLines = wrap(r.item_name || '', w('item'), 'bold', 9)
    const sub = [r.condition_type, r.barcode ? `#${r.barcode}` : (r.is_other == 1 ? 'Custom item' : '')].filter(Boolean).join('  ·  ')
    const vendorLines = isReturn ? wrap(r.vendor_name || '—', w('vendor'), 'normal', 8.5) : []
    const byLines = wrap(r.logged_by || '—', w('by'), 'normal', 8.5)
    const noteLines = wrap(r.notes || '—', w('notes'), 'normal', 8.5, maxNoteLines)
    const itemH = itemLines.length * lineH + (sub ? lineH - 0.5 : 0)
    const h = Math.max(itemH, vendorLines.length * lineH, byLines.length * lineH, noteLines.length * lineH, lineH) + padY * 2
    return { itemLines, sub, vendorLines, byLines, noteLines, h: Math.max(h, 9) }
  }

  function drawRow(y, r, m, idx) {
    doc.setFillColor(...(idx % 2 === 0 ? [243, 245, 249] : [255, 255, 255]))
    doc.rect(margin, y, usableW, m.h, 'F')
    doc.setDrawColor(220, 220, 220)
    doc.setLineWidth(0.2)
    doc.line(margin, y + m.h, margin + usableW, y + m.h)

    const ty = y + padY + 3
    const at = key => cols.find(c => c.key === key)
    const drawLines = (key, lines, font, size, color) => {
      const c = at(key)
      doc.setFont('times', font)
      doc.setFontSize(size)
      doc.setTextColor(...color)
      lines.forEach((ln, i) => doc.text(ln, c.x + cellPad, ty + i * lineH))
    }
    const drawRight = (key, text, font, color) => {
      const c = at(key)
      doc.setFont('times', font)
      doc.setFontSize(8.5)
      doc.setTextColor(...color)
      doc.text(pdfText(text), c.x + c.w - cellPad, ty, { align: 'right' })
    }

    drawLines('item', m.itemLines, 'bold', 9, [20, 20, 20])
    if (m.sub) {
      const c = at('item')
      doc.setFont('times', 'normal')
      doc.setFontSize(7.5)
      doc.setTextColor(110, 110, 110)
      doc.text(pdfText(m.sub), c.x + cellPad, ty + m.itemLines.length * lineH - 0.4)
    }
    if (isReturn) drawLines('vendor', m.vendorLines, 'normal', 8.5, [30, 30, 30])
    drawRight('qty', formatQuantity(r.quantity), 'normal', [30, 30, 30])
    drawRight('unit', money(r.unit_price), 'normal', [30, 30, 30])
    drawRight('total', money(r.total_cost), 'bold', [200, 30, 30])
    drawLines('by', m.byLines, 'normal', 8.5, [30, 30, 30])
    const timeStr = r.created_at
      ? parseUtcTimestamp(r.created_at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', timeZone: timeZone || 'America/New_York' })
      : ''
    drawLines('time', [pdfText(timeStr)], 'normal', 8.5, [30, 30, 30])
    drawLines('notes', m.noteLines, 'normal', 8.5, [30, 30, 30])
    return y + m.h
  }

  function drawDayHeading(y, date, dayRows) {
    const dayCost = dayRows.reduce((s, r) => s + Number(r.total_cost || 0), 0)
    doc.setFont('times', 'bold')
    doc.setFontSize(11)
    doc.setTextColor(4, 75, 84)
    doc.text(pdfText(formatDate(date)), margin, y + 5)
    doc.setFont('times', 'normal')
    doc.setFontSize(9)
    doc.setTextColor(90, 90, 90)
    doc.text(`${dayRows.length} ${dayRows.length === 1 ? 'entry' : 'entries'}  ·  ${money(dayCost)} loss`, pageW - margin, y + 5, { align: 'right' })
    return y + 8
  }

  let y = drawFirstPageSummary(drawPageHeader())
  const newPage = () => { doc.addPage(); return drawPageHeader() }

  days.forEach(([date, dayRows]) => {
    const firstH = measureRow(dayRows[0]).h
    // Keep the day heading, table header and at least one row together.
    if (y + 8 + headH + firstH > pageLimit) y = newPage()
    y = drawDayHeading(y, date, dayRows)
    y = drawTableHeader(y)
    dayRows.forEach((r, idx) => {
      const m = measureRow(r)
      if (y + m.h > pageLimit) {
        y = newPage()
        y = drawTableHeader(y)
      }
      y = drawRow(y, r, m, idx)
    })
    y += 6
  })

  if (rows.length > 0) {
    if (y + 10 > pageLimit) y = newPage()
    doc.setFillColor(4, 75, 84)
    doc.rect(margin, y, usableW, 9, 'F')
    doc.setFont('times', 'bold')
    doc.setFontSize(9.5)
    doc.setTextColor(255, 255, 255)
    const qtyCol = cols.find(c => c.key === 'qty')
    const totalCol = cols.find(c => c.key === 'total')
    doc.text('GRAND TOTAL', cols[0].x + cellPad, y + 6)
    doc.text(formatQuantity(totals.qty), qtyCol.x + qtyCol.w - cellPad, y + 6, { align: 'right' })
    doc.text(money(totals.cost), totalCol.x + totalCol.w - cellPad, y + 6, { align: 'right' })
  }

  const pageCount = doc.getNumberOfPages()
  for (let i = 1; i <= pageCount; i++) {
    doc.setPage(i)
    doc.setFont('times', 'normal')
    doc.setFontSize(8)
    doc.setTextColor(130, 130, 130)
    doc.text(pdfText(`${meta.label} History  ·  ${formatDate(from)} to ${formatDate(to)}`), margin, pageH - 6)
    doc.text(`Page ${i} of ${pageCount}`, pageW - margin, pageH - 6, { align: 'right' })
  }

  doc.save(`${meta.filePrefix}-${from}-to-${to}.pdf`)
}

// Opens a photo full-size in a new browser tab. Browsers block navigating to a
// data: URL (blank page), so inline photos are turned into a temporary blob URL.
function openImageInNewTab(src) {
  if (!src) return
  if (!src.startsWith('data:')) { window.open(src, '_blank', 'noopener'); return }
  try {
    const [head, b64] = src.split(',')
    const mime = /^data:([^;,]+)/.exec(head)?.[1] || 'image/jpeg'
    const bin = atob(b64)
    const bytes = new Uint8Array(bin.length)
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
    const url = URL.createObjectURL(new Blob([bytes], { type: mime }))
    window.open(url, '_blank')
    setTimeout(() => URL.revokeObjectURL(url), 5 * 60 * 1000)
  } catch {
    alert('Could not open the image in a new tab.')
  }
}

// Departments that have wastage logging — determined by which depts exist in config
// Staff are auto-locked to their own dept; managers can switch
const WASTAGE_DEPT_LABELS = { kitchen: 'Kitchen', meat: 'Meat', deli: 'Deli', bakery: 'Bakery' }

// "Find Item" — searches the real Inventory catalog (the same
// GET /inventory/products server-side search/ranking Inventory → Products
// and Credit Memo's vendor-product picker already use). Shared by both
// Daily Return and Kitchen Wastage — no separate Daily Return product list,
// no full-catalog load — debounced, capped, and stale responses are ignored.
//
// Kitchen Wastage additionally passes `menuItems` (the department's prepared
// -dish menu, config.kitchenMenu — never Inventory-backed, no UPC) so a menu
// match still shows up exactly as before; Inventory matches are always
// listed first, menu matches after, and the custom-item fallback last, only
// once every source has actually been checked. Daily Return doesn't pass
// `menuItems`, so this is a no-op there and behavior is unchanged.
function InventoryItemSearch({ session, value, onSelect, onClear, onManualFallback, disabled, menuItems, menuValue, onSelectMenuItem, showMenuPrices }) {
  const [text, setText] = useState('')
  const [open, setOpen] = useState(false)
  const [results, setResults] = useState([])
  const [searching, setSearching] = useState(false)
  const [searched, setSearched] = useState(false)
  const seqRef = useRef(0)

  const q = text.trim()
  // Names need a couple characters to avoid a near-full-catalog query;
  // pure numeric input (UPC/SKU digits) is useful from the very first
  // digit — the backend ranking + result cap keeps that list manageable.
  const isNumeric = q !== '' && /^\d+$/.test(q)
  const inventoryApplicable = q !== '' && (isNumeric || q.length >= 2)

  useEffect(() => {
    if (!inventoryApplicable) {
      setResults([]); setSearching(false); setSearched(false)
      return
    }
    setSearching(true)
    const mySeq = ++seqRef.current
    const timer = setTimeout(async () => {
      const res = await fetchInventoryProducts(session?.token, { search: q, limit: 15 })
      if (mySeq !== seqRef.current) return // a newer search superseded this one — ignore
      setResults(res.ok ? (res.products || []) : [])
      setSearching(false)
      setSearched(true)
    }, 300)
    return () => clearTimeout(timer)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q, inventoryApplicable, session?.token])

  const menuMatches = (menuItems && q)
    ? menuItems.filter(item => `${item.name || ''} ${item.category || ''}`.toLowerCase().includes(q.toLowerCase())).slice(0, 8)
    : []
  // Never offer "custom item" before Inventory has actually had a chance to
  // answer — a 1-2 digit query that hasn't reached the debounced search yet
  // must not flash a false "not found" ahead of the real match arriving.
  const inventorySettled = !inventoryApplicable || searched
  const nothingFound = inventorySettled && !searching && q !== '' && results.length === 0 && menuMatches.length === 0

  if (value || menuValue) {
    const chipLabel = value ? value.description : menuValue.name
    const chipSub = value
      ? `UPC ${value.upc || value.upc_digits || '—'}${value.item_code ? ` · SKU ${value.item_code}` : ''}`
      : (menuValue.category || 'Kitchen Menu item')
    return (
      <div className="wastage-selected-item">
        <div>
          <strong>{chipLabel}</strong>
          <span>{chipSub}</span>
        </div>
        <button type="button" className="wastage-selected-item-clear" onClick={onClear} disabled={disabled}>Change</button>
      </div>
    )
  }

  return (
    <div className="wastage-item-picker">
      <input
        className="wastage-search-input"
        disabled={disabled}
        value={text}
        onChange={e => { setText(e.target.value); setOpen(true) }}
        onFocus={() => { if (!disabled) setOpen(true) }}
        onBlur={() => setTimeout(() => setOpen(false), 150)}
        placeholder="Search by item name, UPC, or item code..."
        autoComplete="off"
        role="combobox"
        aria-expanded={open}
      />
      {open && q !== '' && (searching || results.length > 0 || menuMatches.length > 0 || nothingFound) && (
        <div className="wastage-item-dropdown" role="listbox">
          {searching && <div className="wastage-item-dropdown-empty">Searching…</div>}
          {!searching && results.map(p => (
            <button
              key={`inv-${p.id}`}
              type="button"
              role="option"
              onMouseDown={e => e.preventDefault()}
              onClick={() => { onSelect(p); setText(''); setOpen(false) }}
            >
              <strong>{p.description}</strong>
              <span>UPC: {p.upc || p.upc_digits || '—'}{p.item_code ? ` · SKU: ${p.item_code}` : ''}{p.vendor_name ? ` · ${p.vendor_name}` : ''}</span>
            </button>
          ))}
          {!searching && menuMatches.map(item => (
            <button
              key={`menu-${item.id}`}
              type="button"
              role="option"
              onMouseDown={e => e.preventDefault()}
              onClick={() => { onSelectMenuItem(item); setOpen(false) }}
            >
              <strong>{item.name}</strong>
              <span>{item.category || ''}{showMenuPrices ? `${item.category ? ' · ' : ''}$${Number(item.price || 0).toFixed(2)}` : ''}</span>
            </button>
          ))}
          {nothingFound && (
            <>
              <div className="wastage-item-dropdown-empty">No matching items found.</div>
              <button
                type="button"
                className="wastage-custom-btn"
                onMouseDown={e => e.preventDefault()}
                onClick={() => { onManualFallback(q); setOpen(false) }}
              >
                Use "{q}" as custom item
              </button>
            </>
          )}
        </div>
      )}
    </div>
  )
}

// Wastage vs Daily Return are the same page structure, form, history, permissions
// and API — the only thing that differs is which `record_type` a saved entry
// carries and a handful of display strings. Kept as one table/one endpoint per
// the audit (no separate item catalog, no separate permission, no duplicate
// database system) — see wastage_entries.record_type.
const RECORD_TYPE_META = {
  KITCHEN_WASTAGE: {
    label: 'Kitchen Wastage',
    filePrefix: 'wastage',
    staffHeading: 'Wastage Log',
    staffSub: 'Log unsold menu items at end of day.',
    managerHeading: 'Wastage Report',
    managerSub: 'Full wastage history with costs and totals.',
    newEntryHeading: 'Log Unsold Items',
    searchPlaceholder: 'Start typing an item name, for example biryani...',
  },
  DAILY_RETURN: {
    label: 'Daily Return',
    filePrefix: 'daily-return',
    staffHeading: 'Daily Return',
    staffSub: 'Record damaged or returned store items.',
    managerHeading: 'Daily Return Report',
    managerSub: 'Full daily return history with costs and totals.',
    newEntryHeading: 'Log Damaged / Returned Items',
    searchPlaceholder: 'Start typing an item name...',
  },
}

// Laptop-width screens (between the phone card layout and a wide monitor): the
// history folds its SKU column under the item name so a day fits without scrolling.
const LAPTOP_MEDIA = '(min-width: 701px) and (max-width: 1400px)'
function useLaptopWidth() {
  const [match, setMatch] = useState(() => { try { return window.matchMedia(LAPTOP_MEDIA).matches } catch { return false } })
  useEffect(() => {
    let mq
    try { mq = window.matchMedia(LAPTOP_MEDIA) } catch { return undefined }
    const onChange = () => setMatch(mq.matches)
    mq.addEventListener('change', onChange)
    return () => mq.removeEventListener('change', onChange)
  }, [])
  return match
}

function WastageRecordView({ config, session, access, recordType }) {
  const meta = RECORD_TYPE_META[recordType]
  const canSubmit  = access.has('wastage.submit')  || access.has('*')
  const canViewAll = access.has('wastage.viewAll') || access.has('*')
  const canManageConditions = access.has('wastage.manageConditions') || access.has('*')
  // Daily Return → "Credit Memo" shortcut. Only offered to users who can
  // already open Credit Memo → Vendor Credit → Daily Return (same permissions
  // the sidebar and CreditMemoTab check); navigation only, no data is passed.
  const navigate = useNavigate()
  const canOpenCreditMemo = recordType === 'DAILY_RETURN' && access.has('creditMemo.viewSection') && access.has('creditMemo.vendor')

  // Admin-added conditions on top of the fixed base (system) list — persisted
  // server-side (app_settings, key 'wastageCustomConditions', {name, enabled}
  // objects) and delivered via GET /config. Seeded once from config here, then
  // updated locally on every successful admin action so changes show up
  // immediately without a page reload. Disabling never touches wastage_entries
  // — only which names are offered for NEW entries changes; historical rows
  // keep whatever condition_type string they already have.
  const [customConditions, setCustomConditions] = useState(() => Array.isArray(config.wastageCustomConditions) ? config.wastageCustomConditions : [])
  const activeCustomNames = customConditions.filter(c => c.enabled).map(c => c.name)
  const allConditions = [...WASTAGE_CONDITIONS, ...activeCustomNames]
  // Edit dropdowns (for existing items) also need to render an already-set
  // condition even if it's since been disabled — only the "add a NEW item"
  // picker is restricted to enabled ones.
  const allConditionsForEdit = [...WASTAGE_CONDITIONS, ...customConditions.map(c => c.name)]

  const [showManageConditions, setShowManageConditions] = useState(false)
  const [newConditionName, setNewConditionName] = useState('')
  const [addConditionError, setAddConditionError] = useState('')
  const [addConditionSaving, setAddConditionSaving] = useState(false)
  const [editingConditionName, setEditingConditionName] = useState(null)
  const [renameValue, setRenameValue] = useState('')
  const [renameError, setRenameError] = useState('')
  const [renameSaving, setRenameSaving] = useState(false)
  const [togglingConditionName, setTogglingConditionName] = useState(null)
  const [toggleError, setToggleError] = useState('')

  function openManageConditions() {
    setNewConditionName('')
    setAddConditionError('')
    setEditingConditionName(null)
    setToggleError('')
    setShowManageConditions(true)
  }
  function closeManageConditions() {
    if (addConditionSaving || renameSaving || togglingConditionName) return
    setShowManageConditions(false)
  }
  async function submitAddCondition(e) {
    e.preventDefault()
    const name = newConditionName.trim()
    if (!name) { setAddConditionError('Condition name is required.'); return }
    if ([...WASTAGE_CONDITIONS, ...customConditions.map(c => c.name)].some(c => c.toLowerCase() === name.toLowerCase())) {
      setAddConditionError('Condition already exists.')
      return
    }
    setAddConditionSaving(true)
    setAddConditionError('')
    try {
      await addWastageCondition(session.token, name)
      setCustomConditions(current => [...current, { name, enabled: true }])
      setNewConditionName('')
    } catch (err) {
      setAddConditionError(err.message || 'Could not add condition.')
    }
    setAddConditionSaving(false)
  }

  function startRenameCondition(name) {
    setEditingConditionName(name)
    setRenameValue(name)
    setRenameError('')
  }
  function cancelRenameCondition() {
    setEditingConditionName(null)
    setRenameError('')
  }
  async function saveRenameCondition(originalName) {
    const nextName = renameValue.trim()
    if (!nextName) { setRenameError('Condition name is required.'); return }
    if (nextName.toLowerCase() !== originalName.toLowerCase() &&
        [...WASTAGE_CONDITIONS, ...customConditions.map(c => c.name)].some(c => c.toLowerCase() === nextName.toLowerCase())) {
      setRenameError('Condition already exists.')
      return
    }
    setRenameSaving(true)
    setRenameError('')
    try {
      await updateWastageCondition(session.token, originalName, { name: nextName })
      setCustomConditions(current => current.map(c => c.name === originalName ? { ...c, name: nextName } : c))
      setEditingConditionName(null)
    } catch (err) {
      setRenameError(err.message || 'Could not rename condition.')
    }
    setRenameSaving(false)
  }
  async function toggleConditionEnabled(name, enabled) {
    setTogglingConditionName(name)
    setToggleError('')
    try {
      await updateWastageCondition(session.token, name, { enabled })
      setCustomConditions(current => current.map(c => c.name === name ? { ...c, enabled } : c))
    } catch (err) {
      setToggleError(err.message || 'Could not update condition.')
    }
    setTogglingConditionName(null)
  }

  const kitchenMenu = config.kitchenMenu || []
  const departments = config.departments || []

  // Determine which dept tabs to show
  // Staff are locked to their own dept; managers see all wastage-capable depts + 'all'
  const myDeptId = session?.employee?.departmentId || session?.dept || ''
  const wastageDepts = departments.filter(d =>
    d.showInWastage && (canViewAll ? true : d.id === myDeptId)
  )

  // Active department tab — staff default to their dept, managers default to 'all'
  const [activeDept, setActiveDept] = useState(() => canViewAll ? 'all' : myDeptId)

  // Filter menu items to the active dept if possible (items may have a departmentId field)
  const deptMenu = activeDept === 'all'
    ? kitchenMenu
    : kitchenMenu.filter(i => !i.departmentId || i.departmentId === activeDept)

  // Form state
  const [selectedItemId, setSelectedItemId] = useState('')
  const [otherName, setOtherName] = useState('')
  const [quantity, setQuantity] = useState(1)
  const [notes, setNotes] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [formMsg, setFormMsg] = useState('')
  const [formError, setFormError] = useState('')
  const [draftEntries, setDraftEntries] = useState([])
  // Editing a pending (not-yet-submitted) Wastage List item. Product identity
  // (item_id, item_name, is_other, barcode, unit_price, department_id, etc.)
  // is never touched here — only the fields the employee originally entered.
  const [editingDraft, setEditingDraft] = useState(null)
  const [draftEditQuantity, setDraftEditQuantity] = useState(1)
  const [draftEditCondition, setDraftEditCondition] = useState('')
  const [draftEditNotes, setDraftEditNotes] = useState('')
  const [draftEditError, setDraftEditError] = useState('')

  // Condition + photo. Kitchen Wastage keeps its original single-photo
  // fields untouched. Daily Return supports multiple photos via a separate
  // array — the two record types never share form state here, so nothing
  // about Kitchen Wastage's behavior changes.
  const [conditionType, setConditionType] = useState('')
  const [imageData, setImageData] = useState(null)   // base64 string
  const [imagePreview, setImagePreview] = useState(null)
  const [dailyReturnImages, setDailyReturnImages] = useState([]) // base64 strings
  const photoInputRef = useRef(null)
  const MAX_DAILY_RETURN_PHOTOS = 10

  // Barcode scan (Daily Return only, for now) — camera/handheld scan or an
  // uploaded photo of the barcode, decoded client-side then resolved to a
  // real Inventory product via the same search/ranking as manual typing.
  const [scannerOpen, setScannerOpen] = useState(false)
  const [scannedBarcode, setScannedBarcode] = useState(null)
  const [scannedPrice, setScannedPrice] = useState(null)

  // "Find Item": the actual selected Inventory product (shared by both
  // record types — not the department-menu item Kitchen Wastage can also
  // pick) — { id, description, upc, upc_digits, item_code, cost, ... }
  // straight from GET /inventory/products, or null when nothing's picked yet.
  const [selectedInventoryProduct, setSelectedInventoryProduct] = useState(null)

  // Report state
  const [allEntries, setEntries] = useState([]) // everything the server returned for the period / department
  const [filterVendor, setFilterVendor] = useState(ALL_VENDORS)
  // Vendor breakdown (Daily Return). Built from the whole period so every vendor
  // stays listed while one of them is selected.
  const vendorSummary = useMemo(() => summarizeByVendor(allEntries), [allEntries])
  // A vendor picked earlier may have no entries in a newly chosen period — treat that as "all".
  const activeVendor = vendorSummary.some(v => v.key === filterVendor) ? filterVendor : ALL_VENDORS
  // What every report below shows: the period's entries narrowed to the chosen vendor.
  const entries = useMemo(() => filterByVendor(allEntries, activeVendor), [allEntries, activeVendor])
  const [loading, setLoading] = useState(false)
  const [filterFrom, setFilterFrom] = useState(() => monthStartISO(config.timezone))
  const [filterTo, setFilterTo] = useState(() => todayISO(config.timezone))
  const [filterDept, setFilterDept] = useState('all')
  const [exportingPdf, setExportingPdf] = useState(false)
  const [confirmDialog, setConfirmDialog] = useState(null)
  const [photoLightbox, setPhotoLightbox] = useState(null) // { photos: string[], index } | null
  const [editEntry, setEditEntry] = useState(null)
  const [editQuantity, setEditQuantity] = useState(1)
  const [editConditionType, setEditConditionType] = useState('')
  const [editImages, setEditImages] = useState([])
  const [editSaving, setEditSaving] = useState(false)
  const [editError, setEditError] = useState('')
  const canPrice = recordType === 'DAILY_RETURN' && (access.has('creditMemo.vendor') || access.has('*'))
  const [editCost, setEditCost] = useState('')
  const [editSource, setEditSource] = useState('custom') // inv:<line> | ven:<id> | custom
  const [editVendorId, setEditVendorId] = useState('')
  const [vendors, setVendors] = useState([])
  const [newCost, setNewCost] = useState('')
  // A cost typed for one item never carries over to the next one picked.
  useEffect(() => { setNewCost('') }, [selectedInventoryProduct?.id])
  const [draftNotice, setDraftNotice] = useState(null) // { ok, text }
  const [draftingId, setDraftingId] = useState(null)
  const editPhotoInputRef = useRef(null)

  const isOther = selectedItemId === '__other__'
  const selectedItem = deptMenu.find(i => i.id === selectedItemId)

  const loadEntries = useCallback(async () => {
    if (!session?.token) return
    setLoading(true)
    try {
      const params = { from: filterFrom, to: filterTo, type: recordType }
      // Use activeDept for manager filtering; filterDept is a secondary sub-filter for 'all' tab
      const deptParam = activeDept !== 'all' ? activeDept : (filterDept !== 'all' ? filterDept : null)
      if (deptParam) params.dept = deptParam
      const data = await fetchWastageEntries(session.token, params)
      setEntries(Array.isArray(data) ? data : [])
    } catch { setEntries([]) }
    setLoading(false)
  }, [session?.token, filterFrom, filterTo, filterDept, activeDept, recordType])

  useEffect(() => { loadEntries() }, [loadEntries])

  const unreadablePhoto = files => `Could not read ${files.map(f => f.name).join(', ')}. Use a JPG or PNG photo (iPhone: Settings → Camera → Formats → Most Compatible).`

  function compressImageFile(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = (ev) => {
        const img = new Image()
        img.onload = () => {
          const MAX = 800
          let w = img.width, h = img.height
          if (w > MAX || h > MAX) {
            if (w > h) { h = Math.round(h * MAX / w); w = MAX }
            else       { w = Math.round(w * MAX / h); h = MAX }
          }
          const canvas = document.createElement('canvas')
          canvas.width = w; canvas.height = h
          canvas.getContext('2d').drawImage(img, 0, 0, w, h)
          resolve(canvas.toDataURL('image/jpeg', 0.72))
        }
        img.onerror = reject
        img.src = ev.target.result
      }
      reader.onerror = reject
      reader.readAsDataURL(file)
    })
  }

  function handlePhotoChange(e) {
    const file = e.target.files?.[0]
    if (!file) return
    setFormError('')
    compressImageFile(file).then(compressed => {
      setImageData(compressed)
      setImagePreview(compressed)
    }).catch(() => setFormError(unreadablePhoto([file])))
  }

  // Daily Return only — supports attaching multiple photos per item (e.g.
  // several angles of the same damaged product). Each selection (single
  // camera shot or a multi-file gallery pick) appends onto the running list
  // rather than replacing it, so staff can add photos across several clicks.
  async function handleDailyReturnPhotosChange(e) {
    const files = Array.from(e.target.files || [])
    if (!files.length) return
    const room = MAX_DAILY_RETURN_PHOTOS - dailyReturnImages.length
    const toAdd = files.slice(0, Math.max(0, room))
    setFormError('')
    // One unreadable file must not lose the others.
    const results = await Promise.allSettled(toAdd.map(compressImageFile))
    setDailyReturnImages(current => [...current, ...results.filter(r => r.status === 'fulfilled').map(r => r.value)])
    const failed = toAdd.filter((_, i) => results[i].status === 'rejected')
    if (failed.length) setFormError(unreadablePhoto(failed))
    if (photoInputRef.current) photoInputRef.current.value = ''
  }

  function removeDailyReturnPhoto(index) {
    setDailyReturnImages(current => current.filter((_, i) => i !== index))
  }

  function clearForm() {
    setSelectedItemId(''); setOtherName('')
    setQuantity(1); setNotes(''); setConditionType('')
    setImageData(null); setImagePreview(null)
    setDailyReturnImages([])
    setScannedBarcode(null); setScannedPrice(null)
    setSelectedInventoryProduct(null)
    setNewCost('')
    if (photoInputRef.current) photoInputRef.current.value = ''
  }

  // A scanned/uploaded barcode resolves through the exact same Inventory
  // search/ranking as typing it into Find Item — GET /inventory/products
  // ranks an exact UPC match first (see canonicalUpc13 handling server-side),
  // so the top result is safe to select directly without an extra click,
  // same as the manual search already requires a click to be deliberate.
  // Falls back to the existing manual/"other" item entry if nothing matches.
  async function handleBarcodeScanned(code, meta) {
    setScannerOpen(false)
    setScannedBarcode(code)
    setScannedPrice(null)
    setFormError('')
    // A photo scanned to decode the barcode is also usable as evidence — no
    // need to make staff upload the same photo twice for Daily Return.
    if (meta?.imageDataUrl && recordType === 'DAILY_RETURN' && dailyReturnImages.length < MAX_DAILY_RETURN_PHOTOS) {
      setDailyReturnImages(current => [...current, meta.imageDataUrl])
    }
    try {
      const res = await fetchInventoryProducts(session.token, { search: code, limit: 1 })
      const top = res.ok ? (res.products || [])[0] : null
      if (top) {
        setSelectedInventoryProduct(top)
        setSelectedItemId('')
        setOtherName('')
        setFormMsg(`Matched "${top.description}" from barcode ${code}.`)
        setTimeout(() => setFormMsg(''), 4000)
        return
      }
    } catch {}
    setSelectedInventoryProduct(null)
    setSelectedItemId('__other__')
    setOtherName('')
    setFormError(`Barcode found: ${code} — no matching Inventory product found. Enter the item name manually.`)
    setTimeout(() => setFormError(''), 5000)
  }

  // Given several barcodes decoded from one photo, auto-resolve only when
  // exactly one of them is an exact Inventory match — otherwise let the
  // scanner's own picker ask staff to choose (see BarcodeScanner's
  // resolveMultiple prop).
  async function resolveScannedCandidates(codes) {
    const results = await Promise.all(codes.map(async code => {
      try {
        const res = await fetchInventoryProducts(session.token, { search: code, limit: 1 })
        const top = res.ok ? (res.products || [])[0] : null
        if (top && (top.upc === code || top.upc_digits === code || top.item_code === code)) return code
        return null
      } catch { return null }
    }))
    const exact = results.filter(Boolean)
    return exact.length === 1 ? exact[0] : null
  }

  function chooseSuggestion(item) {
    setSelectedItemId(item.id)
    setOtherName('')
    setFormError('')
  }

  function handleAddDraft(e) {
    e.preventDefault()
    setFormError('')
    setFormMsg('')
    const itemName = selectedInventoryProduct
      ? selectedInventoryProduct.description
      : (isOther ? otherName.trim() : selectedItem?.name || '')
    if (!itemName) { setFormError('Please select an item or enter a name.'); return }
    if (!quantity || quantity <= 0) { setFormError('Quantity must be greater than 0.'); return }
    if (!conditionType) { setFormError('Please select a condition.'); return }
    if (isReturnCondition(conditionType) && !notes.trim()) { setFormError('Reason is required for returned items.'); return }

    setDraftEntries(current => [...current, {
        draft_id: `${Date.now()}-${Math.random().toString(36).slice(2)}`,
        record_type: recordType,
        item_id: selectedInventoryProduct ? String(selectedInventoryProduct.id) : (isOther ? null : selectedItemId),
        item_name: itemName,
        is_other: selectedInventoryProduct ? false : isOther,
        quantity: Number(quantity),
        // Wastage/Daily Return loss is a COST figure, never retail — an
        // Inventory-linked item must carry inventory_products.cost here, not
        // normal_price (that was the actual bug: retail price was inflating
        // the recorded loss). Matches Credit Memo's own COST-only rule for
        // the same product data (see productToRowPatch in CreditMemoTab.jsx).
        unit_price: selectedInventoryProduct
          ? Number(selectedInventoryProduct.cost || newCost || 0)
          : (isOther ? (scannedPrice ?? 0) : Number(selectedItem?.price || 0)),
        notes: notes.trim(),
        department_id: activeDept !== 'all' ? activeDept : (myDeptId || ''),
        logged_by: session.employee?.displayName || session.employee?.firstName || session.employeeId || '',
        // No logged_date: the server stamps the store's day, so a wrong phone clock cannot shift it.
        barcode: selectedInventoryProduct
          ? (selectedInventoryProduct.upc || selectedInventoryProduct.upc_digits || null)
          : (scannedBarcode || null),
        condition_type: conditionType || null,
        ...(recordType === 'DAILY_RETURN'
          ? { images: dailyReturnImages, image_preview: dailyReturnImages[0] || null }
          : { image_data: imageData || null, image_preview: imagePreview || null }),
      }])
    clearForm()
    setFormMsg(`${itemName} added to the ${meta.label.toLowerCase()} list.`)
    setTimeout(() => setFormMsg(''), 4000)
  }

  function openDraftEdit(draft) {
    setEditingDraft(draft)
    setDraftEditQuantity(draft.quantity)
    setDraftEditCondition(draft.condition_type || '')
    setDraftEditNotes(draft.notes || '')
    setDraftEditError('')
  }

  function closeDraftEdit() {
    setEditingDraft(null)
  }

  function saveDraftEdit(e) {
    e.preventDefault()
    if (!editingDraft) return
    if (!draftEditQuantity || draftEditQuantity <= 0) return
    if (!draftEditCondition) {
      setDraftEditError('Please select a condition.')
      return
    }
    if (isReturnCondition(draftEditCondition) && !draftEditNotes.trim()) {
      setDraftEditError('Reason is required for returned items.')
      return
    }
    const draftId = editingDraft.draft_id
    setDraftEntries(current => current.map(item => (
      item.draft_id === draftId
        ? { ...item, quantity: Number(draftEditQuantity), condition_type: draftEditCondition || null, notes: draftEditNotes.trim() }
        : item
    )))
    setEditingDraft(null)
  }

  async function handleSubmitDrafts() {
    if (draftEntries.length === 0 || submitting) return
    setSubmitting(true)
    setFormError('')
    setFormMsg('')
    const failed = []
    let firstError = ''

    for (const draft of draftEntries) {
      const { draft_id, image_preview, ...entry } = draft
      try {
        await createWastageEntry(session.token, entry)
      } catch (err) {
        failed.push(draft)
        if (!firstError) firstError = err.message || 'Could not save one or more items.'
      }
    }

    const savedCount = draftEntries.length - failed.length
    setDraftEntries(failed)
    setSubmitting(false)
    if (savedCount > 0) {
      setFormMsg(`${savedCount} ${meta.label.toLowerCase()} item${savedCount === 1 ? '' : 's'} submitted successfully.`)
      loadEntries()
    }
    if (failed.length > 0) {
      setFormError(`${failed.length} item${failed.length === 1 ? '' : 's'} could not be submitted. ${firstError}`)
    }
    setTimeout(() => setFormMsg(''), 4000)
  }

  function handleDelete(id) {
    setConfirmDialog({
      message: 'Delete this wastage entry? This cannot be undone.',
      danger: true,
      onConfirm: async () => {
        setConfirmDialog(null)
        try {
          await deleteWastageEntry(session.token, id)
          setEntries(prev => prev.filter(e => e.id !== id))
        } catch { alert('Could not delete entry.') }
      }
    })
  }

  function openEditEntry(row) {
    if (recordType !== 'DAILY_RETURN' || row.processed_status === 'CREDITED') return
    setEditEntry(row)
    setEditQuantity(Number(row.quantity || 1))
    setEditConditionType(row.condition_type || '')
    setEditImages([])
    setEditError('')
    setEditCost(draftUnitCost(row) === null ? '' : String(draftUnitCost(row)))
    setEditSource('custom')
    setEditVendorId(String(row.vendor_id || ''))
    if (canPrice && !vendors.length) fetchInventoryVendors(session.token).then(res => { if (res.ok) setVendors(res.vendors || []) })
  }

  // "Cost from": an invoice it was received on, a vendor's Inventory cost, or typed by hand.
  function pickCostSource(value) {
    setEditSource(value)
    const [kind, id] = value.split(':')
    const pick = kind === 'inv' ? (editEntry.receiving_sources || []).find(s => String(s.line_id) === id)
      : kind === 'ven' ? (editEntry.product_vendors || []).find(v => String(v.id) === id) : null
    if (!pick) return
    setEditCost(String(Number(kind === 'inv' ? pick.cost_per_unit : pick.cost)))
    const vendorId = String(kind === 'inv' ? pick.vendor_id : pick.id)
    if (vendorId) setEditVendorId(vendorId)
  }

  async function sendToCreditDraft(row) {
    setDraftNotice(null)
    const missing = [!row.vendor_name && 'a vendor', draftUnitCost(row) === null && 'a unit cost'].filter(Boolean)
    if (missing.length) {
      openEditEntry(row)
      setEditError(`Add ${missing.join(' and ')}, save, then tap Credit draft again.`)
      return
    }
    setDraftingId(row.id)
    try {
      setDraftNotice({ ok: true, text: await addToVendorCreditDraft(session.token, row) })
    } catch (err) {
      setDraftNotice({ ok: false, text: err.message || 'Could not add to the draft.' })
    } finally {
      setDraftingId(null)
    }
  }

  function closeEditEntry() {
    if (editSaving) return
    setEditEntry(null)
    setEditImages([])
    setEditError('')
    if (editPhotoInputRef.current) editPhotoInputRef.current.value = ''
  }

  async function handleEditPhotosChange(e) {
    const files = Array.from(e.target.files || [])
    if (!files.length || !editEntry) return
    const existingCount = Number(editEntry.photo_count || (editEntry.image_data ? 1 : 0))
    const room = MAX_DAILY_RETURN_PHOTOS - existingCount - editImages.length
    const toAdd = files.slice(0, Math.max(0, room))
    try {
      const compressed = await Promise.all(toAdd.map(compressImageFile))
      setEditImages(current => [...current, ...compressed])
    } catch {
      setEditError('One or more photos could not be read.')
    }
    if (editPhotoInputRef.current) editPhotoInputRef.current.value = ''
  }

  async function saveEditEntry(e) {
    e.preventDefault()
    const nextQuantity = Number(editQuantity)
    if (!Number.isFinite(nextQuantity) || nextQuantity <= 0) {
      setEditError('Quantity must be greater than 0.')
      return
    }
    // Cost and vendor are only sent when changed (a new vendor unlinks the old invoice).
    const changes = {}
    const lineId = editSource.startsWith('inv:') ? Number(editSource.slice(4)) : null
    const newLine = lineId !== null && lineId !== Number(editEntry.receiving_line_id)
    // Picking another invoice saves its cost too, even when the figure is the same.
    if (canPrice && editCost !== '' && (newLine || Number(editCost) !== draftUnitCost(editEntry))) {
      if (!(Number(editCost) > 0)) { setEditError('Unit cost must be greater than 0.'); return }
      changes.unit_price = Number(editCost)
    }
    if (canPrice && newLine) changes.receiving_line_id = lineId // the server takes the vendor from the invoice
    else if (canPrice && editVendorId !== String(editEntry.vendor_id || '')) {
      changes.vendor_id = editVendorId
      changes.vendor_name = vendors.find(v => String(v.pos_vendor_id) === editVendorId)?.name || ''
    }
    setEditSaving(true)
    setEditError('')
    try {
      const updated = await updateWastageEntry(session.token, editEntry.id, {
        quantity: nextQuantity,
        condition_type: editConditionType,
        images: editImages,
        ...changes,
      })
      setEntries(current => current.map(row => row.id === updated.id ? { ...row, ...updated } : row))
      setEditEntry(null)
      setEditImages([])
      setFormMsg('Daily Return updated successfully.')
      setTimeout(() => setFormMsg(''), 4000)
    } catch (err) {
      setEditError(err.message || 'Could not update Daily Return.')
    } finally {
      setEditSaving(false)
    }
  }

  async function openPhotoViewer(row) {
    if (Number(row.photo_count || 0) <= 1) {
      // Photos are stored as inline data: URLs, which Chrome refuses to open in a
      // new tab (blank page) — show them in the in-page viewer instead.
      if (row.image_data) setPhotoLightbox({ photos: [row.image_data], index: 0, loading: false })
      return
    }
    setPhotoLightbox({ photos: [], index: 0, loading: true })
    try {
      const photos = await fetchWastageEntryPhotos(session.token, row.id)
      setPhotoLightbox({ photos: photos.map(p => p.image_data), index: 0, loading: false })
    } catch {
      setPhotoLightbox(null)
      alert('Could not load photos.')
    }
  }

  // Waiting / not yet credited: still waiting on a decision, or sent back and not credited yet.
  const pendingCredit = e => (e.return_decision === 'WAITING' || (e.return_decision === 'SEND_BACK' && e.processed_status !== 'CREDITED') ? Number(e.total_cost || 0) : 0)
  const totals = entries.reduce((acc, e) => {
    acc.qty += Number(e.quantity || 0)
    acc.cost += Number(e.total_cost || 0)
    acc.pending += pendingCredit(e)
    return acc
  }, { qty: 0, cost: 0, pending: 0 })

  // Group entries by date for display
  const grouped = entries.reduce((acc, e) => {
    const key = e.logged_date
    if (!acc[key]) acc[key] = []
    acc[key].push(e)
    return acc
  }, {})

  // Today's entries for staff view (no prices)
  const todayEntries = entries.filter(e => e.logged_date === todayISO(config.timezone))

  const logForm = (showPrices) => (
    <>
      {formMsg && <div className="timeclock-notice">{formMsg}</div>}
      {formError && <div className="timeclock-notice" style={{ color: 'var(--danger)' }}>{formError}</div>}
      <form className="wastage-form-v2" onSubmit={handleAddDraft}>

        {/* Vendor assignment intentionally happens later in Credit Memo →
            Daily Return, where Office has the supplier information. */}
        <div className="wastage-step-card">
          <div className="wastage-step-label">1 — Find Item</div>
          <div className="wastage-step-body">
            <div>
              <div className="wastage-field-label">Find Item</div>
              <InventoryItemSearch
                session={session}
                value={selectedInventoryProduct}
                menuItems={recordType === 'DAILY_RETURN' ? undefined : deptMenu}
                menuValue={recordType === 'DAILY_RETURN' ? undefined : selectedItem}
                showMenuPrices={showPrices}
                onSelect={product => {
                  setSelectedInventoryProduct(product)
                  setSelectedItemId('')
                  setOtherName('')
                  setFormError('')
                }}
                onSelectMenuItem={chooseSuggestion}
                onClear={() => {
                  setSelectedInventoryProduct(null)
                  setSelectedItemId('')
                }}
                onManualFallback={text => {
                  setSelectedInventoryProduct(null)
                  setSelectedItemId('__other__')
                  setOtherName(text)
                  setFormError('')
                }}
              />
              {isOther && (
                <input className="wastage-search-input" style={{ marginTop: 8 }} value={otherName} onChange={e => setOtherName(e.target.value)} placeholder="Enter item name..." />
              )}
            </div>
          </div>
        </div>

        {/* ── Step 2: Quantity + Condition ── */}
        <div className="wastage-step-card">
          <div className="wastage-step-label">2 — Quantity & Condition</div>
          <div className="wastage-step-body wastage-row-2col">
            <div>
              <div className="wastage-field-label">Quantity</div>
              <input className="wastage-qty-input" type="number" min="0.5" step="0.5" value={quantity} onChange={e => setQuantity(e.target.value)} />
              {isPartQuantity(quantity) && !(selectedInventoryProduct && isPerLb(selectedInventoryProduct)) && <small className="wastage-edit-error">{quantity} is not a whole number. Check it, unless this item is sold by weight.</small>}
              {showPrices && recordType === 'DAILY_RETURN' && selectedInventoryProduct && 'cost' in selectedInventoryProduct && !(Number(selectedInventoryProduct.cost) > 0) && (
                <>
                  <div className="wastage-field-label" style={{ marginTop: 10 }}>Unit Cost</div>
                  <input className="wastage-qty-input" type="number" min="0.01" step="0.01" inputMode="decimal" value={newCost} onChange={e => setNewCost(e.target.value)} placeholder="0.00" />
                  <small className="wastage-edit-error">Inventory has no cost for this item. Without one the loss shows $0.00.</small>
                </>
              )}
            </div>
            <div>
              <div className="wastage-field-label">Condition <span className="wastage-required-mark">*</span></div>
              <div className="wastage-condition-row">
                <select className="wastage-select wastage-condition-select" aria-label="Condition" data-search value={conditionType} onChange={e => setConditionType(e.target.value)}>
                  <option value="">— pick a condition —</option>
                  {allConditions.map(c => (
                    <option key={c} value={c}>{WASTAGE_CONDITION_ICONS[c] ? `${WASTAGE_CONDITION_ICONS[c]} ` : ''}{c}</option>
                  ))}
                </select>
                {canManageConditions && (
                  <button type="button" className="wastage-add-condition-btn" onClick={openManageConditions}>+ Add Condition</button>
                )}
              </div>
              {isReturnCondition(conditionType) && (
                <div className="wastage-return-reason">
                  <div className="wastage-field-label">{RETURN_REASON_LABELS[conditionType].label} <span className="wastage-required-mark">*</span></div>
                  <textarea
                    className="wastage-notes-input"
                    value={notes}
                    onChange={e => setNotes(e.target.value)}
                    placeholder={RETURN_REASON_LABELS[conditionType].placeholder}
                    rows={3}
                    required
                  />
                </div>
              )}
            </div>
          </div>
        </div>

        {/* ── Step 3: Photo + Notes ── */}
        <div className="wastage-step-card">
          <div className="wastage-step-label">3 — Evidence <span style={{ opacity: 0.5, fontWeight: 400 }}>(optional)</span></div>
          <div className="wastage-step-body wastage-row-2col">
            {recordType === 'DAILY_RETURN' ? (
              <div>
                <div className="wastage-field-label">Item Photos {dailyReturnImages.length > 0 ? `(${dailyReturnImages.length})` : ''}</div>
                <div className="wastage-photo-row wastage-photo-row-multi">
                  <button type="button" className="wastage-photo-btn" disabled={dailyReturnImages.length >= MAX_DAILY_RETURN_PHOTOS} onClick={() => photoInputRef.current?.click()}>
                    📸 {dailyReturnImages.length ? 'Add Another Photo' : 'Take / Upload Photos'}
                  </button>
                  <input ref={photoInputRef} type="file" accept="image/*" multiple style={{ display: 'none' }} onChange={handleDailyReturnPhotosChange} />
                  {dailyReturnImages.length > 0 && (
                    <div className="wastage-photo-grid">
                      {dailyReturnImages.map((src, i) => (
                        <div key={i} className="wastage-photo-preview-wrap">
                          <img src={src} alt="" className="wastage-photo-preview" />
                          <button type="button" className="wastage-photo-remove" onClick={() => removeDailyReturnPhoto(i)}>×</button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            ) : (
              <div>
                <div className="wastage-field-label">Item Photo</div>
                <div className="wastage-photo-row">
                  <button type="button" className="wastage-photo-btn" onClick={() => photoInputRef.current?.click()}>
                    📸 {imagePreview ? 'Change Photo' : 'Take / Upload Photo'}
                  </button>
                  <input ref={photoInputRef} type="file" accept="image/*" style={{ display: 'none' }} onChange={handlePhotoChange} />
                  {imagePreview && (
                    <div className="wastage-photo-preview-wrap">
                      <img src={imagePreview} alt="Item" className="wastage-photo-preview" />
                      <button type="button" className="wastage-photo-remove" onClick={() => { setImageData(null); setImagePreview(null); if (photoInputRef.current) photoInputRef.current.value = '' }}>×</button>
                    </div>
                  )}
                </div>
              </div>
            )}
            {!isReturnCondition(conditionType) && (
              <div>
                <div className="wastage-field-label">Notes</div>
                <textarea className="wastage-notes-input" value={notes} onChange={e => setNotes(e.target.value)} placeholder="Any relevant details..." rows={3} />
              </div>
            )}
          </div>
        </div>

        {/* Add the current item to the review list */}
        <button className="wastage-add-btn" type="submit" disabled={submitting}>
          Add to Wastage List
        </button>
      </form>

      {draftEntries.length > 0 && (
        <div className="wastage-draft-panel">
          <div className="wastage-draft-head">
            <div>
              <div className="sec-label">Review Before Submitting</div>
              <h3>Wastage List ({draftEntries.length})</h3>
            </div>
            <span>Use × to remove a mistake.</span>
          </div>
          <div className="wastage-draft-list">
            {draftEntries.map(draft => (
              <div className="wastage-draft-item" key={draft.draft_id}>
                {draft.image_preview && (
                  <div className="wastage-draft-photo-wrap">
                    <img src={draft.image_preview} alt="" />
                    {draft.images?.length > 1 && (
                      <span className="wastage-draft-photo-count">+{draft.images.length - 1}</span>
                    )}
                  </div>
                )}
                <div className="wastage-draft-copy">
                  <strong>{draft.item_name}</strong>
                  <span>Quantity: {draft.quantity}{draft.condition_type ? ` · ${draft.condition_type}` : ''}</span>
                  {draft.notes && (
                    isReturnCondition(draft.condition_type)
                      ? <small className="wastage-draft-reason">Reason: {draft.notes}</small>
                      : <small>{draft.notes}</small>
                  )}
                </div>
                <div className="wastage-draft-actions">
                  <button
                    type="button"
                    className="wastage-draft-edit"
                    aria-label={`Edit ${draft.item_name}`}
                    onClick={() => openDraftEdit(draft)}
                    disabled={submitting}
                  >Edit</button>
                  <button
                    type="button"
                    className="wastage-draft-remove"
                    aria-label={`Remove ${draft.item_name}`}
                    onClick={() => setDraftEntries(current => current.filter(item => item.draft_id !== draft.draft_id))}
                    disabled={submitting}
                  >×</button>
                </div>
              </div>
            ))}
          </div>
          <button className="wastage-submit-btn" type="button" onClick={handleSubmitDrafts} disabled={submitting}>
            {submitting ? 'Submitting…' : `Submit Wastage (${draftEntries.length} item${draftEntries.length === 1 ? '' : 's'})`}
          </button>
        </div>
      )}
    </>
  )

  // Dept label helper
  function deptLabel(id) {
    if (id === 'all') return 'All Departments'
    const d = departments.find(d => d.id === id)
    return d?.name || WASTAGE_DEPT_LABELS[id] || id
  }

  // Top-right actions of the Daily Return "New Entry" card (staff + manager views).
  const headActions = (
    <div className="wastage-head-actions">
      {canOpenCreditMemo && (
        <button type="button" className="wastage-cm-btn" onClick={() => navigate('/credit-memo?tab=history')}>
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8zM14 2v6h6M9 13h6M9 17h4"/></svg>
          Credit Memo
        </button>
      )}
      <button type="button" className="wastage-scan-btn" onClick={() => setScannerOpen(true)}>
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><rect x="2" y="4" width="20" height="16" rx="2"/><path d="M7 8v8M9 8v8M12 8v8M15 8v8M17 8v8"/></svg>
        Scan Barcode
      </button>
    </div>
  )

  // Manager Report history table — one DataTable per day, all sharing this
  // column set (and the ⋮ show/hide menu in the card's corner).
  const splitDetails = recordType === 'DAILY_RETURN'
  const laptopWidth = useLaptopWidth()
  // render() runs after this statement, so it can read historyColumns.
  const foldSku = () => splitDetails && laptopWidth && !historyColumns.hidden.has('sku')
  const historyColumns = useTableColumns(`wastage-history-${recordType}`, [
    {
      id: 'item', label: 'Item', locked: true, // no width: takes the room the other columns leave
      render: row => (
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          {row.image_data && (
            <div style={{ position: 'relative', flexShrink: 0 }}>
              <img src={row.image_data} alt="" style={{ width: 36, height: 36, objectFit: 'cover', borderRadius: 6, border: '1px solid var(--border)', cursor: 'pointer' }} onClick={e => { e.stopPropagation(); openPhotoViewer(row) }} />
              {Number(row.photo_count || 0) > 1 && <span className="wastage-draft-photo-count">+{row.photo_count - 1}</span>}
            </div>
          )}
          <div>
            <strong>{row.item_name}</strong>
            {/* Daily Return shows condition and barcode in their own columns. */}
            {!splitDetails && row.condition_type && <span className="wastage-condition-badge">{row.condition_type}</span>}
            {row.is_other == 1 && !row.barcode && <span className="tc-pill warn" style={{ marginLeft: 6 }}>Other</span>}
            {!splitDetails && row.barcode && <span className="tc-pill" style={{ marginLeft: 6, fontSize: 10, opacity: 0.6 }}>#{row.barcode}</span>}
            {/* On laptop-width screens the SKU column folds in here. */}
            {foldSku() && row.barcode && <span className="wastage-sku wastage-item-sku">{row.barcode}</span>}
          </div>
        </div>
      ),
    },
    ...(splitDetails ? [
      { id: 'sku', label: 'SKU / UPC', width: 118, nowrap: true, render: row => (row.barcode ? <span className="wastage-sku">{row.barcode}</span> : '—') },
      { id: 'returns', label: 'Returns', width: 116, render: row => (row.condition_type ? <span className="wastage-condition-badge" style={{ marginLeft: 0 }}>{row.condition_type}</span> : '—') },
      { id: 'vendor', label: 'Vendor', width: 124, render: row => row.vendor_name || <span className="tc-pill warn">No vendor</span> },
    ] : []),
    { id: 'qty', label: 'Qty', mobileLabel: 'Quantity', align: 'right', width: 50, render: row => formatQuantity(row.quantity) },
    { id: 'unit', label: 'Unit Price', align: 'right', width: 82, render: row => (splitDetails && !(Number(row.unit_price) > 0) ? <span className="tc-pill warn">No cost</span> : <>{money(row.unit_price)}{splitDetails && <PriceFlag row={row} />}</>) },
    { id: 'total', label: 'Total Loss', align: 'right', width: 88, render: row => <strong style={{ color: 'var(--danger)' }}>{money(row.total_cost)}</strong> },
    // Who + when in one column (name, time underneath) so the row fits without scrolling sideways.
    {
      id: 'by', label: 'Logged', width: 130,
      render: row => (
        <div className="wastage-logged">
          <span>{row.logged_by || '—'}</span>
          <small>{formatDateTime(row.created_at, config.timezone)}</small>
        </div>
      ),
    },
    { id: 'notes', label: 'Notes', width: '10%', render: row => <ExpandableText text={row.notes} /> },
    {
      id: 'actions', label: '', mobileLabel: 'Actions', locked: true, width: canOpenCreditMemo ? 210 : 120,
      render: row => (
        <div className="wastage-row-actions">
          {recordType === 'DAILY_RETURN' && row.processed_status !== 'CREDITED' && (
            <button type="button" className="settings-secondary-btn" onClick={() => openEditEntry(row)}>Edit</button>
          )}
          <button className="settings-danger-btn" onClick={() => handleDelete(row.id)}>Delete</button>
          {canOpenCreditMemo && row.processed_status !== 'CREDITED' && (
            <button type="button" className="settings-secondary-btn" disabled={draftingId !== null} onClick={() => sendToCreditDraft(row)}>
              {draftingId === row.id ? 'Adding…' : 'Credit draft'}
            </button>
          )}
        </div>
      ),
    },
  ])
  // Smallest width before a day's table scrolls sideways: the fixed columns plus
  // room for the item name (and notes, which take a share of the width).
  const historyTableColumns = foldSku() ? historyColumns.columns.filter(c => c.id !== 'sku') : historyColumns.columns
  const historyMinWidth = historyTableColumns.reduce((sum, c) => sum + (typeof c.width === 'number' ? c.width : 0), 0)
    + (laptopWidth ? 150 : 180) + (historyTableColumns.some(c => c.id === 'notes') ? (laptopWidth ? 90 : 100) : 0)

  async function handleExportPdf() {
    if (exportingPdf || entries.length === 0) return
    setExportingPdf(true)
    try {
      await downloadPdf({
        rows: entries,
        from: filterFrom,
        to: filterTo,
        meta,
        recordType,
        deptName: deptLabel(activeDept !== 'all' ? activeDept : filterDept),
        vendorName: activeVendor === ALL_VENDORS ? '' : vendorLabel(activeVendor),
        businessName: config.businessName,
        timeZone: config.timezone,
      })
    } catch (err) {
      console.error('Wastage PDF export failed', err)
      alert('Could not create the PDF. Please try again.')
    }
    setExportingPdf(false)
  }

  return (
    <div className="timeclock-page wastage-page-v2">
      {/* ── Department Tab Switcher ─────────────────────────── */}
      {(wastageDepts.length > 1 || canViewAll) && (
        <div className="wastage-dept-tabs">
          {canViewAll && (
            <button
              className={`wastage-dept-tab ${activeDept === 'all' ? 'active' : ''}`}
              onClick={() => { setActiveDept('all'); setSelectedItemId('') }}
            >
              All Departments
            </button>
          )}
          {wastageDepts.map(d => (
            <button
              key={d.id}
              className={`wastage-dept-tab ${activeDept === d.id ? 'active' : ''}`}
              style={{ '--dept-color': d.color || 'var(--accent)' }}
              onClick={() => { setActiveDept(d.id); setSelectedItemId('') }}
            >
              <span className="wastage-dept-dot" style={{ background: d.color || 'var(--accent)' }} />
              {d.name}
            </button>
          ))}
        </div>
      )}

      {scannerOpen && (
        <BarcodeScanner onScan={handleBarcodeScanned} onClose={() => setScannerOpen(false)} allowUpload resolveMultiple={resolveScannedCandidates} />
      )}

      {confirmDialog && (
        <ConfirmModal
          message={confirmDialog.message}
          danger={confirmDialog.danger}
          confirmLabel="Delete"
          onConfirm={confirmDialog.onConfirm}
          onCancel={() => setConfirmDialog(null)}
        />
      )}

      {photoLightbox && (
        <div className="cm-backdrop" onClick={() => setPhotoLightbox(null)}>
          <div className="cm-modal" onClick={e => e.stopPropagation()} style={{ maxWidth: 'min(900px, calc(100vw - 40px))' }}>
            {photoLightbox.loading ? (
              <div className="cm-empty">Loading photos…</div>
            ) : (
              <>
                <img src={photoLightbox.photos[photoLightbox.index]} alt="" style={{ width: '100%', maxHeight: '72vh', objectFit: 'contain', borderRadius: 10, display: 'block', background: 'var(--surface2)' }} />
                {photoLightbox.photos.length > 1 && (
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginTop: 10 }}>
                    <button type="button" className="cm-btn-cancel" onClick={() => setPhotoLightbox(p => ({ ...p, index: (p.index - 1 + p.photos.length) % p.photos.length }))}>‹ Prev</button>
                    <span style={{ fontSize: 12, color: 'var(--text3)' }}>{photoLightbox.index + 1} / {photoLightbox.photos.length}</span>
                    <button type="button" className="cm-btn-cancel" onClick={() => setPhotoLightbox(p => ({ ...p, index: (p.index + 1) % p.photos.length }))}>Next ›</button>
                  </div>
                )}
              </>
            )}
            <div className="cm-actions" style={{ marginTop: 12 }}>
              {!photoLightbox.loading && photoLightbox.photos[photoLightbox.index] && (
                <button className="cm-btn-cancel" onClick={() => openImageInNewTab(photoLightbox.photos[photoLightbox.index])}>Open in new tab</button>
              )}
              <button className="cm-btn-cancel" onClick={() => setPhotoLightbox(null)}>Close</button>
            </div>
          </div>
        </div>
      )}

      {showManageConditions && (
        <div className="cm-modal-overlay" onMouseDown={e => { if (e.target === e.currentTarget) closeManageConditions() }}>
          <div className="cm-modal-box wastage-edit-modal wastage-manage-conditions-modal">
            <div className="cm-modal-header">
              <strong>Manage Conditions</strong>
              <button type="button" className="cm-modal-close" onClick={closeManageConditions} aria-label="Close">×</button>
            </div>
            <div className="cm-modal-body">
              <div className="wastage-field-label">Existing Conditions</div>
              {toggleError && <div className="timeclock-notice wastage-edit-error">{toggleError}</div>}
              <div className="wastage-condition-manage-list">
                {WASTAGE_CONDITIONS.map(name => (
                  <div className="wastage-condition-manage-row" key={name}>
                    <span className="wastage-condition-manage-name">{name}</span>
                    <span className="wastage-condition-manage-tag">System</span>
                  </div>
                ))}
                {customConditions.map(c => (
                  <div className="wastage-condition-manage-row" key={c.name}>
                    {editingConditionName === c.name ? (
                      <>
                        <input
                          type="text"
                          className="wastage-condition-manage-rename-input"
                          value={renameValue}
                          onChange={e => setRenameValue(e.target.value)}
                          autoFocus
                        />
                        <span className="wastage-condition-manage-actions">
                          <button type="button" className="wastage-condition-action-btn" disabled={renameSaving} onClick={() => saveRenameCondition(c.name)}>
                            {renameSaving ? 'Saving…' : 'Save'}
                          </button>
                          <button type="button" className="wastage-condition-action-btn" disabled={renameSaving} onClick={cancelRenameCondition}>Cancel</button>
                        </span>
                      </>
                    ) : (
                      <>
                        <span className="wastage-condition-manage-name">
                          {c.name}
                          {!c.enabled && <span className="wastage-condition-manage-tag wastage-condition-manage-tag-disabled">Disabled</span>}
                        </span>
                        <span className="wastage-condition-manage-actions">
                          <button type="button" className="wastage-condition-action-btn" disabled={togglingConditionName === c.name} onClick={() => startRenameCondition(c.name)}>Edit</button>
                          <button
                            type="button"
                            className="wastage-condition-action-btn"
                            disabled={togglingConditionName === c.name}
                            onClick={() => toggleConditionEnabled(c.name, !c.enabled)}
                          >
                            {togglingConditionName === c.name ? '…' : (c.enabled ? 'Disable' : 'Enable')}
                          </button>
                        </span>
                      </>
                    )}
                    {editingConditionName === c.name && renameError && <div className="wastage-condition-manage-row-error">{renameError}</div>}
                  </div>
                ))}
              </div>

              <form className="wastage-condition-add-form" onSubmit={submitAddCondition}>
                <div className="wastage-field-label">Add a Condition</div>
                {addConditionError && <div className="timeclock-notice wastage-edit-error">{addConditionError}</div>}
                <div className="wastage-condition-add-row">
                  <input type="text" placeholder="Condition Name" value={newConditionName} onChange={e => setNewConditionName(e.target.value)} required />
                  <button type="submit" className="settings-primary-btn" disabled={addConditionSaving}>{addConditionSaving ? 'Adding…' : 'Add Condition'}</button>
                </div>
              </form>
            </div>
            <div className="cm-modal-footer">
              <button type="button" className="settings-secondary-btn" onClick={closeManageConditions}>Close</button>
            </div>
          </div>
        </div>
      )}

      {editingDraft && (
        <div className="cm-modal-overlay" onMouseDown={e => { if (e.target === e.currentTarget) closeDraftEdit() }}>
          <form className="cm-modal-box wastage-edit-modal" onSubmit={saveDraftEdit}>
            <div className="cm-modal-header">
              <strong>Edit {meta.label}</strong>
              <button type="button" className="cm-modal-close" onClick={closeDraftEdit} aria-label="Close">×</button>
            </div>
            <div className="cm-modal-body">
              <div className="wastage-edit-item">
                <span>Item</span>
                <strong>{editingDraft.item_name}</strong>
              </div>
              <label className="wastage-edit-field">
                <span>Quantity</span>
                <input type="number" min="0.5" step="0.5" value={draftEditQuantity} onChange={e => setDraftEditQuantity(e.target.value)} required autoFocus />
              </label>
              <label className="wastage-edit-field">
                <span>Condition</span>
                <select value={draftEditCondition} onChange={e => setDraftEditCondition(e.target.value)}>
                  <option value="">No reason selected</option>
                  {allConditionsForEdit.map(c => <option key={c} value={c}>{c}</option>)}
                </select>
              </label>
              {draftEditError && <div className="timeclock-notice wastage-edit-error">{draftEditError}</div>}
              {isReturnCondition(draftEditCondition) ? (
                <label className="wastage-edit-field">
                  <span>{RETURN_REASON_LABELS[draftEditCondition].label} *</span>
                  <textarea className="wastage-notes-input" value={draftEditNotes} onChange={e => setDraftEditNotes(e.target.value)} placeholder={RETURN_REASON_LABELS[draftEditCondition].placeholder} rows={3} required />
                </label>
              ) : (
                <label className="wastage-edit-field">
                  <span>Notes</span>
                  <textarea className="wastage-notes-input" value={draftEditNotes} onChange={e => setDraftEditNotes(e.target.value)} placeholder="Any relevant details..." rows={3} />
                </label>
              )}
              <p className="wastage-edit-limit-note">The item itself can't be changed here — only quantity, condition, and notes.</p>
            </div>
            <div className="cm-modal-footer">
              <button type="button" className="settings-secondary-btn" onClick={closeDraftEdit}>Cancel</button>
              <button type="submit" className="settings-primary-btn">Save Changes</button>
            </div>
          </form>
        </div>
      )}

      {editEntry && (
        <div className="cm-modal-overlay" onMouseDown={e => { if (e.target === e.currentTarget) closeEditEntry() }}>
          <form className="cm-modal-box wastage-edit-modal" onSubmit={saveEditEntry}>
            <div className="cm-modal-header">
              <strong>Edit Daily Return</strong>
              <button type="button" className="cm-modal-close" onClick={closeEditEntry} aria-label="Close">×</button>
            </div>
            <div className="cm-modal-body">
              <div className="wastage-edit-item">
                <span>Item</span>
                <strong>{editEntry.item_name}</strong>
              </div>
              {editError && <div className="timeclock-notice wastage-edit-error">{editError}</div>}
              <label className="wastage-edit-field">
                <span>Quantity</span>
                <input type="number" min="0.01" step="0.01" value={editQuantity} onChange={e => setEditQuantity(e.target.value)} required autoFocus />
                {isPartQuantity(editQuantity) && <small className="wastage-edit-error">{editQuantity} is not a whole number. Check it, unless this item is sold by weight.</small>}
              </label>
              <label className="wastage-edit-field">
                <span>Reason / Condition</span>
                <select value={editConditionType} onChange={e => setEditConditionType(e.target.value)}>
                  <option value="">No reason selected</option>
                  {allConditionsForEdit.map(c => <option key={c} value={c}>{c}</option>)}
                </select>
              </label>
              <div className="wastage-edit-field">
                <span>Add Images</span>
                <div className="wastage-photo-row wastage-photo-row-multi">
                  <button
                    type="button"
                    className="wastage-photo-btn"
                    disabled={Number(editEntry.photo_count || (editEntry.image_data ? 1 : 0)) + editImages.length >= MAX_DAILY_RETURN_PHOTOS}
                    onClick={() => editPhotoInputRef.current?.click()}
                  >+ Add Images</button>
                  <input ref={editPhotoInputRef} type="file" accept="image/*" multiple hidden onChange={handleEditPhotosChange} />
                  {editImages.length > 0 && (
                    <div className="wastage-photo-grid">
                      {editImages.map((src, index) => (
                        <div className="wastage-photo-preview-wrap" key={index}>
                          <img className="wastage-photo-preview" src={src} alt={`New upload ${index + 1}`} />
                          <button type="button" className="wastage-photo-remove" aria-label="Remove new image" onClick={() => setEditImages(current => current.filter((_, i) => i !== index))}>×</button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
                <small>{Number(editEntry.photo_count || (editEntry.image_data ? 1 : 0))} existing, {editImages.length} new. Existing images are retained.</small>
              </div>
              {canPrice && (
                <>
                  <label className="wastage-edit-field">
                    <span>Cost From</span>
                    <select value={editSource} onChange={e => pickCostSource(e.target.value)}>
                      <option value="custom">A different cost (type it)</option>
                      {(editEntry.receiving_sources || []).filter(s => Number(s.cost_per_unit) > 0).map(s => (
                        <option key={s.line_id} value={`inv:${s.line_id}`}>
                          {[s.vendor_name, s.invoice_number && `Invoice #${s.invoice_number}`, s.received_date && formatDate(s.received_date.slice(0, 10)), money(s.cost_per_unit)].filter(Boolean).join(' · ')}
                        </option>
                      ))}
                      {(editEntry.product_vendors || []).filter(v => Number(v.cost) > 0).map(v => (
                        <option key={v.id} value={`ven:${v.id}`}>{v.name} · Inventory cost · {money(v.cost)}</option>
                      ))}
                    </select>
                  </label>
                  <label className="wastage-edit-field">
                    <span>Unit Cost</span>
                    <input type="number" min="0.0001" step="any" inputMode="decimal" value={editCost} onChange={e => { setEditCost(e.target.value); setEditSource('custom') }} placeholder="0.00" />
                    {draftUnitCost(editEntry) !== null && Number(editCost) > 0 && Number(editCost) !== draftUnitCost(editEntry) && (
                      <small><PriceFlag row={{ chosen_cost: editCost, cost_before: draftUnitCost(editEntry) }} /></small>
                    )}
                  </label>
                  <label className="wastage-edit-field">
                    <span>Vendor</span>
                    <select data-search value={editVendorId} onChange={e => { setEditVendorId(e.target.value); setEditSource('custom') }}>
                      <option value="">No vendor</option>
                      {editEntry.vendor_id && !vendors.some(v => String(v.pos_vendor_id) === String(editEntry.vendor_id)) && <option value={String(editEntry.vendor_id)}>{editEntry.vendor_name}</option>}
                      {vendors.map(v => <option key={v.pos_vendor_id} value={String(v.pos_vendor_id)}>{v.name}</option>)}
                    </select>
                  </label>
                </>
              )}
              {!canPrice && <p className="wastage-edit-limit-note">Only quantity, reason, and additional images can be changed.</p>}
            </div>
            <div className="cm-modal-footer">
              <button type="button" className="settings-secondary-btn" onClick={closeEditEntry} disabled={editSaving}>Cancel</button>
              <button type="submit" className="settings-primary-btn" disabled={editSaving}>{editSaving ? 'Saving…' : 'Save Changes'}</button>
            </div>
          </form>
        </div>
      )}

      {/* ── STAFF VIEW ─────────────────────────────────────────── */}
      {canSubmit && !canViewAll && (
        <>
          <section className="timeclock-hero">
            <div>
              <div className="inv-kicker">{deptLabel(activeDept)}</div>
              <h2>{meta.staffHeading}</h2>
              <p>{meta.staffSub}</p>
            </div>
            <div className={`timeclock-status`}>
              <span>Logged Today</span>
              <strong>{todayEntries.length} items</strong>
            </div>
          </section>

          <section className="timeclock-card">
            <div className="timeclock-card-head">
              <div>
                <div className="sec-label">New Entry</div>
                <h3>{meta.newEntryHeading}</h3>
              </div>
              {recordType === 'DAILY_RETURN' && headActions}
            </div>
            {logForm(false)}
          </section>

          {todayEntries.length > 0 && (
            <section className="timeclock-card">
              <div className="timeclock-card-head">
                <div>
                  <div className="sec-label">Today</div>
                  <h3>Already Logged Today</h3>
                </div>
              </div>
              <div className="tc-table-wrap">
                <table className="tc-table wastage-today-table">
                  <thead>
                    <tr>
                      <th>Item</th>
                      <th>Quantity</th>
                      <th>Notes</th>
                      <th>Time</th>
                      {recordType === 'DAILY_RETURN' && <th>Actions</th>}
                    </tr>
                  </thead>
                  <tbody>
                    {todayEntries.map(row => (
                      <tr key={row.id}>
                        <td data-label="Item">
                          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                            {row.image_data && <img src={row.image_data} alt="" style={{ width: 36, height: 36, objectFit: 'cover', borderRadius: 6, flexShrink: 0, border: '1px solid var(--border)' }} />}
                            <div>
                              <strong>{row.item_name}</strong>
                              {row.condition_type && <span className="wastage-condition-badge">{row.condition_type}</span>}
                              {row.is_other == 1 && !row.barcode && <span className="tc-pill warn" style={{ marginLeft: 6 }}>Other</span>}
                              {row.barcode && <span className="tc-pill" style={{ marginLeft: 6, fontSize: 10, opacity: 0.6 }}>#{row.barcode}</span>}
                            </div>
                          </div>
                        </td>
                        <td data-label="Quantity">{formatQuantity(row.quantity)}</td>
                        <td data-label="Notes">{row.notes || '—'}</td>
                        <td data-label="Time">{formatDateTime(row.created_at, config.timezone)}</td>
                        {recordType === 'DAILY_RETURN' && (
                          <td data-label="Actions">
                            {row.processed_status === 'CREDITED'
                              ? <span className="tc-pill">Credited</span>
                              : <button type="button" className="settings-secondary-btn" onClick={() => openEditEntry(row)}>Edit</button>}
                          </td>
                        )}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}
        </>
      )}

      {/* ── MANAGER VIEW ───────────────────────────────────────── */}
      {canViewAll && (
        <>
          <section className="timeclock-hero">
            <div>
              <div className="inv-kicker">{deptLabel(activeDept)}</div>
              <h2>{meta.managerHeading}</h2>
              <p>{meta.managerSub}</p>
            </div>
            <div className="timeclock-status">
              <span>This Period</span>
              <strong>{entries.length} entries</strong>
            </div>
            <div className="timeclock-status">
              <span>Total Loss</span>
              <strong>{money(totals.cost)}</strong>
            </div>
            {totals.pending > 0 && (
              <div className="timeclock-status">
                <span>Waiting / Not Yet Credited</span>
                <strong>{money(totals.pending)}</strong>
              </div>
            )}
          </section>

          {canSubmit && (
            <section className="timeclock-card">
              <div className="timeclock-card-head">
                <div>
                  <div className="sec-label">New Entry</div>
                  <h3>{meta.newEntryHeading}</h3>
                </div>
                {recordType === 'DAILY_RETURN' && headActions}
              </div>
              {logForm(true)}
            </section>
          )}

          <section className="timeclock-card">
            <div className="timeclock-card-head">
              <div>
                <div className="sec-label">Manager Report</div>
                <h3>{meta.label} History</h3>
              </div>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                <button className="btn-primary-sm" onClick={() => downloadCsv(entries, filterFrom, filterTo, meta.filePrefix, splitDetails)}>
                  Export CSV
                </button>
                <button className="btn-primary-sm" onClick={handleExportPdf} disabled={exportingPdf || entries.length === 0}>
                  {exportingPdf ? 'Preparing PDF…' : 'Export PDF'}
                </button>
              </div>
            </div>

            <div className="tc-filters">
              <div className="drp-field"><span>Dates</span><DateRangePicker from={filterFrom} to={filterTo} onChange={(f, t) => { setFilterFrom(f); setFilterTo(t) }} /></div>
              {activeDept === 'all' && (
                <label>Department
                  <select value={filterDept} onChange={e => setFilterDept(e.target.value)}>
                    <option value="all">All Departments</option>
                    {departments.map(d => <option key={d.id} value={d.id}>{d.name}</option>)}
                  </select>
                </label>
              )}
              {splitDetails && vendorSummary.length > 0 && (
                <label>Vendor
                  <select value={activeVendor} onChange={e => setFilterVendor(e.target.value)}>
                    <option value={ALL_VENDORS}>All Vendors</option>
                    {vendorSummary.map(v => <option key={v.key} value={v.key}>{v.label} ({v.entries})</option>)}
                  </select>
                </label>
              )}
            </div>

            <div className="tc-summary">
              <div><span>Total Entries</span><strong>{entries.length}</strong></div>
              <div><span>Total Qty</span><strong>{formatQuantity(totals.qty)}</strong></div>
              <div><span>Total Loss</span><strong>{money(totals.cost)}</strong></div>
            </div>

            {splitDetails && !loading && vendorSummary.length > 0 && (
              <WastageVendorSummary rows={vendorSummary} selectedKey={activeVendor} onSelect={setFilterVendor} />
            )}

            {loading ? (
              <div className="tc-empty">Loading…</div>
            ) : entries.length === 0 ? (
              <div className="tc-empty">No {meta.label.toLowerCase()} entries for this period.</div>
            ) : (
              <div className="tc-table-wrap wastage-history-days">
                {/* Heading row with the ⋮ column menu (outside the scrolling tables so its dropdown isn't clipped). */}
                <div className="wastage-history-toolbar">
                  <h3>Entries by day</h3>
                  {historyColumns.menu}
                </div>
                {draftNotice && <div className={draftNotice.ok ? 'cm-draft-msg' : 'timeclock-notice wastage-edit-error'} role="status">{draftNotice.text}</div>}
                {Object.entries(grouped)
                  .sort(([a], [b]) => b.localeCompare(a))
                  .map(([date, rows]) => (
                    <div key={date} className="tc-log-day">
                      <h3>
                        {formatDate(date)}
                        <span className="wastage-day-loss">
                          {money(rows.reduce((s, r) => s + Number(r.total_cost || 0), 0))} loss
                        </span>
                      </h3>
                      <DataTable
                        className="wastage-history-table orv-fixed"
                        columns={historyTableColumns}
                        rows={rows}
                        rowKey="id"
                        minWidth={historyMinWidth}
                        totals={{ total: <strong>{money(rows.reduce((s, r) => s + Number(r.total_cost || 0), 0))}</strong> }}
                        totalsLabel={`Total · ${rows.length} item${rows.length === 1 ? '' : 's'}`}
                      />
                    </div>
                  ))}
              </div>
            )}
          </section>
        </>
      )}
    </div>
  )
}

// Public entry point. Kitchen Wastage and Daily Return are separate sidebar
// entries (Dashboard passes `recordType`), each rendering the same
// WastageRecordView — same form, history, API and permissions; only
// `recordType` differs (single wastage_entries table, distinguished by its
// record_type column).
export default function WastageTab({ config, session, access, recordType = 'KITCHEN_WASTAGE' }) {
  return (
    <div className="timeclock-page wastage-page-v2">
      <WastageRecordView key={recordType} config={config} session={session} access={access} recordType={recordType} />
    </div>
  )
}
