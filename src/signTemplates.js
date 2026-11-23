// ─── Sign templates ───────────────────────────────────────────────────────────
// Matches the store's own sign format (the Word "4 in 1" template): every sign
// is LANDSCAPE, all black Times, centred —
//     Brand            24pt regular
//     Item name        24pt regular (18pt, up to 2 lines, when long)
//     Size             18pt regular (own line, optional)
//     $9.99(each)      price ≈88pt Times Bold + "(each)" 18pt bold on the same baseline
// No borders, bands or logo. The template is defined once at the sample's
// size (5.5 × 4.25 in = 396 × 306 pt) and scaled into each layout's cells.
//
// computeSign() lays one sign out in its own landscape coordinates; placing
// it on the page (upright, or turned 90° for 4-per-page like the sample)
// produces drawing ops in page points. The PDF (renderOpsToPdf) and the
// on-screen preview (SignSheetPreview → SVG) draw the same ops.
//
// Multi-item ready: one item is repeated to fill the page; several items are
// placed one per sign, in order, adding pages as needed.

const PORTRAIT = { w: 612, h: 792, orientation: 'portrait' }
const LANDSCAPE = { w: 792, h: 612, orientation: 'landscape' }
const BASE = { w: 396, h: 306 } // the sample sign, landscape 5.5 × 4.25 in

export const SIGN_FONT = '"Times New Roman", Times, serif'
const BLACK = [0, 0, 0], GRAY = [90, 90, 90], LIGHT = [185, 185, 185]

// cells: [x, y, w, h] on the page. rotate: sign turned 90° to fit a portrait cell.
//
// Small signs = the store's sheet: four 5.5 × 4.25 in landscape spots on a
// portrait letter page, signs turned sideways. "1/2/3/4 small signs" fill that
// many spots (the rest stay blank), exactly like the store's own sheets.
// Spot order = reading order with the sheet turned to read the signs:
// page top-right, bottom-right, top-left, bottom-left.
const SMALL_SPOTS = [[306, 0, 306, 396], [306, 396, 306, 396], [0, 0, 306, 396], [0, 396, 306, 396]]
const SMALL_ICON_ORDER = [1, 3, 0, 2] // same spots, as indexes in a 2×2 row-major icon grid
const small = n => ({
  id: n, label: `${n} small sign${n > 1 ? 's' : ''}`, hint: `${n} of 4 spots on the sheet · 5.5 × 4.25 in each (store format)`,
  page: PORTRAIT, rotate: true, cells: SMALL_SPOTS.slice(0, n), icon: { cols: 2, rows: 2, filled: SMALL_ICON_ORDER.slice(0, n) },
})

export const SIGN_LAYOUTS = {
  1: small(1),
  2: small(2),
  3: small(3),
  4: small(4),
  large: { id: 'large', label: 'Large sign', hint: 'One full-page landscape sign · 11 × 8.5 in', page: LANDSCAPE, rotate: false,
           cells: [[0, 0, 792, 612]], icon: { cols: 1, rows: 1, landscape: true } },
}

export const DEFAULT_LAYOUT = 4

export function getLayout(id) {
  return SIGN_LAYOUTS[id] || SIGN_LAYOUTS[DEFAULT_LAYOUT]
}

export function signsPerPage(layout) {
  return layout.cells.length
}

// ─── Shared value helpers ────────────────────────────────────────────────────

export function priceNum(v) {
  const n = parseFloat(v)
  return Number.isFinite(n) && n > 0 ? n : null
}

export function unitLabel(unit) {
  return unit === 'lb' ? '(per lb)' : unit === 'each' ? '(each)' : ''
}

export function formatSignDate(iso) {
  if (!iso) return ''
  const d = new Date(String(iso).slice(0, 10) + 'T12:00:00')
  return isNaN(d) ? '' : d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
}

function codesLine(sign) {
  const parts = []
  if (sign.showUpc && sign.upc) parts.push(`UPC ${sign.upc}`)
  if (sign.showItemCode && sign.itemCode && sign.itemCode !== sign.upc) parts.push(`Item ${sign.itemCode}`)
  return parts.join('    ')
}

// Small bold text right after the price: staff's own text, else "(each)" / "(per lb)" from the unit.
export function priceLabel(sign) {
  const custom = (sign.priceLabel || '').trim()
  return custom || unitLabel(sign.unit)
}

