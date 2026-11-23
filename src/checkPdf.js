// Finance → Checks: the PDF printed onto the store's PRE-PRINTED check stock
// (JPMorgan Chase business checks — company name, bank, check number and the
// MICR line are already on the paper). We only print the date, payee, amount,
// amount in words, memo and (optionally) the specimen signature, plus the two
// stub copies below the check.
//
// Positions were measured from a photo of a printed check (check = top 3.5 in of
// a letter sheet). Printers feed slightly differently, so every position moves by
// the saved alignment nudge (settings.offsetX / offsetY, inches; + = right / down).
// buildAlignmentTestPdf prints the same layout with outlines on plain paper to
// hold against a blank check.

export const CHECK_POS = {
  date:      { x: 6.88, y: 1.10 },
  payee:     { x: 1.05, y: 1.60, maxW: 5.10 },
  amount:    { x: 6.60, y: 1.535, maxW: 1.50 },
  words:     { x: 0.38, y: 1.87, endX: 7.10 },
  memo:      { x: 0.86, y: 2.86, maxW: 2.60 },
  signature: { x: 5.35, y: 2.10, w: 2.60, h: 0.86 },
}
const CHECK_H = 3.5

const ONES = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve',
  'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen']
const TENS = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety']

function underThousand(n) {
  const parts = []
  if (n >= 100) { parts.push(`${ONES[Math.floor(n / 100)]} Hundred`); n %= 100 }
  if (n >= 20) parts.push(TENS[Math.floor(n / 10)] + (n % 10 ? `-${ONES[n % 10]}` : ''))
  else if (n > 0) parts.push(ONES[n])
  return parts.join(' ')
}

// 5668.03 → "Five Thousand Six Hundred Sixty-Eight and 03/100"
export function amountInWords(amount) {
  const cents = Math.round(Number(amount) * 100)
  const dollars = Math.floor(cents / 100)
  const c = String(cents % 100).padStart(2, '0')
  let words
  if (dollars === 0) words = 'Zero'
  else {
    const millions = Math.floor(dollars / 1e6), thousands = Math.floor((dollars % 1e6) / 1000), rest = dollars % 1000
    words = [
      millions ? `${underThousand(millions)} Million` : '',
      thousands ? `${underThousand(thousands)} Thousand` : '',
      rest ? underThousand(rest) : '',
    ].filter(Boolean).join(' ')
  }
  return `${words} and ${c}/100`
}

export const formatCheckAmount = amount =>
  Number(amount).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })

// 'YYYY-MM-DD' → 'MM/DD/YYYY'
export function formatCheckDate(ymd) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(ymd || '')
  return m ? `${m[2]}/${m[3]}/${m[1]}` : ''
}

// Largest font size (≤ size, ≥ min) at which text fits maxW inches.
function fitText(doc, text, size, maxW, min = 7) {
  let s = size
  doc.setFontSize(s)
  while (s > min && doc.getTextWidth(text) > maxW) { s -= 0.5; doc.setFontSize(s) }
  return s
}

function loadImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image()
    img.onload = () => resolve(img)
    img.onerror = () => reject(new Error('Could not load the signature picture'))
    img.src = src
  })
}

function drawCheckFace(doc, check, sigImg, o) {
  const P = CHECK_POS
  doc.setFont('helvetica', 'normal')
  doc.setTextColor(0, 0, 0)

  doc.setFontSize(10)
  doc.text(formatCheckDate(check.check_date), P.date.x + o.x, P.date.y + o.y)

  fitText(doc, check.payee, 10, P.payee.maxW)
  doc.text(check.payee, P.payee.x + o.x, P.payee.y + o.y)

  const amountText = `$${formatCheckAmount(check.amount)}*`
  fitText(doc, amountText, 10.5, P.amount.maxW)
  doc.text(amountText, P.amount.x + o.x, P.amount.y + o.y)

  // Amount in words followed by exactly five stars (as on the store's existing checks).
  const lineW = P.words.endX - P.words.x
  const words = amountInWords(check.amount) + '*****'
  fitText(doc, words, 9.5, lineW)
  doc.text(words, P.words.x + o.x, P.words.y + o.y)

  if (check.memo) {
    fitText(doc, check.memo, 10, P.memo.maxW)
    doc.text(check.memo, P.memo.x + o.x, P.memo.y + o.y)
  }

  if (sigImg) {
    const box = P.signature
    const ratio = sigImg.naturalWidth / sigImg.naturalHeight
    let w = box.w, h = w / ratio
    if (h > box.h) { h = box.h; w = h * ratio }
    // Sits on the signature line, centred across it.
    const x = box.x + (box.w - w) / 2 + o.x
    const y = box.y + box.h - h + o.y
    doc.addImage(sigImg, 'PNG', x, y, w, h, undefined, 'SLOW')
  }
}

