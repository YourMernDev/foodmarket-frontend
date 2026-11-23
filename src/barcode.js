// Barcode parsing for grocery and variable-weight items (meat, deli, produce)
//
// Variable-weight barcodes come in two formats:
//
//   EAN-13 (13 digits):  0 2  IIIII  PPPPP  C
//                        └┬┘  └─┬─┘  └─┬─┘  └─ check digit
//                      prefix  PLU    price (5 digits)
//
//   UPC-A  (12 digits):  2  IIIII  PPPPP  C
//                        │  └─┬─┘  └─┬─┘  └─ check digit
//                    prefix  PLU    price (5 digits)
//
//   Prefixes:
//     EAN-13: '02' or '04'
//     UPC-A:  '2'  or '4'
//
//   Price is embedded in cents: 01299 → $12.99
//
// Grocery barcodes: full raw barcode matched against WooCommerce product SKU.

import { useEffect, useRef } from 'react'

export const VARIABLE_PREFIXES_EAN = ['02', '04']   // 13-digit EAN-13
export const VARIABLE_PREFIXES_UPC = ['2', '4']     // 12-digit UPC-A

export function isVariablePrefix(prefix) {
  return VARIABLE_PREFIXES_EAN.includes(prefix) || VARIABLE_PREFIXES_UPC.includes(prefix)
}

// Returns true if a SKU is a 5-digit meat / deli / produce PLU code
export function isMeatSku(sku) {
  return /^\d{5}$/.test((sku || '').trim())
}

export function parseBarcode(raw) {
  const code = raw.trim().replace(/\s/g, '')
  if (!code) return null

  // EAN-13 variable weight: 13 digits, starts with '02' or '04'
  if (code.length === 13 && VARIABLE_PREFIXES_EAN.includes(code.substring(0, 2))) {
    const itemCode = code.substring(2, 7)       // positions 2–6: 5-digit PLU
    const priceRaw = code.substring(7, 12)      // positions 7–11: 5-digit price
    const price    = parseInt(priceRaw, 10) / 100
    return {
      type: 'meat',
      raw: code,
      prefix: code.substring(0, 2),
      itemCode,
      price: price > 0 ? price : null,
      weight: null,
      matchKey: itemCode,
      priceVariant: 'ean13',
    }
  }

  // UPC-A variable weight: 12 digits, starts with '2' or '4'
  if (code.length === 12 && VARIABLE_PREFIXES_UPC.includes(code[0])) {
    const itemCode = code.substring(1, 6)       // positions 1–5: 5-digit PLU
    const priceRaw = code.substring(6, 11)      // positions 6–10: 5-digit price
    const price    = parseInt(priceRaw, 10) / 100
    return {
      type: 'meat',
      raw: code,
      prefix: code[0],
      itemCode,
      price: price > 0 ? price : null,
      weight: null,
      matchKey: itemCode,
      priceVariant: 'upca',
    }
  }

  // Grocery / standard barcode — match by full SKU
  return {
    type: 'grocery',
    raw: code,
    prefix: null,
    itemCode: code,
    price: null,
    weight: null,
    matchKey: code,
  }
}

// Build every identifier that may legitimately represent a catalog product.
// Markt POS can put a complete scale-label template in the item-code field
// (for example 02 + PLU + zero price + check digit), while the scanner sends a
// newly printed label with the same PLU and a different embedded price.
export function getBarcodeAliases(...values) {
  const aliases = new Set()

  values.forEach(value => {
    const code = String(value || '').trim().replace(/\s/g, '')
    if (!code) return
    aliases.add(code)

    const parsed = parseBarcode(code)
    if (parsed?.type === 'meat' && parsed.itemCode) aliases.add(parsed.itemCode)

    // Markt POS also represents store PLUs as zero-padded UPC values:
    // 0000000211033 -> prefix 2 + PLU 11033. These identify the same product
    // as a printed scale label such as 211033013985.
    const paddedPosPlu = code.match(/^0{7}[24](\d{5})$/)
    if (paddedPosPlu) aliases.add(paddedPosPlu[1])

    // Accept the compact POS forms too: 2 + PLU or 02/04 + PLU.
    const compactPosPlu = code.match(/^(?:[24]|0[24])(\d{5})$/)
    if (compactPosPlu) aliases.add(compactPosPlu[1])
  })

  return Array.from(aliases)
}

// ── Requisitions barcode resolver — client-side advisory helpers ────────────
// These mirror the backend's canonicalization/check-digit logic for instant
// UI feedback only. The backend (staff-api/index.php: canonicalUpc13,
// isValidUpcEanCheckDigit) is the authoritative source for both — a scan is
// never accepted or rejected on the frontend's say-so alone.

export function digitsOnly(raw) {
  return String(raw || '').replace(/\D+/g, '')
}

// Restores a missing leading zero so a 12-digit UPC-A can be validated as
// its canonical 13-digit EAN-13 form. Mirrors canonicalUpc13() in index.php.
export function canonicalizeUpc12To13(raw) {
  const digits = digitsOnly(raw)
  if (digits.length === 13) return digits
  if (digits.length === 12) return '0' + digits
  return null
}

