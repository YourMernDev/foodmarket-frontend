// Relocated verbatim from InventoryTab.jsx's internal "Accounting" sub-tab —
// same placeholder content, same classes, no logic/behavior change. Only its
// navigation placement moved (now under Accounting → Inventory Accounting).
export default function InventoryAccountingPanel() {
  return (
    <section className="inv-panel">
      <div className="inv-panel-head"><h3>Accounting</h3></div>
      <div className="inv-alert">
        This section is just getting started — we'll add accounting features here as we go.
      </div>
    </section>
  )
}