// One stub (the parts below the check, kept by the store / sent to the vendor).
function drawStub(doc, check, top, o) {
  const L = 0.5 + o.x, R = 8.0 + o.x
  let y = top + 0.45 + o.y
  doc.setFont('helvetica', 'bold'); doc.setFontSize(10)
  doc.text(check.payee, L, y)
  doc.setFont('helvetica', 'normal'); doc.setFontSize(9)
  doc.text(`Check No. ${check.check_number}`, R, y, { align: 'right' })
  y += 0.2
  doc.text(formatCheckDate(check.check_date), R, y, { align: 'right' })
  y += 0.35
  doc.setDrawColor(150); doc.setLineWidth(0.008)
  doc.line(L, y - 0.13, R, y - 0.13)
  doc.setFont('helvetica', 'bold'); doc.setFontSize(8.5)
  doc.text('Date', L, y); doc.text('Reference', L + 1.2, y); doc.text('Original Amt.', L + 4.4, y, { align: 'right' }); doc.text('Payment', R, y, { align: 'right' })
  doc.setFont('helvetica', 'normal'); doc.setFontSize(9)
  y += 0.22
  const ref = check.invoice_number ? `Invoice ${check.invoice_number}` : (check.memo || '—')
  doc.text(formatCheckDate(check.invoice_date || check.check_date), L, y)
  doc.text(fitAndCut(doc, ref, 3.0), L + 1.2, y)
  if (check.invoice_amount != null) doc.text(formatCheckAmount(check.invoice_amount), L + 4.4, y, { align: 'right' })
  doc.text(formatCheckAmount(check.amount), R, y, { align: 'right' })
  if (check.memo && check.invoice_number) { y += 0.2; doc.setTextColor(90); doc.text(`Memo: ${fitAndCut(doc, check.memo, 5.5)}`, L + 1.2, y); doc.setTextColor(0) }
  const totalY = top + CHECK_H - 0.45 + o.y
  doc.line(R - 2.2, totalY - 0.15, R, totalY - 0.15)
  doc.setFont('helvetica', 'bold')
  doc.text('Check Amount', R - 1.2, totalY, { align: 'right' })
  doc.text(`$${formatCheckAmount(check.amount)}`, R, totalY, { align: 'right' })
  doc.setFont('helvetica', 'normal')
}

function fitAndCut(doc, text, maxW) {
  if (doc.getTextWidth(text) <= maxW) return text
  let t = text
  while (t.length > 1 && doc.getTextWidth(t + '…') > maxW) t = t.slice(0, -1)
  return t + '…'
}

// check: { check_number, check_date, payee, amount, memo, invoice_number?, invoice_date?, invoice_amount? }
// signature: { dataUrl } or null (unsigned)
export async function buildCheckPdf(check, { signature = null, settings = {} } = {}) {
  const { jsPDF } = await import('jspdf')
  const doc = new jsPDF({ unit: 'in', format: 'letter', orientation: 'portrait' })
  const o = { x: Number(settings.offsetX) || 0, y: Number(settings.offsetY) || 0 }
  const sigImg = signature?.dataUrl ? await loadImage(signature.dataUrl) : null
  drawCheckFace(doc, check, sigImg, o)
  if (settings.stubs !== false) {
    drawStub(doc, check, CHECK_H, o)
    drawStub(doc, check, CHECK_H * 2, o)
  }
  doc.setProperties({ title: `Check ${check.check_number} - ${check.payee}` })
  return doc
}

// ─── Complete check on BLANK check paper ────────────────────────────────────
// Same field positions as the pre-printed stock (so it looks like the checks the
// bank already accepts), plus everything the stock had printed on it: logo,
// company name/address, bank name, fractional routing, check number, labels,
// lines, and the MICR line (⑆routing⑆ account⑈check#) at the bottom.

// MICR line: standard E-13B positions, counted from the check's right edge.
// Position 1's right edge is 5/16 in from the edge; every character is 1/8 in.
const MICR_PITCH = 0.125
const micrSlotLeft = pos => 8.5 - (0.3125 + pos * MICR_PITCH)
const MICR_BOTTOM = CHECK_H - 0.1875 // character bottoms sit 3/16 in above the bottom edge
const MICR_H = 0.117
// Built-in E-13B-style glyphs: rectangles [x, y, w, h] on a 0.013 in grid, 7 wide × 9 tall.
// Used when no MICR font file has been uploaded. 'T' = transit ⑆, 'U' = on-us ⑈.
const MICR_GLYPHS = {
  0: [[0.7, 0, 5.6, 1], [0.7, 8, 5.6, 1], [0, 0.6, 1.5, 7.8], [5.5, 0.6, 1.5, 7.8]],
  1: [[0.6, 0, 3, 1], [2.3, 0, 1.4, 5.6], [2.3, 5, 3, 4]],
  2: [[0.2, 0, 5.4, 1], [4.4, 0, 1.4, 4.2], [0.2, 3.6, 5.6, 1], [0.2, 3.6, 2.2, 5.4], [0.2, 8, 6.4, 1]],
  3: [[0.2, 0, 5, 1], [3.8, 0, 1.4, 4], [1.2, 3.4, 4.2, 1], [4.2, 3.4, 2.2, 5.6], [0.2, 8, 6.2, 1]],
  4: [[0.2, 0, 1.4, 5], [0.2, 4, 6.6, 1.2], [4.4, 1.8, 2, 7.2]],
  5: [[0.2, 0, 5.8, 1], [0.2, 0, 1.4, 4.2], [0.2, 3.4, 5.4, 1], [4.4, 3.4, 2, 5.6], [0.2, 8, 6.2, 1]],
  6: [[0.2, 0, 2, 9], [0.2, 0, 4.8, 1], [0.2, 4, 6.2, 1], [5.2, 4, 1.4, 5], [0.2, 8, 6.4, 1]],
  7: [[0.2, 0, 6.6, 1], [5.4, 0, 1.4, 2.8], [3.4, 2.4, 2, 6.6]],
  8: [[1.2, 0, 4.6, 1], [1.2, 0, 1.2, 4], [4.6, 0, 1.2, 4], [1.2, 3.4, 4.6, 1], [0.2, 4, 2, 5], [4.6, 4, 2, 5], [0.2, 8, 6.4, 1]],
  9: [[0.2, 0, 6.4, 1], [0.2, 0, 1.4, 5], [0.2, 4, 4.6, 1], [4.6, 0, 2, 9], [0.8, 8, 4, 1]],
  T: [[0.4, 0.6, 1.4, 7.8], [3, 0, 2.6, 2.6], [3, 6.4, 2.6, 2.6]],
  U: [[0.4, 0, 1.4, 6.4], [3, 0, 1.4, 6.4], [5.4, 6.8, 1.6, 2.2]],
}
const MICR_FONT_CHARS = { T: 'A', U: 'C' } // usual MICR font layout (GnuMICR & most others): A = transit, C = on-us

