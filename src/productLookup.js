import { fetchInventoryProducts } from './api.js'
import { parseBarcode, getBarcodeAliases, digitsOnly, canonicalizeUpc12To13, expandUpcEToUpcA } from './barcode.js'
import { priceNum } from './signTemplates.js'

// ─── Inventory product lookup by barcode ─────────────────────────────────────
// Shared by Signs and Shelf Labels: a scanned code → the matching Inventory
// products (read only, GET /inventory/products), plus the product facts both
// screens print (size, per-lb, active sale).

export function todayISO() {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

export function cleanSize(v) {
  const s = String(v ?? '').trim()
  return !s || ['false', 'true', 'null', '0'].includes(s.toLowerCase()) ? '' : s
}

// Same rule Inventory/Online Orders use: explicit override wins, AUTO follows the
// server's computed answer (computeAutoPricing), or the POS scale flag before that exists.
export function isPerLb(p) {
  if (p.pricing_mode === 'WEIGHT_PER_LB') return true
  if (p.pricing_mode === 'FIXED') return false
  if (p.auto_weight_based !== null && p.auto_weight_based !== undefined) return Number(p.auto_weight_based) === 1
  return Number(p.is_scale_item) === 1
}

export function saleActive(p, today = todayISO()) {
  if (!priceNum(p.special_price)) return false
  if (p.special_start && String(p.special_start).slice(0, 10) > today) return false
  if (p.special_end && String(p.special_end).slice(0, 10) < today) return false
  return true
}

// Every equivalent form of a code: as scanned, 12↔13-digit UPC/EAN, expanded
// UPC-E, scale-label PLU (in-store 2/02 labels carry PLU + price), padded POS
// PLUs — then leading zeros stripped so 074312002110 == 0074312002110.
export function codeKeys(...values) {
  const keys = new Set()
  for (const v of values) {
    const raw = String(v ?? '').trim()
    if (!raw) continue
    const forms = new Set(getBarcodeAliases(raw))
    const digits = digitsOnly(raw)
    if (digits) forms.add(digits)
    const canon = canonicalizeUpc12To13(digits)
    if (canon) forms.add(canon)
    const upcE = [6, 7, 8].includes(digits.length) ? expandUpcEToUpcA(digits) : null
    if (upcE) forms.add(upcE)
    for (const f of forms) {
      keys.add(f.toLowerCase())
      const noZeros = f.replace(/^0+/, '')
      if (/^\d+$/.test(f) && noZeros.length >= 4) keys.add(noZeros)
    }
  }
  return keys
}

export function isExactMatch(p, code) {
  const want = codeKeys(code)
  // The server found it through a Markt POS mapped UPC (an alternate barcode
  // of this product) — that's the scanned item even though p.upc differs.
  if (p.matched_alias_upc && want.has(String(p.matched_alias_upc).trim().toLowerCase())) return true
  for (const k of codeKeys(p.upc, p.upc_digits, p.item_code, p.plu)) if (want.has(k)) return true
  return false
}

// Search terms for a scanned code: the code itself plus the forms Inventory
// search may need (scale-label PLU, expanded UPC-E).
export function lookupTerms(code) {
  const terms = new Set([String(code).trim()])
  const parsed = parseBarcode(String(code))
  if (parsed?.type === 'meat' && parsed.itemCode) terms.add(parsed.itemCode)
  const digits = digitsOnly(code)
  const upcE = [6, 7, 8].includes(digits.length) ? expandUpcEToUpcA(digits) : null
  if (upcE) terms.add(upcE)
  return [...terms].filter(Boolean)
}

// Code (or name) → { exact: products whose UPC/item code/PLU match, list: every
// search hit, ok: false when every request failed }.
export async function lookupProducts(token, code, limit = 10) {
  // posLookup: a barcode the mirror doesn't know yet (new product or mapped UPC
  // not synced) is asked of Markt POS live — the server only does it for
  // all-digit 8/12/13/14 codes with no local hit.
  const results = await Promise.all(lookupTerms(code).map(term => fetchInventoryProducts(token, { search: term, limit, posLookup: true }).catch(() => null)))
  const byId = new Map()
  results.forEach(r => (r?.ok ? r.products || [] : []).forEach(p => byId.set(p.id, p)))
  const list = [...byId.values()]
  return { ok: results.some(r => r?.ok), exact: list.filter(p => isExactMatch(p, code)), list }
}
