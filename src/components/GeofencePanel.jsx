import { useCallback, useEffect, useRef, useState } from 'react'
import L from 'leaflet'
import 'leaflet/dist/leaflet.css'
import { API_BASE } from '../api.js'

// Store boundary for clock in/out from the mobile app: a circle (pin and radius) or a drawn shape.

const DEFAULT_CENTER = [28.5383, -81.3792] // Orlando, until a pin is placed
const MIN_RADIUS = 30
const MAX_SLIDER = 500
const pin = L.divIcon({
  className: '',
  html: '<div style="width:18px;height:18px;border-radius:50%;background:#054737;border:3px solid #fff;box-shadow:0 1px 4px rgba(0,0,0,.5)"></div>',
  iconSize: [18, 18],
  iconAnchor: [9, 9],
})
const corner = L.divIcon({
  className: '',
  html: '<div style="width:12px;height:12px;border-radius:50%;background:#fff;border:3px solid #377b48;box-shadow:0 1px 3px rgba(0,0,0,.5);cursor:move"></div>',
  iconSize: [18, 18],
  iconAnchor: [9, 9],
})
const latLng = p => [p.latitude, p.longitude]
const pointFrom = ll => { const w = ll.wrap(); return { latitude: round(w.lat), longitude: round(w.lng) } }
const round = n => Math.round(n * 1e6) / 1e6
const hasPoint = f => f && f.latitude !== null && f.longitude !== null