function drawMicrChar(doc, ch, pos, o, useFont) {
  const left = micrSlotLeft(pos) + o.x
  if (useFont) {
    doc.text(MICR_FONT_CHARS[ch] || ch, left, MICR_BOTTOM + o.y) // glyphs sit on the baseline; 12 pt = 0.117 in tall, 1/8 in wide
    return
  }
  const rects = MICR_GLYPHS[ch]
  if (!rects) return
  const u = MICR_H / 9
  const x0 = left + (MICR_PITCH - 7 * u) / 2
  const y0 = MICR_BOTTOM - MICR_H + o.y
  for (const [x, y, w, h] of rects) doc.rect(x0 + x * u, y0 + y * u, w * u, h * u, 'F')
}

// ⑆routing⑆ in positions 43–33, one space, then account ⑈ check# (the layout on the
// store's existing Chase checks).
function drawMicrLine(doc, check, bank, o, useFont) {
  doc.setFillColor(0, 0, 0)
  if (useFont) { doc.setFont('MICR', 'normal'); doc.setFontSize(12) }
  const transit = `T${bank.routing}T`.split('')
  transit.forEach((ch, i) => drawMicrChar(doc, ch, 43 - i, o, useFont))
  const onUs = `${bank.account}U${check.check_number}`.split('')
  const firstOnUs = 43 - transit.length - 1 // one blank position after the routing number
  onUs.forEach((ch, i) => drawMicrChar(doc, ch, firstOnUs - i, o, useFont))
}

// ─── Green marbled check background (like the VersaCheck stock) ─────────────
// Drawn once into a canvas and reused: light grey-green marble with white veins,
// a dark green band across the top with rounded corners, and a thin green border.
// Box = 8.2 × 2.92 in at 0.15, 0.05 in the check. Skipped when the paper already
// has it printed (settings.paperHasBackground) — printing it twice looks muddy.
const BG_BOX = { x: 0.15, y: 0.05, w: 8.2, h: 2.92, r: 0.09, band: 0.135 }
let cachedBackground = null

function makeCheckBackground() {
  if (cachedBackground) return cachedBackground
  const DPI = 150
  const W = Math.round(BG_BOX.w * DPI), H = Math.round(BG_BOX.h * DPI)
  const c = document.createElement('canvas')
  c.width = W; c.height = H
  const g = c.getContext('2d')
  g.fillStyle = '#fff'; g.fillRect(0, 0, W, H)

  // Value noise (fixed seed, so every check looks the same)
  let seed = 20261107
  const rand = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296)
  const GRID = 64
  const lattice = Array.from({ length: GRID * GRID }, rand)
  const fade = t => t * t * (3 - 2 * t)
  const noise = (x, y) => {
    const xi = Math.floor(x), yi = Math.floor(y), xf = fade(x - xi), yf = fade(y - yi)
    const at = (i, j) => lattice[((j % GRID + GRID) % GRID) * GRID + ((i % GRID + GRID) % GRID)]
    const a = at(xi, yi), b = at(xi + 1, yi), cc = at(xi, yi + 1), d = at(xi + 1, yi + 1)
    return a + (b - a) * xf + (cc - a) * yf + (a - b - cc + d) * xf * yf
  }
  const img = g.getImageData(0, 0, W, H)
  const p = img.data
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      // Ridged multi-octave noise → fine thin white veins on a pale mint base
      let vein = 0, amp = 1, f = 1 / 30, tone = 0
      for (let o = 0; o < 4; o++) {
        const n = noise(x * f + o * 17.3, y * f * 1.2 + o * 9.1)
        vein += (1 - Math.abs(n * 2 - 1)) ** 18 * amp
        tone += n * amp
        amp *= 0.6; f *= 2.2
      }
      const grain = (rand() - 0.5) * 10
      const white = Math.min(1, vein * 0.85)
      const base = 0.985 + (tone - 0.95) * 0.03 // very light mottling
      const r = 207 * base + (255 - 207 * base) * white + grain
      const gg = 226 * base + (255 - 226 * base) * white + grain
      const b = 219 * base + (255 - 219 * base) * white + grain
      const i = (y * W + x) * 4
      p[i] = Math.min(255, r); p[i + 1] = Math.min(255, gg); p[i + 2] = Math.min(255, b)
    }
  }
  // Keep only the rounded box; outside it stays white paper.
  const tex = document.createElement('canvas')
  tex.width = W; tex.height = H
  tex.getContext('2d').putImageData(img, 0, 0)
  const R = BG_BOX.r * DPI, bandH = BG_BOX.band * DPI
  const box = new Path2D()
  box.roundRect(1.5, 1.5, W - 3, H - 3, R)
  g.save(); g.clip(box); g.drawImage(tex, 0, 0)
  // Dark green band across the top (rounded top corners)
  g.fillStyle = '#0f6b50'
  g.fillRect(0, 0, W, bandH)
  g.restore()
  // Thin green border
  g.strokeStyle = '#2f7d63'; g.lineWidth = 2.2
  g.stroke(box)
  cachedBackground = c.toDataURL('image/jpeg', 0.86)
  return cachedBackground
}

