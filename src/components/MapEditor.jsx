import { ADDABLE_TYPES, OBJECT_TYPES } from '../mapObjectTypes.js'
import { objectSource } from '../mapObjects.js'

const TOOLS = [['translate', 'Move'], ['rotate', 'Rotate'], ['scale', 'Resize']]

// The Edit Map bar: choose what the on-map handles do, add objects, duplicate / delete / lock the selected one, save.
// Nothing here changes the map by itself — every action is handed to the parent, which applies it through mapObjects.js
// (and that refuses to touch locked objects).
export default function MapEditor({ tool, onTool, selected, onAdd, onDuplicate, onDelete, onToggleLock, onSave, saving, dirty, canSave }) {
  const isWall = selected && objectSource(selected) === 'wall'
  const canDup = selected && !isWall
  const canDel = selected && !isWall && !selected.locked
  return (
    <div className="sm-editbar" role="toolbar" aria-label="Edit map tools">
      <div className="sm-seg" role="group" aria-label="What the handles do">
        {TOOLS.map(([id, label]) => <button key={id} type="button" className={tool === id ? 'on' : ''} aria-pressed={tool === id} onClick={() => onTool(id)}>{label}</button>)}
      </div>
      <select className="sm-select" aria-label="Add object" value="" onChange={e => { if (e.target.value) onAdd(e.target.value) }}>
        <option value="">+ Add Object…</option>
        {ADDABLE_TYPES.map(t => <option key={t} value={t}>{OBJECT_TYPES[t].label}</option>)}
      </select>
      <button type="button" className="sm-btn" disabled={!canDup} onClick={onDuplicate} title={canDup ? 'Copy the selected object (new ID, nudged 2 ft)' : 'Select an object first'}>Duplicate</button>
      <button type="button" className="sm-btn sm-btn--danger" disabled={!canDel} onClick={onDelete} title={selected && selected.locked ? 'Unlock it first' : 'Delete the selected object'}>Delete</button>
      <button type="button" className="sm-btn" disabled={!selected || isWall} onClick={onToggleLock} aria-pressed={!!(selected && selected.locked)}>{selected && selected.locked ? 'Unlock' : 'Lock'}</button>
      <span className="sm-editbar-space" />
      <button type="button" className="btn btn-primary btn-sm" onClick={onSave} disabled={!canSave || saving || !dirty}>{saving ? 'Saving…' : dirty ? 'Save map' : 'Saved'}</button>
    </div>
  )
}
