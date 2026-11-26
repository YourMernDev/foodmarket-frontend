// ─── Shelf labels (Zebra ZD411, small thermal labels) ────────────────────────
// Small shelf-edge labels, printed one per label on the store's Zebra roll
// (2.25 × 1.25 in). Unlike the paper signs (signTemplates.js, Times, store
// "4 in 1" format) these are bold sans-serif, pure black on white — thermal
// printers turn grays and thin serifs into speckles.
//
// Everything is data-driven so new options / designs / label sizes can be
// added without touching the UI:
//   LABEL_SIZES    — physical label sizes (points, 72 pt = 1 in)
//   LABEL_DESIGNS  — layout functions: (sign, opts, size, measure) → ops
//   LABEL_OPTIONS  — option definitions; the Signs tab renders controls from them
// computeLabel() returns drawing ops in label points:
//   { type: 'text', text, x (left), y (baseline), size, bold, color }
//   { type: 'rect', x, y, w, h }                      (barcode bars, black)
//   { type: 'line', x1, y1, x2, y2, width }
// The on-screen preview (ShelfLabelPreview → SVG) draws these ops; the PDF and
// Zebra (ZPL) output draw the same ops.

import JsBarcode from 'jsbarcode'
import { priceNum, dealParts, priceNoteText } from './signTemplates.js'

export const LABEL_FONT = 'Arial, Helvetica, sans-serif'

// Text width in label points (font px = pt), measured by the browser. Shared by
// the preview and the Zebra bitmap so both wrap and shrink text identically.
let measureCtx = null
export function canvasMeasure(text, size, bold) {
  if (!measureCtx) measureCtx = document.createElement('canvas').getContext('2d')
  measureCtx.font = `${bold ? 'bold ' : ''}${size}px ${LABEL_FONT}`
  return measureCtx.measureText(String(text)).width
}

const BLACK = [0, 0, 0], LIGHT = [185, 185, 185]

export const LABEL_SIZES = {
  '2.25x1.25': { id: '2.25x1.25', label: '2.25 × 1.25 in', w: 162, h: 90 },
}
export const DEFAULT_LABEL_SIZE = '2.25x1.25'

// ─── Options (rendered generically by the Signs tab) ─────────────────────────
// type 'bool' → checkbox, 'choice' → segmented buttons.
export const LABEL_OPTIONS = [
  { key: 'showBarcode', label: 'Barcode', type: 'bool', default: true, hint: 'Scannable UPC (or item code) under the name' },
  { key: 'showBrand', label: 'Brand', type: 'bool', default: true },
  { key: 'showSize', label: 'Size', type: 'bool', default: true },
  { key: 'showItemCode', label: 'Item code', type: 'bool', default: false },
  { key: 'showDivider', label: 'Divider line', type: 'bool', default: true },
  { key: 'priceSize', label: 'Price size', type: 'choice', default: 'l', choices: [['s', 'Small'], ['m', 'Medium'], ['l', 'Large']] },
  { key: 'nameSize', label: 'Name size', type: 'choice', default: 'm', choices: [['s', 'Small'], ['m', 'Medium'], ['l', 'Large']] },
]

export const DEFAULT_LABEL_OPTIONS = Object.fromEntries(LABEL_OPTIONS.map(o => [o.key, o.default]))

// Fills in any option missing from saved settings (new options get their default).
export function normalizeLabelOptions(saved) {
  const out = { ...DEFAULT_LABEL_OPTIONS }
  for (const o of LABEL_OPTIONS) {
    const v = saved?.[o.key]
    if (o.type === 'bool' && typeof v === 'boolean') out[o.key] = v
    if (o.type === 'choice' && o.choices.some(([c]) => c === v)) out[o.key] = v
  }
  if (saved?.design && LABEL_DESIGNS[saved.design]) out.design = saved.design
  else out.design = DEFAULT_LABEL_DESIGN
  return out
}

const PRICE_PT = { s: 32, m: 38, l: 44 }
const NAME_PT = { s: 9.5, m: 12, l: 14 }