// background: null (paper has it) | { slotImage } (uploaded sheet scan, this check's strip) | 'drawn'
function drawFullCheckStatic(doc, check, bank, logo, o, background) {
  const X = x => x + o.x, Y = y => y + o.y
  if (background?.slotImage) {
    try { doc.addImage(background.slotImage, 'JPEG', X(0), Y(0), 8.5, CHECK_H, background.alias, 'FAST') } catch { /* plain */ }
  } else if (background) {
    try { doc.addImage(makeCheckBackground(), 'JPEG', X(BG_BOX.x), Y(BG_BOX.y), BG_BOX.w, BG_BOX.h, 'chk-background', 'FAST') } catch { /* plain */ }
  }

  // Big faded store logo across the middle (as on the store's existing checks).
  if (logo?.watermark) {
    const box = { x: 1.5, y: 1.18, w: 5.3, h: 1.3 }
    let w = box.w, h = w / (logo.ratio || 1)
    if (h > box.h) { h = box.h; w = h * (logo.ratio || 1) }
    try { doc.addImage(logo.watermark, 'PNG', X(box.x + (box.w - w) / 2), Y(box.y + (box.h - h) / 2), w, h, 'chk-watermark', 'SLOW') } catch { /* no watermark */ }
  }
  // Company name + address, top left
  const textX = 0.72
  doc.setTextColor(0, 0, 0)
  doc.setFont('times', 'normal')
  const lines = [bank.companyName, bank.companyLine2, bank.address1, bank.address2].filter(Boolean)
  // Shrinks (then, only if still too long, cuts) to stay clear of the fractional number.
  const maxW = Math.max(1.5, 4.38 - textX)
  lines.forEach((t, i) => {
    fitText(doc, t, i === 0 ? 13 : i === 1 ? 12 : 10.5, maxW, 8)
    doc.text(fitAndCut(doc, t, maxW), X(textX), Y([0.39, 0.61, 0.78, 0.95][i]))
  })

  // Fractional routing, check number
  doc.setFont('helvetica', 'normal')
  if (bank.fractional) { doc.setFontSize(10); doc.text(bank.fractional, X(4.71), Y(0.74), { align: 'center' }) }
  doc.setFontSize(11); doc.setFont('helvetica', 'normal')
  doc.text('Check No.', X(6.62), Y(0.48))
  doc.setFont('helvetica', 'normal'); doc.setFontSize(13)
  doc.text(String(check.check_number), X(8.08), Y(0.48), { align: 'right' })

  // Labels and lines
  doc.setDrawColor(60); doc.setLineWidth(0.008)
  doc.setFontSize(9); doc.setFont('helvetica', 'normal')
  doc.text('Date', X(6.52), Y(1.10))
  doc.line(X(6.84), Y(1.13), X(8.15), Y(1.13))
  doc.setFont('helvetica', 'normal')
  doc.text('Pay to the', X(0.29), Y(1.43))
  doc.text('Order of', X(0.29), Y(1.60))
  doc.line(X(0.95), Y(1.63), X(6.33), Y(1.63))
  doc.rect(X(6.53), Y(1.36), 1.63, 0.25)
  doc.line(X(0.30), Y(1.90), X(7.18), Y(1.90))
  doc.setFont('helvetica', 'italic'); doc.setFontSize(9)
  doc.text('DOLLARS', X(7.24), Y(1.88))

  // Bank
  doc.setFont('helvetica', 'normal')
  if (bank.bankName) { doc.setFontSize(11.5); doc.text(bank.bankName, X(1.02), Y(2.17)) }
  doc.setFontSize(8.5)
  ;[bank.bankLine2, bank.bankLine3].filter(Boolean).forEach((t, i) => doc.text(t, X(1.02), Y(2.34 + i * 0.16)))

  // Memo + signature lines
  doc.setFontSize(9)
  doc.text('Memo', X(0.29), Y(2.86))
  doc.line(X(0.80), Y(2.89), X(3.52), Y(2.89))
  doc.line(X(5.12), Y(2.89), X(8.12), Y(2.89))
  doc.setTextColor(0)
}

