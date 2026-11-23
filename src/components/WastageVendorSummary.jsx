import DataTable from './DataTable.jsx'
import { formatMoney, formatQuantity } from '../format.js'
import { ALL_VENDORS } from '../wastageVendors.js'

const COLUMNS = [
  { id: 'vendor', label: 'Vendor', render: row => <strong>{row.label}</strong> },
  { id: 'entries', label: 'Entries', align: 'right', width: 100, render: row => row.entries },
  { id: 'qty', label: 'Qty', align: 'right', width: 100, render: row => formatQuantity(row.qty) },
  { id: 'cost', label: 'Total Loss', align: 'right', width: 140, render: row => <strong style={{ color: 'var(--danger)' }}>{formatMoney(row.cost)}</strong> },
]

// "Returns by Vendor" — one row per vendor for the period being viewed. Clicking a
// vendor filters the history below to it; clicking it again shows everyone.
// `rows` come from summarizeByVendor(); `selectedKey` is a vendor key or ALL_VENDORS.
export default function WastageVendorSummary({ rows, selectedKey, onSelect }) {
  return (
    <div className="wastage-vendor-summary">
      <div className="wastage-vendor-summary-head">
        <h3>Returns by Vendor</h3>
        <span>Click a vendor to filter the history below.</span>
      </div>
      <DataTable
        className="orv-fixed"
        columns={COLUMNS}
        rows={rows}
        rowKey="key"
        minWidth={0}
        totals={{
          entries: rows.reduce((t, r) => t + r.entries, 0),
          qty: formatQuantity(rows.reduce((t, r) => t + r.qty, 0)),
          cost: <strong>{formatMoney(rows.reduce((t, r) => t + r.cost, 0))}</strong>,
        }}
        totalsLabel="All vendors"
        selectedKey={selectedKey === ALL_VENDORS ? undefined : selectedKey}
        onRowClick={row => onSelect(row.key === selectedKey ? ALL_VENDORS : row.key)}
      />
    </div>
  )
}