// ─── Barcode ─────────────────────────────────────────────────────────────────
// UPC-A for 11/12-digit UPCs (and 13-digit EANs that are just a 0 + UPC),
// EAN-13 for other 13-digit codes, CODE128 for anything else (PLUs, item codes).
// Returns { modules: '1010…', text } or null when nothing can be encoded.
function encode(value, format) {
  const out = {}
  let ok = true
  try {
    JsBarcode(out, value, { format, flat: true, valid: v => { ok = v } })
  } catch {
    return null
  }
  const enc = out.encodings?.[0]
  return ok && enc?.data ? { modules: enc.data, text: enc.text || value } : null
}

export function labelBarcode(code) {
  const raw = String(code ?? '').trim()
  if (!raw) return null
  const digits = /^\d+$/.test(raw) ? raw : ''
  if (digits.length === 13 && digits[0] === '0') return encode(digits.slice(1), 'UPC') || encode(digits, 'EAN13') || encode(raw, 'CODE128')
  if (digits.length === 11 || digits.length === 12) return encode(digits, 'UPC') || encode(raw, 'CODE128')
  if (digits.length === 13) return encode(digits, 'EAN13') || encode(raw, 'CODE128')
  return encode(raw, 'CODE128')
}

// A barcode op ({ type: 'barcode', modules, x, y, w, h }) as bar rects in label
// points, merging runs of 1s. Printers snap modules to whole dots instead.
export function barcodeRects({ modules, x, y, w, h }) {
  const u = w / modules.length
  const ops = []
  for (let i = 0; i < modules.length; i++) {
    if (modules[i] !== '1') continue
    let j = i
    while (modules[j + 1] === '1') j++
    ops.push({ type: 'rect', x: x + i * u, y, w: (j - i + 1) * u, h })
    i = j
  }
  return ops
}

// ─── Text fitting ────────────────────────────────────────────────────────────

function wrap(text, maxW, size, bold, measure) {
  const words = String(text).trim().split(/\s+/).filter(Boolean)
  const lines = []
  let line = ''
  for (const word of words) {
    const next = line ? `${line} ${word}` : word
    if (!line || measure(next, size, bold) <= maxW) line = next
    else { lines.push(line); line = word }
  }
  if (line) lines.push(line)
  return lines
}

function shrink(text, maxW, size, minSize, bold, measure) {
  let s = size
  while (s > minSize && measure(text, s, bold) > maxW) s -= 0.25
  return s
}

// Trim a line with "…" until it fits.
function ellipsize(text, maxW, size, bold, measure) {
  if (measure(text, size, bold) <= maxW) return text
  let t = text
  while (t.length > 1 && measure(t + '…', size, bold) > maxW) t = t.slice(0, -1).trimEnd()
  return t + '…'
}

// Name in at most maxLines lines: shrink from `size` down to `minSize`, then cut.
function fitName(text, maxW, size, minSize, maxLines, measure) {
  let s = size
  let lines = wrap(text, maxW, s, true, measure)
  while (s > minSize && (lines.length > maxLines || lines.some(l => measure(l, s, true) > maxW))) {
    s -= 0.25
    lines = wrap(text, maxW, s, true, measure)
  }
  if (lines.length > maxLines) {
    lines = lines.slice(0, maxLines)
    lines[maxLines - 1] = ellipsize(lines[maxLines - 1] + '…', maxW, s, true, measure)
  }
  return { size: s, lines: lines.map(l => ellipsize(l, maxW, s, true, measure)) }
}

// Word after the price on a label: staff's "Text After Price" (without the
// parentheses the big signs use), else from the unit.
function unitWord(sign) {
  const custom = (sign.priceLabel || '').trim().replace(/^\((.*)\)$/, '$1')
  if (custom) return custom
  return sign.unit === 'lb' ? 'per lb' : sign.unit === 'each' ? 'each' : ''
}