// Store logo → light grey see-through watermark (white made transparent), like the
// big "INTERNATIONAL FOOD MARKET" print in the middle of the old checks.
export async function makeWatermarkLogo(logo) {
  if (!logo?.dataUrl) return logo
  const img = await loadImage(logo.dataUrl)
  const c = document.createElement('canvas')
  c.width = img.naturalWidth; c.height = img.naturalHeight
  const g = c.getContext('2d')
  g.drawImage(img, 0, 0)
  const d = g.getImageData(0, 0, c.width, c.height)
  const p = d.data
  for (let i = 0; i < p.length; i += 4) {
    const l = 0.299 * p[i] + 0.587 * p[i + 1] + 0.114 * p[i + 2]
    const v = Math.round(255 - (255 - l) * 0.26) // lighter grey; dark outlines stay a little darker
    p[i] = p[i + 1] = p[i + 2] = Math.min(225, v)
    if (l > 242) p[i + 3] = 0
    else p[i + 3] = Math.round(p[i + 3] * 0.7)
  }
  g.putImageData(d, 0, 0)
  return { ...logo, watermark: c.toDataURL('image/png') }
}

// The store's blank stock: VersaCheck Form 3000 — 3 checks per letter sheet, each
// 3.5 in tall (slot 1 = top). Picking the slot lets a part-used sheet be finished.
export const CHECK_SLOTS = 3

// check as for buildCheckPdf; bank = full details from the server; logo = loadPdfLogo();
// micrFont = base64 .ttf or null (built-in glyphs); slot = 1..3 on the sheet;
// border = also draw the band/border (emailed copy, printed on plain paper).
export async function buildFullCheckPdf(check, { signature = null, slot = 1, ...rest } = {}) {
  return buildFullSheetPdf([{ check, signature, slot }], rest)
}

// Up to 3 complete checks on one sheet: items = [{ check, signature, slot }], each slot used once.
// border = always draw the green background (emailed copy); otherwise it is drawn unless
// settings.paperHasBackground says the paper already has it.
// sheetBackground = the uploaded scan of a blank sheet (letter JPEG data URL): when set,
// each check gets its own 3.5 in strip of that scan, so it looks exactly like the paper.
export async function buildFullSheetPdf(items, { bank, logo = null, micrFont = null, settings = {}, border = false, sheetBackground: rawSheet = null } = {}) {
  // Sheets saved before auto-alignment existed get lined up here too (already aligned = no change).
  const sheetBackground = rawSheet ? await alignedSheet(rawSheet).catch(() => rawSheet) : null
  const background = border || !settings.paperHasBackground
  const { jsPDF } = await import('jspdf')
  const doc = new jsPDF({ unit: 'in', format: 'letter', orientation: 'portrait' })
  let useFont = false
  if (micrFont) {
    try { doc.addFileToVFS('micr.ttf', micrFont); doc.addFont('micr.ttf', 'MICR', 'normal'); useFont = true } catch { useFont = false }
  }
  const wlogo = logo ? await makeWatermarkLogo(logo).catch(() => null) : null
  // Printed/downloaded sheets show the WHOLE uploaded sheet (all 3 checks, tear lines,
  // marks) behind the page; the emailed copy (border) gets only its own check.
  const wholeSheet = background && sheetBackground && !border
  if (wholeSheet) {
    try { doc.addImage(sheetBackground, 'JPEG', Number(settings.offsetX) || 0, Number(settings.offsetY) || 0, 8.5, 11, 'chk-sheet-full', 'FAST') } catch { /* plain */ }
  }
  const used = new Set()
  for (const { check, signature, slot } of items.slice(0, CHECK_SLOTS)) {
    const s = Math.min(CHECK_SLOTS, Math.max(1, Number(slot) || 1))
    if (used.has(s)) throw new Error('Two checks in the same place on the sheet')
    used.add(s)
    const o = { x: Number(settings.offsetX) || 0, y: (Number(settings.offsetY) || 0) + (s - 1) * CHECK_H }
    const sigImg = signature?.dataUrl ? await loadImage(signature.dataUrl) : null
    const bg = !background || wholeSheet ? null
      : sheetBackground ? { slotImage: await sheetSlotImage(sheetBackground, s), alias: 'chk-sheet-' + s }
      : 'drawn'
    drawFullCheckStatic(doc, check, bank, wlogo, o, bg)
    drawCheckFace(doc, check, sigImg, o)
    drawMicrLine(doc, check, bank, o, useFont)
    doc.setFont('helvetica', 'normal')
  }
  doc.setProperties({ title: items.length === 1
    ? `Check ${items[0].check.check_number} - ${items[0].check.payee}`
    : `Checks ${items.map(i => i.check.check_number).join(', ')}` })
  return doc
}

