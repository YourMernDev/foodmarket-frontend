import { useState } from 'react'
import InventoryAccountingPanel from './InventoryAccountingPanel.jsx'
import RequisitionAccountingTab from './RequisitionAccountingTab.jsx'
import OnlineOrderPrices from './OnlineOrderPrices.jsx'

// Top-level "Accounting" section. Two technically-separate subsections:
// Inventory Accounting (existing placeholder, relocated here unchanged — see
// InventoryAccountingPanel.jsx) and Requisitions Accounting (the new charge
// rules / draft / review / approve / post / adjust feature). They share only
// this navigation shell — no shared state, data, or API calls.
export default function AccountingTab({ config, dept, session, access, toast, deepLinkAccountingId, onDeepLinkConsumed }) {
  const canViewInventoryAccounting = access.has('inventory.view')
  const canViewRequisitionsAccounting = access.has('requisitionsAccounting.view')
  const canViewOrderPrices = access.has('onlineOrders.viewItemPrice') || access.has('onlineOrders.viewTotal') || access.has('*')

  const subTabs = [
    canViewInventoryAccounting && { id: 'inventory', label: 'Inventory Accounting' },
    canViewRequisitionsAccounting && { id: 'requisitions', label: 'Requisitions Accounting' },
    canViewOrderPrices && { id: 'online', label: 'Online Orders' },
  ].filter(Boolean)

  const [sub, setSub] = useState(() => (deepLinkAccountingId && canViewRequisitionsAccounting) ? 'requisitions' : (subTabs[0]?.id || 'inventory'))

  if (!subTabs.length) {
    return (
      <div className="empty-state">
        <div className="empty-title">No access</div>
        <div className="empty-sub">You don't have access to any Accounting subsection.</div>
      </div>
    )
  }

  return (
    <div>
      <div className="req-toolbar">
        <div className="layout-toggle">
          {subTabs.map(t => (
            <button key={t.id} className={`layout-btn ${sub === t.id ? 'active' : ''}`} onClick={() => setSub(t.id)}>{t.label}</button>
          ))}
        </div>
      </div>

      {sub === 'online' && canViewOrderPrices && <OnlineOrderPrices token={session?.token} access={access} />}
      {sub === 'inventory' && canViewInventoryAccounting && <InventoryAccountingPanel />}
      {sub === 'requisitions' && canViewRequisitionsAccounting && (
        <RequisitionAccountingTab
          config={config} dept={dept} session={session} access={access} toast={toast}
          deepLinkAccountingId={deepLinkAccountingId}
          onDeepLinkConsumed={onDeepLinkConsumed}
        />
      )}
    </div>
  )
}