export default function GeofencePanel({ token, toast }) {
  const [form, setForm] = useState(null)
  const [staff, setStaff] = useState([])
  const [search, setSearch] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [locating, setLocating] = useState(false)
  const mapEl = useRef(null)
  const map = useRef(null)
  const layers = useRef(null)

  const load = useCallback(async () => {
    try {
      const res = await fetch(`${API_BASE}/security/geofence`, { headers: { Authorization: `Bearer ${token}` } })
      const body = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(body.error || `Could not load (${res.status})`)
      setForm(body.geofence)
      setStaff(body.staff || [])
      setError('')
    } catch (err) {
      setError(err.message || 'Could not load the store boundary')
    }
  }, [token])

  useEffect(() => { load() }, [load])

  const ready = form !== null

  // The map is created once, when its box is on screen.
  useEffect(() => {
    if (!ready || !mapEl.current) return undefined
    const drawn = form.shape === 'polygon' && form.points.length ? latLng(form.points[0]) : null
    const start = drawn || (hasPoint(form) ? [form.latitude, form.longitude] : DEFAULT_CENTER)
    const m = L.map(mapEl.current, { scrollWheelZoom: false }).setView(start, start === DEFAULT_CENTER ? 11 : 18)
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
      attribution: '&copy; OpenStreetMap contributors',
    }).addTo(m)
    m.on('click', e => {
      const at = pointFrom(e.latlng)
      // A click on top of a corner (to close the shape, or a double click) adds nothing.
      const onCorner = p => m.latLngToContainerPoint(latLng(p)).distanceTo(e.containerPoint) < 14
      setForm(f => {
        if (f.shape !== 'polygon') return { ...f, ...at }
        return f.points.some(onCorner) ? f : { ...f, points: [...f.points, at] }
      })
      if (m.getZoom() < 15) m.setView(e.latlng, 18) // close enough to see the building
    })
    map.current = m
    layers.current = L.layerGroup().addTo(m)
    return () => { m.remove(); map.current = null; layers.current = null }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready])

  // Redraw the boundary whenever the form changes.
  useEffect(() => {
    const group = layers.current
    if (!group) return
    group.clearLayers()
    const style = { color: '#377b48', fillOpacity: 0.15, interactive: false }
    if (form.shape === 'polygon') {
      const path = form.points.map(latLng)
      const outline = (path.length > 2 ? L.polygon(path, style) : L.polyline(path, style)).addTo(group)
      form.points.forEach((point, i) => {
        const handle = L.marker(latLng(point), { icon: corner, draggable: true }).addTo(group)
        const moved = () => path.map((p, j) => (j === i ? handle.getLatLng() : p))
        handle.on('drag', () => outline.setLatLngs(moved()))
        handle.on('dragend', () => setForm(f => ({ ...f, points: f.points.map((p, j) => (j === i ? pointFrom(handle.getLatLng()) : p)) })))
      })
    } else if (hasPoint(form)) {
      const at = [form.latitude, form.longitude]
      const circle = L.circle(at, { ...style, radius: Number(form.radiusM) || MIN_RADIUS }).addTo(group)
      const marker = L.marker(at, { icon: pin, draggable: true }).addTo(group)
      marker.on('drag', () => circle.setLatLng(marker.getLatLng()))
      marker.on('dragend', () => setForm(f => ({ ...f, ...pointFrom(marker.getLatLng()) })))
    }
  }, [form])

  function useMyLocation() {
    if (!navigator.geolocation) { toast?.error?.("This browser can't read your location"); return }
    setLocating(true)
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => {
        setLocating(false)
        const next = { latitude: round(coords.latitude), longitude: round(coords.longitude) }
        // With a drawn shape this only moves the map; the corners are still placed by hand.
        setForm(f => (f.shape === 'polygon' ? f : { ...f, ...next }))
        map.current?.setView([next.latitude, next.longitude], 19)
        if (coords.accuracy > 100) toast?.error?.(`Your position is only accurate to about ${Math.round(coords.accuracy)} m. Check it against the map.`)
      },
      () => { setLocating(false); toast?.error?.('Could not read your location. Allow location for this site, or click the map.') },
      { enableHighAccuracy: true, timeout: 15000 },
    )
  }

  async function save() {
    setBusy(true)
    try {
      const res = await fetch(`${API_BASE}/security/geofence`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...form, radiusM: Number(form.radiusM) }),
      })
      const body = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(body.error || 'Could not save')
      setForm(body.geofence)
      toast?.success?.('Store boundary saved')
    } catch (err) {
      toast?.error?.(err.message || 'Could not save')
    } finally {
      setBusy(false)
    }
  }

  if (!form) {
    return <div style={{ color: error ? '#dc2626' : 'var(--text3)', fontSize: 13 }}>{error || 'Loading…'}</div>
  }

  const drawing = form.shape === 'polygon'
  const complete = drawing ? form.points.length >= 3 : hasPoint(form)
  const exempt = new Set(form.exemptClockIds)
  const toggleExempt = id => setForm(f => ({ ...f, exemptClockIds: exempt.has(id) ? f.exemptClockIds.filter(x => x !== id) : [...f.exemptClockIds, id] }))
  const needle = search.trim().toLowerCase()
  const shown = staff.filter(s => !needle || `${s.name} ${s.clockId}`.toLowerCase().includes(needle))

  return (
    <div style={{ display: 'grid', gap: 14 }}>
      <label style={{ display: 'flex', gap: 8, alignItems: 'center', fontWeight: 600 }}>
        <input type="checkbox" checked={form.enabled} onChange={e => setForm({ ...form, enabled: e.target.checked })} />
        Allow clock in/out from inside the store boundary
      </label>

      <div style={{ display: 'flex', gap: 8 }} role="group" aria-label="Boundary type">
        {[['circle', 'Circle'], ['polygon', 'Draw shape']].map(([value, label]) => (
          <button key={value} type="button" aria-pressed={form.shape === value}
            className={form.shape === value ? 'settings-primary-btn' : 'settings-secondary-btn'}
            onClick={() => setForm(f => ({ ...f, shape: value }))}>
            {label}
          </button>
        ))}
      </div>

      <div className="form-label-hint">
        {drawing
          ? 'Click each corner of the store in order, going around it. Drag a corner to move it.'
          : 'Click the map (or drag the pin) to place the store.'}
        {' '}When this is on, staff can clock in if their phone is inside the boundary
        or on the store's Wi-Fi. Away from both, clock-in is refused; clock-out is recorded and marked “Outside store”.
        The shared clock station is not affected.
      </div>

      <div ref={mapEl} style={{ height: 340, borderRadius: 12, overflow: 'hidden', isolation: 'isolate', border: '1px solid var(--border, #e2e8f0)' }} />

      <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', alignItems: 'flex-end' }}>
        <button type="button" className="settings-secondary-btn" onClick={useMyLocation} disabled={locating}>
          {locating ? 'Finding you…' : 'Use my current location'}
        </button>
        {drawing ? (
          <>
            <button type="button" className="settings-secondary-btn" disabled={!form.points.length}
              onClick={() => setForm(f => ({ ...f, points: f.points.slice(0, -1) }))}>Undo corner</button>
            <button type="button" className="settings-secondary-btn" disabled={!form.points.length}
              onClick={() => setForm(f => ({ ...f, points: [] }))}>Clear shape</button>
            <div style={{ fontSize: 12, color: 'var(--text3)' }}>
              {form.points.length} {form.points.length === 1 ? 'corner' : 'corners'}{form.points.length < 3 ? ' (at least 3 needed)' : ''}
            </div>
          </>
        ) : (
          <>
            <div style={{ flex: '1 1 240px' }}>
              <label className="form-label">Radius: {form.radiusM} m <span className="form-label-hint">({Math.round(form.radiusM * 3.281)} ft)</span></label>
              <input type="range" min={MIN_RADIUS} max={Math.max(MAX_SLIDER, form.radiusM)} step={10} value={form.radiusM}
                onChange={e => setForm({ ...form, radiusM: Number(e.target.value) })} style={{ width: '100%' }} />
            </div>
            <div style={{ fontSize: 12, fontFamily: 'monospace', color: 'var(--text3)' }}>
              {hasPoint(form) ? `${form.latitude}, ${form.longitude}` : 'No pin placed yet'}
            </div>
          </>
        )}
      </div>

      <div>
        <div style={{ fontWeight: 600, marginBottom: 4 }}>Can clock in from anywhere ({form.exemptClockIds.length})</div>
        <div className="form-label-hint" style={{ marginBottom: 8 }}>For people who work away from the store, such as drivers.</div>
        <input className="form-input" value={search} onChange={e => setSearch(e.target.value)} placeholder="Search staff" style={{ maxWidth: 260, marginBottom: 8 }} />
        <div style={{ maxHeight: 180, overflowY: 'auto', display: 'grid', gap: 4, gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))' }}>
          {shown.map(s => (
            <label key={s.clockId} style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 13 }}>
              <input type="checkbox" checked={exempt.has(s.clockId)} onChange={() => toggleExempt(s.clockId)} />
              {s.name} <small style={{ color: 'var(--text3)' }}>{s.clockId}</small>
            </label>
          ))}
        </div>
      </div>

      <div>
        <button type="button" className="settings-primary-btn" onClick={save} disabled={busy || (form.enabled && !complete)}>
          {busy ? 'Saving…' : 'Save boundary'}
        </button>
      </div>
    </div>
  )
}