// ─── Deal headlines (price styles) ───────────────────────────────────────────
// priceStyle: 'price' (default "$13.99 (each)") | 'multi' ("2 for $6") |
// 'bogo' ("Buy 1 Get 1 Free") | 'custom' (any text, e.g. "50% OFF").
export const PRICE_STYLES = [
  ['price', 'Regular price'],
  ['multi', 'Multi-buy (2 for $6)'],
  ['bogo', 'Buy X Get Y Free'],
  ['custom', 'Custom deal'],
]

// "$6" for whole dollars, "$5.99" otherwise.
export function dealMoney(v) {
  const n = priceNum(v)
  if (n === null) return ''
  return Number.isInteger(n) ? `$${n}` : `$${n.toFixed(2)}`
}

// Headline parts for a deal sign: [{ text, rel }] where rel scales the font
// (e.g. "Free" is drawn larger than "Buy 1 Get 1", as on the store's signs).
export function dealParts(sign) {
  const style = sign.priceStyle || 'price'
  if (style === 'multi') {
    const qty = parseInt(sign.dealQty, 10)
    const total = dealMoney(sign.dealTotal)
    return qty > 0 && total ? [{ text: `${qty} for ${total}`, rel: 1 }] : []
  }
  if (style === 'bogo') {
    const buy = parseInt(sign.buyQty, 10), get = parseInt(sign.getQty, 10)
    return buy > 0 && get > 0 ? [{ text: `Buy ${buy} Get ${get} `, rel: 0.72 }, { text: 'Free', rel: 1 }] : []
  }
  if (style === 'custom') {
    const t = (sign.dealText || '').trim()
    return t ? [{ text: t, rel: 1 }] : []
  }
  return []
}

// Plain-text headline, for summaries ("" for a regular-price sign).
export function dealHeadline(sign) {
  return dealParts(sign).map(p => p.text).join('').trim()
}

// Optional line under the price. 'each' → "($13.99 each)" kept in sync with
// the price; 'custom' → staff's own text; anything else → no line.
export function priceNoteText(sign) {
  if (sign.priceNoteMode === 'custom') return (sign.priceNote || '').trim()
  if (sign.priceNoteMode === 'each') {
    const p = priceNum(sign.price)
    if (p === null) return ''
    const word = sign.unit === 'lb' ? 'per lb' : sign.unit === 'each' ? 'each' : ''
    return `($${p.toFixed(2)}${word ? ' ' + word : ''})`
  }
  return ''
}

// ─── Text fitting (measure = (text, size, style) → width in pt) ──────────────

function wrap(text, maxW, size, style, measure) {
  const words = String(text).trim().split(/\s+/).filter(Boolean)
  const lines = []
  let line = ''
  for (const word of words) {
    const next = line ? `${line} ${word}` : word
    if (!line || measure(next, size, style) <= maxW) line = next
    else { lines.push(line); line = word }
  }
  if (line) lines.push(line)
  return lines
}

function shrinkToWidth(text, maxW, size, minSize, style, measure) {
  let s = size
  while (s > minSize && measure(text, s, style) > maxW) s -= 0.5
  return s
}

// ─── One sign, in its own landscape coordinates (base 396 × 306 pt) ──────────
// Returns text runs { text, x (left), y (baseline), size, style, color }.
// Offsets measured against the store's sample PDFs (Word text box sits ~7pt
// left of the cell centre; the price group ~3.5pt right of it).
// titleW24: a name wider than this at 24pt drops to 18pt (sample keeps 275pt, drops 339pt).
const T = { topBaseline: 54.7, brandGap: 17.3, brand: 24, title: 24, titleSmall: 18, titleW24: 300, sub: 18, note: 14, price: 89, priceDrop: 104, unit: 18, priceNote: 18, deal: 64, dealW: 305, dealGap: 30, dealNote: 17, codes: 8, textW: 344, textCx: 191, priceCx: 201.5 }

