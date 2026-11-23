// Single source of truth for every selectable unit in the app — the Item
// Catalog editor (SettingsTab) and the Request Cart (NewRequestTab) both
// import from here rather than keeping their own copies. Units are grouped
// because only units within the same group can be converted between each
// other (see convertUnitValue) — a "case" and a "lb" are never interchangeable.
export const UNIT_GROUPS = {
  weight: ['lb', 'oz', 'g', 'kg'],
  volume: ['ml', 'l'],
  quantity: ['each', 'pcs', 'pack', 'box', 'case', 'bag', 'tray', 'bucket', 'roll', 'bottle', 'container'],
}

export const CATALOG_UNITS = [...UNIT_GROUPS.weight, ...UNIT_GROUPS.volume, ...UNIT_GROUPS.quantity]

export const WEIGHT_UNITS = new Set(UNIT_GROUPS.weight)
export const VOLUME_UNITS = new Set(UNIT_GROUPS.volume)
export const QUANTITY_UNITS = new Set(UNIT_GROUPS.quantity)

// Display-only override — "l" is stored/compared lowercase like every other
// unit, but shown as "L" so it doesn't read as the digit 1.
const UNIT_DISPLAY_LABELS = { l: 'L' }
export function unitLabel(unit) {
  const normalized = String(unit || '').trim().toLowerCase()
  return UNIT_DISPLAY_LABELS[normalized] || normalized
}

export function getUnitGroup(unit) {
  const normalized = String(unit || '').trim().toLowerCase()
  if (WEIGHT_UNITS.has(normalized)) return 'weight'
  if (VOLUME_UNITS.has(normalized)) return 'volume'
  return 'quantity'
}

// Base-unit conversion factors: grams for weight, milliliters for volume.
// 1 kg = 2.2046226218 lb, 1 lb = 453.59237 g, 1 lb = 16 oz (28.349523125 g/oz).
const GRAMS_PER_UNIT = { g: 1, kg: 1000, lb: 453.59237, oz: 453.59237 / 16 }
// 1 L = 1000 ml.
const ML_PER_UNIT = { ml: 1, l: 1000 }

// Two units are only ever convertible when they fall in the same group, and
// packaging/quantity units (case, box, pack, pcs...) never convert against
// each other — there's no universal ratio between a "case" and a "box".
// Returns true/false rather than a number so callers can check compatibility
// before attempting convertUnitValue.
export function unitsConvertible(fromUnit, toUnit) {
  const groupA = getUnitGroup(fromUnit)
  const groupB = getUnitGroup(toUnit)
  return groupA === groupB && groupA !== 'quantity'
}

// Converts `value` from one unit to another. Returns null for cross-group
// pairs (case -> lb, pcs -> kg, box -> L, etc.) instead of guessing — those
// conversions don't exist and must never be invented.
export function convertUnitValue(value, fromUnit, toUnit) {
  const from = String(fromUnit || '').trim().toLowerCase()
  const to = String(toUnit || '').trim().toLowerCase()
  const num = Number(value)
  if (!Number.isFinite(num)) return null
  if (from === to) return num
  if (GRAMS_PER_UNIT[from] != null && GRAMS_PER_UNIT[to] != null) {
    return (num * GRAMS_PER_UNIT[from]) / GRAMS_PER_UNIT[to]
  }
  if (ML_PER_UNIT[from] != null && ML_PER_UNIT[to] != null) {
    return (num * ML_PER_UNIT[from]) / ML_PER_UNIT[to]
  }
  return null
}

function firstStoredValue(...values) {
  return values.find(value => value !== undefined && value !== null && value !== '')
}

export function getCatalogUnit(item) {
  return String(item?.unit || '').trim().toLowerCase() || 'lb'
}

export function getCatalogUnitPrice(item) {
  const unit = getCatalogUnit(item)
  const legacyPrice = WEIGHT_UNITS.has(unit)
    ? firstStoredValue(item?.pricePerLb, item?.price_per_lb, item?.price)
    : firstStoredValue(item?.price, item?.pricePerLb, item?.price_per_lb)
  const value = firstStoredValue(item?.unit_price, legacyPrice)
  return value === undefined ? null : Number(value)
}

export function getCatalogFulfillmentType(item) {
  const stored = item?.fulfillment_type || item?.fulfillmentType
  if (stored === 'weight' || stored === 'quantity') return stored
  if (item?.weight_based === true) return 'weight'
  return WEIGHT_UNITS.has(getCatalogUnit(item)) ? 'weight' : 'quantity'
}

export function normalizeCatalogItem(item = {}) {
  const unit = getCatalogUnit(item)
  const unitPrice = getCatalogUnitPrice({ ...item, unit })
  const fulfillmentType = getCatalogFulfillmentType({ ...item, unit })

  return {
    ...item,
    unit,
    unit_price: Number.isFinite(unitPrice) ? unitPrice : null,
    fulfillment_type: fulfillmentType,
    // Retain this compatibility flag while historical requisitions still use it.
    weight_based: fulfillmentType === 'weight',
  }
}

export function normalizeCatalog(items = []) {
  return items.map(normalizeCatalogItem)
}

export function unitPriceLabel(unit) {
  return `Price per ${getCatalogUnit({ unit })}`
}
