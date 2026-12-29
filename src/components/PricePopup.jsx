import { useState, useRef } from 'react'
import { unitLabel } from '../catalog.js'
import { formatPriceInput } from '../priceInput.js'

export default function PricePopup({ item, price, weight, mode, optionalWeightAllowed, requireReason, onConfirm, onCancel }) {
  const [editPrice, setEditPrice] = useState(price?.toFixed(2) || '')
  const [optionalWeight, setOptionalWeight] = useState('')
  const [reason, setReason] = useState('')
  const inputRef = useRef(null)
  // item.price is the requested unit's own per-unit price (e.g. $/kg if the
  // request line was overridden to kg), not always $/lb — the weight this
  // computes is already in that same unit, so it must be labeled with it.
  const pricePerUnit = parseFloat(item?.price) || 0
  const p = parseFloat(editPrice) || 0
  const calcWeight = pricePerUnit > 0 ? +(p / pricePerUnit).toFixed(3) : null
  const title = mode === 'manual' ? 'Enter Price' : mode === 'edit' ? 'Edit Price' : 'Confirm Item'
  const reasonOk = !requireReason || reason.trim() !== ''
  const canConfirm = p > 0 && reasonOk

  return (
    <div className="cm-backdrop" onClick={onCancel}>
      <div className="cm-modal price-popup" onClick={e => e.stopPropagation()}>
        <div className="price-popup-title">{title}</div>
        <div className="price-popup-item">{item?.name}</div>
        {calcWeight > 0 && <div className="price-popup-weight">{calcWeight.toFixed(3)} {unitLabel(item?.unit || 'lb')}</div>}
        <div className="price-popup-input-row">
          <span className="price-popup-dollar">$</span>
          <input
            ref={inputRef}
            type="text"
            inputMode="numeric"
            aria-label="Price in dollars"
            className="price-popup-input"
            value={editPrice}
            onChange={e => setEditPrice(formatPriceInput(e.target.value))}
            onFocus={e => e.target.select()}
            onKeyDown={e => e.key === 'Enter' && canConfirm && onConfirm(p, optionalWeight ? parseFloat(optionalWeight) : null, reason.trim())}
            autoFocus
            placeholder="0.00"
          />
        </div>
        {optionalWeightAllowed && (
          <label className="price-popup-optional-weight" style={{ display: 'block', marginTop: 8, fontSize: 12 }}>
            Physical weight (optional, lb) — for reference only, does not affect quantity
            <input
              type="number"
              className="form-select"
              value={optionalWeight}
              onChange={e => setOptionalWeight(e.target.value)}
              step="0.01"
              min="0"
              placeholder="e.g. 18.5"
            />
          </label>
        )}
        {requireReason && (
          <label className="price-popup-reason" style={{ display: 'block', marginTop: 8, fontSize: 12 }}>
            Reason (required)
            <input
              type="text"
              className="form-select"
              value={reason}
              onChange={e => setReason(e.target.value)}
              placeholder="e.g. Supplier invoice price — catalog price not configured"
            />
          </label>
        )}
        <div className="cm-actions">
          <button className="cm-btn-cancel" onClick={onCancel}>Cancel</button>
          <button className="cm-btn-confirm" onClick={() => canConfirm && onConfirm(p, optionalWeight ? parseFloat(optionalWeight) : null, reason.trim())} disabled={!canConfirm}>
            {mode === 'confirm' ? 'Confirm & Complete' : 'Save Price'}
          </button>
        </div>
      </div>
    </div>
  )
}
