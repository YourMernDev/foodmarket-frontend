import { useState, useRef } from 'react'
import { unitLabel } from '../catalog.js'
import { formatPriceInput } from '../priceInput.js'

export default function PricePopup({ item, price, weight, mode, optionalWeightAllowed, requireReason, onConfirm, onCancel }) {
  const [editPrice, setEditPrice] = useState(price?.toFixed(2) || '')
  const [optionalWeight, setOptionalWeight] = useState('')
  const [reason, setReason] = useState('')
  // Built-in keypad: tablets with a barcode scanner paired never show their own keyboard.
  const [keypadOpen, setKeypadOpen] = useState(false)
  // The filled-in price is replaced by the first key, not added to.
  const freshRef = useRef(true)
  function pressKey(key) {
    const current = freshRef.current ? '' : editPrice
    freshRef.current = false
    setEditPrice(key === 'clear' ? '' : formatPriceInput(key === 'back' ? editPrice.slice(0, -1) : current + key))
  }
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
            type="text"
            inputMode="none"
            aria-label="Price in dollars"
            className="price-popup-input"
            value={editPrice}
            onChange={e => { freshRef.current = false; setEditPrice(formatPriceInput(e.target.value)) }}
            onFocus={e => e.target.select()}
            onClick={() => setKeypadOpen(true)}
            onKeyDown={e => e.key === 'Enter' && canConfirm && onConfirm(p, optionalWeight ? parseFloat(optionalWeight) : null, reason.trim())}
            autoFocus
            placeholder="0.00"
          />
          <button type="button" className="price-popup-keys-toggle" aria-label={keypadOpen ? 'Hide keyboard' : 'Show keyboard'} aria-expanded={keypadOpen} onClick={() => setKeypadOpen(open => !open)}>⌨</button>
        </div>
        {keypadOpen && (
          <div className="price-popup-keypad">
            {['1', '2', '3', '4', '5', '6', '7', '8', '9', '00', '0', 'back'].map(key => (
              // preventDefault keeps the price box focused, so Enter still saves.
              <button key={key} type="button" aria-label={key === 'back' ? 'Delete' : key} onPointerDown={e => e.preventDefault()} onClick={() => pressKey(key)}>{key === 'back' ? '⌫' : key}</button>
            ))}
            <button type="button" className="price-popup-keypad-clear" onPointerDown={e => e.preventDefault()} onClick={() => pressKey('clear')}>Clear</button>
          </div>
        )}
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