// Standard EAN-13 check digit (mod 10) on a canonical 13-digit string.
// Mirrors isValidUpcEanCheckDigit() in index.php. Returns null when not
// applicable (not a clean 13-digit numeric string).
export function isValidCheckDigit(canonical13) {
  if (!canonical13 || canonical13.length !== 13 || !/^\d{13}$/.test(canonical13)) return null
  const digits = canonical13.split('').map(Number)
  const checkDigit = digits.pop()
  let sum = 0
  digits.forEach((d, i) => {
    const position = i + 1 // 1-indexed from the left
    sum += position % 2 === 1 ? d : d * 3
  })
  const expected = (10 - (sum % 10)) % 10
  return expected === checkDigit
}

// ── UPC-E expansion ──────────────────────────────────────────────────────────
// UPC-E is a "zero-suppressed" 6-digit compression of a UPC-A that always has
// a 0 in a specific position. Decoders commonly hand back the 6-digit core,
// or the full 8-digit form (system digit + 6 digits + check digit) — this
// accepts either, plus the 7-digit (no check digit) form, and always returns
// a proper 12-digit UPC-A string. Standard GS1 expansion table; never
// converts to a number, so no leading zeroes are ever lost.
export function expandUpcEToUpcA(raw) {
  const digits = digitsOnly(raw)
  let system = '0'
  let core = null
  if (digits.length === 6) {
    core = digits
  } else if (digits.length === 7) {
    system = digits[0]
    core = digits.slice(1)
  } else if (digits.length === 8) {
    system = digits[0]
    core = digits.slice(1, 7)
    // trailing digit is the check digit — recomputed below, not trusted as-is
  } else {
    return null
  }
  if (!/^\d{6}$/.test(core) || (system !== '0' && system !== '1')) return null

  const d = core.split('')
  let payload // 11 digits: system + 10
  const lastDigit = d[5]
  if (lastDigit === '0' || lastDigit === '1' || lastDigit === '2') {
    payload = system + d[0] + d[1] + lastDigit + '0000' + d[2] + d[3] + d[4]
  } else if (lastDigit === '3') {
    payload = system + d[0] + d[1] + d[2] + '00000' + d[3] + d[4]
  } else if (lastDigit === '4') {
    payload = system + d[0] + d[1] + d[2] + d[3] + '00000' + d[4]
  } else {
    payload = system + d[0] + d[1] + d[2] + d[3] + d[4] + '0000' + lastDigit
  }
  // Standard UPC-A check digit: 3x odd positions (1-indexed) + even positions.
  let sum = 0
  payload.split('').forEach((ch, i) => { sum += (i % 2 === 0) ? Number(ch) * 3 : Number(ch) })
  const check = (10 - (sum % 10)) % 10
  return payload + String(check)
}

export function matchBarcodeToItem(parsed, lineItems) {
  if (!parsed || !lineItems?.length) return null

  for (let i = 0; i < lineItems.length; i++) {
    const item = lineItems[i]
    const sku = (item.sku || '').trim()
    if (!sku) continue

    if (parsed.type === 'meat') {
      // Only match against items with a 5-digit PLU/meat SKU
      if (!isMeatSku(sku)) continue
      if (sku === parsed.itemCode) return { item, index: i, matchType: 'exact' }
    } else {
      // Standard barcodes and fixed-price PLUs match their full SKU. A bare
      // 5-digit PLU is valid for quantity products; only a printed 2/4-prefix
      // label should trigger variable-weight behavior.
      if (sku === parsed.raw) return { item, index: i, matchType: 'exact' }
      // Strip leading zeros on both sides for tolerant matching
      if (sku.replace(/^0+/, '') === parsed.raw.replace(/^0+/, '')) {
        return { item, index: i, matchType: 'exact' }
      }
    }
  }

  return null
}

// ── Shared hardware/keyboard-wedge scanner listener ─────────────────────────
// Handheld USB/Bluetooth scanners behave like a keyboard: they "type" digits
// fast and end with Enter. This buffers keydown events into a code the same
// way everywhere it's used, instead of each module re-implementing its own
// buffer/timeout — was previously copy-pasted in Requisitions and (twice) in
// Online Orders. Purely a decode/capture concern: it hands the flushed code
// to `onScan` and does nothing else — no business logic here.
//
// `focusRef` (optional): if the keydown event's target is an <input>/<textarea>
// other than this ref, the event is ignored (so scanning doesn't steal
// keystrokes from an unrelated text field). Pass null to accept from any
// non-form target.
// `enabled`: pass false to fully suppress the listener (e.g. while a modal
// with its own input is open) without unmounting the effect.
export function useHardwareScanBuffer({ enabled = true, focusRef = null, onScan, minLength = 4, idleMs = 200 }) {
  const bufferRef = useRef('')
  const timerRef = useRef(null)
  const onScanRef = useRef(onScan)
  onScanRef.current = onScan

  useEffect(() => {
    if (!enabled) return
    function onKeyDown(e) {
      if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA') {
        if (focusRef && e.target !== focusRef.current) return
        if (!focusRef) return
      }
      if (e.key === 'Enter') {
        e.preventDefault()
        const code = bufferRef.current.trim()
        bufferRef.current = ''
        if (code.length >= minLength) onScanRef.current(code)
        return
      }
      if (e.key.length === 1) {
        bufferRef.current += e.key
        clearTimeout(timerRef.current)
        timerRef.current = setTimeout(() => { bufferRef.current = '' }, idleMs)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => { window.removeEventListener('keydown', onKeyDown); clearTimeout(timerRef.current) }
  }, [enabled, focusRef])
}