// ─── Live preview: the real PDF, drawn to a picture ────────────────────────
// Renders the top check (first 3.5 in) of a check PDF so the screen shows exactly
// what will print — same fonts, lines, background and positions.
let pdfjsReady = null
async function loadPdfjs() {
  if (!pdfjsReady) {
    pdfjsReady = Promise.all([import('pdfjs-dist/build/pdf.mjs'), import('pdfjs-dist/build/pdf.worker.min.mjs?url')])
      .then(([lib, worker]) => { lib.GlobalWorkerOptions.workerSrc = worker.default; return lib })
  }
  return pdfjsReady
}
export async function renderCheckPreview(doc, { widthPx = 1600 } = {}) {
  const { getDocument } = await loadPdfjs()
  const task = getDocument({ data: doc.output('arraybuffer') })
  const pdf = await task.promise
  const page = await pdf.getPage(1)
  const base = page.getViewport({ scale: 1 })
  const vp = page.getViewport({ scale: widthPx / base.width })
  const full = document.createElement('canvas')
  full.width = Math.round(vp.width); full.height = Math.round(vp.height * (CHECK_H / 11))
  const g = full.getContext('2d')
  g.fillStyle = '#fff'; g.fillRect(0, 0, full.width, full.height)
  await page.render({ canvasContext: g, viewport: vp }).promise
  task.destroy()
  return full.toDataURL('image/jpeg', 0.9)
}

// ─── Uploaded blank-sheet scan ───────────────────────────────────────────────
// A scan (PDF page or photo) of one blank check sheet → letter-size JPEG at 150 dpi.
// rotate = 0 or 180 (scanners often feed the sheet upside down). The whole picture
// is stretched to 8.5 × 11 in, so it should be the full sheet edge to edge.
const SHEET_DPI = 150
export async function prepareSheetBackground(file, rotate = 0) {
  if (!file) throw new Error('Choose a file.')
  if (file.size > 25 * 1024 * 1024) throw new Error('That file is larger than 25 MB.')
  let source // canvas or image
  if (file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf')) {
    const [{ GlobalWorkerOptions, getDocument }, worker] = await Promise.all([
      import('pdfjs-dist/build/pdf.mjs'), import('pdfjs-dist/build/pdf.worker.min.mjs?url'),
    ])
    GlobalWorkerOptions.workerSrc = worker.default
    const pdf = await getDocument({ data: await file.arrayBuffer() }).promise
    const page = await pdf.getPage(1)
    const base = page.getViewport({ scale: 1 })
    const vp = page.getViewport({ scale: (8.5 * SHEET_DPI) / Math.min(base.width, base.height) })
    source = document.createElement('canvas')
    source.width = Math.round(vp.width); source.height = Math.round(vp.height)
    const sg = source.getContext('2d'); sg.fillStyle = '#fff'; sg.fillRect(0, 0, source.width, source.height)
    await page.render({ canvasContext: sg, viewport: vp }).promise
  } else if (file.type.startsWith('image/')) {
    const url = URL.createObjectURL(file)
    try { source = await loadImage(url) } finally { URL.revokeObjectURL(url) }
  } else throw new Error('Choose a PDF, JPG or PNG of a blank check sheet.')
  const sw = source.naturalWidth || source.width, sh = source.naturalHeight || source.height
  const landscape = sw > sh
  const W = Math.round(8.5 * SHEET_DPI), H = Math.round(11 * SHEET_DPI)
  const c = document.createElement('canvas'); c.width = W; c.height = H
  const g = c.getContext('2d')
  g.fillStyle = '#fff'; g.fillRect(0, 0, W, H)
  g.translate(W / 2, H / 2)
  g.rotate(((rotate + (landscape ? 90 : 0)) * Math.PI) / 180)
  if (landscape) g.drawImage(source, -H / 2, -W / 2, H, W)
  else g.drawImage(source, -W / 2, -H / 2, W, H)
  g.setTransform(1, 0, 0, 1, 0, 0)
  const fit = alignSheetToBoxes(c)
  return { dataUrl: (fit.canvas || c).toDataURL('image/jpeg', 0.88), aligned: fit.aligned, bands: fit.bands }
}

// Finds the dark green bands at the top of the check boxes and moves/scales the
// picture so they land exactly where the checks print: band tops at 0.05, 3.55 and
// 7.05 in, boxes from 0.15 to 8.35 in. A scan with margins, a slightly shrunken
// print-out or a product photo then lines up with the text and lines.
const BOX_LEFT = BG_BOX.x, BOX_W = BG_BOX.w, BAND_TOP = BG_BOX.y
function alignSheetToBoxes(c) {
  const W = c.width, H = c.height, dpi = W / 8.5
  const data = c.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, W, H).data
  const isBand = (x, y) => {
    const i = (y * W + x) * 4, r = data[i], gg = data[i + 1], b = data[i + 2]
    return gg - r > 35 && gg - b > 5 && gg < 170 // dark green, not the pale marble
  }
  // Rows where most of the middle stretch is dark green = a band
  const minRun = Math.round(0.05 * dpi)
  const rowGreen = y => { let n = 0; for (let x = Math.round(W * 0.3); x < W * 0.7; x += 3) if (isBand(x, y)) n++; return n / ((W * 0.4) / 3) }
  // The band has white printing across it, so a row only needs ~1/4 green, and short
  // gaps (the letters) inside a band are bridged.
  const bands = []
  let start = -1, lastOn = -99
  const gap = Math.round(0.03 * dpi)
  for (let y = 0; y <= H; y++) {
    const on = y < H && rowGreen(y) > 0.25
    if (on) { if (start < 0 || y - lastOn > gap) { if (start >= 0 && lastOn - start + 1 >= minRun) bands.push({ top: start, bottom: lastOn }); start = y } lastOn = y }
  }
  if (start >= 0 && lastOn - start + 1 >= minRun) bands.push({ top: start, bottom: lastOn })
  if (bands.length < 2) return { aligned: false, bands: bands.length }
  // Left/right ends of the first band
  const midY = Math.round((bands[0].top + bands[0].bottom) / 2)
  let left = -1, right = -1
  for (let x = 0; x < W; x++) if (isBand(x, midY)) { left = x; break }
  for (let x = W - 1; x >= 0; x--) if (isBand(x, midY)) { right = x; break }
  if (left < 0 || right - left < W * 0.6) return { aligned: false, bands: bands.length }
  const pitch = (bands[bands.length - 1].top - bands[0].top) / (bands.length - 1)
  const sx = (BOX_W * dpi) / (right - left + 1)
  const sy = (CHECK_H * dpi) / pitch
  const out = document.createElement('canvas')
  out.width = W; out.height = H
  const og = out.getContext('2d')
  og.fillStyle = '#fff'; og.fillRect(0, 0, W, H)
  og.setTransform(sx, 0, 0, sy, BOX_LEFT * dpi - left * sx, BAND_TOP * dpi - bands[0].top * sy)
  og.drawImage(c, 0, 0)
  return { canvas: out, aligned: true, bands: bands.length }
}


