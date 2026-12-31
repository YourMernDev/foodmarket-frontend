import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { fetchPettyCash, savePettyCashCount, savePettyCashSetAmount, savePettyCashPar, savePettyCashMove, removePettyCashMove } from '../api.js'
import ConfirmModal from './ConfirmModal.jsx'

// Petty Cash = the store's change fund (rolls of coins + small bills for giving
// cashiers change). Not the Balance Sheet. Count with big + / − buttons (or type
// the number), see the total against the set amount and against what the fund
// should hold by the records, save the count with who counted and when.
// Give out (rolls to a register, cash to the bank) and Add in (bank refill,
// returned from a register) are manager-only (pettyCash.moves); anyone counting
// can Exchange (bills in = change out, same total). All are logged; "Should have now" = last count + in − out.
// History: everyone's with pettyCash.viewHistory, otherwise your own.
// Carry amounts (managers): how many of each roll / bill the fund always
// keeps; the set amount is their total. Rows, Totals and History show keep / need.
// Totals are re-worked on the server (petty-cash.php).

// key, cents per unit, button label, row label. Must match PETTY_CASH_DENOMS in petty-cash.php.
export const PETTY_CASH_DENOMS = {
  rolls: [
    { key: 'roll_pennies', cents: 50, btn: '50 ¢', name: 'Pennies' },
    { key: 'roll_nickels', cents: 200, btn: '$2', name: 'Nickels' },
    { key: 'roll_dimes', cents: 500, btn: '$5', name: 'Dimes' },
    { key: 'roll_quarters', cents: 1000, btn: '$10', name: 'Quarters' },
  ],
  coins: [
    { key: 'coin_pennies', cents: 1, btn: '1 ¢', name: 'Pennies' },
    { key: 'coin_nickels', cents: 5, btn: '5 ¢', name: 'Nickels' },
    { key: 'coin_dimes', cents: 10, btn: '10 ¢', name: 'Dimes' },
    { key: 'coin_quarters', cents: 25, btn: '25 ¢', name: 'Quarters' },
    { key: 'coin_dollars', cents: 100, btn: '$1', name: 'Coins' },
  ],
  bills: [
    { key: 'bill_1', cents: 100, btn: '$1', name: 'Bills' },
    { key: 'bill_5', cents: 500, btn: '$5', name: 'Bills' },
    { key: 'bill_10', cents: 1000, btn: '$10', name: 'Bills' },
    { key: 'bill_20', cents: 2000, btn: '$20', name: 'Bills' },
    { key: 'bill_50', cents: 5000, btn: '$50', name: 'Bills' },
    { key: 'bill_100', cents: 10000, btn: '$100', name: 'Bills' },
  ],
}
// Loose coins are not counted any more. Their keys stay in PETTY_CASH_DENOMS so that
// History can still show older records that have them.
const RECORD_GROUPS = [
  { id: 'rolls', label: 'Rolls' },
  { id: 'coins', label: 'Coins' },
  { id: 'bills', label: 'Bills' },
]
const GROUPS = RECORD_GROUPS.filter(g => g.id !== 'coins')
const ALL_DENOMS = GROUPS.flatMap(g => PETTY_CASH_DENOMS[g.id].map(d => ({ ...d, group: g.id })))
// Must match PETTY_CASH_MOVE_REASONS in petty-cash.php.
const MOVE_REASONS = {
  out: [
    { id: 'register', label: 'To a register' },
    { id: 'bank', label: 'To the bank' },
    { id: 'other', label: 'Other' },
  ],
  in: [
    { id: 'bank', label: 'Bank refill' },
    { id: 'returned', label: 'Back from a register' },
    { id: 'other', label: 'Other' },
  ],
}
const DRAFT_KEY = 'orv_petty_cash_draft'

