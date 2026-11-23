// Shared display formatters.

export function formatMoney(value) {
  return `$${Number(value || 0).toFixed(2)}`
}

// Quantities come back from the API with trailing decimals ("12.000", "12.00").
// Whole numbers read as "12"; a genuinely fractional quantity (2.5 lb) keeps its
// decimals, minus any trailing zeros. Anything non-numeric shows as an em dash.
export function formatQuantity(value) {
  if (value === null || value === undefined || value === '') return '—'
  const n = Number(value)
  if (!Number.isFinite(n)) return '—'
  return String(Math.round(n * 1000) / 1000)
}