const alignedCache = new Map()
async function alignedSheet(dataUrl) {
  const key = dataUrl.length + ':' + dataUrl.slice(-64)
  if (alignedCache.has(key)) return alignedCache.get(key)
  const img = await loadImage(dataUrl)
  const c = document.createElement('canvas'); c.width = img.naturalWidth; c.height = img.naturalHeight
  c.getContext('2d').drawImage(img, 0, 0)
  const fit = alignSheetToBoxes(c)
  const out = fit.canvas ? fit.canvas.toDataURL('image/jpeg', 0.88) : dataUrl
  alignedCache.set(key, out)
  return out
}

// Strip of the sheet scan for check slot 1..3 (each 3.5 in tall), cached.
const slotCache = new Map()
async function sheetSlotImage(sheetDataUrl, slot) {
  const key = sheetDataUrl.length + ':' + sheetDataUrl.slice(-64) + ':' + slot
  if (slotCache.has(key)) return slotCache.get(key)
  const img = await loadImage(sheetDataUrl)
  const pxPerIn = img.naturalWidth / 8.5
  const c = document.createElement('canvas')
  c.width = img.naturalWidth; c.height = Math.round(CHECK_H * pxPerIn)
  c.getContext('2d').drawImage(img, 0, Math.round((slot - 1) * CHECK_H * pxPerIn), c.width, c.height, 0, 0, c.width, c.height)
  const out = c.toDataURL('image/jpeg', 0.88)
  slotCache.set(key, out)
  return out
}

// Plain-paper test: outlines where each field lands, with sample text. Hold it
// behind a blank check against a window (or light) and adjust the nudge.
export async function buildAlignmentTestPdf(settings = {}) {
  const { jsPDF } = await import('jspdf')
  const doc = new jsPDF({ unit: 'in', format: 'letter', orientation: 'portrait' })
  const ox = Number(settings.offsetX) || 0, oy = Number(settings.offsetY) || 0
  for (let slot = 0; slot < CHECK_SLOTS; slot++) drawAlignmentSlot(doc, { x: ox, y: oy + slot * CHECK_H })
  doc.setTextColor(60); doc.setFontSize(8.5)
  const notes = [
    'CHECK ALIGNMENT TEST - print on PLAIN paper at 100% / "Actual size" (not "Fit to page").',
    'Lay it on a blank check sheet against a window: the red dashed boxes should match the 3 green check borders, and the',
    'red bank-line box should sit in the white strip under each check. If all are off by the same amount, change the nudge in',
    `Finance > Checks > Print settings. Current nudge: right ${ox.toFixed(2)} in, down ${oy.toFixed(2)} in.`,
  ]
  notes.forEach((t, i) => doc.text(t, 0.4, 10.62 + i * 0.12))
  doc.setProperties({ title: 'Check alignment test' })
  return doc
}

