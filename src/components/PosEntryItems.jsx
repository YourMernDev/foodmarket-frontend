import { useMemo, useState } from 'react'

// POS Entry → "Items & prices": every line of the invoice in ONE table — invoice cost vs
// what Markt POS has, margin now, a planning column for the new retail price, status —
// with search, sort and filters, and Send / Done for the rows on screen.
// New retail prices are only saved here (and printed on the price change sheet); the portal
// never writes retail to Markt POS — a manager changes it by hand.

const money = v => (v === null || v === undefined || v === '' || isNaN(Number(v)) ? '—' : `$${Number(v).toFixed(2)}`)
const pct = v => (v === null || v === undefined || !isFinite(v) ? '—' : `${Number(v).toFixed(1)}%`)
const marginOf = (retail, cost) => (retail > 0 && cost !== null && cost !== undefined ? ((retail - cost) / retail) * 100 : null)
// Price that gives at least `target` % margin, ending in .x9 (3.97 → 3.99).
export const suggestPrice = (cost, target = 30) => {
  const raw = Number(cost) / (1 - target / 100)
  return Number.isFinite(raw) && raw > 0 ? Math.round((Math.ceil((raw + 0.01) * 10) / 10 - 0.01) * 100) / 100 : null
}

export function lineState(l) {
  const corr = l.correction
  const results = l.check?.results || []
  if (corr?.pending) return 'corr'
  if (l.issueGone) return 'gone'
  if (l.tasks.includes('create') && !l.found && !l.doneAt) return 'new'
  if (!l.tasks.length) return 'none'
  if (!l.doneAt) return 'open'
  if (l.checkStatus === 'ok' || (l.acceptedAt && results.every(r => r.level === 'ok' || r.acceptable))) return 'ok'
  return l.checkStatus === 'error' || !l.checkStatus ? 'pending' : 'bad'
}
const ISSUE_LABEL = { Damage: 'Damaged', Expired: 'Expired', 'Partial damage': 'Partial damage', Missing: 'Missing', Returned: 'Returned', 'Not ordered': 'Not ordered' }
// "Returned 6 of 6" / "Damaged 2 of 12" / "Not ordered" — a label only, never POS work.
export function issueText(l) {
  if (!l.issueType) return ''
  const total = Math.round(((Number(l.cases) || 0) + (Number(l.freeCases) || 0)) * (Number(l.caseCount) || 1) * 1000) / 1000
  const name = ISSUE_LABEL[l.issueType] || l.issueType
  return l.damageUnits > 0 && total > 0 ? `${name} ${Math.round(l.damageUnits * 1000) / 1000} of ${total}` : name
}
const STATE_LABEL = { gone: 'Left the store — no POS work', corr: 'Correction to do', new: 'Not in POS yet', none: 'No change', open: 'Not done', ok: '✓ Done', pending: 'Not checked', bad: '✕ Fix in POS' }

export function itemFacts(l, limit) {
  const posRetail = l.before.inPos ? l.before.retail : null
  const baseRetail = posRetail ?? l.retail
  const marginNow = marginOf(baseRetail, l.unitCost)
  const posCost = l.before.inPos ? l.before.cost : null
  const costDiff = posCost !== null && posCost > 0 ? ((l.unitCost - posCost) / posCost) * 100 : null
  return { posRetail, baseRetail, marginNow, posCost, costDiff, low: marginNow !== null && marginNow < limit, state: lineState(l) }
}

