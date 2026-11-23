// Sibling to PricePopup.jsx — same cm-backdrop/cm-modal shell, but asks a
// classification question (Sold by Pound vs Sold by Quantity) instead of a
// price. Shown only when the backend resolver reports confirmation_required
// for weight_missing_price_conflict / fixed_scale_conflict / auto_inconclusive.
// The employee's choice is written back to the Requisitions-only
// requisition_product_settings table server-side (never inventory_products)
// by the caller re-invoking resolveRequisitionScan() with staff_decision set
// — this component only reports which button was pressed.
export default function PricingModeConfirmPopup({ itemName, conflictReason, onDecision, onCancel }) {
  const CONFLICT_HINT = {
    auto_inconclusive: 'This product appears to use a variable-weight barcode.',
    fixed_scale_conflict: 'This product is set to Sold by Quantity, but the scanned barcode looks like a variable-weight scale label.',
    weight_missing_price_conflict: 'This product is set to Sold by Pound, but the scanned barcode has no embedded price.',
  }

  return (
    <div className="cm-backdrop" onClick={onCancel}>
      <div className="cm-modal pmc-modal" onClick={e => e.stopPropagation()}>
        <div className="price-popup-title">Confirm Item Type</div>
        {itemName && <div className="price-popup-item">{itemName}</div>}
        <p className="pmc-message">
          {CONFLICT_HINT[conflictReason] || 'This product’s pricing type could not be determined automatically.'} How should it be processed?
        </p>
        <div className="pmc-choice-actions">
          <button type="button" className="pmc-btn-choice" onClick={() => onDecision('weight')}>
            <strong>Sold by Pound</strong>
            <small>Variable weight — price is calculated from the scanned label</small>
          </button>
          <button type="button" className="pmc-btn-choice" onClick={() => onDecision('quantity')}>
            <strong>Sold by Quantity</strong>
            <small>Fixed item — priced per unit</small>
          </button>
        </div>
        <div className="cm-actions">
          <button className="cm-btn-cancel" onClick={onCancel}>Cancel Scan</button>
        </div>
      </div>
    </div>
  )
}
