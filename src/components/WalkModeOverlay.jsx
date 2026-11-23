import { useState } from 'react'

// The in-canvas Walk Mode HUD: crosshair, the "click to start" prompt, the interaction prompt, a small collapsible help
// panel and the always-available "Return to Map View" button. Pure presentation — `hud` ({active, locked, targetId,
// targetLabel}) comes from the player controller in StoreMap3D.jsx; every action here is a callback prop.
export default function WalkModeOverlay({ hud, onLock, onExit }) {
  const [helpOpen, setHelpOpen] = useState(true)
  if (!hud.active) return null
  return (
    <div className="wm-overlay" aria-hidden={!hud.active}>
      {hud.locked && <div className="wm-crosshair" aria-hidden="true" />}

      {!hud.locked && (
        <div className="wm-start" role="status">
          <button type="button" className="wm-start-btn" onClick={onLock}>Click to start walking</button>
          <span className="wm-start-hint">Your mouse will look around · Esc releases it anytime</span>
        </div>
      )}

      {hud.targetLabel && (
        <div className="wm-prompt" role="status">
          <strong dir="auto">{hud.targetLabel}</strong>
          <span><kbd>E</kbd> View Details</span>
        </div>
      )}

      <div className={`wm-help${helpOpen ? '' : ' wm-help--closed'}`}>
        <button type="button" className="wm-help-toggle" onClick={() => setHelpOpen(o => !o)} aria-expanded={helpOpen}>{helpOpen ? '−' : '?'}</button>
        {helpOpen && (
          <ul>
            <li><kbd>W</kbd><kbd>A</kbd><kbd>S</kbd><kbd>D</kbd> Move</li>
            <li>Mouse — Look</li>
            <li><kbd>Shift</kbd> Fast walk</li>
            <li><kbd>E</kbd> Interact</li>
            <li><kbd>Esc</kbd> Release mouse</li>
          </ul>
        )}
      </div>

      <button type="button" className="wm-exit" onClick={onExit}>Return to Map View</button>
    </div>
  )
}