// ─── Price / deal block (shared by every design) ─────────────────────────────
// Draws the price ($ and cents raised, unit word under it) or the deal ("2 for"
// / "$6", "Buy 1 Get 1" / "FREE", custom text) inside box, right-aligned or
// centred, vertically centred, shrinking to fit the box.
function priceBlock(ops, sign, opts, measure, box, align, maxSize = PRICE_PT[opts.priceSize] || PRICE_PT.l) {
  const pW = box.right - box.left, boxH = box.bottom - box.top
  const xFor = w => (align === 'center' ? box.left + (pW - w) / 2 : box.right - w)
  const put = (t, y, s, bold = true, color = BLACK) => ops.push({ type: 'text', text: t, x: xFor(measure(t, s, bold)), y, size: s, bold, color })
  const style = sign.priceStyle || 'price'

  if (style === 'price') {
    const p = priceNum(sign.price)
    const color = p !== null ? BLACK : LIGHT
    const [dollars, cents] = (p !== null ? p.toFixed(2) : '0.00').split('.')
    const small = k => k * 0.42
    const width = k => measure('$', small(k), true) + 0.5 + measure(dollars, k, true) + 0.8 + measure(cents, small(k), true)
    const unit = unitWord(sign)
    const unitSize = 8
    const height = k => k * 0.72 + (unit ? 3 + unitSize : 0)
    let s = maxSize
    while (s > 12 && (width(s) > pW || height(s) > boxH)) s -= 0.5
    const cap = s * 0.72 // digit height ≈ cap height
    const top = box.top + (boxH - height(s)) / 2
    const base = top + cap
    const raised = top + small(s) * 0.72 // small parts top-aligned with the digits
    let x = xFor(width(s))
    ops.push({ type: 'text', text: '$', x, y: raised, size: small(s), bold: true, color }); x += measure('$', small(s), true) + 0.5
    ops.push({ type: 'text', text: dollars, x, y: base, size: s, bold: true, color }); x += measure(dollars, s, true) + 0.8
    ops.push({ type: 'text', text: cents, x, y: raised, size: small(s), bold: true, color })
    if (unit) put(ellipsize(unit, pW, unitSize, true, measure), base + 3 + unitSize, unitSize, true, color)
    return
  }

  // Deal: optional small line above, big headline, "($3.49 each)" under.
  const parts = dealParts(sign)
  let lead = '', big = ''
  if (style === 'multi') {
    const qty = parseInt(sign.dealQty, 10)
    lead = qty > 0 ? `${qty} for` : ''
    big = parts.length ? parts[0].text.replace(/^\d+\s+for\s+/, '') : ''
  } else if (style === 'bogo') {
    lead = parts.length ? parts[0].text.trim() : ''
    big = parts.length ? 'FREE' : ''
  } else {
    big = parts.length ? parts[0].text : ''
  }
  const color = parts.length ? BLACK : LIGHT
  if (!parts.length) { lead = style === 'multi' ? '2 for' : style === 'bogo' ? 'Buy 1 Get 1' : ''; big = style === 'multi' ? '$0' : style === 'bogo' ? 'FREE' : 'Deal' }
  const leadSize = lead ? shrink(lead, pW, 10, 6, true, measure) : 0
  const note = priceNoteText(sign)
  const noteSize = note ? shrink(note, pW, 7, 5, true, measure) : 0
  const blockHeight = (k, n) => (lead ? leadSize * 0.75 + 4 : 0) + k * 0.72 + (n - 1) * k * 1.05 + (note ? 3.5 + noteSize : 0)
  let bigSize = maxSize
  let bigLines = [big]
  while (bigSize > 10 && (measure(big, bigSize, true) > pW || blockHeight(bigSize, 1) > boxH)) bigSize -= 0.5
  if (bigSize <= 14 && big.includes(' ')) {
    // Long custom text: two lines instead of tiny text.
    bigSize = 18
    while (bigSize > 8 && ((bigLines = wrap(big, pW, bigSize, true, measure)).length > 2 || blockHeight(bigSize, Math.min(2, bigLines.length)) > boxH)) bigSize -= 0.5
    bigLines = bigLines.slice(0, 2).map(l => ellipsize(l, pW, bigSize, true, measure))
  }
  let yy = box.top + (boxH - blockHeight(bigSize, bigLines.length)) / 2
  if (lead) { yy += leadSize * 0.75; put(lead, yy, leadSize, true, color); yy += 4 }
  bigLines.forEach((l, i) => { yy += i === 0 ? bigSize * 0.72 : bigSize * 1.05; put(l, yy, bigSize, true, color) })
  if (note) put(note, yy + 3.5 + noteSize, noteSize)
}

// ─── Design: price on the right ("A") ────────────────────────────────────────
// Left column: brand, name (≤3 lines), size, barcode.
// Right column: big price ($ and cents raised), unit word under it; deals show
// the deal ("2 for" / "$6", "Buy 1 Get 1" / "FREE") with "($3.49 each)" under.

