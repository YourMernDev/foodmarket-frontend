import { useState, useEffect, useRef } from 'react'
import { MAP_LAYERS } from '../mapLayers.js'

// The Layers menu: tick a category on or off. Hiding a layer only hides it on screen — nothing is deleted.
export default function MapLayers({ layers, counts = {}, onToggle, onReset }) {
  const [open, setOpen] = useState(false)
  const box = useRef(null)
  useEffect(() => {
    if (!open) return undefined
    const away = e => { if (box.current && !box.current.contains(e.target)) setOpen(false) }
    const esc = e => { if (e.key === 'Escape') setOpen(false) }
    document.addEventListener('pointerdown', away); document.addEventListener('keydown', esc)
    return () => { document.removeEventListener('pointerdown', away); document.removeEventListener('keydown', esc) }
  }, [open])
  return (
    <div className="sm-menu" ref={box}>
      <button type="button" className={`sm-btn${open ? ' on' : ''}`} aria-haspopup="true" aria-expanded={open} onClick={() => setOpen(o => !o)}>
        Layers <span className="sm-badge">{layers.length}/{MAP_LAYERS.length}</span>
      </button>
      {open && (
        <div className="sm-menu-pop" role="menu" aria-label="Map layers">
          {MAP_LAYERS.map(l => (
            <label key={l.id} className="sm-menu-row" role="menuitemcheckbox" aria-checked={layers.includes(l.id)}>
              <input type="checkbox" checked={layers.includes(l.id)} onChange={() => onToggle(l.id)} />
              <span>{l.label}</span>
              <em>{counts[l.id] || 0}</em>
            </label>
          ))}
          {onReset && <button type="button" className="sm-menu-reset" onClick={onReset}>Reset to this mode's layers</button>}
        </div>
      )}
    </div>
  )
}
