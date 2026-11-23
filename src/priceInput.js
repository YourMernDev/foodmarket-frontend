// Digits are cents: 1 -> 0.01, 1234 -> 12.34. A pasted 12.34 works too.
export function formatPriceInput(value) {
  const digits = String(value).replace(/[^0-9]/g, '').replace(/^0+(?=\d)/, '')
  if (!digits) return ''
  const padded = digits.padStart(3, '0')
  return `${padded.slice(0, -2)}.${padded.slice(-2)}`
}
