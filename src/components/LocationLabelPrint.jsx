import { useEffect, useMemo, useState } from 'react'
import { fetchShelfStations, sendShelfJob } from '../api.js'
import { loadZebraSettings, labelsZpl, listZebraPrinters, sendZpl } from '../zebraPrint.js'
import { locationLabelSigns } from '../aisles.js'
import ShelfLabelPreview from './ShelfLabelPreview.jsx'

// Inventory → Aisles → 🏷 Label printer: aisle + section labels on the same Zebra (2.25 × 1.25 in) as Shelf Labels.
// Print to this computer's Zebra (Browser Print) or to a print station — the same choices (and remembered picks) as Shelf Labels.
const TARGET_KEY = 'orv.shelfLabels.target'
const PRINTER_KEY = 'orv.shelfLabels.printer'
const readJson = (k, f) => { try { return JSON.parse(localStorage.getItem(k) || 'null') ?? f } catch { return f } }
const writeJson = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)) } catch { /* not remembered */ } }

export default function LocationLabelPrint({ token, aisles, onClose }) {
  const [withAisle, setWithAisle] = useState(true)
  const [withSections, setWithSections] = useState(true)
  const [target, setTarget] = useState(() => String(readJson(TARGET_KEY, 'local')))
  const [stations, setStations] = useState([])
  const [printers, setPrinters] = useState([])
  const [printerUid, setPrinterUid] = useState(() => readJson(PRINTER_KEY, ''))
  const [deviceNote, setDeviceNote] = useState('')
  const [busy, setBusy] = useState('')
  const [done, setDone] = useState(null) // { kind, text }
  const [copies, setCopies] = useState(1)
  // One aisle: pick exactly which sections to print (e.g. just R3 to replace a torn label). Several aisles: all of them.
  const single = aisles.length === 1 ? aisles[0] : null
  const [picked, setPicked] = useState(() => new Set(single?.sections || []))
  const togglePick = sec => setPicked(p => { const n = new Set(p); n.has(sec) ? n.delete(sec) : n.add(sec); return n })

  const signs = useMemo(() => aisles.flatMap(a => locationLabelSigns(a, { aisleLabel: withAisle, sections: withSections })
    .filter(sg => !single || !sg.price || picked.has(String(sg.upc).slice(String(a.code).length + 1)))), [aisles, withAisle, withSections, single, picked])
  const total = signs.length * copies
  const printer = printers.find(p => p.uid === printerUid) || null
  const remote = target !== 'local' ? stations.find(s => String(s.id) === target) || null : null

  useEffect(() => {
    fetchShelfStations(token).then(r => { if (r.ok) setStations(r.stations || []) })
    listZebraPrinters().then(({ printers: list, defaultUid }) => {
      setPrinters(list)
      setPrinterUid(uid => (list.some(p => p.uid === uid) ? uid : defaultUid || ''))
      setDeviceNote(list.length ? '' : 'Browser Print sees no printer on this computer.')
    }).catch(() => setDeviceNote('No Zebra on this computer (Zebra Browser Print isn’t running). Pick a print station instead.'))
  }, [token])
  useEffect(() => { writeJson(TARGET_KEY, target) }, [target])
  useEffect(() => { if (printerUid) writeJson(PRINTER_KEY, printerUid) }, [printerUid])

  async function print() {
    if (!signs.length) return
    setDone(null)
    if (target === 'local') {
      if (!printer) { setDone({ kind: 'error', text: 'Choose a printer (or a print station).' }); return }
      setBusy(`Printing ${total} label${total === 1 ? '' : 's'}…`)
      try {
        await sendZpl(printer, labelsZpl(signs.map(sign => ({ sign, copies })), {}, loadZebraSettings()))
        setDone({ kind: 'ok', text: `Sent ${total} label${total === 1 ? '' : 's'} to ${printer.name}.` })
      } catch {
        setDone({ kind: 'error', text: 'Could not print to the Zebra. Check it is on and Browser Print is running.' })
      }
      setBusy('')
      return
    }
    if (!remote) { setDone({ kind: 'error', text: 'Choose a print station.' }); return }
    let sent = 0
    for (const sign of signs) {
      setBusy(`Sending ${sent + 1} of ${signs.length} to ${remote.name}…`)
      const r = await sendShelfJob(token, remote.id, sign, copies)
      if (!r.ok) { setDone({ kind: 'error', text: `Stopped after ${sent}: ${r.error || 'could not send'}` }); setBusy(''); return }
      sent++
    }
    setBusy('')
    setDone({ kind: 'ok', text: `Sent ${sent * copies} label${sent * copies === 1 ? '' : 's'} to ${remote.name}${remote.online ? '' : ' — it is offline; they print when it comes back'}.` })
  }

  return (
    <div className="llp-overlay" role="dialog" aria-label="Print location labels" onMouseDown={e => { if (e.target === e.currentTarget && !busy) onClose() }}>
      <div className="llp-card">
        <div className="llp-head">
          <strong>🏷 Location labels on the label printer</strong>
          <button type="button" className="inv-btn" onClick={onClose} disabled={!!busy}>Close</button>
        </div>
        <div className="llp-body">
          <div className="llp-col">
            <div className="llp-what">{aisles.length === 1 ? `${aisles[0].code}${aisles[0].name ? ` — ${aisles[0].name}` : ''}` : `${aisles.length} aisles / areas`}</div>
            <label className="inv-loc-check"><input type="checkbox" checked={withAisle} onChange={e => setWithAisle(e.target.checked)} /> Aisle / area label (goes on the end of the aisle)</label>
            <label className="inv-loc-check"><input type="checkbox" checked={withSections} onChange={e => setWithSections(e.target.checked)} /> Section labels (go on the shelf edge of each 4 ft section)</label>
            {single && withSections && (single.sections || []).length > 0 && (
              <div className="llp-pick">
                <div className="llp-pick-head">
                  <span>Which sections? Tap to choose</span>
                  <span><button type="button" className="llp-link" onClick={() => setPicked(new Set(single.sections))}>All</button> · <button type="button" className="llp-link" onClick={() => setPicked(new Set())}>None</button></span>
                </div>
                <div className="llp-chips">
                  {single.sections.map(sec => <button key={sec} type="button" className={`llp-chip ${picked.has(sec) ? 'on' : ''}`} aria-pressed={picked.has(sec)} onClick={() => togglePick(sec)}>{sec}</button>)}
                </div>
              </div>
            )}
            <label className="inv-field llp-copies">
              <span>Copies of each</span>
              <input className="inv-input" type="number" min={1} max={20} value={copies} onChange={e => setCopies(Math.min(20, Math.max(1, Number(e.target.value) || 1)))} />
            </label>
            <div className="llp-count">{total} label{total === 1 ? '' : 's'}{copies > 1 ? ` (${signs.length} × ${copies})` : ''}</div>
            <label className="inv-field">
              <span>Print to</span>
              <select className="inv-input" value={target} onChange={e => setTarget(e.target.value)}>
                <option value="local">This computer’s Zebra</option>
                {stations.map(s => <option key={s.id} value={String(s.id)}>{s.name}{s.online ? '' : ' (offline)'}</option>)}
              </select>
            </label>
            {target === 'local' && (
              printers.length > 0
                ? <label className="inv-field"><span>Printer</span>
                    <select className="inv-input" value={printerUid} onChange={e => setPrinterUid(e.target.value)}>
                      {printers.map(p => <option key={p.uid} value={p.uid}>{p.name}</option>)}
                    </select></label>
                : <div className="llp-note">{deviceNote || 'Looking for printers…'}</div>
            )}
            {done && <div className={`llp-done ${done.kind}`}>{done.text}</div>}
            <button type="button" className="inv-btn primary llp-print" disabled={!!busy || !signs.length || (target === 'local' ? !printer : !remote)} onClick={print}>{busy || `Print ${total} label${total === 1 ? '' : 's'}`}</button>
          </div>
          <div className="llp-col llp-previews">
            {signs.slice(0, 3).map((s, i) => <ShelfLabelPreview key={i} sign={s} options={{}} number={i + 1} />)}
            {signs.length > 3 && <div className="llp-note">…and {signs.length - 3} more</div>}
          </div>
        </div>
      </div>
    </div>
  )
}
