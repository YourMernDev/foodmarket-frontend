// Voucher display customization — shared by the PDF generator (buildVoucherPDF)
// and the Customize Voucher editor preview, so both always agree on which
// elements appear and what text they show.
//
// A layout is  { hidden, specialText, manual?, boxes?, custom? }.
//   hidden / specialText — which elements draw, and the Special Instructions text.
//   custom               — OPTIONAL custom text / image elements (see "Custom elements" below); their
//                          ids also appear in hidden / boxes like any standard element's key.
//   manual + boxes       — OPTIONAL free-form positions {key: {x, y, w, h, z}} in inches
//                          on the 8.5 x 5.5 in voucher. Absent (every voucher created
//                          before free-form editing) = the automatic layout, unchanged.
//
// This is DISPLAY-ONLY. Hiding an element never touches the stored voucher
// (expiration still enforced, organization still saved, recipient still linked);
// it only decides whether that element is drawn on the generated voucher.

export const RESTRICTION_LABEL = { unrestricted: 'Unrestricted', groceries: 'Groceries only', meat: 'Meat only', custom: 'Custom' }

export function voucherAmountDisplay(voucher) {
  if (voucher.original_amount === null || voucher.original_amount === undefined) return 'No Fixed Limit'
  return `$${parseFloat(voucher.original_amount).toFixed(2)}`
}

export function voucherRestrictionDisplay(voucher) {
  return voucher.purchase_restriction === 'custom'
    ? (voucher.restriction_note || 'Custom')
    : (RESTRICTION_LABEL[voucher.purchase_restriction] || 'Unrestricted')
}

// Every element the editor can show/hide, in sidebar order. Positions on the
// voucher are fixed (see buildVoucherPDF), so re-showing an element always puts
// it back at its default place.
export const VOUCHER_ELEMENTS = [
  { key: 'logo', label: 'Logo' },
  { key: 'title', label: 'Voucher Title' },
  { key: 'recipient', label: 'Recipient Identification' },
  { key: 'recipientId', label: 'Recipient ID' },
  { key: 'voucherNumber', label: 'Voucher Number' },
  { key: 'issueDate', label: 'Issue Date' },
  { key: 'amount', label: 'Authorized Amount' },
  { key: 'restriction', label: 'Purchase Restriction' },
  { key: 'expirationDate', label: 'Expiration Date' },
  { key: 'organization', label: 'Organization' },
  { key: 'divider', label: 'Divider Line', hint: 'The green line between the details and the QR / barcode area. Drag it, resize it, or make it horizontal.' },
  { key: 'qrCode', label: 'QR Code', hint: 'Includes the "Present this voucher" heading and QR verification text' },
  { key: 'barcode', label: 'Barcode' },
  { key: 'cashierMessage', label: 'Cashier Verification Message' },
  { key: 'footer', label: 'Footer' },
  // Not on the standard voucher. Its text is typed directly on the voucher in the
  // editor — it is never pulled from the voucher's internal Cashier Instructions /
  // POS account text, which stays app-only. Starts hidden, so the standard design
  // is unchanged until an administrator switches it on.
  { key: 'specialInstructions', label: 'Special Instructions', hint: 'A heading plus free text (several lines) near the bottom of the voucher. Type it directly on the voucher.', defaultHidden: true },
]

export const SPECIAL_TEXT_MAX = 300

// ── Custom elements (added by the administrator) ──────────────────────────────
// layout.custom = [definition, …]. A definition holds WHAT the element is; where it sits (x, y, w, h,
// z) lives in layout.boxes[id] and whether it shows in layout.hidden, exactly like the standard
// elements — so drag / resize / layering / hiding / saving all work the same way for both.
//   text : { id:'text_1',  type:'text',  text, dir:'ltr' (older designs may say 'auto'/'rtl'), align:'left'|'center'|'right', size (pt), bold, italic }
//   image: { id:'image_1', type:'image', imageId (voucher_images.id), name, ratio (width / height) }
// Custom elements only ever exist in a manual layout (they are placed freely, not reflowed).
export const CUSTOM_LIMITS = { text: 15, image: 8, textChars: 400, sizeMin: 6, sizeMax: 72, nameChars: 80 }
export const CUSTOM_TEXT_DIRS = ['auto', 'ltr', 'rtl']
export const CUSTOM_TEXT_ALIGNS = ['left', 'center', 'right']
export const CUSTOM_TEXT_DEFAULT_SIZE = 14

// One font stack used by the preview, print and the PDF's text pictures (English text; the last entry
// keeps emoji working if someone types one).
export const VOUCHER_FONT_STACK = '"Segoe UI", "Noto Sans", Roboto, Helvetica, Arial, "Apple Color Emoji", "Segoe UI Emoji", "Noto Color Emoji", sans-serif'

