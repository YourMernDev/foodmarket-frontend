// Grouping and filtering of Daily Return entries by vendor (Manager Report).

export const ALL_VENDORS = 'all'
// Entries nobody has assigned a vendor to yet share this pseudo-key.
export const NO_VENDOR = '__none__'

export const vendorKey = entry => entry.vendor_name || NO_VENDOR
export const vendorLabel = key => (key === NO_VENDOR ? 'No vendor assigned' : key)

export function filterByVendor(entries, key) {
  return key === ALL_VENDORS ? entries : entries.filter(entry => vendorKey(entry) === key)
}

// One row per vendor — entry count, total quantity and total loss. Biggest loss
// first; "No vendor assigned" always last.
export function summarizeByVendor(entries) {
  const byKey = new Map()
  for (const entry of entries) {
    const key = vendorKey(entry)
    const row = byKey.get(key) || { key, label: vendorLabel(key), entries: 0, qty: 0, cost: 0 }
    row.entries += 1
    row.qty += Number(entry.quantity || 0)
    row.cost += Number(entry.total_cost || 0)
    byKey.set(key, row)
  }
  return [...byKey.values()].sort((a, b) =>
    (a.key === NO_VENDOR) - (b.key === NO_VENDOR) || b.cost - a.cost || a.label.localeCompare(b.label))
}
