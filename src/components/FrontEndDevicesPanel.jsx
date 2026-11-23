import { appPath } from '../frontEnd.js'
import { useCallback, useEffect, useState } from 'react'
import { API_BASE, getStoreDevice, saveStoreDevice, clearStoreDevice, setFrontEndDeviceLabelPrinter, pairFrontEndDevice } from '../api.js'
import { useToast } from './Toast.jsx'
import { useConfirm } from './ConfirmModal.jsx'

// Security page → Front end devices ("Manage front end devices",
// frontEnd.manageDevices). Registering is done ON the tablet itself: this
// browser keeps a token (localStorage orv_store_device) that /staff/front shows
// the clock-number keypad for, while it's on a trusted network (Security page).

const when = iso => iso ? new Date(iso).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '—'

// refreshKey changes when a "Make front end device" session finishes, so the
// list picks up the new device without waiting for the next poll.
export default function FrontEndDevicesPanel({ token, refreshKey = '' }) {
  const toast = useToast()
  const { confirm, confirmModal } = useConfirm()
  const [data, setData] = useState(null)
  const [error, setError] = useState('')
  const [label, setLabel] = useState('')
  const [thisDevice, setThisDevice] = useState(() => getStoreDevice())
  const [pairForm, setPairForm] = useState({ code: '', label: '', labelPrinter: '' })
  const [pairing, setPairing] = useState(false)

  const load = useCallback(async () => {
    try {
      const res = await fetch(`${API_BASE}/front-end-devices`, { headers: { Authorization: `Bearer ${token}` } })
      const body = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(body.error || `Could not load (${res.status})`)
      setData(body)
      setError('')
    } catch (err) {
      setError(err.message || 'Could not load front end devices')
    }
  }, [token])

  useEffect(() => {
    load()
    const poll = setInterval(() => { if (!document.hidden) load() }, 30000)
    return () => clearInterval(poll)
  }, [load, refreshKey])

  async function register(e) {
    e.preventDefault()
    const name = label.trim()
    if (!name) { toast.error('Give this device a name, e.g. "Front register"'); return }
    try {
      const res = await fetch(`${API_BASE}/front-end-devices`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ label: name }),
      })
      const body = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(body.error || 'Failed')
      const device = { id: body.id, token: body.token, label: body.label }
      saveStoreDevice(device)
      setThisDevice(device)
      setLabel('')
      toast.success(`This device is now the front end device "${body.label}"`)
      load()
    } catch (err) {
      toast.error(err.message || 'Failed')
    }
  }

  async function remove(device) {
    if (!await confirm(`Remove "${device.label}" from front end devices? Its keypad stops working right away.`, { confirmLabel: 'Remove', danger: true })) return
    try {
      const res = await fetch(`${API_BASE}/front-end-devices/${device.id}/delete`, { method: 'POST', headers: { Authorization: `Bearer ${token}` } })
      const body = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(body.error || 'Failed')
      if (thisDevice?.id === device.id) { clearStoreDevice(); setThisDevice(null) }
      toast.success('Front end device removed')
      load()
    } catch (err) {
      toast.error(err.message || 'Failed')
    }
  }

  // A tablet showing a setup code (/staff/labels): approve it here — nobody signs in on the tablet.
  async function addWithCode(e) {
    e.preventDefault()
    setPairing(true)
    const r = await pairFrontEndDevice(token, { code: pairForm.code, label: pairForm.label.trim(), labelPrinter: pairForm.labelPrinter })
    setPairing(false)
    if (!r.ok) { toast.error(r.error); return }
    toast.success(`"${pairForm.label.trim()}" added — the tablet starts by itself in a few seconds`)
    setPairForm({ code: '', label: '', labelPrinter: '' })
    load()
  }

  // Labels station (/staff/labels on that device): '' = none, 'local' = its own Zebra, else a print station id.
  async function changeLabelPrinter(device, printer) {
    setData(d => ({ ...d, devices: d.devices.map(x => x.id === device.id ? { ...x, labelPrinter: printer } : x) }))
    const r = await setFrontEndDeviceLabelPrinter(token, device.id, printer)
    if (r.ok) toast.success(`Label printer saved for "${device.label}"`)
    else { toast.error(r.error); load() }
  }

  if (!data) return <div style={{ color: error ? '#dc2626' : 'var(--text3)', fontSize: 13 }}>{error || 'Loading…'}</div>

  const devices = data.devices || []
  const thisRegistered = !!thisDevice && devices.some(d => d.id === thisDevice.id)

  return (
    <>
      <div className="settings-help-box">
        A front end device is a shared store tablet. Open this page <strong>on the tablet itself</strong>, give it a name and tap
        “Make this a front end device”. Then open <strong>{appPath('/front')}</strong> on it: staff sign in there with their 4-digit clock number.
        It only works while the tablet is on the store internet (Trusted networks, below).
        <br />Labels station: pick a <strong>Label printer</strong> for the device, then open <strong>{appPath('/labels')}</strong> on it —
        Shelf Labels runs there with nobody signed in and prints only to that printer.
      </div>

      <div style={{ fontSize: 13, margin: '12px 0' }}>
        This device:{' '}
        {thisRegistered
          ? <strong style={{ color: '#377b48' }}>front end device “{thisDevice.label}” ✓</strong>
          : <span style={{ color: 'var(--text3)' }}>not a front end device</span>}
        {thisRegistered && !data.onStoreNetwork && (
          <span style={{ color: '#b45309' }}> — but not on the store internet right now, so the keypad won't work.</span>
        )}
      </div>

      {devices.length === 0 ? (
        <div style={{ color: 'var(--text3)', fontSize: 13 }}>No front end devices yet.</div>
      ) : (
        <div className="orv-table-wrap">
          <table className="orv-table">
            <thead><tr><th>Name</th><th>Label printer</th><th>Added by</th><th>Added</th><th>Last used</th><th /></tr></thead>
            <tbody>
              {devices.map(d => {
                const stations = data.labelStations || []
                const missing = d.labelPrinter && d.labelPrinter !== 'local' && !stations.some(s => s.id === d.labelPrinter)
                return (
                <tr key={d.id}>
                  <td>{d.label}{thisDevice?.id === d.id && <small style={{ color: '#377b48' }}> (this device)</small>}</td>
                  <td>
                    <select className="form-select" style={{ minWidth: 190, padding: '6px 8px' }} value={d.labelPrinter || ''}
                      onChange={e => changeLabelPrinter(d, e.target.value)} aria-label={`Label printer for ${d.label}`}>
                      <option value="">Not set (no labels station)</option>
                      <option value="local">This device’s own Zebra</option>
                      {stations.map(s => <option key={s.id} value={s.id}>Print station: {s.name}</option>)}
                      {missing && <option value={d.labelPrinter}>Removed print station</option>}
                    </select>
                  </td>
                  <td>{d.addedBy || '—'}</td>
                  <td>{when(d.added)}</td>
                  <td>{d.lastUsed ? when(d.lastUsed) : 'Never'}</td>
                  <td><button type="button" className="settings-danger-btn" style={{ padding: '4px 10px' }} onClick={() => remove(d)}>Remove</button></td>
                </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}

      <form onSubmit={addWithCode} className="fed-pair">
        <div className="fed-pair-title">Add with setup code</div>
        <div className="form-label-hint">Open <strong>{appPath('/labels')}</strong> on the new tablet — it shows a 6-digit code. Enter it here; nobody needs to sign in on the tablet.</div>
        <div className="fed-pair-row">
          <div>
            <label className="form-label">Setup code</label>
            <input className="form-input fed-pair-code" value={pairForm.code} inputMode="numeric" maxLength={7} placeholder="123 456"
              onChange={e => setPairForm(f => ({ ...f, code: e.target.value.replace(/[^\d ]/g, '') }))} />
          </div>
          <div>
            <label className="form-label">Device name</label>
            <input className="form-input" value={pairForm.label} maxLength={100} placeholder="Aisle 5 tablet"
              onChange={e => setPairForm(f => ({ ...f, label: e.target.value }))} />
          </div>
          <div>
            <label className="form-label">Label printer</label>
            <select className="form-select" value={pairForm.labelPrinter} onChange={e => setPairForm(f => ({ ...f, labelPrinter: e.target.value }))}>
              <option value="">Not set</option>
              <option value="local">This device’s own Zebra</option>
              {(data.labelStations || []).map(s => <option key={s.id} value={s.id}>Print station: {s.name}</option>)}
            </select>
          </div>
          <button type="submit" className="settings-primary-btn" disabled={pairing || pairForm.code.replace(/\D/g, '').length !== 6 || !pairForm.label.trim()}>
            {pairing ? 'Adding…' : 'Add device'}
          </button>
        </div>
      </form>

      {!thisRegistered && (
        <form onSubmit={register} style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'flex-end', marginTop: 14 }}>
          <div style={{ flex: '1 1 220px' }}>
            <label className="form-label">Name for this device</label>
            <input className="form-input" value={label} onChange={e => setLabel(e.target.value)} placeholder="Front register" maxLength={100} />
          </div>
          <button type="submit" className="settings-primary-btn">Make this a front end device</button>
        </form>
      )}
      <div className="form-label-hint" style={{ marginTop: 8 }}>
        Clearing the tablet's browser data removes it — just add it again.
      </div>
      {confirmModal}
    </>
  )
}