const CUSTOM_ID_RE = /^(text|image)_[0-9]{1,3}$/
export const isCustomId = id => typeof id === 'string' && CUSTOM_ID_RE.test(id)

// Keeps ordinary text (any letters, accents, emoji) but drops control characters, bidi OVERRIDE controls
// (used to spoof text) and the BOM. Line breaks are kept.
const isDroppedChar = cp => (cp <= 0x1F && cp !== 0x0A) || (cp >= 0x7F && cp <= 0x9F) || (cp >= 0x202A && cp <= 0x202E) || (cp >= 0x2066 && cp <= 0x2069) || cp === 0xFEFF
export function cleanCustomText(value, max = CUSTOM_LIMITS.textChars) {
  const chars = Array.from(String(value ?? "").replace(/\r\n?/g, "\n")).filter(ch => !isDroppedChar(ch.codePointAt(0)))
  return chars.slice(0, max).join("").replace(/\s+$/, "")
}

const clampNum = (v, lo, hi, fallback) => { const n = Number(v); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : fallback }

// Turns anything into a list of valid custom definitions (unknown fields dropped, ids unique, counts capped).
export function sanitizeCustomElements(raw) {
  if (!Array.isArray(raw)) return []
  const out = [], seen = new Set(), count = { text: 0, image: 0 }
  for (const c of raw) {
    if (!c || typeof c !== 'object' || !isCustomId(c.id) || seen.has(c.id)) continue
    const type = c.id.startsWith('text') ? 'text' : 'image'
    if (c.type !== type || count[type] >= CUSTOM_LIMITS[type]) continue
    if (type === 'text') {
      out.push({
        id: c.id, type, text: cleanCustomText(c.text),
        dir: CUSTOM_TEXT_DIRS.includes(c.dir) ? c.dir : 'auto',
        align: CUSTOM_TEXT_ALIGNS.includes(c.align) ? c.align : 'center',
        size: Math.round(clampNum(c.size, CUSTOM_LIMITS.sizeMin, CUSTOM_LIMITS.sizeMax, CUSTOM_TEXT_DEFAULT_SIZE) * 2) / 2,
        bold: Boolean(c.bold), italic: Boolean(c.italic),
      })
    } else {
      const imageId = Number.parseInt(c.imageId, 10)
      if (!Number.isFinite(imageId) || imageId <= 0) continue
      out.push({
        id: c.id, type, imageId,
        name: cleanCustomText(c.name, CUSTOM_LIMITS.nameChars).replace(/\n/g, ' ') || 'image',
        ratio: Math.round(clampNum(c.ratio, 0.05, 20, 1) * 10000) / 10000,
      })
    }
    seen.add(c.id); count[type]++
  }
  return out
}

// "Custom Text — Community Voucher" / "Custom Image — sponsor-logo.png"
export function customLabel(def) {
  if (def.type === 'image') return `Custom Image — ${def.name}`
  const first = (def.text || '').split('\n').find(l => l.trim()) || ''
  const shown = Array.from(first.trim()).slice(0, 28).join('')
  return `Custom Text — ${shown ? shown + (Array.from(first.trim()).length > 28 ? '…' : '') : '(empty)'}`
}

// The next free id of a type: text_1, text_2 … (never reuses an id that is still in the layout).
export function nextCustomId(layout, type) {
  const used = new Set((layout.custom || []).map(c => c.id))
  for (let n = 1; n < 1000; n++) if (!used.has(`${type}_${n}`)) return `${type}_${n}`
  return `${type}_999`
}

export function newCustomText(id) {
  return { id, type: 'text', text: '', dir: 'ltr', align: 'center', size: CUSTOM_TEXT_DEFAULT_SIZE, bold: false, italic: false }
}

// The printable canvas: the inner edge of the voucher's frame. Nothing can be
// placed outside it.
export const CANVAS = { x0: 0.125, y0: 0.125, x1: 8.375, y1: 5.375 }
const round3 = n => Math.round(n * 1000) / 1000

// Pulls a box fully inside the canvas (and gives it a minimum size — 0.01 in, so the divider can be a hairline).
// The real per-element minimums (QR, barcode, text…) are applied by the layout engine.
export function clampBox(box, min = 0.01) {
  const w = Math.min(Math.max(min, Number(box.w) || min), CANVAS.x1 - CANVAS.x0)
  const h = Math.min(Math.max(min, Number(box.h) || min), CANVAS.y1 - CANVAS.y0)
  const x = Math.min(Math.max(CANVAS.x0, Number(box.x) || 0), CANVAS.x1 - w)
  const y = Math.min(Math.max(CANVAS.y0, Number(box.y) || 0), CANVAS.y1 - h)
  const out = { x: round3(x), y: round3(y), w: round3(w), h: round3(h) }
  if (Number.isFinite(Number(box.z))) out.z = Math.min(99, Math.max(0, Math.round(Number(box.z))))
  return out
}

