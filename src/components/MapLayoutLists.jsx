import { useCallback } from 'react'
import { defaultStoreMap, newSegmentId, newFloorItemId, floorExtent, FIXTURE_KINDS, FIXTURE_KIND_KEYS, FLOOR_KINDS, FLOOR_KIND_KEYS, FLOOR_ORIENTS, FLOOR_ORIENT_LABELS, MAP_LIMITS } from '../storeMap.js'
import { fmtFt as fmt } from '../mapUnits.js'

// The store's layout lists — the parking-lot wall sections and the fixtures standing on the floor — exactly as they were
// before the map-object system: lengths, order, kinds, notes. Wall sections are only edited here (their length and order
// are what places them along the wall); fixtures can also be moved on the map in Edit Map.
export default function MapLayoutLists({ map, setMap, canEdit, selectedId, setSelectedId, wall, over, saved, dirty, saving, save, toast }) {
  const patchSeg = useCallback((id, patch) => setMap(m => ({ ...m, segments: m.segments.map(s => (s.id === id ? { ...s, ...patch } : s)) })), [setMap])
  const patchBuilding = patch => setMap(m => ({ ...m, building: { ...m.building, ...patch } }))
  const move = (id, dir) => setMap(m => {
    const i = m.segments.findIndex(s => s.id === id), j = i + dir
    if (i < 0 || j < 0 || j >= m.segments.length) return m
    const next = m.segments.slice(); [next[i], next[j]] = [next[j], next[i]]
    return { ...m, segments: next }
  })
  const remove = id => { setMap(m => ({ ...m, segments: m.segments.filter(s => s.id !== id) })); setSelectedId(cur => (cur === id ? null : cur)) }
  const addSegment = () => {
    if (map.segments.length >= MAP_LIMITS.segments) { toast?.error?.(`A wall can have up to ${MAP_LIMITS.segments} segments.`); return }
    const seg = { id: newSegmentId(), name: 'New section', kind: 'shelf', length: 10, depth: null, movable: false, door: null, confirmed: false, note: '' }
    setMap(m => ({ ...m, segments: [...m.segments, seg] })); setSelectedId(seg.id)
  }
  const patchFloor = useCallback((id, patch) => setMap(m => ({ ...m, floor: (m.floor || []).map(f => (f.id === id ? { ...f, ...patch } : f)) })), [setMap])
  const removeFloor = id => { setMap(m => ({ ...m, floor: (m.floor || []).filter(f => f.id !== id) })); setSelectedId(cur => (cur === id ? null : cur)) }
  const addFloor = () => {
    if ((map.floor || []).length >= MAP_LIMITS.floorItems) { toast?.error?.('That is the most floor fixtures a map can hold.'); return }
    const f = { id: newFloorItemId(), name: 'New fixture', kind: 'box', orient: 'along', x: 20, y: 24, length: 6, depth: 3, height: 4, doors: 0, confirmed: false, note: '' }
    setMap(m => ({ ...m, floor: [...(m.floor || []), f] })); setSelectedId(f.id)
  }
  // resets the store LAYOUT (walls, fixtures, building) to the sample — parking spaces and other map objects are kept
  const resetSample = () => { setMap(m => ({ ...defaultStoreMap(), objects: m.objects, removedObjects: m.removedObjects })); setSelectedId(null) }

  return (
    <div className="sm-lists-body">
      <div className="vc-side-title">The parking-lot wall</div>
      <div className="sm-dims">
        <label>Wall length (ft)
          <input type="number" min={MAP_LIMITS.lengthMin} max={MAP_LIMITS.lengthMax} step="0.5" disabled={!canEdit} value={map.building.length} onChange={e => patchBuilding({ length: Number(e.target.value) || 0 })} />
        </label>
        <label>Building depth (ft)
          <input type="number" min={MAP_LIMITS.depthMin} max={MAP_LIMITS.depthMax} step="0.5" disabled={!canEdit} value={map.building.depth} onChange={e => patchBuilding({ depth: Number(e.target.value) || 0 })} />
        </label>
      </div>
      <label className="sm-check">
        <input type="checkbox" disabled={!canEdit} checked={map.fromRight} onChange={e => setMap(m => ({ ...m, fromRight: e.target.checked }))} />
        Count the sections from the RIGHT corner instead of the left (as seen from the parking lot)
      </label>
      <div className={`sm-total${over ? ' over' : ''}`}>
        {over
          ? `The sections are ${fmt(-wall.unassigned)} ft longer than the wall — shorten some or lengthen the wall.`
          : `${fmt(wall.used)} ft of ${fmt(wall.length)} ft used · ${fmt(wall.unassigned)} ft of wall unassigned`}
      </div>

      <ol className="sm-list">
        {map.segments.map((s, i) => (
          <li key={s.id} className={`sm-row${selectedId === s.id ? ' sel' : ''}`} onClick={() => setSelectedId(s.id)}>
            <div className="sm-row-top">
              <span className="sm-num">{i + 1}</span>
              <input className="sm-name" dir="auto" maxLength={MAP_LIMITS.nameChars} disabled={!canEdit} value={s.name} aria-label={`Section ${i + 1} name`} onChange={e => patchSeg(s.id, { name: e.target.value })} />
              <input className="sm-len" type="number" min={MAP_LIMITS.segLenMin} max={MAP_LIMITS.segLenMax} step="0.5" disabled={!canEdit} value={s.length} aria-label={`Section ${i + 1} length in feet`} onChange={e => patchSeg(s.id, { length: Number(e.target.value) || 0 })} />
              <span className="sm-unit">ft</span>
            </div>
            {selectedId === s.id && (
              <div className="sm-row-more" onClick={e => e.stopPropagation()}>
                <select disabled={!canEdit} value={s.kind} onChange={e => patchSeg(s.id, { kind: e.target.value, movable: e.target.value === 'rack' ? true : s.movable, door: e.target.value === 'door' ? (s.door || 'entrance') : null })}>
                  {FIXTURE_KIND_KEYS.map(k => <option key={k} value={k}>{FIXTURE_KINDS[k].label}</option>)}
                </select>
                {s.kind === 'door' && (
                  <select disabled={!canEdit} value={s.door || 'entrance'} onChange={e => patchSeg(s.id, { door: e.target.value })}>
                    <option value="entrance">Entrance</option><option value="exit">Exit</option>
                  </select>
                )}
                {s.kind !== 'door' && s.kind !== 'gap' && (
                  <div className="sm-mini-row">
                    <label>depth from the wall (ft)<input className="sm-mini" type="number" min="0.5" max="15" step="0.1" disabled={!canEdit} placeholder={String(FIXTURE_KINDS[s.kind].depth)} value={s.depth ?? ''} onChange={e => patchSeg(s.id, { depth: e.target.value === '' ? null : Number(e.target.value) })} /></label>
                  </div>
                )}
                <label className="sm-check"><input type="checkbox" disabled={!canEdit} checked={s.confirmed} onChange={e => patchSeg(s.id, { confirmed: e.target.checked })} /> Measured</label>
                <label className="sm-check"><input type="checkbox" disabled={!canEdit || s.kind === 'rack'} checked={s.movable} onChange={e => patchSeg(s.id, { movable: e.target.checked })} /> Movable</label>
                <input className="sm-note" dir="auto" maxLength={MAP_LIMITS.noteChars} disabled={!canEdit} placeholder="Note (optional)" value={s.note} onChange={e => patchSeg(s.id, { note: e.target.value })} />
                {canEdit && (
                  <div className="sm-row-actions">
                    <button type="button" onClick={() => move(s.id, -1)} disabled={i === 0}>▲ Earlier</button>
                    <button type="button" onClick={() => move(s.id, 1)} disabled={i === map.segments.length - 1}>▼ Later</button>
                    <button type="button" className="danger" onClick={() => remove(s.id)}>Remove</button>
                  </div>
                )}
              </div>
            )}
          </li>
        ))}
      </ol>

      <div className="vc-side-title sm-floor-title">Standing on the floor</div>
      <div className="sm-hint">Side-wall shelving, freezer rows, counters. Positions are in feet: from the LEFT wall (as seen from the parking lot), and from the front (parking-lot) wall or the back wall. You can also move these on the map in Edit Map.</div>
      <ol className="sm-list sm-list--floor">
        {(map.floor || []).map(f => (
          <li key={f.id} className={'sm-row' + (selectedId === f.id ? ' sel' : '')} onClick={() => setSelectedId(f.id)}>
            <div className="sm-row-top">
              <span className="sm-num sm-num--floor" aria-hidden="true">▣</span>
              <input className="sm-name" dir="auto" maxLength={MAP_LIMITS.nameChars} disabled={!canEdit} value={f.name} aria-label={'Fixture name: ' + f.name} onChange={e => patchFloor(f.id, { name: e.target.value })} />
              <input className="sm-len" type="number" min="0.5" step="0.5" disabled={!canEdit} value={f.length} aria-label={f.name + ' length in feet'} onChange={e => patchFloor(f.id, { length: Number(e.target.value) || 0 })} />
              <span className="sm-unit">ft</span>
            </div>
            {selectedId === f.id && (
              <div className="sm-row-more" onClick={e => e.stopPropagation()}>
                <select disabled={!canEdit} value={f.kind} onChange={e => patchFloor(f.id, { kind: e.target.value, height: FLOOR_KINDS[e.target.value].height, depth: FLOOR_KINDS[e.target.value].depth })}>
                  {FLOOR_KIND_KEYS.map(k => <option key={k} value={k}>{FLOOR_KINDS[k].label}</option>)}
                </select>
                <select disabled={!canEdit} value={f.orient} onChange={e => patchFloor(f.id, { orient: e.target.value })}>
                  {FLOOR_ORIENTS.map(o => <option key={o} value={o}>{FLOOR_ORIENT_LABELS[o]}</option>)}
                </select>
                <div className="sm-mini-row">
                  <label>from left wall (ft)<input className="sm-mini" type="number" step="0.5" disabled={!canEdit} value={f.x} onChange={e => patchFloor(f.id, { x: Number(e.target.value) || 0 })} /></label>
                  <label>from front (ft)<input className="sm-mini" type="number" step="0.5" disabled={!canEdit} value={f.y} onChange={e => patchFloor(f.id, { y: Number(e.target.value) || 0 })} /></label>
                  <label>from back wall (ft)<input className="sm-mini" type="number" step="0.5" disabled={!canEdit} value={Math.round((map.building.depth - f.y - floorExtent(f).ey) * 10) / 10} onChange={e => patchFloor(f.id, { y: Math.round((map.building.depth - floorExtent(f).ey - (Number(e.target.value) || 0)) * 10) / 10 })} /></label>
                  <label>depth<input className="sm-mini" type="number" step="0.5" disabled={!canEdit} value={f.depth} onChange={e => patchFloor(f.id, { depth: Number(e.target.value) || 0 })} /></label>
                  {(f.kind === 'freezer' || f.kind === 'walkin') && <label>doors<input className="sm-mini" type="number" min="0" max="20" step="1" disabled={!canEdit} value={f.doors} onChange={e => patchFloor(f.id, { doors: Number(e.target.value) || 0 })} /></label>}
                </div>
                <label className="sm-check"><input type="checkbox" disabled={!canEdit} checked={f.confirmed} onChange={e => patchFloor(f.id, { confirmed: e.target.checked })} /> Measured</label>
                <input className="sm-note" dir="auto" maxLength={MAP_LIMITS.noteChars} disabled={!canEdit} placeholder="Note (optional)" value={f.note} onChange={e => patchFloor(f.id, { note: e.target.value })} />
                {canEdit && <div className="sm-row-actions"><button type="button" className="danger" onClick={() => removeFloor(f.id)}>Remove</button></div>}
              </div>
            )}
          </li>
        ))}
      </ol>

      {canEdit ? (
        <div className="sm-actions">
          <button type="button" className="btn btn-ghost btn-sm" onClick={addSegment}>+ Add section</button>
          <button type="button" className="btn btn-ghost btn-sm" onClick={addFloor}>+ Add fixture</button>
          <button type="button" className="btn btn-ghost btn-sm" onClick={resetSample}>Reset to sample</button>
          <button type="button" className="btn btn-primary btn-sm" onClick={save} disabled={saving || !dirty || over}>{saving ? 'Saving…' : saved ? (dirty ? 'Save changes' : 'Saved') : 'Save map'}</button>
        </div>
      ) : <div className="sm-hint">You can look around, but only a manager can change the map.</div>}
      {!saved && <div className="sm-hint">This is the starting sketch from the store description — lengths marked “est.” are guesses until measured.</div>}
    </div>
  )
}