function layoutBase(sign, measure) {
  const runs = []
  const cx = T.textCx
  const center = (text, y, size, style, color = BLACK) => {
    const w = measure(text, size, style)
    runs.push({ text, x: cx - w / 2, y, size, style, color })
  }
  let y = T.topBaseline
  let first = true
  let lastSize = T.title
  const line = (text, size, style = 'normal', color) => {
    lastSize = size
    // Word-style pitch from the samples: size + ~15pt between baselines (19pt under the brand).
    if (!first) y += size + (runs.length === 1 && sign.brand?.trim() ? T.brandGap : 13)
    first = false
    center(text, y, size, style, color)
  }

  const brand = (sign.brand || '').trim()
  if (brand) line(brand, shrinkToWidth(brand, T.textW, T.brand, 14, 'normal', measure))

  const title = (sign.title || '').trim() || 'Item name'
  const titleColor = sign.title?.trim() ? BLACK : LIGHT
  if (measure(title, T.title, 'normal') <= T.titleW24) line(title, T.title, 'normal', titleColor)
  else {
    const lines = wrap(title, T.textW, T.titleSmall, 'normal', measure).slice(0, 2)
    lines.forEach(l => line(l, shrinkToWidth(l, T.textW, T.titleSmall, 12, 'normal', measure), 'normal', titleColor))
  }
  const sub = (sign.subtitle || '').trim()
  if (sub) line(sub, shrinkToWidth(sub, T.textW, T.sub, 11, 'normal', measure))
  const note = (sign.extraText || '').trim()
  if (note) line(note, shrinkToWidth(note, T.textW, T.note, 9, 'italic', measure), 'italic', GRAY)

  // Deal sign ("2 for $6", "Buy 1 Get 1 Free", custom): a big bold headline
  // replaces the price; the line under it (e.g. "($3.49 each)") is bold, as
  // on the store's deal signs. No "(each)" after the headline.
  const style = sign.priceStyle || 'price'
  if (style !== 'price') {
    const parts = dealParts(sign)
    const shown = parts.length ? parts : [{ text: style === 'custom' ? 'Deal text' : style === 'bogo' ? 'Buy 1 Get 1 Free' : '2 for $0', rel: 1, placeholder: true }]
    let ds = T.deal
    const widthAt = s => shown.reduce((w, p) => w + measure(p.text, s * p.rel, 'bold'), 0)
    // Keep side margins like the store's deal signs (headline ≤ ~77% of the sign width).
    while (ds > 24 && widthAt(ds) > T.dealW) ds -= 1
    const dealY = y + T.dealGap + ds * 0.72
    let dx = cx - widthAt(ds) / 2
    const color = parts.length ? BLACK : LIGHT
    for (const p of shown) {
      runs.push({ text: p.text, x: dx, y: dealY, size: ds * p.rel, style: 'bold', color })
      dx += measure(p.text, ds * p.rel, 'bold')
    }
    let bottom = dealY + ds * 0.12
    const note = priceNoteText(sign)
    if (note) {
      const s = shrinkToWidth(note, T.textW, T.dealNote, 10, 'bold', measure)
      bottom += s + 16
      center(note, bottom, s, 'bold')
    }
    const codes = codesLine(sign)
    if (codes) { const cyy = Math.max(bottom + T.codes + 8, BASE.h - 12); center(codes, cyy, T.codes, 'normal', GRAY); bottom = cyy }
    const k = Math.min(1, (BASE.h - 10) / Math.max(bottom, 1))
    return k < 1 ? runs.map(r => ({ ...r, x: cx + (r.x - cx) * k, y: r.y * k, size: r.size * k })) : runs
  }

  // Price + unit, centred together; baseline ~104pt below the last text line (as in the samples).
  const price = priceNum(sign.price)
  const priceText = price !== null ? `$${price.toFixed(2)}` : '$0.00'
  const unit = priceLabel(sign)
  let ps = T.price
  const groupW = s => measure(priceText, s, 'bold') + (unit ? 2 + measure(unit, T.unit * s / T.price, 'bold') : 0)
  while (ps > 36 && groupW(ps) > BASE.w - 24) ps -= 1
  const us = T.unit * ps / T.price
  // Smaller last line → slightly smaller gap above the price (≈0.85pt per pt, from the samples).
  const priceY = y + (T.priceDrop - (T.title - lastSize) * 0.85) * ps / T.price
  const px = T.priceCx - groupW(ps) / 2
  const priceColor = price !== null ? BLACK : LIGHT
  runs.push({ text: priceText, x: px, y: priceY, size: ps, style: 'bold', color: priceColor })
  if (unit) runs.push({ text: unit, x: px + measure(priceText, ps, 'bold') + 2, y: priceY, size: us, style: 'bold', color: priceColor })
  let bottom = priceY + ps * 0.1

  const priceNote = priceNoteText(sign)
  if (priceNote) {
    const s = shrinkToWidth(priceNote, T.textW, T.priceNote, 10, 'normal', measure)
    bottom += s + 10
    center(priceNote, bottom, s, 'normal')
  }
  const codes = codesLine(sign)
  if (codes) { const cyy = Math.max(bottom + T.codes + 8, BASE.h - 12); center(codes, cyy, T.codes, 'normal', GRAY); bottom = cyy }

  // If a lot of text pushed things off the sign, shrink everything to fit.
  const k = Math.min(1, (BASE.h - 10) / Math.max(bottom, 1))
  return k < 1 ? runs.map(r => ({ ...r, x: cx + (r.x - cx) * k, y: r.y * k, size: r.size * k })) : runs
}