// layout = { hidden: [element keys not drawn], specialText: text for the optional
// Special Instructions element }. This is the "which components display" config
// each voucher carries — the same shape is stored with the voucher (layout_config).
export function defaultVoucherLayout() {
  return { hidden: VOUCHER_ELEMENTS.filter(el => el.defaultHidden).map(el => el.key), specialText: '' }
}

// Turns anything (a stored/parsed value, null, junk) into a valid layout — unknown
// keys dropped, text capped — so old vouchers with no saved design get the
// standard one.
export function sanitizeVoucherLayout(raw) {
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.hidden)) return defaultVoucherLayout()
  const custom = sanitizeCustomElements(raw.custom)
  const known = new Set([...VOUCHER_ELEMENTS.map(el => el.key), ...custom.map(c => c.id)])
  const hidden = [...new Set(raw.hidden.filter(k => known.has(k)))]
  const specialText = typeof raw.specialText === 'string' ? raw.specialText.replace(/\r\n?/g, '\n').slice(0, SPECIAL_TEXT_MAX) : ''
  const out = { hidden, specialText }
  if (custom.length) out.custom = custom
  if (raw.manual && raw.boxes && typeof raw.boxes === 'object') {
    const boxes = {}
    for (const key of known) {
      const b = raw.boxes[key]
      if (b && typeof b === 'object' && [b.x, b.y, b.w, b.h].every(v => Number.isFinite(Number(v)))) boxes[key] = clampBox(b)
    }
    if (Object.keys(boxes).length) { out.manual = true; out.boxes = boxes }
  }
  return out
}

export function isVoucherElementVisible(layout, key) {
  return !(layout || defaultVoucherLayout()).hidden.includes(key)
}

export function toggleVoucherElement(layout, key) {
  const hidden = layout.hidden.includes(key) ? layout.hidden.filter(k => k !== key) : [...layout.hidden, key]
  return { ...layout, hidden }
}

// Special Instructions is off unless an administrator switches it on. Switched on
// with text → heading + text. Switched on with NO text → heading + an empty box
// (an explicit choice, e.g. for hand-written notes); switched off → nothing.
export function voucherSpecialState(layout) {
  return {
    on: isVoucherElementVisible(layout, 'specialInstructions'),
    text: (layout?.specialText || '').replace(/\s+$/, ''),
  }
}

const canonBoxes = boxes => Object.keys(boxes || {}).sort().map(k => `${k}:${boxes[k].x},${boxes[k].y},${boxes[k].w},${boxes[k].h},${boxes[k].z ?? ''}`).join(';')

// Same design? (order of hidden keys and trailing whitespace in the text don't matter)
export function voucherLayoutsEqual(a, b) {
  const x = sanitizeVoucherLayout(a), y = sanitizeVoucherLayout(b)
  return x.hidden.length === y.hidden.length && x.hidden.every(k => y.hidden.includes(k))
    && x.specialText.replace(/\s+$/, '') === y.specialText.replace(/\s+$/, '')
    && Boolean(x.manual) === Boolean(y.manual)
    && canonBoxes(x.boxes) === canonBoxes(y.boxes)
    && JSON.stringify(x.custom || []) === JSON.stringify(y.custom || [])
}

export function isDefaultVoucherLayout(layout) {
  const def = defaultVoucherLayout().hidden
  return layout.hidden.length === def.length && def.every(k => layout.hidden.includes(k)) && !(layout.specialText || '').trim()
    && !layout.manual && !(layout.custom && layout.custom.length)
}

// Text for the recipient box. With the standard layout this is identical to the
// original voucher: name (+ "Reference: …" line), or the reference alone / "Not
// Provided" when there's no name. Recipient ID is the reference line.
export function voucherRecipientParts(voucher, show) {
  const ref = voucher.recipient_reference_number
  if (voucher.recipient_name) {
    const nameText = show('recipient') ? voucher.recipient_name : ''
    const refText = show('recipientId') && ref ? `Reference: ${ref}` : ''
    return { label: nameText || refText ? 'RECIPIENT' : null, nameText, refText }
  }
  const shown = show('recipient') || show('recipientId')
  return { label: shown ? 'RECIPIENT IDENTIFICATION' : null, nameText: shown ? (ref || 'Not Provided') : '', refText: '' }
}

export function voucherIssueDateDisplay(voucher) {
  return voucher.issue_date
    ? new Date(voucher.issue_date + 'T12:00:00').toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' })
    : new Date().toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' })
}

export function voucherExpirationDisplay(voucher) {
  return voucher.expiration_date
    ? new Date(voucher.expiration_date + 'T12:00:00').toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' })
    : 'No expiration'
}
