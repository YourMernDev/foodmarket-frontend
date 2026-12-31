import { loadPdfLogo } from './pdfLogo.js'
import { formatQuantity } from './format.js'

// PDF downloads for Inventory to Low Margin and Inventory to Price Changes.
// Same landscape table layout as the invoice Margin List (buildTablePdf).

// Local date: toISOString() is UTC, which is already tomorrow after 7 PM Eastern.
const today = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`

function rangeText(from, to) {
  const d = v => { const m = String(v || '').match(/^(\d{4})-(\d{2})-(\d{2})/); return m ? `${m[2]}/${m[3]}/${m[1]}` : '' }
  if (from && to) return from === to ? d(from) : `${d(from)} – ${d(to)}`
  if (from) return `From ${d(from)}`
  if (to) return `Up to ${d(to)}`
  return ''
}

const STATUS = { not_changed: 'Not changed yet', raised: 'Price raised', lowered: 'Price lowered', unknown: 'Not in POS' }

// Builds, then saves the PDF. Returns { ok, error? }.
export async function downloadReportPdf(kind, args) {
  try {
    const [m, logo] = await Promise.all([import('./marginListPdf.js'), loadPdfLogo()])
    const spec = SPECS[kind](m, args)
    const { doc, filename } = await m.buildTablePdf({ ...spec, logo })
    doc.save(filename)
    return { ok: true }
  } catch (err) {
    console.error('Report PDF failed', err)
    return { ok: false, error: 'Could not make the PDF. Please try again.' }
  }
}

// POS Entry task text for PDFs (Times can't draw "→", so "to").
function posTaskPdf(l, t, money) {
  const q = v => String(Math.round(Number(v) * 1000) / 1000)
  if (t === 'create') return 'NEW ITEM - create it in Markt POS'
  if (t === 'retail') return `Retail ${money(l.before.retail)} to ${money(l.newRetail)}`
  if (t === 'cost') return `Cost ${l.before.inPos ? money(l.before.cost) + ' to ' : ''}${money(l.unitCost)} a unit (${money(l.caseCostAfterFree)} a case${l.freeCases > 0 ? ', after free cases' : ''})`
  if (t === 'pack') return `Pack ${l.before.inPos && l.before.pack ? q(l.before.pack) + ' to ' : ''}${q(l.caseCount)}`
  if (t === 'qoh') return `Add +${q(l.addUnits)} to QOH`
  return t
}

// DONE / CHECKED on the printed sheets — blank until data entry acts in the portal.
const posDoneText = l => (!l.doneAt ? '' : l.doneHow === 'already' ? 'Already' : 'Yes')
const posCheckedText = l => (!l.doneAt || !l.checkStatus ? '' : l.checkStatus === 'ok' ? 'OK' : l.acceptedAt ? 'Accepted' : l.checkStatus === 'error' ? '' : 'Fix')

const SPECS = {
  // Online Listings: the filtered product list with each check.
  onlineListings(m, { rows, filters, size }) {
    const { pdfText: text, pdfMoney: money, pdfFilenamePart: part } = m
    const okText = value => (Number(value) ? 'OK' : 'Missing')
    return {
      title: 'Online Listings',
      heading: text(filters.join('  ·  ')),
      rightNote: `${rows.length.toLocaleString()} item${rows.length === 1 ? '' : 's'}`,
      runningHead: 'Online Listings',
      columns: [
        { key: 'upc', label: 'BARCODE', w: 32, align: 'left', value: r => text(r.upc) },
        { key: 'item', label: 'ITEM', align: 'left', wrap: true, value: r => text(String(r.description || '').trim()) },
        { key: 'dept', label: 'DEPARTMENT', w: 34, align: 'left', wrap: true, value: r => text(r.department_name || '') },
        { key: 'price', label: 'PRICE', w: 17, align: 'right', value: r => money(r.normal_price) },
        { key: 'qoh', label: 'ON HAND', w: 18, align: 'right', value: r => (r.pos_qoh === null ? '' : formatQuantity(r.pos_qoh)) },
        { key: 'count', label: 'COUNT', w: 17, align: 'left', value: r => okText(r.ok_count) },
        { key: 'pics', label: 'PICTURES', w: 20, align: 'left', value: r => okText(r.ok_pictures) },
        {
          key: 'size',
          label: 'MEASUREMENTS',
          w: 44,
          align: 'left',
          wrap: true,
          value: r => text(size(r).replace(/×/g, 'x') || (Number(r.ok_measure) ? 'Not needed' : 'Missing')),
        },
        { key: 'web', label: 'WEBSITE', w: 18, align: 'left', value: r => okText(r.ok_website) },
      ],
      rows,
      emptyText: 'No items.',
      docTitle: 'Online Listings',
      filename: `Online-Listings_${part(filters.join(' ')).slice(0, 60)}_${today()}.pdf`,
    }
  },
  // POS Entry sheet for one invoice (PosEntrySheet.jsx): what to change in Markt POS.
  posEntrySheet(m, { invoice, lines }) {
    const { pdfText: text, pdfMoney: money, pdfDateUS: dateUS, pdfFilenamePart: part } = m
    return {
      title: 'POS Entry Sheet',
      heading: `${text(invoice.vendor_name)}  #${text(invoice.invoice_number)}`,
      details: [invoice.receiving_date && `Received: ${dateUS(invoice.receiving_date)}`],
      rightNote: `${lines.length} item${lines.length === 1 ? '' : 's'} to change in Markt POS`,
      hint: 'Make each change in Markt POS and tick DONE (write Already if it was already in POS), then tap Done or Already in POS in the portal (Inventory > POS Entry) so it can check Markt POS.',
      runningHead: `POS Entry #${text(invoice.invoice_number)}`,
      columns: [
        { key: 'upc', label: 'UPC', w: 32, align: 'left', value: l => text(l.upc || l.posUpc || 'no UPC') },
        { key: 'item', label: 'ITEM', w: 70, align: 'left', wrap: true, value: l => `${text(l.description)}${l.itemCode ? ` · ${text(l.itemCode)}` : ''}` },
        { key: 'do', label: 'CHANGE IN MARKT POS', align: 'left', wrap: true, value: l => l.tasks.map(t => posTaskPdf(l, t, money)).join('; ') },
        { key: 'done', label: 'DONE', w: 20, align: 'left', value: posDoneText },
        { key: 'chk', label: 'CHECKED', w: 22, align: 'left', value: posCheckedText },
      ],
      rows: lines,
      emptyText: 'Nothing to change in Markt POS.',
      docTitle: 'POS Entry Sheet',
      filename: `POS-Entry_${part(invoice.vendor_name || '')}_${part(invoice.invoice_number || '')}_${today()}.pdf`,
    }
  },
  // Price change sheet (the Excel "PRICE CHANGE SHEET" tab): new retail prices only.
  priceChangeSheet(m, { invoice, lines }) {
    const { pdfText: text, pdfMoney: money, pdfPercent: pct, pdfFilenamePart: part } = m
    return {
      title: 'Price Change Sheet',
      heading: `${text(invoice.vendor_name)}  #${text(invoice.invoice_number)}`,
      rightNote: `${lines.length} new price${lines.length === 1 ? '' : 's'}`,
      hint: 'Change these retail prices in Markt POS.',
      runningHead: `Price Change Sheet #${text(invoice.invoice_number)}`,
      columns: [
        { key: 'upc', label: 'UPC', w: 34, align: 'left', value: l => text(l.upc || l.posUpc) },
        { key: 'item', label: 'DESCRIPTION', align: 'left', wrap: true, value: l => text(l.description) },
        { key: 'dept', label: 'DEPARTMENT', w: 34, align: 'left', wrap: true, value: l => text(l.department) },
        { key: 'old', label: 'OLD PRICE', w: 22, align: 'right', value: l => money(l.before.retail ?? l.retail) },
        { key: 'new', label: 'NEW PRICE', w: 22, align: 'right', value: l => money(l.newRetail) },
        { key: 'nm', label: 'NEW MARGIN', w: 22, align: 'right', value: l => pct(l.newMarginPct) },
        { key: 'done', label: 'DONE', w: 20, align: 'left', value: posDoneText },
      ],
      rows: lines,
      emptyText: 'No new prices.',
      docTitle: 'Price Change Sheet',
      filename: `Price-Change-Sheet_${part(invoice.vendor_name || '')}_${part(invoice.invoice_number || '')}_${today()}.pdf`,
    }
  },
  // Big Buys (BigBuys.jsx): the tab on screen. "To decide" leaves PROMO blank to tick on paper.
  bigBuys(m, { rows, view, viewLabel, minCases, days }) {
    const { pdfText: text, pdfMoney: money, pdfPercent: pct, pdfDateUS: dateUS } = m
    const known = v => v !== null && v !== undefined && v !== ''
    return {
      title: 'Big Buys',
      heading: `${minCases + 1} or more cases  ·  Last ${days} days`,
      details: [`Showing: ${viewLabel}`],
      rightNote: `${rows.length} item${rows.length === 1 ? '' : 's'}`,
      runningHead: 'Big Buys',
      columns: [
        { key: 'n', label: '#', w: 10, align: 'right', value: r => String(r.n) },
        { key: 'date', label: 'RECEIVED', w: 21, align: 'left', value: r => dateUS(r.received_date) },
        { key: 'inv', label: 'INVOICE / VENDOR', w: 38, align: 'left', wrap: true, value: r => `#${text(r.invoice_number)} ${text(r.vendor_name)}` },
        { key: 'item', label: 'ITEM', align: 'left', wrap: true, value: r => [text(r.description), r.product_upc].filter(Boolean).join(' · ') },
        { key: 'cases', label: 'CASES', w: 22, align: 'right', value: r => `${formatQuantity(r.cases_received)}${Number(r.free_cases) > 0 ? ` + ${formatQuantity(r.free_cases)} free` : ''}` },
        { key: 'unit', label: 'UNIT COST', w: 20, align: 'right', value: r => (known(r.cost_per_unit) ? money(r.cost_per_unit) : '—') },
        { key: 'retail', label: 'RETAIL', w: 18, align: 'right', value: r => (known(r.retail) ? money(r.retail) : '—') },
        { key: 'margin', label: 'MARGIN', w: 17, align: 'right', value: r => (Number(r.retail) > 0 ? pct(((Number(r.retail) - Number(r.cost_per_unit)) / Number(r.retail)) * 100) : '—') },
        { key: 'qoh', label: 'ON HAND', w: 19, align: 'right', value: r => (known(r.pos_qoh) ? formatQuantity(r.pos_qoh) : '—') },
        { key: 'promo', label: 'PROMO', w: 34, align: 'left', wrap: true, value: r => (view === 'todo' ? '' : [view === 'promo' ? 'Promo' : 'No promo', text(r.note)].filter(Boolean).join(' · ')) },
      ],
      rows: rows.map((r, i) => ({ ...r, n: i + 1 })),
      emptyText: 'No items.',
      docTitle: 'Big Buys',
      filename: `Big-Buys_${viewLabel.replace(/ /g, '-')}_${today()}.pdf`,
    }
  },
  // Low margin items across invoices (Inventory to Low Margin).
  lowMargin(m, { rows, from, to, search, filters, statusLabel, threshold = 30 }) {
    const { pdfText: text, pdfMoney: money, pdfPercent: pct, pdfDateUS: dateUS, pdfFilenamePart: part } = m
    return {
      title: 'Low Margin Report',
      heading: filters ? `Filters: ${filters}` : search ? `Search: “${search}”` : '',
      details: [rangeText(from, to) && `Received: ${rangeText(from, to)}`, statusLabel && `Showing: ${statusLabel}`],
      rightNote: `${rows.length} item${rows.length === 1 ? '' : 's'} under ${threshold}% margin`,
      hint: 'Write the new retail in NEW PRICE, then change it in Markt POS.',
      runningHead: 'Low Margin Report',
      columns: [
        { key: 'date', label: 'RECEIVED', w: 20, align: 'left', value: r => dateUS(r.received_date) },
        { key: 'inv', label: 'INVOICE / VENDOR', w: 38, align: 'left', wrap: true, value: r => `#${text(r.invoice_number)} ${text(r.vendor_name)}` },
        { key: 'item', label: 'ITEM', align: 'left', wrap: true, value: r => `${text(r.description)} · ${[r.item_code, r.product_upc].filter(Boolean).join(' · ')}${Number(r.free_cases) > 0 ? ` (${formatQuantity(r.cases_received)} + ${formatQuantity(r.free_cases)} free)` : ''}` },
        { key: 'unit', label: 'UNIT COST', w: 18, align: 'right', value: r => money(r.cost_per_unit) },
        { key: 'poscost', label: 'POS COST', w: 18, align: 'right', value: r => money(r.current_cost), danger: r => r.pos_cost_state === 'not_entered' || r.pos_cost_state === 'done_differs' },
        { key: 'rthen', label: 'RETAIL THEN', w: 19, align: 'right', value: r => money(r.retail_at_receiving) },
        { key: 'mthen', label: 'MARGIN THEN', w: 18, align: 'right', value: r => pct(r.margin_at_receiving), danger: true },
        { key: 'rnow', label: 'RETAIL NOW', w: 19, align: 'right', value: r => money(r.current_retail) },
        { key: 'mnow', label: 'MARGIN NOW', w: 18, align: 'right', value: r => pct(r.current_margin), danger: r => Number(r.current_margin) < threshold },
        { key: 'st', label: 'STATUS', w: 22, align: 'left', wrap: true, value: r => STATUS[r.status] || '—' },
        { key: 'np', label: 'NEW PRICE', w: 20, align: 'left', value: () => '' },
      ],
      rows,
      emptyText: 'No low-margin items for this search.',
      docTitle: 'Low Margin Report',
      filename: `Low-Margin-Report${filters || search ? '_' + part(filters || search) : ''}_${today()}.pdf`,
    }
  },

  // Vendor cost changes between invoices — the one to send or show a vendor.
  costChanges(m, { rows, from, to, search, vendorName, directionLabel }) {
    const { pdfText: text, pdfMoney: money, pdfDateUS: dateUS, pdfFilenamePart: part } = m
    const ups = rows.filter(r => Number(r.change_unit) > 0).length
    return {
      title: 'Vendor Cost Changes',
      heading: vendorName || (search ? `Search: “${search}”` : 'All vendors'),
      details: [rangeText(from, to) && `Received: ${rangeText(from, to)}`, directionLabel && `Showing: ${directionLabel}`],
      rightNote: `${rows.length} change${rows.length === 1 ? '' : 's'} · ${ups} up · ${rows.length - ups} down`,
      hint: 'Compared with the same item on the previous invoice from the same vendor (invoice price, before free cases).',
      runningHead: `Vendor Cost Changes${vendorName ? ' — ' + vendorName : ''}`,
      columns: [
        { key: 'item', label: 'ITEM', align: 'left', wrap: true, value: r => `${text(r.description)} · ${[r.item_code, r.product_upc].filter(Boolean).join(' · ')}` },
        ...(vendorName ? [] : [{ key: 'vendor', label: 'VENDOR', w: 30, align: 'left', wrap: true, value: r => text(r.vendor_name) }]),
        { key: 'before', label: 'BEFORE (INVOICE · DATE)', w: 36, align: 'left', wrap: true, value: r => `#${text(r.prev_invoice_number)} · ${dateUS(r.prev_received_date)}` },
        { key: 'pcase', label: 'CASE COST BEFORE', w: 24, align: 'right', value: r => `${money(r.prev_case_cost)} /${formatQuantity(r.prev_case_count)}` },
        { key: 'now', label: 'NOW (INVOICE · DATE)', w: 36, align: 'left', wrap: true, value: r => `#${text(r.invoice_number)} · ${dateUS(r.received_date)}` },
        { key: 'ncase', label: 'CASE COST NOW', w: 24, align: 'right', value: r => `${money(r.case_cost)} /${formatQuantity(r.case_count)}` },
        { key: 'unit', label: 'UNIT BEFORE to NOW', w: 30, align: 'right', value: r => `${money(r.prev_unit_price)} to ${money(r.unit_price)}` },
        { key: 'chg', label: 'CHANGE', w: 22, align: 'right', danger: r => Number(r.change_unit) > 0,
          value: r => `${Number(r.change_unit) > 0 ? '+' : ''}${r.change_pct == null ? '—' : Number(r.change_pct).toFixed(1) + '%'}` },
      ],
      rows,
      emptyText: 'No cost changes for this search.',
      docTitle: `Vendor Cost Changes${vendorName ? ' - ' + vendorName : ''}`,
      filename: `Vendor-Cost-Changes${vendorName ? '_' + part(vendorName) : ''}_${today()}.pdf`,
    }
  },

  // Same product from a different vendor.
  vendorCompare(m, { rows, from, to, search, vendorName, directionLabel }) {
    const { pdfText: text, pdfMoney: money, pdfDateUS: dateUS, pdfFilenamePart: part } = m
    const more = rows.filter(r => Number(r.change_unit) >= 0.005).length
    const vend = (name, primary) => `${text(name)}${primary ? ' (PRIMARY)' : ''}`
    return {
      title: 'Vendor Price Comparison',
      heading: vendorName ? `Received from ${vendorName}` : (search ? `Search: “${search}”` : 'All vendors'),
      details: [rangeText(from, to) && `Received: ${rangeText(from, to)}`, directionLabel && `Showing: ${directionLabel}`],
      rightNote: `${rows.length} item${rows.length === 1 ? '' : 's'} · ${more} cost more than the other vendor`,
      hint: 'Each item compared with the last time it was bought from a different vendor (invoice price per unit, before free cases).',
      runningHead: 'Vendor Price Comparison',
      columns: [
        { key: 'item', label: 'ITEM', align: 'left', wrap: true, value: r => `${text(r.description)} · ${[r.item_code, r.product_upc].filter(Boolean).join(' · ')}` },
        { key: 'this', label: 'THIS INVOICE', w: 52, align: 'left', wrap: true, value: r => `${vend(r.vendor_name, r.is_primary)} · #${text(r.invoice_number)} · ${dateUS(r.received_date)}` },
        { key: 'thisCase', label: 'CASE COST', w: 22, align: 'right', value: r => `${money(r.case_cost)} /${formatQuantity(r.case_count)}` },
        { key: 'other', label: 'OTHER VENDOR (LAST BOUGHT)', w: 52, align: 'left', wrap: true, value: r => `${vend(r.other_vendor_name, r.other_is_primary)} · #${text(r.other_invoice_number)} · ${dateUS(r.other_received_date)}` },
        { key: 'otherCase', label: 'CASE COST', w: 22, align: 'right', value: r => `${money(r.other_case_cost)} /${formatQuantity(r.other_case_count)}` },
        { key: 'unit', label: 'UNIT: THIS / OTHER', w: 28, align: 'right', value: r => `${money(r.unit_price)} / ${money(r.other_unit_price)}` },
        { key: 'diff', label: 'DIFFERENCE', w: 22, align: 'right', danger: r => Number(r.change_unit) >= 0.005,
          value: r => Math.abs(Number(r.change_unit)) < 0.005 ? 'Same' : `${Number(r.change_unit) > 0 ? '+' : ''}${r.change_pct == null ? '—' : Number(r.change_pct).toFixed(1) + '%'}` },
      ],
      rows,
      emptyText: 'Nothing for this search.',
      docTitle: 'Vendor Price Comparison',
      filename: `Vendor-Price-Comparison${vendorName ? '_' + part(vendorName) : ''}_${today()}.pdf`,
    }
  },

  // One item's price history (invoices + Markt POS changes).
  itemHistory(m, { data, upc, timeline }) {
    const { pdfText: text, pdfMoney: money, pdfPercent: pct, pdfDateUS: dateUS, pdfFilenamePart: part } = m
    const p = data.product || {}
    const name = p.description || data.receipts?.[0]?.description || upc
    const vendorLine = (data.vendors || []).map(v => `${v.vendor_name}${v.is_primary ? ' (primary)' : ''}: last ${money(v.last)}/unit, low ${money(v.low)}, high ${money(v.high)}, ${v.times}x`).join('   ')
    return {
      title: 'Item Price History',
      heading: name,
      details: [
        [p.item_code, upc].filter(Boolean).join(' · ') + (p.primary_vendor_name ? ` · Primary vendor: ${p.primary_vendor_name}` : ''),
        `Markt POS today: retail ${money(p.normal_price)} · cost ${money(p.cost)}`,
      ],
      rightNote: `${data.receipts.length} invoice line${data.receipts.length === 1 ? '' : 's'} · ${data.pos_changes.length} POS change${data.pos_changes.length === 1 ? '' : 's'}`,
      hint: vendorLine,
      runningHead: `Item Price History — ${name}`,
      columns: [
        { key: 'date', label: 'DATE', w: 24, align: 'left', value: t => dateUS(t.date) },
        { key: 'what', label: 'VENDOR / SOURCE', align: 'left', wrap: true, value: t => t.kind === 'invoice'
          ? `${text(t.r.vendor_name)}${t.r.is_primary ? ' (PRIMARY)' : ''} · Invoice #${text(t.r.invoice_number)}`
          : 'Markt POS price change' },
        { key: 'cases', label: 'CASES', w: 26, align: 'right', value: t => t.kind === 'invoice' ? `${formatQuantity(t.r.cases_received)}${Number(t.r.free_cases) > 0 ? ` + ${formatQuantity(t.r.free_cases)} free` : ''}` : '' },
        { key: 'case', label: 'CASE COST', w: 30, align: 'right', value: t => t.kind === 'invoice' ? `${money(t.r.case_cost)} /${formatQuantity(t.r.case_count)}` : '' },
        { key: 'unit', label: 'UNIT PRICE', w: 36, align: 'right', value: t => t.kind === 'invoice'
          ? `${money(t.r.unit_price)}${Number(t.r.free_cases) > 0 ? ` (${money(t.r.cost_per_unit)} w/ free)` : ''}`
          : (Number(t.r.cost_changed) ? `cost ${money(t.r.old_cost)} to ${money(t.r.new_cost)}` : '') },
        { key: 'retail', label: 'RETAIL', w: 36, align: 'right', value: t => t.kind === 'invoice' ? money(t.r.retail_price)
          : (Number(t.r.retail_changed) ? `${money(t.r.old_retail)} to ${money(t.r.new_retail)}` : money(t.r.new_retail)) },
        { key: 'margin', label: 'MARGIN', w: 20, align: 'right', value: t => t.kind === 'invoice' ? pct(t.r.margin_pct) : '', danger: t => t.kind === 'invoice' && Number(t.r.margin_pct) < 30 },
      ],
      rows: timeline,
      emptyText: 'No invoices or price changes for this item yet.',
      docTitle: `Item Price History - ${name}`,
      filename: `Item-Price-History_${part(name)}_${today()}.pdf`,
    }
  },

  // Average invoice unit price per item, period A vs period B.
  periodCompare(m, { rows, a, b, vendorName, department, search, overall, directionLabel }) {
    const { pdfText: text, pdfMoney: money, pdfFilenamePart: part } = m
    const up = rows.filter(r => r.change_unit !== null && r.change_unit >= 0.005).length
    const side = s => (s ? `${money(s.avg_unit)} (${formatQuantity(s.units)} units, ${s.invoices} inv.)` : 'not bought')
    return {
      title: 'Price Comparison by Period',
      heading: `A: ${rangeText(a[0], a[1])}   vs   B: ${rangeText(b[0], b[1])}`,
      details: [
        [vendorName && `Vendor: ${vendorName}`, department && `Department: ${department}`, search && `Item: “${search}”`].filter(Boolean).join(' · ') || 'All vendors and departments',
        directionLabel && `Showing: ${directionLabel}`,
      ],
      rightNote: `${rows.length} item${rows.length === 1 ? '' : 's'} · ${up} up${overall !== null && overall !== undefined ? ` · overall ${Math.abs(overall) < 0.05 ? '0.0' : (overall > 0 ? '+' : '') + overall.toFixed(1)}%` : ''}`,
      hint: 'Average invoice price per unit in each period (paid amount ÷ units, before free cases). Overall = weighted by what was bought in B.',
      runningHead: `Price Comparison — ${rangeText(a[0], a[1])} vs ${rangeText(b[0], b[1])}`,
      columns: [
        { key: 'item', label: 'ITEM', align: 'left', wrap: true, value: r => `${text(r.description)} · ${[r.item_code, r.product_upc].filter(Boolean).join(' · ')}` },
        { key: 'vendors', label: 'VENDOR(S) IN B', w: 44, align: 'left', wrap: true, value: r => text((r.b || r.a)?.vendors) },
        { key: 'a', label: 'PERIOD A AVG / UNIT', w: 44, align: 'right', value: r => side(r.a) },
        { key: 'b', label: 'PERIOD B AVG / UNIT', w: 44, align: 'right', value: r => side(r.b) },
        { key: 'chg', label: 'CHANGE', w: 30, align: 'right', danger: r => r.change_unit !== null && r.change_unit >= 0.005,
          value: r => r.change_unit === null ? '—' : Math.abs(r.change_unit) < 0.005 ? 'Same' : `${r.change_unit > 0 ? '+' : ''}${Number(r.change_pct).toFixed(1)}%` },
      ],
      rows,
      emptyText: 'Nothing to compare for these periods.',
      docTitle: 'Price Comparison by Period',
      filename: `Price-Comparison_${a[0]}_vs_${b[0]}${vendorName ? '_' + part(vendorName) : ''}.pdf`,
    }
  },

  // Retail / cost changes noticed by the Markt POS sync.
  posChanges(m, { rows, from, to, search, kindLabel }) {
    const { pdfText: text, pdfMoney: money, pdfPercent: pct, pdfDateUS: dateUS, pdfFilenamePart: part } = m
    const marginOf = (r, c) => (Number(r) > 0 && Number.isFinite(Number(c)) ? ((Number(r) - Number(c)) / Number(r)) * 100 : null)
    const move = (changed, a, b) => (Number(changed) ? `${money(a)} to ${money(b)}` : money(b))
    return {
      title: 'Price Changes (Markt POS)',
      heading: search ? `Search: “${search}”` : '',
      details: [rangeText(from, to) && `Noticed: ${rangeText(from, to)}`, kindLabel && `Showing: ${kindLabel}`],
      rightNote: `${rows.length} change${rows.length === 1 ? '' : 's'}`,
      runningHead: 'Price Changes (Markt POS)',
      columns: [
        { key: 'date', label: 'NOTICED', w: 26, align: 'left', value: r => `${dateUS(r.detected_at)} ${String(r.detected_at || '').slice(11, 16)}` },
        { key: 'item', label: 'ITEM', align: 'left', wrap: true, value: r => `${text(r.description)} · ${[r.item_code, r.product_upc, r.department_name].filter(Boolean).join(' · ')}` },
        { key: 'retail', label: 'RETAIL', w: 38, align: 'right', value: r => move(r.retail_changed, r.old_retail, r.new_retail) },
        { key: 'cost', label: 'COST', w: 38, align: 'right', value: r => move(r.cost_changed, r.old_cost, r.new_cost) },
        { key: 'margin', label: 'MARGIN', w: 34, align: 'right', value: r => `${pct(marginOf(r.old_retail, r.old_cost))} to ${pct(marginOf(r.new_retail, r.new_cost))}`, danger: r => { const a = marginOf(r.new_retail, r.new_cost); return a !== null && a < 30 } },
      ],
      rows,
      emptyText: 'No price changes for this search.',
      docTitle: 'Price Changes (Markt POS)',
      filename: `Price-Changes-POS${search ? '_' + part(search) : ''}_${today()}.pdf`,
    }
  },
}