// One sign inside a page cell → page-space text ops.
export function computeSign(sign, cell, layout, env) {
  const [cx, cy, cw, ch] = cell
  const sw = layout.rotate ? ch : cw // sign's own landscape width/height
  const sh = layout.rotate ? cw : ch
  const k = Math.min(sw / BASE.w, sh / BASE.h)
  const ox = (sw - BASE.w * k) / 2, oy = (sh - BASE.h * k) / 2
  const measure = (text, size, style) => env.measure(text, size, style)
  return layoutBase(sign, measure).map(r => {
    const u = ox + r.x * k, v = oy + r.y * k // position within the landscape sign
    // Upright: sign axes = page axes. Rotated (4 per page, like the sample):
    // the sign's "right" runs down the page and its "down" runs to the page's left.
    const x = layout.rotate ? cx + cw - v : cx + u
    const y = layout.rotate ? cy + u : cy + v
    return { type: 'text', text: r.text, x, y, size: r.size * k, style: r.style, color: r.color, angle: layout.rotate ? -90 : 0, placeholder: r.color === LIGHT }
  })
}

// Light dashed guides between signs (optional).
function cutLineOps(layout) {
  const { w, h } = layout.page
  const xs = new Set(), ys = new Set()
  layout.cells.forEach(([x, y, cw, ch]) => { if (x > 0) xs.add(x); if (x + cw < w) xs.add(x + cw); if (y > 0) ys.add(y); if (y + ch < h) ys.add(y + ch) })
  return [...[...xs].map(x => ({ type: 'line', x1: x, y1: 0, x2: x, y2: h })), ...[...ys].map(y => ({ type: 'line', x1: 0, y1: y, x2: w, y2: y }))]
}

// Which item goes in which sign: one item fills every sign of every page;
// several items go one per sign, in order, adding pages as needed.
export function placeItems(items, layout, pages = 1) {
  const perPage = signsPerPage(layout)
  const slots = items.length === 1 ? Array(perPage * Math.max(1, pages)).fill(items[0]) : items
  const out = []
  for (let i = 0; i < slots.length; i += perPage) out.push(slots.slice(i, i + perPage))
  return out.length ? out : [[]]
}

// All ops for one page.
export function sheetOps(pageItems, layout, env, { cutLines = false } = {}) {
  // Cut guides make sense on the small-sign sheet (any number of spots used).
  const ops = cutLines && layout.rotate ? cutLineOps(layout) : []
  // null = an empty spot (left blank on the sheet).
  pageItems.forEach((item, i) => { if (item && layout.cells[i]) ops.push(...computeSign(item, layout.cells[i], layout, env)) })
  return ops
}

// ─── PDF output ──────────────────────────────────────────────────────────────

const pdfStyle = style => (style === 'bold' ? 'bold' : style === 'italic' ? 'italic' : 'normal')

function pdfMeasure(doc) {
  return (text, size, style) => {
    doc.setFont('times', pdfStyle(style))
    doc.setFontSize(size)
    return doc.getTextWidth(String(text))
  }
}

function renderOpsToPdf(doc, ops) {
  for (const op of ops) {
    if (op.type === 'line') {
      doc.setDrawColor(...LIGHT); doc.setLineWidth(0.5); doc.setLineDashPattern([4, 4], 0)
      doc.line(op.x1, op.y1, op.x2, op.y2)
      doc.setLineDashPattern([], 0)
    } else if (op.type === 'text' && !op.placeholder) {
      doc.setFont('times', pdfStyle(op.style))
      doc.setFontSize(op.size)
      doc.setTextColor(...op.color)
      doc.text(op.text, op.x, op.y, op.angle ? { angle: op.angle } : undefined)
    }
  }
}

// items: sign data objects (one = repeated to fill the page). Returns a jsPDF doc.
export async function buildSignPdf({ items, layoutId, pages = 1, cutLines = false }) {
  const { jsPDF } = await import('jspdf')
  const layout = getLayout(layoutId)
  const doc = new jsPDF({ unit: 'pt', format: 'letter', orientation: layout.page.orientation })
  const env = { measure: pdfMeasure(doc) }
  placeItems(items, layout, pages).forEach((pageItems, i) => {
    if (i > 0) doc.addPage('letter', layout.page.orientation)
    renderOpsToPdf(doc, sheetOps(pageItems, layout, env, { cutLines }))
  })
  return doc
}