export default function PosEntryItems({ lines, limit = 30, canDo, canPrice, busy, prices, setPrices, pricesDirty, savePrices, send, done, canSendLine, onPdf }) {
  const [q, setQ] = useState('')
  const [status, setStatus] = useState('all')
  const [margin, setMargin] = useState('any')
  const [need, setNeed] = useState('any')
  const [dept, setDept] = useState('')
  const [sort, setSort] = useState('invoice')

  const rows = useMemo(() => lines.map(l => ({ l, f: itemFacts(l, limit) })), [lines, limit])
  const depts = useMemo(() => [...new Set(lines.map(l => l.department).filter(Boolean))].sort(), [lines])
  const count = fn => rows.filter(fn).length
  const typed = l => (prices[l.lineId] !== undefined ? prices[l.lineId] : l.newRetail ?? '')

  const statusChips = [
    ['all', 'All', rows.length, () => true],
    ['open', 'Not done', count(r => ['open', 'pending', 'new', 'corr', 'bad'].includes(r.f.state)), r => ['open', 'pending', 'new', 'corr', 'bad'].includes(r.f.state)],
    ['bad', 'Needs fix', count(r => r.f.state === 'bad'), r => r.f.state === 'bad'],
    ['new', 'Not in POS', count(r => r.f.state === 'new'), r => r.f.state === 'new'],
    ['corr', 'Correction', count(r => r.f.state === 'corr'), r => r.f.state === 'corr'],
    ['ok', 'Done', count(r => r.f.state === 'ok'), r => r.f.state === 'ok'],
    ['none', 'No change', count(r => r.f.state === 'none'), r => r.f.state === 'none'],
    ['issue', 'Has issue', count(r => !!r.l.issueType), r => !!r.l.issueType],
  ]
  const marginTests = {
    any: () => true,
    low: r => r.f.low,
    u20: r => r.f.marginNow !== null && r.f.marginNow < 20,
    neg: r => r.f.marginNow !== null && r.f.marginNow < 0,
    up: r => r.f.costDiff !== null && r.f.costDiff > 0.5,
    down: r => r.f.costDiff !== null && r.f.costDiff < -0.5,
    nopos: r => r.f.marginNow === null,
  }
  const needTests = {
    any: () => true,
    retail: r => r.f.low || r.l.newRetail !== null || String(prices[r.l.lineId] ?? '') !== '',
    cost: r => r.l.tasks.includes('cost'),
    pack: r => r.l.tasks.includes('pack'),
    qoh: r => r.l.tasks.includes('qoh'),
    send: r => canSendLine(r.l),
  }
  const needle = q.trim().toLowerCase()
  const shown = useMemo(() => {
    const test = (statusChips.find(c => c[0] === status) || statusChips[0])[3]
    let out = rows.filter(r => test(r) && marginTests[margin](r) && needTests[need](r) && (!dept || r.l.department === dept)
      && (!needle || [r.l.description, r.l.upc, r.l.itemCode, r.l.posUpc].some(x => String(x || '').toLowerCase().includes(needle))))
    const by = {
      name: (a, b) => String(a.l.description || '').localeCompare(String(b.l.description || '')),
      margin: (a, b) => (a.f.marginNow ?? 999) - (b.f.marginNow ?? 999),
      costup: (a, b) => (b.f.costDiff ?? -999) - (a.f.costDiff ?? -999),
      dept: (a, b) => String(a.l.department || '~').localeCompare(String(b.l.department || '~')) || String(a.l.description || '').localeCompare(String(b.l.description || '')),
    }[sort]
    if (by) out = [...out].sort(by)
    return out
  }, [rows, status, margin, need, dept, needle, sort, prices]) // eslint-disable-line react-hooks/exhaustive-deps

  const nEnter = rows.filter(r => r.l.tasks.length).length
  const nGone = rows.filter(r => r.f.state === 'gone').length
  const nIssue = rows.filter(r => r.l.issueType).length
  const anyFilter = status !== 'all' || margin !== 'any' || need !== 'any' || dept || needle
  const clear = () => { setStatus('all'); setMargin('any'); setNeed('any'); setDept(''); setQ('') }
  const shownSend = shown.filter(r => canSendLine(r.l))
  const shownOpen = shown.filter(r => r.l.tasks.length && !r.l.doneAt && !r.l.correction?.pending && !(r.l.tasks.includes('create') && !r.l.found))
  const lowNoPrice = shown.filter(r => r.f.low && typed(r.l) === '' && r.l.unitCost > 0)

  function fillSuggested() {
    setPrices(p => { const n = { ...p }; lowNoPrice.forEach(r => { const s = suggestPrice(r.l.unitCost); if (s) n[r.l.lineId] = String(s.toFixed(2)) }); return n })
  }

  return (
    <section className="pe-section pe-all">
      <h4>Items &amp; prices <span>{shown.length === rows.length ? `${rows.length} items` : `${shown.length} of ${rows.length} items`}</span></h4>
      <p className="pe-count"><b>{rows.length} items:</b> {nEnter} to enter in POS · {nGone} returned or damaged (nothing to enter) · {rows.length - nEnter - nGone} no change{nIssue - nGone > 0 ? ` · ${nIssue - nGone} with a smaller issue (partial / not ordered)` : ''}</p>
      <p className="pe-hint">Cost from the invoice (after free cases) next to what Markt POS has now (as of the last check — press “Check again” after changing something in Markt POS). “New retail” is your plan — it is saved and printed on the price change sheet, but never sent to Markt POS.</p>

      <div className="pe-chips pe-all-chips">
        {statusChips.map(([id, label, n]) => <button key={id} className={status === id ? 'on' : ''} onClick={() => setStatus(id)}>{label}<span>{n}</span></button>)}
      </div>
      <div className="pe-all-tools">
        <input className="pe-search" type="search" placeholder="Search name, UPC or item code" value={q} onChange={e => setQ(e.target.value)} />
        <select value={margin} onChange={e => setMargin(e.target.value)} aria-label="Margin filter">
          <option value="any">Any margin</option>
          <option value="low">Low (under {limit}%)</option>
          <option value="u20">Under 20%</option>
          <option value="neg">Negative</option>
          <option value="up">Cost went up vs POS</option>
          <option value="down">Cost went down vs POS</option>
          <option value="nopos">Not in POS (no margin)</option>
        </select>
        <select value={need} onChange={e => setNeed(e.target.value)} aria-label="What to change filter">
          <option value="any">Any change</option>
          <option value="retail">Needs a retail price</option>
          <option value="cost">Cost to change</option>
          <option value="pack">Pack to change</option>
          <option value="qoh">QOH to add</option>
          <option value="send">Can send to POS</option>
        </select>
        <select value={dept} onChange={e => setDept(e.target.value)} aria-label="Department filter">
          <option value="">All departments</option>
          {depts.map(d => <option key={d} value={d}>{d}</option>)}
        </select>
        <select value={sort} onChange={e => setSort(e.target.value)} aria-label="Sort">
          <option value="invoice">Invoice order</option>
          <option value="name">Name A–Z</option>
          <option value="margin">Lowest margin first</option>
          <option value="costup">Biggest cost increase first</option>
          <option value="dept">Department</option>
        </select>
        {anyFilter && <button className="pe-link" onClick={clear}>Clear filters</button>}
      </div>

      <div className="pe-all-bulk">
        {canPrice && lowNoPrice.length > 0 && <button className="inv-btn" disabled={!!busy} onClick={fillSuggested}
          title="Fills a price ending in .99 that gives about 30% margin. Nothing is saved until you press Save prices.">Suggest 30% price for {lowNoPrice.length} low-margin item{lowNoPrice.length === 1 ? '' : 's'}</button>}
        {canDo && shownSend.length > 0 && <button className="pe-primary" disabled={!!busy} onClick={() => send(shownSend.map(r => r.l.lineId))}>⇪ Send {anyFilter ? `these ${shownSend.length}` : `all ${shownSend.length}`} to POS</button>}
        {canDo && shownOpen.length > 1 && <button className="inv-btn" disabled={!!busy} onClick={() => done(shownOpen.map(r => r.l.lineId))}>Done in POS — {shownOpen.length} shown</button>}
        {onPdf && <button className="inv-btn" disabled={!!busy} onClick={onPdf}>🖨 Price change sheet</button>}
      </div>

      {shown.length === 0 ? <div className="pe-empty">No item matches these filters.</div> : (
        <div className="pe-table-wrap pe-all-wrap">
          <table className="pe-table pe-all-table">
            <thead><tr>
              <th>Item</th><th className="r">Pack</th><th className="r">Invoice cost</th><th className="r">POS cost</th><th className="r">POS retail</th>
              <th className="r">Margin now</th><th className="r">New retail</th><th>Status</th>
            </tr></thead>
            <tbody>
              {shown.map(({ l, f }) => {
                const t = typed(l)
                const tn = t === '' ? null : Number(t)
                const newMargin = tn > 0 ? marginOf(tn, l.unitCost) : null
                const sug = f.low && t === '' ? suggestPrice(l.unitCost) : null
                return (
                  <tr key={l.lineId} className={`pe-all-${f.state}`}>
                    <td data-label="">
                      <div className="pe-item">{l.description || '—'}</div>
                      <div className="pe-sub">{[l.upc || (l.posUpc ? `POS UPC ${l.posUpc}` : 'no UPC'), l.department].filter(Boolean).join(' · ')}</div>
                      {(l.tasks.length > 0 || l.issueType) && <div className="pe-all-tasks">{l.issueType && <span className={`pe-tk pe-issue${l.issueGone ? ' gone' : ''}`}>⚠ {issueText(l)}</span>}{l.tasks.map(k => <span key={k} className={`pe-tk t-${k}`}>{({ create: 'create', retail: 'retail', cost: 'cost', pack: 'pack', qoh: l.qohMaybeCounted ? `QOH already ${Math.round(l.addUnits)}? check` : `+${Math.round(l.addUnits)} QOH` })[k]}</span>)}</div>}
                    </td>
                    <td className="r" data-label="Pack">{l.caseCount}</td>
                    <td className="r" data-label="Invoice cost"><b>{money(l.unitCost)}</b><div className="pe-sub">{money(l.caseCostAfterFree)} a case</div></td>
                    <td className="r" data-label="POS cost">{money(f.posCost)}
                      {f.costDiff !== null && Math.abs(f.costDiff) > 0.5 && <div className={`pe-diff ${f.costDiff > 0 ? 'up' : 'down'}`}>{f.costDiff > 0 ? '▲' : '▼'} {Math.abs(f.costDiff).toFixed(0)}%</div>}
                    </td>
                    <td className="r" data-label="POS retail">{money(f.baseRetail)}</td>
                    <td className={`r pe-m${f.low ? ' low' : ''}`} data-label="Margin now">{pct(f.marginNow)}</td>
                    <td className="r" data-label="New retail">
                      {canPrice ? (
                        <>
                          <input className="pe-price" inputMode="decimal" value={t} placeholder="—" onChange={e => setPrices(p => ({ ...p, [l.lineId]: e.target.value.replace(/[^0-9.]/g, '') }))} />
                          {sug && <button className="pe-link pe-sug" onClick={() => setPrices(p => ({ ...p, [l.lineId]: sug.toFixed(2) }))}>use {money(sug)}</button>}
                        </>
                      ) : money(l.newRetail)}
                      {newMargin !== null && <div className={`pe-sub pe-m${newMargin < limit ? ' low' : ''}`}>{pct(newMargin)} margin</div>}
                    </td>
                    <td data-label="Status"><span className={`pe-state ${f.state === 'none' || f.state === 'gone' ? 'ok' : f.state === 'new' ? 'open' : f.state}`}>{STATE_LABEL[f.state]}</span>
                      {canDo && (canSendLine(l) || f.state === 'open') && (
                        <div className="pe-all-act">
                          {canSendLine(l) && <button className="pe-primary" disabled={!!busy} onClick={() => send([l.lineId])}>⇪ Send</button>}
                          {f.state === 'open' && <button className="inv-btn" disabled={!!busy} onClick={() => done([l.lineId])}>Done</button>}
                        </div>
                      )}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}

      {canPrice && pricesDirty && (
        <div className="pe-all-save">
          <span>You have unsaved new prices.</span>
          <button className="inv-btn" onClick={() => setPrices({})}>Discard</button>
          <button className="pe-primary" disabled={!!busy} onClick={savePrices}>{busy === 'prices' ? 'Saving…' : 'Save prices'}</button>
        </div>
      )}
    </section>
  )
}
