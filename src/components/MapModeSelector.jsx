import { MAP_MODES, MODE_IDS } from '../mapModes.js'

// OPERATIONS · INVENTORY · PARKING · EMERGENCY · EDIT MAP. Edit Map only appears for people allowed to change the map.
export default function MapModeSelector({ mode, onChange, canEdit }) {
  return (
    <div className="sm-seg sm-modes" role="group" aria-label="Map mode">
      {MODE_IDS.filter(id => canEdit || !MAP_MODES[id].requiresEdit).map(id => (
        <button key={id} type="button" className={mode === id ? 'on' : ''} title={MAP_MODES[id].help} aria-pressed={mode === id} onClick={() => onChange(id)}>
          {MAP_MODES[id].label}
        </button>
      ))}
    </div>
  )
}
