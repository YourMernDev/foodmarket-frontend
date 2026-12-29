// What each online order line came to once packed (Accounting → Online Orders).

// "2-3 lb" / "approx 1.5 lb" / "Special Tray 1 lb." in a line's selections → { min, max } pounds per tray.
export function trayRange(selections) {
  if (!selections?.length) return null
  for (const selection of selections) {
    const text = `${selection.label || ''} ${selection.value || ''}`
    const range = text.match(/(\d+\.?\d*)\s*[-–]\s*(\d+\.?\d*)\s*lb/i)
    if (range) return { min: parseFloat(range[1]), max: parseFloat(range[2]) }
    const approx = text.match(/approx\.?\s*(\d+\.?\d*)\s*lb/i)
    if (approx) return { min: parseFloat(approx[1]), max: parseFloat(approx[1]) }
    const fixed = text.match(/tray\D*?(\d+\.?\d*)\s*lbs?\b/i)
    if (fixed) return { min: parseFloat(fixed[1]), max: parseFloat(fixed[1]) }
  }
  return null
}

// Pounds a weight line asks for: trays × the tray's max, or the quantity itself.
export function weightPlan(item) {
  const quantity = parseFloat(item.quantity) || 0
  const price = parseFloat(item.price) || 0
  const tray = trayRange(item.selections)
  const trays = tray && quantity > 0 && Number.isInteger(quantity) ? quantity : 0
  const lbs = trays ? +(tray.max * trays).toFixed(2) : quantity
  return { trays, tray, lbs, perLb: trays ? price / tray.max : price, minLbs: trays ? tray.min * trays * 0.9 : quantity * 0.95, maxLbs: lbs * 1.15 }
}

export const isWeightLine = item => item.weight_based === true || (!String(item.sku || '').trim() && !!trayRange(item.selections))

export const orderLineKey = (item, index) => `${item.id || item.product_id || item.name}_${index}`

// { ordered, amount?, note?, detail?, more? } for one order line.
export function packedLine(item, index, { subStatus, checkedItems, packages, manualPrices }) {
  const key = orderLineKey(item, index)
  const quantity = parseFloat(item.quantity) || 0
  const ordered = (parseFloat(item.price) || 0) * quantity
  if (['pending', 'selected', 'completed'].includes(subStatus)) return { ordered, note: subStatus === 'pending' ? 'Out of stock' : 'Substituted' }
  if (isWeightLine(item)) {
    const trays = packages?.[key] || []
    if (!trays.length) return { ordered, note: 'Not packed yet' }
    if (trays.some(tray => !(Number(tray.price) > 0))) return { ordered, note: 'No price on a tray' }
    const weight = trays.reduce((sum, tray) => sum + (Number(tray.weight) || 0), 0)
    return {
      ordered,
      amount: trays.reduce((sum, tray) => sum + Number(tray.price), 0),
      detail: `${weight.toFixed(2)} lb · ${trays.length} ${trays.length === 1 ? 'tray' : 'trays'}`,
      more: weight < weightPlan(item).minLbs,
    }
  }
  if (!checkedItems.has(key)) return { ordered, note: 'Not packed yet' }
  return { ordered, amount: manualPrices?.[key] != null ? manualPrices[key] * Math.max(1, Math.round(quantity)) : ordered }
}

// Every line of an order, with the substitution state that applies to it.
export function packedRows(order, substitutions) {
  const fulfillment = order.fulfillment_data || {}
  const checkedItems = new Set(fulfillment.checked_items || [])
  return (order.line_items || []).map((item, index) => {
    const key = orderLineKey(item, index)
    const subs = substitutions.filter(sub => String(sub.order_id) === String(order.id) && sub.order_item_key === key)
    const sub = subs.find(s => s.status === 'selected') || subs.find(s => s.status === 'pending') || subs[0]
    return { key, name: item.name, ...packedLine(item, index, { subStatus: sub?.status, checkedItems, packages: fulfillment.packages, manualPrices: fulfillment.manual_prices }) }
  })
}

// Cutting choices from a tray line's selections ("Cut: 8 pieces"), without the tray-size option.
export function cutInstructions(selections) {
  return (selections || [])
    .filter(selection => !trayRange([selection]))
    .map(selection => {
      const value = String(selection.value || '').replace(/\s*\(\s*\+[^)]*\)/g, '').replace(/\b(\d+)\s*pcs?\b\.?/gi, '$1 pieces').trim()
      const label = String(selection.label || '').trim()
      if (!value) return ''
      return !label || /instruction|cut/i.test(label) ? value : `${label}: ${value}`
    })
    .filter(Boolean)
}