function designPriceRight(sign, opts, size, measure) {
  const { w: W, h: H } = size
  const m = 4.5                 // ≈0.06 in safe margin on every edge
  const split = Math.round(W * 0.57)
  const left = m, leftW = split - m - 3
  const ops = []
  const text = (t, x, y, s, bold = true, color = BLACK) => ops.push({ type: 'text', text: t, x, y, size: s, bold, color })
  const right = (t, y, s, bold = true, color = BLACK) => text(t, W - m - measure(t, s, bold), y, s, bold, color)

  // ── Left column ──
  let y = m
  const brand = (sign.brand || '').trim().toUpperCase()
  if (opts.showBrand && brand) {
    const s = shrink(brand, leftW, 6.5, 5, true, measure)
    y += s * 0.95
    text(ellipsize(brand, leftW, s, true, measure), left, y, s)
    y += 2
  }

  const code = (sign.upc || sign.itemCode || '').trim()
  const bc = opts.showBarcode ? labelBarcode(code) : null
  const name = (sign.title || '').trim()
  const nameFit = fitName(name || 'Item name', leftW, NAME_PT[opts.nameSize] || NAME_PT.m, 7.5, 3, measure)
  const nameColor = name ? BLACK : LIGHT
  nameFit.lines.forEach((l, i) => {
    y += i === 0 ? nameFit.size * 0.95 : nameFit.size * 1.12
    text(l, left, y, nameFit.size, true, nameColor)
  })

  const sub = (sign.subtitle || '').trim()
  if (opts.showSize && sub) {
    y += 8
    text(ellipsize(sub, leftW, 7, false, measure), left, y, 7, false)
  }

  const itemCode = (sign.itemCode || '').trim()
  if (bc) {
    // Bars fill the bottom of the left column; the code is printed under them.
    const digitsSize = 5.5
    const digitsY = H - m
    const barBottom = digitsY - digitsSize - 0.5
    const barTop = Math.max(y + 3, barBottom - 26)
    const barW = Math.min(leftW - 4, bc.modules.length * 1.1)
    if (barBottom - barTop >= 10) {
      ops.push({ type: 'barcode', modules: bc.modules, x: left + 1, y: barTop, w: barW, h: barBottom - barTop })
      const t = ellipsize(bc.text, barW, digitsSize, false, measure)
      text(t, left + 1 + (barW - measure(t, digitsSize, false)) / 2, digitsY, digitsSize, false)
    }
  } else if (opts.showItemCode && itemCode) {
    text(ellipsize(`Item ${itemCode}`, leftW, 6, false, measure), left, H - m, 6, false)
  }

  if (opts.showDivider) ops.push({ type: 'line', x1: split, y1: m + 2, x2: split, y2: H - m - 2, width: 0.6 })

  // ── Right column ──
  const pW = W - m - (split + 4) // room for the price block
  const bottomCode = bc && opts.showItemCode && itemCode && itemCode !== bc.text ? `Item ${itemCode}` : ''
  const blockBottom = H - m - (bottomCode ? 8 : 0)
  priceBlock(ops, sign, opts, measure, { left: split + 4, right: W - m, top: m, bottom: blockBottom }, 'right')

  if (bottomCode) right(ellipsize(bottomCode, pW, 5.5, false, measure), H - m, 5.5, false)
  return ops
}

// ─── Design: name on top, price row ("B") ────────────────────────────────────
// Brand (left) and size (right) on a small top line, the name full width (≤2
// lines), a rule, then the barcode bottom-left and the price bottom-right
// (price centred when there is no barcode).

