import { useCallback, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import MeatInvoices from './MeatInvoices.jsx'
import MeatCredits from './MeatCredits.jsx'
import SalesOrdersList from './SalesOrders.jsx'

// Inventory 2 (IFM Meats): the action selector plus whichever action is open.
// Switching actions is plain React state — no page reload. MeatInvoices stays
// mounted the whole time (just hidden while another action is open) so an
// unsaved invoice draft is kept, never auto-saved.

const MEAT_ACTIONS = [
  { id: 'orders', label: 'Purchase Orders', hint: 'Orders to vendors, and their invoices' },
  { id: 'invoice', label: 'New Meat Invoice', hint: 'Record a meat vendor invoice' },
  { id: 'credit', label: 'Credit Memo', hint: 'Meat vendor credit' },
  { id: 'other', label: 'Other', hint: 'Other meat inventory record' },
]

export default function MeatInventory({ session, config, toast, canCreate, canEdit }) {
  const [action, setAction] = useState('') // '' = nothing chosen yet
  const [invoiceDirty, setInvoiceDirty] = useState(false)
  const [creditDirty, setCreditDirty] = useState(false)
  const [creditOpened, setCreditOpened] = useState(false)
  const navigate = useNavigate()
  const [invoicesKey, setInvoicesKey] = useState(0)
  const openInvoiceForm = useCallback(() => setAction('invoice'), [])
  const drafts = { invoice: invoiceDirty, credit: creditDirty }

  function choose(id) {
    if (id === 'credit') setCreditOpened(true)
    setAction(id)
  }

  return (
    <div className="meat-actions-wrap">
      <section className="inv-panel meat-actions" aria-label="Meat inventory action">
        <div className="meat-actions-top">
          <div>
            <div className="inv-kicker">IFM Meats</div>
            <h3 className="meat-actions-title">Choose Action</h3>
            <p className="meat-actions-sub">
              {action ? 'Switch actions any time — nothing is saved until you press Save.' : 'Meat invoices, meat credits and other meat department records.'}
            </p>
          </div>
          {action && (
            <button type="button" className="meat-inv-link" onClick={() => setAction('')}>Close</button>
          )}
        </div>
        <div className="meat-actions-options">
          {MEAT_ACTIONS.map(a => (
            <button
              key={a.id}
              type="button"
              className={`meat-action ${action === a.id ? 'active' : ''}`}
              aria-pressed={action === a.id}
              onClick={() => choose(a.id)}
            >
              <strong>
                {a.label}
                {drafts[a.id] && action !== a.id && (
                  <span className="meat-action-draft" title="Unsaved changes are kept here until you save or clear them">Unsaved draft</span>
                )}
              </strong>
              <span>{a.hint}</span>
            </button>
          ))}
        </div>
      </section>

      {/* Mounted on first open, then only hidden, so a credit draft survives switching. */}
      {creditOpened && (
        <div hidden={action !== 'credit'}>
          <MeatCredits session={session} canCreate={canCreate} canEdit={canEdit} onDirtyChange={setCreditDirty} />
        </div>
      )}

      {action === 'orders' && (
        <section className="inv-panel">
          <div className="inv-panel-head"><h3>Purchase Orders</h3></div>
          <SalesOrdersList token={session?.token} config={config} toast={toast} canInvoice={canCreate} workspaceId="inventory2"
            onInvoiced={() => setInvoicesKey(key => key + 1)} onOpenRequest={id => navigate(`/requisitions?req=${id}`)} />
        </section>
      )}

      {action === 'other' && (
        <section className="inv-panel meat-action-panel">
          <div className="inv-panel-head"><h3>Other Meat Inventory Record</h3></div>
          <p className="meat-action-empty">Additional record types can be added here later.</p>
        </section>
      )}

      {/* Summary + history always visible except while Credit Memo / Other is open;
          hidden rather than unmounted so the invoice draft is preserved. */}
      <div hidden={['credit', 'other', 'orders'].includes(action)}>
        <MeatInvoices
          session={session}
          canCreate={canCreate}
          canEdit={canEdit}
          showForm={action === 'invoice'}
          onOpenForm={openInvoiceForm}
          onDirtyChange={setInvoiceDirty}
          refreshKey={invoicesKey}
        />
      </div>
    </div>
  )
}