function drawAlignmentSlot(doc, o) {
  const P = CHECK_POS
  doc.setDrawColor(200, 0, 0); doc.setLineWidth(0.01)
  doc.setLineDashPattern([0.05, 0.04], 0)
  doc.roundedRect(0.15 + o.x, 0.05 + o.y, 8.2, 2.92, 0.08, 0.08)
  doc.rect(0.3 + o.x, MICR_BOTTOM - MICR_H - 0.05 + o.y, 7.9, MICR_H + 0.1)
  doc.setLineDashPattern([], 0)
  const mark = (x, y, w, label) => {
    doc.setDrawColor(200, 0, 0)
    doc.line(x + o.x, y + 0.03 + o.y, x + w + o.x, y + 0.03 + o.y)
    doc.setTextColor(200, 0, 0); doc.setFontSize(6)
    doc.text(label, x + o.x, y + 0.13 + o.y)
  }
  mark(P.date.x, P.date.y, 1.1, 'DATE')
  mark(P.payee.x, P.payee.y, P.payee.maxW, 'PAY TO THE ORDER OF')
  mark(P.amount.x, P.amount.y, P.amount.maxW, 'AMOUNT')
  mark(P.words.x, P.words.y, P.words.endX - P.words.x, 'AMOUNT IN WORDS')
  mark(P.memo.x, P.memo.y, P.memo.maxW, 'MEMO')
  doc.setDrawColor(200, 0, 0)
  doc.rect(P.signature.x + o.x, P.signature.y + o.y, P.signature.w, P.signature.h)
  doc.text('SIGNATURE AREA', P.signature.x + 0.05 + o.x, P.signature.y + 0.12 + o.y)
  doc.text('BANK (MICR) LINE', 0.35 + o.x, MICR_BOTTOM - MICR_H - 0.08 + o.y)
  drawCheckFace(doc, { check_date: new Date().toLocaleDateString('en-CA'), payee: 'SAMPLE VENDOR NAME', amount: 1234.56, memo: 'INVOICE# TEST' }, null, o)
  doc.setTextColor(0)
}

// Opens the PDF in a tab opened beforehand (pop-up blockers allow only tabs opened
// during the click). Falls back to a download.
export function showPdf(doc, tab, filename) {
  if (tab && !tab.closed) {
    const url = URL.createObjectURL(doc.output('blob'))
    tab.location.href = url
    setTimeout(() => URL.revokeObjectURL(url), 10 * 60 * 1000)
    return true
  }
  doc.save(filename)
  return false
}

export function openPendingTab(title) {
  const tab = window.open('', '_blank')
  if (tab) {
    try {
      tab.document.title = title
      tab.document.body.style.cssText = 'margin:0;font:16px system-ui,sans-serif;color:#444'
      tab.document.body.innerHTML = '<p style="padding:32px">Preparing check…</p>'
    } catch { /* stays blank until the PDF loads */ }
  }
  return tab
}

// Signature photo/scan → transparent PNG cropped to the ink. Near-white paper
// becomes transparent so the check's coloured background shows through.
export async function prepareSignatureImage(file) {
  if (!file || !/^image\/(png|jpeg|webp|gif)$/.test(file.type)) throw new Error('Choose a PNG or JPG picture of the signature.')
  if (file.size > 10 * 1024 * 1024) throw new Error('That picture is larger than 10 MB.')
  const src = await new Promise((resolve, reject) => {
    const fr = new FileReader()
    fr.onload = () => resolve(fr.result)
    fr.onerror = () => reject(new Error('That file could not be read.'))
    fr.readAsDataURL(file)
  })
  const img = await loadImage(src).catch(() => { throw new Error('That file could not be read as a picture.') })
  const scale = Math.min(1, 1600 / Math.max(img.naturalWidth, img.naturalHeight))
  const w = Math.max(1, Math.round(img.naturalWidth * scale)), h = Math.max(1, Math.round(img.naturalHeight * scale))
  const canvas = document.createElement('canvas')
  canvas.width = w; canvas.height = h
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  ctx.drawImage(img, 0, 0, w, h)
  const data = ctx.getImageData(0, 0, w, h)
  const px = data.data
  // Paper brightness = a bright percentile, so a greyish phone photo still clears.
  const lum = new Uint8Array(w * h)
  const hist = new Uint32Array(256)
  for (let i = 0, p = 0; i < px.length; i += 4, p++) {
    const l = px[i + 3] < 20 ? 255 : Math.round(0.299 * px[i] + 0.587 * px[i + 1] + 0.114 * px[i + 2])
    lum[p] = l; hist[l]++
  }
  let acc = 0, paper = 255
  for (let l = 255; l >= 0; l--) { acc += hist[l]; if (acc >= w * h * 0.5) { paper = l; break } }
  const clear = paper - 25, solid = paper - 90
  let minX = w, minY = h, maxX = -1, maxY = -1
  for (let p = 0; p < w * h; p++) {
    const l = lum[p]
    let a = l >= clear ? 0 : l <= solid ? 255 : Math.round(255 * (clear - l) / (clear - solid))
    a = Math.min(a, px[p * 4 + 3])
    px[p * 4 + 3] = a
    if (a > 40) {
      const x = p % w, y = (p - x) / w
      if (x < minX) minX = x; if (x > maxX) maxX = x
      if (y < minY) minY = y; if (y > maxY) maxY = y
    }
  }
  if (maxX < 0) throw new Error('No signature found in that picture — use dark ink on white paper.')
  ctx.putImageData(data, 0, 0)
  const pad = 6
  const cx = Math.max(0, minX - pad), cy = Math.max(0, minY - pad)
  const cw = Math.min(w, maxX + pad + 1) - cx, ch = Math.min(h, maxY + pad + 1) - cy
  const out = document.createElement('canvas')
  out.width = cw; out.height = ch
  out.getContext('2d').drawImage(canvas, cx, cy, cw, ch, 0, 0, cw, ch)
  const dataUrl = out.toDataURL('image/png')
  if (dataUrl.length > 2.6 * 1024 * 1024) throw new Error('That signature picture is too large — crop it closer to the signature.')
  return { dataUrl, width: cw, height: ch }
}