function designNameTop(sign, opts, size, measure) {
  const { w: W, h: H } = size
  const m = 4.5
  const fullW = W - 2 * m
  const ops = []
  const text = (t, x, y, s, bold = true, color = BLACK) => ops.push({ type: 'text', text: t, x, y, size: s, bold, color })

  let y = m
  const brand = opts.showBrand ? (sign.brand || '').trim().toUpperCase() : ''
  const sub = opts.showSize ? (sign.subtitle || '').trim() : ''
  if (brand || sub) {
    y += 6.5 * 0.95
    const subT = sub ? ellipsize(sub, fullW * 0.45, 7, false, measure) : ''
    if (subT) text(subT, W - m - measure(subT, 7, false), y, 7, false)
    if (brand) text(ellipsize(brand, fullW - (subT ? measure(subT, 7, false) + 6 : 0), 6.5, true, measure), m, y, 6.5)
    y += 2
  }

  const name = (sign.title || '').trim()
  const nameFit = fitName(name || 'Item name', fullW, (NAME_PT[opts.nameSize] || NAME_PT.m) + 0.5, 6.5, 2, measure)
  nameFit.lines.forEach((l, i) => {
    y += i === 0 ? nameFit.size * 0.95 : nameFit.size * 1.12
    text(l, m, y, nameFit.size, true, name ? BLACK : LIGHT)
  })

  y += 3
  if (opts.showDivider) ops.push({ type: 'rect', x: m, y, w: fullW, h: 1.2 })
  const rowTop = y + 3

  const code = (sign.upc || sign.itemCode || '').trim()
  const bc = opts.showBarcode ? labelBarcode(code) : null
  const itemCode = (sign.itemCode || '').trim()
  let priceLeft = m
  if (bc) {
    const digitsSize = 5.5
    const digitsY = H - m
    const barBottom = digitsY - digitsSize - 0.5
    const barTop = Math.max(rowTop + 1, barBottom - 26)
    const barW = Math.min(W * 0.46, bc.modules.length * 1.1)
    if (barBottom - barTop >= 8) {
      ops.push({ type: 'barcode', modules: bc.modules, x: m + 1, y: barTop, w: barW, h: barBottom - barTop })
      const t = ellipsize(bc.text, barW, digitsSize, false, measure)
      text(t, m + 1 + (barW - measure(t, digitsSize, false)) / 2, digitsY, digitsSize, false)
      priceLeft = m + 1 + barW + 5
    }
  } else if (opts.showItemCode && itemCode) {
    const t = ellipsize(`Item ${itemCode}`, fullW * 0.35, 6, false, measure)
    text(t, m, H - m, 6, false)
  }
  priceBlock(ops, sign, opts, measure, { left: priceLeft, right: W - m, top: rowTop, bottom: H - m }, bc ? 'right' : 'center')
  return ops
}

// ─── Design: big centred price ("C") ─────────────────────────────────────────
// Brand, name (≤2 lines) and size centred at the top, the price as the hero in
// the middle, and the barcode as a short strip along the bottom.

function designCenter(sign, opts, size, measure) {
  const { w: W, h: H } = size
  const m = 4.5
  const fullW = W - 2 * m
  const ops = []
  const center = (t, y, s, bold = true, color = BLACK) => ops.push({ type: 'text', text: t, x: (W - measure(t, s, bold)) / 2, y, size: s, bold, color })

  let y = m
  const brand = opts.showBrand ? (sign.brand || '').trim().toUpperCase() : ''
  if (brand) {
    const s = shrink(brand, fullW, 6.5, 5, true, measure)
    y += s * 0.95
    center(ellipsize(brand, fullW, s, true, measure), y, s)
    y += 1.5
  }
  const name = (sign.title || '').trim()
  const nameFit = fitName(name || 'Item name', fullW, NAME_PT[opts.nameSize] || NAME_PT.m, 6.5, 2, measure)
  nameFit.lines.forEach((l, i) => {
    y += i === 0 ? nameFit.size * 0.95 : nameFit.size * 1.1
    center(l, y, nameFit.size, true, name ? BLACK : LIGHT)
  })
  const sub = opts.showSize ? (sign.subtitle || '').trim() : ''
  if (sub) { y += 7.5; center(ellipsize(sub, fullW, 6.5, false, measure), y, 6.5, false) }

  const code = (sign.upc || sign.itemCode || '').trim()
  const bc = opts.showBarcode ? labelBarcode(code) : null
  const itemCode = (sign.itemCode || '').trim()
  let bottom = H - m
  if (bc) {
    // Short strip, no digits — the price needs the room.
    const barH = 9
    const barW = Math.min(fullW * 0.62, bc.modules.length * 1.1)
    ops.push({ type: 'barcode', modules: bc.modules, x: (W - barW) / 2, y: H - m - barH, w: barW, h: barH })
    bottom = H - m - barH - 3.5
  } else if (opts.showItemCode && itemCode) {
    center(ellipsize(`Item ${itemCode}`, fullW, 6, false, measure), H - m, 6, false)
    bottom = H - m - 8
  }
  if (opts.showDivider) { y += 3; ops.push({ type: 'line', x1: W * 0.3, y1: y, x2: W * 0.7, y2: y, width: 0.6 }) }
  priceBlock(ops, sign, opts, measure, { left: m, right: W - m, top: y + 2, bottom }, 'center')
  return ops
}