const fmt = cents => (cents < 0 ? '-' : '') + '$' + (Math.abs(cents) / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const groupCents = (counts, gid) => PETTY_CASH_DENOMS[gid].reduce((s, d) => s + (Number(counts[d.key]) || 0) * d.cents, 0)
const totalCents = counts => GROUPS.reduce((s, g) => s + groupCents(counts, g.id), 0)
function rowLabel(d, group) {
  if (group === 'rolls') return `${d.name} roll (${d.btn})`
  if (group === 'bills') return `${d.btn} bills`
  return d.key === 'coin_dollars' ? 'Dollar coins' : `${d.name} (${d.btn})`
}
function fmtWhen(s) {
  if (!s) return ''
  const d = new Date(String(s).replace(' ', 'T'))
  if (isNaN(d)) return s
  return d.toLocaleString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' })
}
function moveTitle(m) {
  const reg = m.register ? ` · ${m.register}` : ''
  if (m.direction === 'ex') return `Exchange${reg}`
  if (m.direction === 'out') return m.reason === 'bank' ? 'Sent to the bank' : m.reason === 'register' ? `Given to a register${reg}` : `Given out${reg}`
  return m.reason === 'bank' ? 'Bank refill' : m.reason === 'returned' ? `Back from a register${reg}` : `Added in${reg}`
}

// Each roll / coin / bill against the carry amounts: [{ d, have, keep, gap }] (gap < 0 = need more).
function parGaps(counts, par) {
  if (!par) return []
  return ALL_DENOMS
    .map(d => ({ d, have: Math.max(0, Number(counts?.[d.key]) || 0), keep: Number(par[d.key]) || 0 }))
    .filter(x => x.keep > 0 || x.have > 0)
    .map(x => ({ ...x, gap: x.have - x.keep }))
}
const unitName = (d, n) => {
  const label = rowLabel(d, d.group).toLowerCase()
  return n === 1 ? label.replace(/ bills$/, ' bill') : label.replace(/ roll \(/, ' rolls (')
}

// "Need 3 quarter rolls ($30.00) · 2 extra $20 bills" list for Totals / History.
function ParGapList({ counts, par, label }) {
  const gaps = parGaps(counts, par).filter(x => x.gap !== 0)
  const short = gaps.filter(x => x.gap < 0)
  const extra = gaps.filter(x => x.gap > 0)
  const needCents = short.reduce((sum, x) => sum - x.gap * x.d.cents, 0)
  return (
    <div className="ptc-par-list">
      <div className="ptc-tot-head"><span>{label}</span>{short.length === 0 && extra.length === 0 ? <span className="ptc-diff ptc-diff-even">All at carry amounts</span> : null}</div>
      {short.length > 0 && (
        <>
          <div className="ptc-par-sub need">Need to bring in · {fmt(needCents)}</div>
          {short.map(x => (
            <div key={x.d.key} className="ptc-tot-line"><span>{-x.gap} × {unitName(x.d, -x.gap)} <small>(have {x.have}, keep {x.keep})</small></span><span>{fmt(-x.gap * x.d.cents)}</span></div>
          ))}
        </>
      )}
      {extra.length > 0 && (
        <>
          <div className="ptc-par-sub extra">More than the carry amount</div>
          {extra.map(x => (
            <div key={x.d.key} className="ptc-tot-line"><span>{x.gap} × {unitName(x.d, x.gap)} <small>(have {x.have}, keep {x.keep})</small></span><span>{fmt(x.gap * x.d.cents)}</span></div>
          ))}
        </>
      )}
    </div>
  )
}

function DiffBadge({ diff, suffix = '' }) {
  if (diff === null || diff === undefined) return null
  if (diff === 0) return <span className="ptc-diff ptc-diff-even">Even{suffix}</span>
  return diff < 0
    ? <span className="ptc-diff ptc-diff-short">Short {fmt(-diff)}{suffix}</span>
    : <span className="ptc-diff ptc-diff-over">Over {fmt(diff)}{suffix}</span>
}

function Breakdown({ counts, sign = '' }) {
  return RECORD_GROUPS.map(g => {
    const rows = PETTY_CASH_DENOMS[g.id].filter(d => counts?.[d.key])
    if (!rows.length) return null
    return (
      <div key={g.id} className="ptc-tot-group">
        <div className="ptc-tot-head"><span>{g.label}</span><b>{sign}{fmt(groupCents(counts, g.id))}</b></div>
        {rows.map(d => (
          <div key={d.key} className="ptc-tot-line"><span>{counts[d.key]} × {rowLabel(d, g.id)}</span><span>{fmt(counts[d.key] * d.cents)}</span></div>
        ))}
      </div>
    )
  })
}

function loadDraft() {
  try { const v = JSON.parse(localStorage.getItem(DRAFT_KEY) || '{}'); return v && typeof v === 'object' ? v : {} } catch { return {} }
}

// + / − rows for every bill and roll, used by the pop-ups.
function DenomGrid({ counts, setCounts, keys = null }) {
  const bump = (key, by) => setCounts(c => ({ ...c, [key]: Math.max(0, (Number(c[key]) || 0) + by) }))
  const typeCount = (key, raw) => {
    const v = String(raw).replace(/\D+/g, '').slice(0, 6)
    setCounts(c => ({ ...c, [key]: v === '' ? '' : Number(v) }))
  }
  const shownIn = g => PETTY_CASH_DENOMS[g.id].filter(d => !keys || keys.includes(d.key))
  return GROUPS.filter(g => shownIn(g).length).map(g => (
    <div key={g.id} className="ptc-mini-group">
      <div className="ptc-mini-title">{g.label}</div>
      {shownIn(g).map(d => {
        const n = Number(counts[d.key]) || 0
        return (
          <div key={d.key} className={`ptc-mini-row${n ? ' has' : ''}`}>
            <span className="ptc-mini-label">{rowLabel(d, g.id)}</span>
            <button className="ptc-mini-btn" onClick={() => bump(d.key, -1)} disabled={!n} aria-label={`One less ${rowLabel(d, g.id)}`}>−</button>
            <input className="ptc-mini-count" inputMode="numeric" value={counts[d.key] ?? ''} placeholder="0" onFocus={e => e.target.select()}
              onChange={e => typeCount(d.key, e.target.value)} aria-label={`${rowLabel(d, g.id)} number`} />
            <button className="ptc-mini-btn plus" onClick={() => bump(d.key, 1)} aria-label={`One more ${rowLabel(d, g.id)}`}>+</button>
          </div>
        )
      })}
    </div>
  ))
}

const countsTotal = counts => ALL_DENOMS.reduce((sum, d) => sum + (Number(counts[d.key]) || 0) * d.cents, 0)

// Bank trip: from the records and the carry amounts, what to take to the bank and what to bring back.
// Saved as a money-out and a money-in, both with reason "bank".
function BankTripModal({ par, have, me, people, onClose, onSave, onSetPar }) {
  const [plan] = useState(() => {
    const take = {}, bring = {}
    if (par && have) {
      ALL_DENOMS.forEach(d => {
        const extra = Math.max(0, Number(have[d.key]) || 0) - (Number(par[d.key]) || 0)
        if (extra > 0) take[d.key] = extra
        if (extra < 0) bring[d.key] = -extra
      })
    }
    return { take, bring }
  })
  const [take, setTake] = useState(plan.take)
  const [bring, setBring] = useState(plan.bring)
  const [takeAll, setTakeAll] = useState(false)
  const [bringAll, setBringAll] = useState(false)
  const [who, setWho] = useState('')
  const [saving, setSaving] = useState(false)
  const [acceptGap, setAcceptGap] = useState(false)
  const [gapNote, setGapNote] = useState('')
  const takeSaved = useRef(false)
  const takeTotal = countsTotal(take)
  const bringTotal = countsTotal(bring)
  const gap = bringTotal - takeTotal - (countsTotal(plan.bring) - countsTotal(plan.take))
  const notGiven = ALL_DENOMS.map(d => ({ d, n: (plan.bring[d.key] || 0) - (Number(bring[d.key]) || 0) })).filter(x => x.n > 0)
  const notGivenText = notGiven.map(({ d, n }) => (d.group === 'rolls' ? `${d.name}: ${n} roll${n === 1 ? '' : 's'}` : `${d.btn} bills: ${n}`)).join(', ')
  const gapOk = gap === 0 || (acceptGap && gapNote.trim())
  const nothingToDo = !Object.keys(plan.take).length && !Object.keys(plan.bring).length

  useEffect(() => {
    const onKey = e => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  async function save() {
    setSaving(true)
    const asCounts = c => Object.fromEntries(ALL_DENOMS.map(d => [d.key, Number(c[d.key]) || 0]))
    const person = who.trim()
    const notes = ['Bank trip', notGivenText && `bank did not have ${notGivenText}`, gap !== 0 && `${fmt(Math.abs(gap))} ${gap < 0 ? 'missing' : 'extra'}: ${gapNote.trim()}`]
      .filter(Boolean).join(' · ').slice(0, 500)
    let ok = true
    if (takeTotal && !takeSaved.current) {
      ok = await onSave({ direction: 'out', reason: 'bank', placedBy: me || '', takenBy: person, register: '', counts: asCounts(take), notes })
      takeSaved.current = ok
    }
    if (ok && bringTotal) ok = await onSave({ direction: 'in', reason: 'bank', placedBy: person, takenBy: me || '', register: '', counts: asCounts(bring), notes })
    setSaving(false)
    if (ok) onClose()
  }

  const section = (label, counts, setCounts, planned, showAll, setShowAll, sum) => (
    <>
      <div className="ptc-tot-head"><span>{label}</span><b>{fmt(sum)}</b></div>
      {!showAll && !Object.keys(planned).length && <div className="ptc-tot-none">Nothing</div>}
      <DenomGrid counts={counts} setCounts={setCounts} keys={showAll ? null : Object.keys(planned)} />
      {!showAll && <button className="ptc-link" onClick={() => setShowAll(true)}>Add something else</button>}
    </>
  )

  return createPortal(
    <div className="ptc-modal-back" onClick={onClose}>
      <div className="ptc-modal" role="dialog" aria-label="Bank trip" onClick={e => e.stopPropagation()}>
        <div className="ptc-modal-head in">
          <b>🏦 Bank trip</b>
          <button className="ptc-modal-x" onClick={onClose} aria-label="Close">×</button>
        </div>
        <div className="ptc-modal-body">
          {!par ? (
            <>
              <div className="ptc-par-intro">First set how many of each roll and bill the fund should keep. Then this screen works out what to take and bring back.</div>
              {onSetPar && <button className="ptc-link" onClick={() => { onClose(); onSetPar() }}>Set carry amounts</button>}
            </>
          ) : !have ? (
            <div className="ptc-par-intro">Count the fund and save it once. After that this screen works out what to take and bring back.</div>
          ) : (
            <>
              <div className="ptc-par-intro">
                {nothingToDo ? 'By the records the fund has exactly what it should. No bank trip needed.' : 'Worked out from the records. Change a number only if the bank gave you something different.'}
              </div>
              {section('Take to the bank', take, setTake, plan.take, takeAll, setTakeAll, takeTotal)}
              {section('Bring back', bring, setBring, plan.bring, bringAll, setBringAll, bringTotal)}
              {notGiven.length > 0 && <div className="ptc-warn">Bank did not have: {notGivenText}. The next bank trip will list it again.</div>}
              {gap < 0 && (
                <div className="ptc-warn">
                  <b>{fmt(-gap)} is not entered yet.</b> If you brought that money back as bills, add the bills under Bring back.
                  {!bringAll && <> <button className="ptc-link" onClick={() => setBringAll(true)}>Add the bills</button></>}
                </div>
              )}
              {gap > 0 && <div className="ptc-warn"><b>{fmt(gap)} more than expected.</b> Check the numbers.</div>}
              {gap !== 0 && (
                <label className="ptc-field">
                  <span><input type="checkbox" checked={acceptGap} onChange={e => setAcceptGap(e.target.checked)} /> The money really is {gap < 0 ? 'missing' : 'extra'} — save anyway</span>
                  {acceptGap && <input value={gapNote} maxLength={200} onChange={e => setGapNote(e.target.value)} placeholder="What happened?" />}
                </label>
              )}
              <label className="ptc-field">
                <span>Who is going to the bank</span>
                <input list="ptc-people" value={who} maxLength={120} onChange={e => setWho(e.target.value)} placeholder="Pick or type a name" />
                <datalist id="ptc-people">{(people || []).map(name => <option key={name} value={name} />)}</datalist>
              </label>
            </>
          )}
        </div>
        <div className="ptc-modal-foot">
          <button className="ptc-set-cancel-dark" onClick={onClose}>Close</button>
          {par && have && (
            <button className="ptc-save" disabled={(!takeTotal && !bringTotal) || !who.trim() || !gapOk || saving} onClick={save}>{saving ? 'Saving…' : "I'm back — save it"}</button>
          )}
        </div>
      </div>
    </div>,
    document.body
  )
}

// Exchange pop-up (anyone counting the fund): what you put in → what you need.
// Both must be the same amount, so the fund total never changes — only the mix.
// Saved with your name; the next count shows any gap per bill / roll.
function ExchangeModal({ registers, expectedCounts, onClose, onSave }) {
  const [step, setStep] = useState(1)
  const [inCounts, setInCounts] = useState({})
  const [outCounts, setOutCounts] = useState({})
  const [register, setRegister] = useState('')
  const [notes, setNotes] = useState('')
  const [saving, setSaving] = useState(false)
  const inTotal = totalCents(inCounts)
  const outTotal = totalCents(outCounts)
  const left = inTotal - outTotal
  // Taking out more than the records say is in the fund — a warning only, as in Give out.
  const overdrawn = expectedCounts
    ? ALL_DENOMS.filter(d => (Number(outCounts[d.key]) || 0) - (Number(inCounts[d.key]) || 0) > Math.max(0, expectedCounts[d.key] || 0))
    : []

  async function save() {
    setSaving(true)
    const clean = c => Object.fromEntries(ALL_DENOMS.map(d => [d.key, Number(c[d.key]) || 0]))
    const ok = await onSave({ direction: 'ex', reason: 'exchange', register: register.trim(), counts: clean(inCounts), outCounts: clean(outCounts), notes })
    setSaving(false)
    if (ok) onClose()
  }

  useEffect(() => {
    const onKey = e => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  return createPortal(
    <div className="ptc-modal-back" onClick={onClose}>
      <div className="ptc-modal" role="dialog" aria-label="Exchange" onClick={e => e.stopPropagation()}>
        <div className="ptc-modal-head ex">
          <b>⇄ Exchange</b>
          <button className="ptc-modal-x" onClick={onClose} aria-label="Close">×</button>
        </div>
        <div className="ptc-modal-body">
          {step === 1 ? (
            <>
              <div className="ptc-step">1. What are you putting in?</div>
              <DenomGrid counts={inCounts} setCounts={setInCounts} />
            </>
          ) : (
            <>
              <div className="ptc-ex-recap">
                <span>Putting in <b>{fmt(inTotal)}</b></span>
                <button className="ptc-link" onClick={() => setStep(1)}>Change</button>
              </div>
              <div className="ptc-step">2. What do you need?</div>
              <div className={`ptc-ex-left${left === 0 ? ' even' : left < 0 ? ' over' : ''}`}>
                {left === 0 ? `Even — ${fmt(inTotal)} in, ${fmt(outTotal)} out` : left > 0 ? `Still ${fmt(left)} to pick` : `${fmt(-left)} too much — take less`}
              </div>
              {overdrawn.length > 0 && (
                <div className="ptc-warn">The records say the fund has fewer {overdrawn.map(d => rowLabel(d, d.group).toLowerCase()).join(', ')} than you are taking out. You can still save it — the next count will show the real amount.</div>
              )}
              <DenomGrid counts={outCounts} setCounts={setOutCounts} />
              <label className="ptc-field">
                <span>Register (optional)</span>
                <input list="ptc-registers" value={register} maxLength={80} onChange={e => setRegister(e.target.value)} placeholder="e.g. Register 3" />
                <datalist id="ptc-registers">{(registers || []).map(p => <option key={p} value={p} />)}</datalist>
              </label>
              <label className="ptc-field">
                <span>Note (optional)</span>
                <input value={notes} maxLength={500} onChange={e => setNotes(e.target.value)} />
              </label>
            </>
          )}
        </div>
        <div className="ptc-modal-foot">
          <button className="ptc-set-cancel-dark" onClick={step === 1 ? onClose : () => setStep(1)}>{step === 1 ? 'Cancel' : 'Back'}</button>
          {step === 1 ? (
            <button className="ptc-save ptc-save-ex" disabled={!inTotal} onClick={() => setStep(2)}>Next · {fmt(inTotal)} in</button>
          ) : (
            <button className="ptc-save ptc-save-ex" disabled={!inTotal || left !== 0 || saving} onClick={save}>
              {saving ? 'Saving…' : `Exchange ${fmt(inTotal)}`}
            </button>
          )}
        </div>
      </div>
    </div>,
    document.body,
  )
}

// Carry amounts pop-up (managers): how many of each roll / coin / bill to keep.
// Saving makes the set amount their total. "Type one dollar total instead" goes
// back to the plain set amount (which clears the carry amounts when saved).
function ParModal({ par, onClose, onSave, onPlainAmount }) {
  const [counts, setCounts] = useState(() => ({ ...(par || {}) }))
  const [saving, setSaving] = useState(false)
  const total = totalCents(counts)

  async function save(clear) {
    setSaving(true)
    const clean = clear ? {} : Object.fromEntries(ALL_DENOMS.map(d => [d.key, Number(counts[d.key]) || 0]))
    const ok = await onSave(clean)
    setSaving(false)
    if (ok) onClose()
  }

  useEffect(() => {
    const onKey = e => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  return createPortal(
    <div className="ptc-modal-back" onClick={onClose}>
      <div className="ptc-modal" role="dialog" aria-label="Carry amounts" onClick={e => e.stopPropagation()}>
        <div className="ptc-modal-head in">
          <b>Carry amounts</b>
          <button className="ptc-modal-x" onClick={onClose} aria-label="Close">×</button>
        </div>
        <div className="ptc-modal-body">
          <div className="ptc-par-intro">How many of each should the fund always have? Every count then shows what is missing and what to bring in from the bank.</div>
          <div className="ptc-ex-left even">Set amount = {fmt(total)}</div>
          <DenomGrid counts={counts} setCounts={setCounts} />
          <div className="ptc-par-links">
            {par && <button className="ptc-link" onClick={() => save(true)} disabled={saving}>Clear carry amounts</button>}
            <button className="ptc-link" onClick={() => { onClose(); onPlainAmount() }}>Type one dollar total instead</button>
          </div>
        </div>
        <div className="ptc-modal-foot">
          <button className="ptc-set-cancel-dark" onClick={onClose}>Cancel</button>
          <button className="ptc-save" disabled={!total || saving} onClick={() => save(false)}>
            {saving ? 'Saving…' : `Save · set amount ${fmt(total)}`}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  )
}

// Give out / Add in pop-up: who is giving → who is taking, what for, register,
// what moved, note. Giving out: you give, someone takes. Adding in: someone
// brings it, you take it. Either name can be changed (pick from staff or type).
function MoveModal({ direction, me, people, registers, expectedCounts, onClose, onSave }) {
  const [reason, setReason] = useState(MOVE_REASONS[direction][0].id)
  const [placedBy, setPlacedBy] = useState(direction === 'out' ? (me || '') : '')
  const [takenBy, setTakenBy] = useState(direction === 'in' ? (me || '') : '')
  const [register, setRegister] = useState('')
  const [counts, setCounts] = useState({})
  const [notes, setNotes] = useState('')
  const [saving, setSaving] = useState(false)
  const total = totalCents(counts)
  const showRegister = reason === 'register' || reason === 'returned' || reason === 'other'
  const peopleOk = placedBy.trim() && takenBy.trim()
  const giverLabel = direction === 'out' ? 'Who is giving it' : reason === 'bank' ? 'Who brought it from the bank' : 'Who is bringing it'
  const takerLabel = direction === 'out' ? (reason === 'bank' ? 'Who is taking it to the bank' : 'Who is taking it') : 'Who is taking it in'
  const bump = (key, by) => setCounts(c => ({ ...c, [key]: Math.max(0, (Number(c[key]) || 0) + by) }))
  const typeCount = (key, raw) => {
    const v = String(raw).replace(/\D+/g, '').slice(0, 6)
    setCounts(c => ({ ...c, [key]: v === '' ? '' : Number(v) }))
  }
  // Giving out more than the records say is in the fund — a warning only (records can be off).
  const overdrawn = direction === 'out' && expectedCounts
    ? ALL_DENOMS.filter(d => (Number(counts[d.key]) || 0) > Math.max(0, expectedCounts[d.key] || 0))
    : []

  async function save() {
    setSaving(true)
    const clean = Object.fromEntries(ALL_DENOMS.map(d => [d.key, Number(counts[d.key]) || 0]))
    const ok = await onSave({ direction, reason, placedBy: placedBy.trim(), takenBy: takenBy.trim(), register: showRegister ? register.trim() : '', counts: clean, notes })
    setSaving(false)
    if (ok) onClose()
  }

  useEffect(() => {
    const onKey = e => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  return createPortal(
    <div className="ptc-modal-back" onClick={onClose}>
      <div className="ptc-modal" role="dialog" aria-label={direction === 'out' ? 'Give out' : 'Add in'} onClick={e => e.stopPropagation()}>
        <div className={`ptc-modal-head ${direction}`}>
          <b>{direction === 'out' ? '↗ Give out' : '↙ Add in'}</b>
          <button className="ptc-modal-x" onClick={onClose} aria-label="Close">×</button>
        </div>
        <div className="ptc-modal-body">
          <div className="ptc-step">1. What is it for?</div>
          <div className="ptc-reasons">
            {MOVE_REASONS[direction].map(x => (
              <button key={x.id} className={`ptc-reason${reason === x.id ? ' active' : ''}`} onClick={() => setReason(x.id)}>{x.label}</button>
            ))}
          </div>
          <div className="ptc-step">2. Who is giving and who is taking?</div>
          <div className="ptc-people">
            <label className="ptc-person">
              <span>{giverLabel}</span>
              <input list="ptc-people" value={placedBy} maxLength={120} onChange={e => setPlacedBy(e.target.value)} onFocus={e => e.target.select()} placeholder="Pick or type a name" />
            </label>
            <div className="ptc-people-arrow" aria-hidden="true">→</div>
            <label className="ptc-person">
              <span>{takerLabel}</span>
              <input list="ptc-people" value={takenBy} maxLength={120} onChange={e => setTakenBy(e.target.value)} onFocus={e => e.target.select()} placeholder="Pick or type a name" />
            </label>
            <datalist id="ptc-people">{(people || []).map(p => <option key={p} value={p} />)}</datalist>
          </div>
          {showRegister && (
            <label className="ptc-field">
              <span>Register (optional)</span>
              <input list="ptc-registers" value={register} maxLength={80} onChange={e => setRegister(e.target.value)} placeholder="e.g. Register 3" />
              <datalist id="ptc-registers">{(registers || []).map(p => <option key={p} value={p} />)}</datalist>
            </label>
          )}
          <div className="ptc-step">3. What is {direction === 'out' ? 'being taken' : 'coming in'}?</div>
          {GROUPS.map(g => (
            <div key={g.id} className="ptc-mini-group">
              <div className="ptc-mini-title">{g.label}</div>
              {PETTY_CASH_DENOMS[g.id].map(d => {
                const n = Number(counts[d.key]) || 0
                return (
                  <div key={d.key} className={`ptc-mini-row${n ? ' has' : ''}`}>
                    <span className="ptc-mini-label">{rowLabel(d, g.id)}</span>
                    <button className="ptc-mini-btn" onClick={() => bump(d.key, -1)} disabled={!n} aria-label={`One less ${rowLabel(d, g.id)}`}>−</button>
                    <input className="ptc-mini-count" inputMode="numeric" value={counts[d.key] ?? ''} placeholder="0" onFocus={e => e.target.select()}
                      onChange={e => typeCount(d.key, e.target.value)} aria-label={`${rowLabel(d, g.id)} number`} />
                    <button className="ptc-mini-btn plus" onClick={() => bump(d.key, 1)} aria-label={`One more ${rowLabel(d, g.id)}`}>+</button>
                  </div>
                )
              })}
            </div>
          ))}
          {overdrawn.length > 0 && (
            <div className="ptc-warn">The records say the fund has fewer {overdrawn.map(d => rowLabel(d, d.group).toLowerCase()).join(', ')} than this. You can still save it — the next count will show the real amount.</div>
          )}
          <label className="ptc-field">
            <span>Note (optional)</span>
            <input value={notes} maxLength={500} onChange={e => setNotes(e.target.value)} />
          </label>
        </div>
        <div className="ptc-modal-foot">
          <button className="ptc-set-cancel-dark" onClick={onClose}>Cancel</button>
          <button className={`ptc-save ptc-save-${direction}`} disabled={!total || saving || !peopleOk} onClick={save}>
            {saving ? 'Saving…' : `${direction === 'out' ? 'Give out' : 'Add in'} ${fmt(total)}`}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  )
}

export default function PettyCashTab({ session, toast }) {
  const token = session?.token
  const [view, setView] = useState('rolls')
  const [counts, setCounts] = useState(() => loadDraft().counts || {})
  const [notes, setNotes] = useState(() => loadDraft().notes || '')
  const [data, setData] = useState(null)
  const [loadError, setLoadError] = useState('')
  const [saving, setSaving] = useState(false)
  const [confirm, setConfirm] = useState(null) // 'save' | 'clear' | { removeMove }
  const [editingSet, setEditingSet] = useState(false)
  const [setInput, setSetInput] = useState('')
  const [openId, setOpenId] = useState(null) // 'c12' / 'm7'
  const [moveDir, setMoveDir] = useState(null) // 'out' | 'in' | 'ex'
  const [parOpen, setParOpen] = useState(false)
  const [histFilter, setHistFilter] = useState('all')

  async function load() {
    const res = await fetchPettyCash(token)
    if (!res.ok) { setLoadError(res.error || 'Could not load petty cash'); return }
    setLoadError('')
    setData(res)
  }
  useEffect(() => { load() }, [token]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    try { localStorage.setItem(DRAFT_KEY, JSON.stringify({ counts, notes })) } catch { /* private window */ }
  }, [counts, notes])

  const total = useMemo(() => totalCents(counts), [counts])
  const setAmount = data?.setAmountCents ?? null
  const expected = data?.expectedCents ?? null
  const expectedCounts = data?.expectedCounts || null
  const parCounts = data?.parCounts || null
  const diff = setAmount === null ? null : total - setAmount
  const expDiff = expected === null ? null : total - expected
  const anyCounted = ALL_DENOMS.some(d => (Number(counts[d.key]) || 0) > 0)
  // Before anyone counts, Totals shows what is in the box by the records.
  const byRecords = !anyCounted && !!expectedCounts
  const shownCounts = byRecords ? Object.fromEntries(ALL_DENOMS.map(d => [d.key, Math.max(0, expectedCounts[d.key] || 0)])) : counts
  const canViewTotals = !!data?.canViewTotals

  function bump(key, by) {
    setCounts(c => ({ ...c, [key]: Math.max(0, (Number(c[key]) || 0) + by) }))
  }
  function typeCount(key, raw) {
    const v = String(raw).replace(/\D+/g, '').slice(0, 6)
    setCounts(c => ({ ...c, [key]: v === '' ? '' : Number(v) }))
  }

  async function doSave() {
    setConfirm(null)
    setSaving(true)
    const clean = Object.fromEntries(ALL_DENOMS.map(d => [d.key, Number(counts[d.key]) || 0]))
    const res = await savePettyCashCount(token, clean, notes)
    setSaving(false)
    if (!res.ok) { toast?.error?.(res.error || 'Could not save the count'); return }
    toast?.success?.(`Count saved — ${fmt(res.count.totalCents)}`)
    setCounts({})
    setNotes('')
    setOpenId(`c${res.count.id}`)
    setHistFilter('all')
    setView('history')
    load() // the new count resets "Should have now"
  }

  async function saveMove(move) {
    const res = await savePettyCashMove(token, move)
    if (!res.ok) { toast?.error?.(res.error || 'Could not save'); return false }
    toast?.success?.(`${moveTitle(res.move)} — ${fmt(res.move.totalCents)}`)
    const addName = (list, n) => (n && !(list || []).includes(n) ? [...(list || []), n] : list)
    setData(d => d ? { ...d, moves: [res.move, ...(d.moves || [])], expectedCents: res.expectedCents, expectedCounts: res.expectedCounts,
      people: addName(addName(d.people, res.move.placedBy), res.move.takenBy),
      registers: res.move.register && !(d.registers || []).includes(res.move.register) ? [res.move.register, ...(d.registers || [])] : d.registers } : d)
    return true
  }

  async function removeMove(m) {
    setConfirm(null)
    const res = await removePettyCashMove(token, m.id)
    if (!res.ok) { toast?.error?.(res.error || 'Could not remove it'); return }
    toast?.success?.('Entry removed')
    setData(d => d ? { ...d, moves: d.moves.map(x => x.id === m.id ? res.move : x), expectedCents: res.expectedCents, expectedCounts: res.expectedCounts } : d)
  }

  async function saveSetAmount() {
    const raw = setInput.trim().replace(/[$,\s]/g, '')
    if (raw !== '' && (isNaN(Number(raw)) || Number(raw) < 0)) { toast?.error?.('Enter the set amount in dollars, like 500'); return }
    const res = await savePettyCashSetAmount(token, raw === '' ? null : Number(raw))
    if (!res.ok) { toast?.error?.(res.error || 'Could not save the set amount'); return }
    toast?.success?.(res.setAmountCents === null ? 'Set amount removed' : `Set amount is now ${fmt(res.setAmountCents)}`)
    setEditingSet(false)
    load()
  }

  async function savePar(par) {
    const res = await savePettyCashPar(token, par)
    if (!res.ok) { toast?.error?.(res.error || 'Could not save the carry amounts'); return false }
    toast?.success?.(res.parCounts ? `Carry amounts saved — set amount ${fmt(res.setAmountCents)}` : 'Carry amounts cleared')
    load()
    return true
  }

  const history = useMemo(() => {
    if (!data) return []
    const items = [
      ...(histFilter === 'all' || histFilter === 'counts' ? (data.counts || []).map(c => ({ kind: 'c', at: c.countedAt, id: c.id, c })) : []),
      ...(histFilter === 'all' || histFilter === 'out' || histFilter === 'in' || histFilter === 'ex'
        ? (data.moves || []).filter(m => histFilter === 'all' || m.direction === histFilter).map(m => ({ kind: 'm', at: m.movedAt, id: m.id, m }))
        : []),
    ]
    // Newest first. Same second: a move is usually recorded right after a count, so it goes above.
    return items.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : (a.kind === 'c') - (b.kind === 'c') || b.id - a.id))
  }, [data, histFilter])

  if (loadError && !data) {
    return <div className="cm-empty">{loadError} <button className="ptc-link" onClick={load}>Try again</button></div>
  }

  const tabs = [...GROUPS, { id: 'totals', label: 'Totals' }, { id: 'history', label: 'History' }]

  return (
    <div className="ptc-wrap">
      <div className="ptc-head">
        <div className="ptc-head-top">
          <button className="ptc-clear" onClick={() => anyCounted && setConfirm('clear')} disabled={!anyCounted}>Clear</button>
          <div className="ptc-total">
            <div className="ptc-total-label">Petty cash counted</div>
            <div className="ptc-total-amt">{fmt(total)}</div>
          </div>
        </div>
        {data && !canViewTotals && (
          <div className="ptc-head-set"><span className="ptc-set-label">Count what is in the fund and save. A manager checks it against the records.</span></div>
        )}
        {canViewTotals && <div className="ptc-head-set">
          {editingSet ? (
            <div className="ptc-set-edit">
              <span>Set amount $</span>
              <input autoFocus inputMode="decimal" value={setInput} onChange={e => setSetInput(e.target.value)}
                onKeyDown={e => { if (e.key === 'Enter') saveSetAmount(); if (e.key === 'Escape') setEditingSet(false) }} placeholder="500" />
              <button className="ptc-set-save" onClick={saveSetAmount}>Save</button>
              <button className="ptc-set-cancel" onClick={() => setEditingSet(false)}>Cancel</button>
            </div>
          ) : (
            <>
              <span className="ptc-set-label">Set amount: <b>{setAmount === null ? 'not set' : fmt(setAmount)}</b>{parCounts && <span className="ptc-par-tag">by carry amounts</span>}</span>
              {data?.canSetAmount && (
                <button className="ptc-set-btn" onClick={() => setParOpen(true)}>
                  {setAmount === null ? 'Set it' : 'Change'}
                </button>
              )}
              {anyCounted && <DiffBadge diff={diff} suffix=" vs set" />}
            </>
          )}
        </div>}
        {canViewTotals && (
          <div className="ptc-head-set ptc-head-exp">
            {expected === null ? (
              <span className="ptc-set-label">Should have now: <b>count once to start</b></span>
            ) : (
              <span className="ptc-set-label" title={data.lastCount ? `Last count ${fmt(data.lastCount.totalCents)} (${fmtWhen(data.lastCount.countedAt)}, ${data.lastCount.countedBy}) + added − given out since` : ''}>
                Should have now: <b>{fmt(expected)}</b>
              </span>
            )}
            {anyCounted && <DiffBadge diff={expDiff} suffix=" vs records" />}
          </div>
        )}
      </div>

      {data && (
        <div className="ptc-moves-bar">
          <button className="ptc-move-btn ex" onClick={() => setMoveDir('ex')}>⇄ Exchange</button>
          {data.canMove && <button className="ptc-move-btn out" onClick={() => setMoveDir('out')}>↗ Give out</button>}
          {data.canMove && <button className="ptc-move-btn in" onClick={() => setMoveDir('in')}>↙ Add in</button>}
          {data.canMove && data.canViewTotals && <button className="ptc-move-btn bank" onClick={() => setMoveDir('bank')}>🏦 Bank trip</button>}
        </div>
      )}

      <div className="ptc-tabs" role="tablist">
        {tabs.map(t => (
          <button key={t.id} role="tab" aria-selected={view === t.id} className={`ptc-tab${view === t.id ? ' active' : ''}`} onClick={() => setView(t.id)}>
            {t.label}
            {PETTY_CASH_DENOMS[t.id] && groupCents(counts, t.id) > 0 && <span className="ptc-tab-sum">{fmt(groupCents(counts, t.id))}</span>}
          </button>
        ))}
      </div>

      {PETTY_CASH_DENOMS[view] && (
        <div className="ptc-rows">
          {PETTY_CASH_DENOMS[view].map(d => {
            const n = Number(counts[d.key]) || 0
            const exp = expectedCounts ? Math.max(0, expectedCounts[d.key] || 0) : null
            const keep = parCounts ? (parCounts[d.key] || 0) : null
            return (
              <div key={d.key} className="ptc-row">
                <button className="ptc-btn ptc-plus" onClick={() => bump(d.key, 1)} aria-label={`Add one ${rowLabel(d, view)}`}>
                  <span className="ptc-btn-amt">+ {d.btn}</span><span className="ptc-btn-name">{d.name}</span>
                </button>
                <div className="ptc-mid">
                  <input className="ptc-count" inputMode="numeric" value={counts[d.key] ?? ''} placeholder="0"
                    onChange={e => typeCount(d.key, e.target.value)} onFocus={e => e.target.select()} aria-label={`${rowLabel(d, view)} count`} />
                  <div className="ptc-row-amt">{fmt(n * d.cents)}</div>
                  {exp !== null && <div className={`ptc-row-exp${anyCounted && n !== exp ? ' off' : ''}`}>should be {exp}</div>}
                  {keep !== null && (keep > 0 || n > 0) && (
                    <div className={`ptc-row-keep${anyCounted && n < keep ? ' need' : anyCounted && n > keep ? ' extra' : ''}`}>
                      keep {keep}{anyCounted && n < keep ? ` · need ${keep - n}` : anyCounted && n > keep ? ` · ${n - keep} extra` : ''}
                    </div>
                  )}
                </div>
                <button className="ptc-btn ptc-minus" onClick={() => bump(d.key, -1)} disabled={n === 0} aria-label={`Take away one ${rowLabel(d, view)}`}>
                  <span className="ptc-btn-amt">− {d.btn}</span><span className="ptc-btn-name">{d.name}</span>
                </button>
              </div>
            )
          })}
        </div>
      )}

      {view === 'totals' && (
        <div className="ptc-totals">
          {byRecords && <div className="ptc-par-intro">In the box by the records. Start counting to see your own count here.</div>}
          {GROUPS.map(g => {
            const rows = PETTY_CASH_DENOMS[g.id].filter(d => (Number(shownCounts[d.key]) || 0) > 0)
            return (
              <div key={g.id} className="ptc-tot-group">
                <div className="ptc-tot-head"><span>{g.label}</span><b>{fmt(groupCents(shownCounts, g.id))}</b></div>
                {rows.length === 0 ? <div className="ptc-tot-none">{byRecords ? 'None' : 'None counted'}</div> : rows.map(d => (
                  <div key={d.key} className="ptc-tot-line">
                    <span>{shownCounts[d.key]} × {rowLabel(d, g.id)}</span><span>{fmt(shownCounts[d.key] * d.cents)}</span>
                  </div>
                ))}
              </div>
            )
          })}
          <div className="ptc-tot-grand"><span>{byRecords ? 'Total by the records' : 'Total'}</span><b>{fmt(byRecords ? expected : total)}</b></div>
          {setAmount !== null && (
            <div className="ptc-tot-line ptc-tot-vs"><span>Set amount {fmt(setAmount)}</span>{anyCounted ? <DiffBadge diff={diff} /> : <span>—</span>}</div>
          )}
          {expected !== null && (
            <div className="ptc-tot-line ptc-tot-vs"><span>Should have by the records {fmt(expected)}</span>{anyCounted ? <DiffBadge diff={expDiff} /> : <span>—</span>}</div>
          )}
          {parCounts && (anyCounted || expectedCounts) && (
            <ParGapList counts={anyCounted ? counts : expectedCounts} par={parCounts}
              label={anyCounted ? 'This count vs carry amounts' : 'By the records vs carry amounts'} />
          )}
          {parCounts === null && data?.canSetAmount && (
            <button className="ptc-link ptc-par-cta" onClick={() => setParOpen(true)}>Set carry amounts — how many of each roll / bill to keep</button>
          )}
          <label className="ptc-notes">
            <span>Notes (optional)</span>
            <textarea rows={2} maxLength={500} value={notes} onChange={e => setNotes(e.target.value)} placeholder="Anything the next person should know" />
          </label>
        </div>
      )}

      {view === 'history' && (
        <div className="ptc-history">
          <div className="ptc-hist-filters">
            {[['all', 'All'], ['counts', 'Counts'], ['ex', 'Exchanges'], ['out', 'Given out'], ['in', 'Added in']].map(([id, label]) => (
              <button key={id} className={`ptc-reason${histFilter === id ? ' active' : ''}`} onClick={() => setHistFilter(id)}>{label}</button>
            ))}
          </div>
          {!data ? <div className="cm-empty">Loading…</div> : history.length === 0 ? (
            <div className="cm-empty">Nothing here yet.</div>
          ) : (
            <>
              {!data.canViewHistory && <div className="ptc-hist-note">Showing your own entries only.</div>}
              {history.map(item => {
                const key = `${item.kind}${item.id}`
                const open = openId === key
                if (item.kind === 'c') {
                  const c = item.c
                  return (
                    <div key={key} className={`ptc-hist${open ? ' open' : ''}`}>
                      <button className="ptc-hist-row" onClick={() => setOpenId(open ? null : key)}>
                        <span className="ptc-hist-icon count">🧮</span>
                        <div className="ptc-hist-main">
                          <b>Counted {fmt(c.totalCents)}</b>
                          <span>{fmtWhen(c.countedAt)} · {c.countedBy}</span>
                        </div>
                        <div className="ptc-hist-badges">
                          <DiffBadge diff={c.expectedDiffCents} suffix=" vs records" />
                          <DiffBadge diff={c.diffCents} suffix=" vs set" />
                        </div>
                      </button>
                      {open && (
                        <div className="ptc-hist-detail">
                          <Breakdown counts={c.counts} />
                          <div className="ptc-tot-line"><span>Set amount at the time</span><span>{c.setAmountCents === null ? 'not set' : fmt(c.setAmountCents)}</span></div>
                          <div className="ptc-tot-line"><span>Should have by the records</span><span>{c.expectedCents === null ? '— (first count)' : fmt(c.expectedCents)}</span></div>
                          {c.parCounts && <ParGapList counts={c.counts} par={c.parCounts} label="Vs carry amounts at the time" />}
                          {c.notes && <div className="ptc-hist-notes">📝 {c.notes}</div>}
                        </div>
                      )}
                    </div>
                  )
                }
                const m = item.m
                return (
                  <div key={key} className={`ptc-hist${open ? ' open' : ''}${m.deletedAt ? ' removed' : ''}`}>
                    <button className="ptc-hist-row" onClick={() => setOpenId(open ? null : key)}>
                      <span className={`ptc-hist-icon ${m.direction}`}>{m.direction === 'out' ? '↗' : m.direction === 'ex' ? '⇄' : '↙'}</span>
                      <div className="ptc-hist-main">
                        <b>{m.direction === 'ex' ? '' : m.direction === 'out' ? '−' : '+'}{fmt(m.totalCents)} · {moveTitle(m)}</b>
                        {m.direction === 'ex'
                          ? <span className="ptc-hist-who">by <b>{m.placedBy}</b> · total stays the same</span>
                          : <span className="ptc-hist-who"><b>{m.placedBy}</b> → <b>{m.takenBy}</b></span>}
                        <span>{fmtWhen(m.movedAt)} · recorded by {m.movedBy}{m.deletedAt ? ` · removed by ${m.deletedBy}` : ''}</span>
                      </div>
                    </button>
                    {open && (
                      <div className="ptc-hist-detail">
                        {m.direction === 'ex' ? (
                          <>
                            <div className="ptc-ex-part">Put in</div>
                            <Breakdown counts={m.counts} sign="+" />
                            <div className="ptc-ex-part">Took out</div>
                            <Breakdown counts={m.outCounts} sign="−" />
                          </>
                        ) : <Breakdown counts={m.counts} />}
                        {m.notes && <div className="ptc-hist-notes">📝 {m.notes}</div>}
                        {data.canSetAmount && !m.deletedAt && (
                          <button className="ptc-remove" onClick={() => setConfirm({ removeMove: m })}>Remove this entry</button>
                        )}
                      </div>
                    )}
                  </div>
                )
              })}
            </>
          )}
        </div>
      )}

      {view !== 'history' && (
        <div className="ptc-footer">
          <button className="ptc-save" disabled={!anyCounted || saving} onClick={() => setConfirm('save')}>
            {saving ? 'Saving…' : `Save count · ${fmt(total)}`}
          </button>
        </div>
      )}

      {parOpen && (
        <ParModal par={parCounts} onClose={() => setParOpen(false)} onSave={savePar}
          onPlainAmount={() => { setSetInput(setAmount === null ? '' : String(setAmount / 100)); setEditingSet(true) }} />
      )}
      {moveDir === 'ex' && (
        <ExchangeModal registers={data?.registers} expectedCounts={expectedCounts} onClose={() => setMoveDir(null)} onSave={saveMove} />
      )}
      {moveDir === 'bank' && (
        <BankTripModal par={parCounts} have={expectedCounts} me={data?.me} people={data?.people} onClose={() => setMoveDir(null)} onSave={saveMove}
          onSetPar={data?.canSetAmount ? () => setParOpen(true) : null} />
      )}
      {(moveDir === 'out' || moveDir === 'in') && (
        <MoveModal direction={moveDir} me={data?.me} people={data?.people} registers={data?.registers} expectedCounts={expectedCounts} onClose={() => setMoveDir(null)} onSave={saveMove} />
      )}
      {confirm === 'save' && (
        <ConfirmModal
          message={`Save this petty cash count?\n\nTotal: ${fmt(total)}`
            + (expected !== null ? `\nShould have by the records: ${fmt(expected)} (${expDiff === 0 ? 'even' : expDiff < 0 ? `short ${fmt(-expDiff)}` : `over ${fmt(expDiff)}`})` : '')
            + (setAmount !== null ? `\nSet amount: ${fmt(setAmount)} (${diff === 0 ? 'even' : diff < 0 ? `short ${fmt(-diff)}` : `over ${fmt(diff)}`})` : '')
            + '\n\nIt is saved with your name and the time.'}
          confirmLabel="Save count"
          onConfirm={doSave}
          onCancel={() => setConfirm(null)}
        />
      )}
      {confirm === 'clear' && (
        <ConfirmModal
          message="Clear every number on this count and start over?"
          confirmLabel="Clear"
          danger
          onConfirm={() => { setCounts({}); setConfirm(null) }}
          onCancel={() => setConfirm(null)}
        />
      )}
      {confirm?.removeMove && (
        <ConfirmModal
          message={`Remove "${moveTitle(confirm.removeMove)} — ${fmt(confirm.removeMove.totalCents)}"?\n\nUse this for a mistake. It stays in History marked as removed and no longer counts toward "Should have now".`}
          confirmLabel="Remove"
          danger
          onConfirm={() => removeMove(confirm.removeMove)}
          onCancel={() => setConfirm(null)}
        />
      )}
    </div>
  )
}