// Location label (Inventory → Aisles, 2026-11-24): stuck on the shelf edge so floor staff can scan it in Scan to locate.
// sign = { priceStyle: 'location', unit: 'AISLE' | 'AREA', brand: code, subtitle: 'RIGHT' / area name, price: 'SECTION 3' or '',
//          upc: scan value ('4/R3' or '4'), title: readable text }. Travels through print stations like any label.
function designLocation(sign, _opts, size, measure) {
  const { w: W, h: H } = size
  const m = 4.5
  const ops = []
  const WHITE = [255, 255, 255]
  const text = (t, x, y, s, bold = true, color = BLACK) => ops.push({ type: 'text', text: t, x, y, size: s, bold, color })
  // the black box: AISLE / AREA + the code
  const bx = m, by = m, bw = 46, bh = 46
  ops.push({ type: 'rect', x: bx, y: by, w: bw, h: bh })
  const unit = (sign.unit || 'AISLE').toUpperCase()
  const us = shrink(unit, bw - 6, 7, 5, true, measure)
  text(unit, bx + (bw - measure(unit, us, true)) / 2, by + 10, us, true, WHITE)
  const code = String(sign.brand || '').toUpperCase()
  const cs = shrink(code, bw - 6, 28, 10, true, measure)
  text(code, bx + (bw - measure(code, cs, true)) / 2, by + bh - 8, cs, true, WHITE)
  // right of the box: side / area name, then the section
  const x0 = bx + bw + 5, rw = W - m - x0
  const line1 = String(sign.subtitle || '').toUpperCase()
  const line2 = String(sign.price || '').toUpperCase()
  if (line1) { const s = shrink(line1, rw, 13, 6, true, measure); text(ellipsize(line1, rw, s, true, measure), x0, by + (line2 ? 17 : 28), s) }
  if (line2) { const s = shrink(line2, rw, 16, 7, true, measure); text(line2, x0, by + 40, s) }
  // the barcode the scanner reads (CODE/SECTION)
  const bc = labelBarcode(sign.upc)
  if (bc) {
    const digitsY = H - m, barBottom = digitsY - 6.5, barTop = by + bh + 4
    const barW = Math.min(W - 2 * m, bc.modules.length * 1.6)
    ops.push({ type: 'barcode', modules: bc.modules, x: (W - barW) / 2, y: barTop, w: barW, h: barBottom - barTop })
    const t = String(sign.upc)
    text(t, (W - measure(t, 6, false)) / 2, digitsY, 6, false)
  }
  return ops
}

export const LABEL_DESIGNS = {
  right: { id: 'right', label: 'A · Price on the right', render: designPriceRight },
  top: { id: 'top', label: 'B · Name on top', render: designNameTop },
  center: { id: 'center', label: 'C · Big centred price', render: designCenter },
}
export const DEFAULT_LABEL_DESIGN = 'right'

// One label → ops in label points.
export function computeLabel(sign, opts, env, sizeId = DEFAULT_LABEL_SIZE) {
  const size = LABEL_SIZES[sizeId] || LABEL_SIZES[DEFAULT_LABEL_SIZE]
  if (sign?.priceStyle === 'location') return designLocation(sign, opts, size, (t, s, bold) => env.measure(String(t), s, bold))
  const design = LABEL_DESIGNS[opts?.design] || LABEL_DESIGNS[DEFAULT_LABEL_DESIGN]
  const o = normalizeLabelOptions(opts)
  return design.render(sign, o, size, (t, s, bold) => env.measure(String(t), s, bold))
}

export function getLabelSize(sizeId) {
  return LABEL_SIZES[sizeId] || LABEL_SIZES[DEFAULT_LABEL_SIZE]
}
