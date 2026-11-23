import { appPath } from '../frontEnd.js'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  fetchFinanceChecks, fetchFinanceCheckLog, createFinanceCheck, reprintFinanceCheck, voidFinanceCheck,
  saveFinanceCheckSettings, fetchFinanceCheckSignature, uploadFinanceCheckSignature, removeFinanceCheckSignature,
  fetchFinanceCheckBank, saveFinanceCheckBank, uploadFinanceMicrFont, removeFinanceMicrFont, emailFinanceCheck,
  fetchFinanceSheetBackground, uploadFinanceSheetBackground, removeFinanceSheetBackground, fetchFinanceMicrFont,
  saveFinanceNextCheckNumber,
} from '../api.js'
import DataTable, { useTableColumns, useTableSort } from './DataTable.jsx'
import ConfirmModal from './ConfirmModal.jsx'
import { usePersistedView } from '../persistedView.js'
import { loadPdfLogo } from '../pdfLogo.js'
import {
  amountInWords, formatCheckAmount, formatCheckDate, buildCheckPdf, buildFullCheckPdf, buildFullSheetPdf, buildAlignmentTestPdf,
  showPdf, openPendingTab, prepareSignatureImage, prepareSheetBackground, renderCheckPreview,
} from '../checkPdf.js'

// Finance → Checks. Checks print on the store's pre-printed check stock (bank,
// check number and MICR line already on the paper). Printing a check records it
// first — the number is used up even if the paper jams (Reprint / Void then).
// The specimen signature is only printed for access levels with
// finance.signChecks; every print / reprint / void is logged on the server.

const ymd = d => d.toLocaleDateString('en-CA')
const cleanAmount = v => String(v ?? '').replace(/[$,\s]/g, '')

async function printFromResponse(res, tab, settings) {
  const doc = await buildCheckPdf(res.check, { signature: res.signature, settings })
  return showPdf(doc, tab, `Check ${res.check.check_number}.pdf`)
}

// Complete check (blank paper) from a create/reprint response that carries bank + font.
// Returns the sheet to print (check in the chosen slot, no border — the stock has it)
// and the copy to email (top slot, with border, for the vendor's plain paper).
async function fullCheckFromResponse(res, settings, slot) {
  const logo = await loadPdfLogo()
  const base = { signature: res.signature, bank: res.bank, micrFont: res.micrFont, sheetBackground: res.sheetBackground, logo }
  const [doc, emailDoc] = await Promise.all([
    buildFullCheckPdf(res.check, { ...base, settings, slot }),
    buildFullCheckPdf(res.check, { ...base, settings: {}, slot: 1, border: true }),
  ])
  return { doc, emailDoc }
}
const SLOT_LABELS = { 1: 'Top', 2: 'Middle', 3: 'Bottom' }
const checkFileName = check => `Check ${check.check_number} - ${String(check.payee).replace(/[\\/:*?"<>|]+/g, '').slice(0, 60)}.pdf`

// After a complete check is made (or opened again from the list): download / open / email it.
export function CheckReady({ token, check, doc, emailDoc, onClose, toast }) {
  const [to, setTo] = useState(check.vendor_email || '')
  const [message, setMessage] = useState('')
  const [sending, setSending] = useState(false)
  const [sentTo, setSentTo] = useState(null)
  const [error, setError] = useState('')
  const [confirmSend, setConfirmSend] = useState(false)

  useEffect(() => {
    const onKey = e => { if (e.key === 'Escape' && !sending && !confirmSend) onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose, sending, confirmSend])

  function open() {
    const url = URL.createObjectURL(doc.output('blob'))
    const w = window.open(url, '_blank')
    if (!w) doc.save(checkFileName(check))
    setTimeout(() => URL.revokeObjectURL(url), 10 * 60 * 1000)
  }

  async function send() {
    setConfirmSend(false)
    setSending(true); setError('')
    const pdf = (emailDoc || doc).output('datauristring').split(',')[1]
    const res = await emailFinanceCheck(token, check.id, { to, message, pdf })
    setSending(false)
    if (!res.ok) return setError(res.error || 'The email could not be sent')
    setSentTo(res.sentTo || [to])
    toast?.success?.(`Check #${check.check_number} emailed`)
  }

  return createPortal(
    <div className="doc-upload-overlay" onMouseDown={e => { if (e.target === e.currentTarget && !sending) onClose() }}>
      <div className="doc-upload-box chk-ready-box">
        <div className="doc-upload-head">
          ✓ Check #{check.check_number} is ready
          <small className="fin-form-meta">{check.payee} · ${formatCheckAmount(check.amount)}{check.invoice_number ? ` · Invoice ${check.invoice_number}` : ''}</small>
        </div>
        <div className="doc-upload-body">
          <p className="fin-hint chk-note">The PDF was downloaded. Print it on a <strong>blank check sheet</strong> at 100% (“Actual size”), then mail it or hand it over. Keep the file private — it can be printed as a real check. The emailed copy has the check border drawn on, for the vendor's plain paper.</p>
          <div className="inv-row-actions chk-ready-actions">
            <button type="button" className="inv-btn" onClick={() => doc.save(checkFileName(check))}>⬇ Download again</button>
            <button type="button" className="inv-btn" onClick={open}>🖨 Open to print</button>
          </div>
          <div className="chk-panel">
            <h4>Email to vendor</h4>
            {sentTo ? <p className="chk-sent">✓ Sent to {sentTo.join(', ')}</p> : <>
              <label className="inv-field fin-field wide"><span>To</span>
                <input type="email" value={to} onChange={e => { setTo(e.target.value); setError('') }} placeholder="vendor@example.com" disabled={sending} />
                {!check.vendor_email && <small className="fin-hint">No email saved for this vendor (Inventory → Vendors).</small>}
              </label>
              <label className="inv-field fin-field wide"><span>Message (optional)</span>
                <textarea rows={2} value={message} maxLength={2000} onChange={e => setMessage(e.target.value)} disabled={sending} />
              </label>
              <div className="inv-row-actions chk-settings-actions">
                <button type="button" className="inv-btn primary" disabled={sending || !to.trim()} onClick={() => setConfirmSend(true)}>{sending ? 'Sending…' : 'Email check'}</button>
              </div>
            </>}
          </div>
          {error && <div className="fin-error">{error}</div>}
        </div>
        <div className="doc-upload-foot fin-form-foot">
          <span />
          <button type="button" className="inv-btn primary" disabled={sending} onClick={onClose}>Done</button>
        </div>
      </div>
      {confirmSend && (
        <ConfirmModal
          message={`Email check #${check.check_number} ($${formatCheckAmount(check.amount)}, ${Number(check.signed) === 1 ? "signed" : "unsigned — to be signed by hand"}) to ${to.trim()}?\n\nThe vendor can print and deposit it. Make sure the address is right.`}
          confirmLabel="Send"
          onConfirm={send}
          onCancel={() => setConfirmSend(false)}
        />
      )}
    </div>,
    document.body
  )
}

// ─── Check writer (from an invoice, or standalone) ───────────────────────────
export function CheckWriter({ token, invoice = null, onClose, onPrinted, toast }) {
  const [info, setInfo] = useState(null) // { nextNumber, canSign, signature, settings, bank }
  const [mode, setMode] = usePersistedView('finance-check-mode', 'full') // 'full' (blank VersaCheck sheet) | 'preprinted'
  const [slot, setSlot] = usePersistedView('finance-check-slot', 1) // which of the 3 checks on the sheet
  const [downloadNow, setDownloadNow] = usePersistedView('finance-check-download-now', true) // false = save, print later on a sheet of 3
  const [ready, setReady] = useState(null) // { res, doc } — complete check made
  const [loadError, setLoadError] = useState('')
  const [form, setForm] = useState(() => ({
    checkNumber: '',
    checkDate: ymd(new Date()),
    payee: invoice?.vendor_name || '',
    amount: invoice ? Number(invoice.amount || 0).toFixed(2) : '',
    memo: invoice ? `INVOICE#${invoice.invoice_number}` : '',
    sign: false,
  }))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [confirm, setConfirm] = useState(false)

  useEffect(() => {
    let live = true
    fetchFinanceChecks(token).then(res => {
      if (!live) return
      if (!res.ok) return setLoadError(res.error || 'Could not load check settings')
      setInfo(res)
      setForm(f => ({ ...f, checkNumber: f.checkNumber || (res.nextNumber ? String(res.nextNumber) : ''), sign: !!(res.canSign && res.signature) }))
    })
    return () => { live = false }
  }, [token])

  useEffect(() => {
    const onKey = e => { if (e.key === 'Escape' && !confirm && !busy && !ready) onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose, confirm, busy, ready])

  const set = (k, v) => { setForm(f => ({ ...f, [k]: v })); setError('') }
  const amountNum = Number(cleanAmount(form.amount))
  const amountOk = cleanAmount(form.amount) !== '' && Number.isFinite(amountNum) && amountNum > 0 && amountNum <= 999999.99
  const canSignNow = !!(info?.canSign && info?.signature)
  const full = mode === 'full' && !!info?.canSign
  const fullReady = !!info?.bank?.ready // signature optional (unsigned = sign by hand)

  // Live preview of a complete check = the real PDF drawn to a picture (exact fonts,
  // lines, positions and background). Pictures + bank details load once.
  const [assets, setAssets] = useState(null)
  const [livePreview, setLivePreview] = useState(null)
  useEffect(() => {
    if (!info?.canSign || assets) return
    let live = true
    Promise.all([
      fetchFinanceCheckBank(token),
      fetchFinanceSheetBackground(token).catch(() => null),
      info?.signature ? fetchFinanceCheckSignature(token) : Promise.resolve(null),
      loadPdfLogo(),
      fetchFinanceMicrFont(token).catch(() => null),
    ]).then(([bank, bg, sig, logo, font]) => {
      if (!live) return
      setAssets({ bank: bank?.ok ? bank.bank : null, sheetBackground: bg?.ok ? bg.dataUrl : null, signature: sig?.ok ? sig.signature : null, logo, micrFont: font?.ok ? font.micrFont : null })
    })
    return () => { live = false }
  }, [info?.canSign, assets, token, info?.signature])
  useEffect(() => {
    if (!assets?.bank) return
    let live = true
    const t = setTimeout(async () => {
      try {
        const doc = await buildFullCheckPdf({
          check_number: form.checkNumber || '0000', check_date: form.checkDate, payee: form.payee.trim() || ' ',
          amount: amountOk ? amountNum : 0, memo: form.memo.trim(),
        }, { signature: form.sign && canSignNow ? assets.signature : null, bank: assets.bank, logo: assets.logo, sheetBackground: assets.sheetBackground, micrFont: assets.micrFont, settings: {}, slot: 1 })
        const img = await renderCheckPreview(doc)
        if (live) setLivePreview(img)
      } catch (e) { console.error('Check preview failed', e) }
    }, 350)
    return () => { live = false; clearTimeout(t) }
  }, [full, assets, form.checkNumber, form.checkDate, form.payee, form.memo, form.sign, canSignNow, amountOk, amountNum])

  async function makeFull() {
    setConfirm(false)
    setBusy(true)
    const res = await createFinanceCheck(token, {
      check_number: form.checkNumber.trim(), check_date: form.checkDate, payee: form.payee.trim(),
      amount: cleanAmount(form.amount), memo: form.memo.trim(), sign: form.sign && canSignNow, full: true, invoice_id: invoice?.id || null,
    })
    if (!res.ok) { setBusy(false); return setError(res.error || 'Could not make the check.') }
    if (!downloadNow) {
      setBusy(false)
      toast?.success?.(`Check #${res.check.check_number} saved — tick it in Finance → Checks to print it with others on one sheet`)
      onPrinted?.(res, null)
      return
    }
    try {
      const { doc, emailDoc } = await fullCheckFromResponse(res, info?.settings, slot)
      doc.save(checkFileName(res.check))
      setReady({ res, doc, emailDoc })
    } catch (e) {
      console.error('Complete check PDF failed', e)
      onPrinted?.(res, `Check #${res.check.check_number} was recorded, but the PDF could not be made. Use Download in Finance → Checks.`)
    }
    setBusy(false)
  }

  function validate() {
    if (!/^\d{1,8}$/.test(form.checkNumber.trim())) return 'Enter the check number printed on the check (top right).'
    if (!form.checkDate) return 'Enter the check date.'
    if (!form.payee.trim()) return 'Enter who the check is paid to.'
    if (!amountOk) return 'Enter an amount between $0.01 and $999,999.99.'
    return ''
  }

  async function print() {
    setConfirm(false)
    const tab = openPendingTab(`Check ${form.checkNumber}`)
    setBusy(true)
    const res = await createFinanceCheck(token, {
      check_number: form.checkNumber.trim(), check_date: form.checkDate, payee: form.payee.trim(),
      amount: cleanAmount(form.amount), memo: form.memo.trim(), sign: form.sign && canSignNow, invoice_id: invoice?.id || null,
    })
    if (!res.ok) { setBusy(false); if (tab && !tab.closed) tab.close(); return setError(res.error || 'Could not record the check.') }
    let opened = true
    try { opened = await printFromResponse(res, tab, info?.settings) } catch (e) {
      console.error('Check PDF failed', e)
      if (tab && !tab.closed) tab.close()
      setBusy(false)
      onPrinted?.(res, `Check #${res.check.check_number} was recorded, but the PDF could not be made. Use Reprint in Finance → Checks.`)
      return
    }
    setBusy(false)
    onPrinted?.(res, opened ? '' : 'Your browser blocked the new tab, so the check PDF was downloaded instead.')
  }

  const preview = {
    check_date: form.checkDate, payee: form.payee.trim() || 'Pay to the order of…',
    amount: amountOk ? amountNum : 0, memo: form.memo.trim(),
  }

  if (ready) {
    return <CheckReady token={token} check={ready.res.check} doc={ready.doc} emailDoc={ready.emailDoc} toast={toast} onClose={() => onPrinted?.(ready.res, '')} />
  }

  return createPortal(
    <div className="doc-upload-overlay" onMouseDown={e => { if (e.target === e.currentTarget && !busy) onClose() }}>
      <div className="doc-upload-box chk-writer-box">
        <div className="doc-upload-head">
          {invoice ? `Check — Invoice ${invoice.invoice_number}` : 'Write a check'}
          <small className="fin-form-meta">{full
            ? 'Complete check with logo, bank details, signature and bank line — download it, print on blank check paper, or email it.'
            : `Prints on your pre-printed check stock. Load the check with number ${form.checkNumber || '…'} on top.`}</small>
        </div>
        <div className="doc-upload-body">
          {loadError && <div className="fin-error">{loadError}</div>}
          {info?.canSign && (
            <div className="inv-status-filter-pills chk-mode" role="tablist">
              <button type="button" className={full ? 'active' : ''} onClick={() => setMode('full')}>Complete check (blank sheet / email)</button>
              <button type="button" className={!full ? 'active' : ''} onClick={() => setMode('preprinted')}>Fill in an already-printed check</button>
            </div>
          )}
          {full && (
            <div className="chk-slot">
              <span>When?</span>
              <div className="inv-status-filter-pills">
                <button type="button" className={downloadNow ? 'active' : ''} onClick={() => setDownloadNow(true)}>Download now</button>
                <button type="button" className={!downloadNow ? 'active' : ''} onClick={() => setDownloadNow(false)}>Save — print later with others</button>
              </div>
            </div>
          )}
          {full && downloadNow && (
            <div className="chk-slot">
              <span>Print on which check of the sheet?</span>
              <div className="inv-status-filter-pills">
                {[1, 2, 3].map(n => <button key={n} type="button" className={Number(slot) === n ? 'active' : ''} onClick={() => setSlot(n)}>{SLOT_LABELS[n]}</button>)}
              </div>
              <small className="fin-hint">Each sheet has 3 checks. Use Middle / Bottom to finish a sheet that already has checks torn off.</small>
            </div>
          )}
          {full && !fullReady && (
            <div className="fin-error">
              Fill in the company and bank details first (Finance → Checks → ⚙ Signature &amp; print settings).
            </div>
          )}
          {info?.canSign
            ? <div className="chk-live-preview">{livePreview ? <img src={livePreview} alt={full ? 'Check preview — exactly as it will print' : 'Your already-printed check with these details filled in'} /> : <span className="fin-hint">{assets && !assets.bank?.ready ? 'Fill in the bank details to see the check.' : 'Building preview…'}</span>}</div>
            : <CheckPreview check={preview} signed={form.sign && canSignNow} />}
          {!full && info?.canSign && <small className="fin-hint chk-note">Preview of your check with these details filled in. Only the details (date, payee, amount, words, memo{form.sign && canSignNow ? ', signature' : ''}) are printed — the rest is already on the check.</small>}
          <fieldset className="fin-fieldset" disabled={busy || !info}>
            <div className="fin-grid">
              <label className="inv-field fin-field"><span>Check No.<em className="fin-required"> *</em></span>
                <input inputMode="numeric" value={form.checkNumber} onChange={e => set('checkNumber', e.target.value.replace(/\D/g, '').slice(0, 8))} placeholder="Number on the check" />
                {info && !info.nextNumber && <small className="fin-hint">{full ? 'First check in the portal — type the number of your next check (it counts up by itself after this).' : 'First check in the portal — type the number printed on the check.'}</small>}
                {info?.nextNumber && form.checkNumber === String(info.nextNumber) && <small className="fin-hint">Next number in line — change it if you need a different one.</small>}
                {info?.nextNumber && form.checkNumber !== '' && form.checkNumber !== String(info.nextNumber) && (
                  <small className="fin-hint">Next in line is #{info.nextNumber}. <button type="button" className="fin-link" onClick={() => set('checkNumber', String(info.nextNumber))}>Use #{info.nextNumber}</button></small>
                )}
              </label>
              <label className="inv-field fin-field"><span>Date<em className="fin-required"> *</em></span>
                <input type="date" value={form.checkDate} onChange={e => set('checkDate', e.target.value)} />
              </label>
              <label className="inv-field fin-field wide"><span>Pay to the Order of<em className="fin-required"> *</em></span>
                <input value={form.payee} maxLength={120} onChange={e => set('payee', e.target.value)} placeholder="Vendor name" autoFocus={!invoice} />
              </label>
              <label className="inv-field fin-field"><span>Amount<em className="fin-required"> *</em></span>
                <div className="fin-money"><span>$</span>
                  <input inputMode="decimal" value={form.amount} placeholder="0.00"
                    onChange={e => set('amount', e.target.value.replace(/[^0-9.,]/g, ''))}
                    onBlur={() => { if (amountOk) set('amount', amountNum.toFixed(2)) }} />
                </div>
                {invoice && amountOk && Math.abs(amountNum - Number(invoice.amount || 0)) > 0.004 && (
                  <small className="fin-hint">Invoice amount is ${formatCheckAmount(invoice.amount)}.</small>
                )}
              </label>
              <label className="inv-field fin-field"><span>Memo</span>
                <input value={form.memo} maxLength={80} onChange={e => set('memo', e.target.value)} placeholder="e.g. INVOICE#S1417" />
              </label>
            </div>
            <div className={`chk-sign-box ${form.sign && canSignNow ? 'on' : ''}`}>
              {!info ? (
                <span className="fin-hint">Loading…</span>
              ) : full && !canSignNow ? (
                <span className="fin-hint">No specimen signature uploaded — this check prints unsigned; sign it by hand. (Upload one in ⚙ Signature &amp; print settings to print it signed.)</span>
              ) : canSignNow ? (
                <label className="fin-check">
                  <input type="checkbox" checked={form.sign} onChange={e => set('sign', e.target.checked)} />
                  <span>Print the specimen signature on this check <small>(logged with your name)</small></span>
                </label>
              ) : info?.canSign ? (
                <span className="fin-hint">No specimen signature uploaded yet — this check prints unsigned. Upload one in Finance → Checks.</span>
              ) : (
                <span className="fin-hint">This check prints unsigned — sign it by hand. (Signed checks need the “Print signed checks” permission.)</span>
              )}
            </div>
          </fieldset>
          {invoice && <p className="fin-hint chk-note">Printing marks invoice {invoice.invoice_number} as Paid on the check date. Voiding the check later sets it back to Unpaid.</p>}
          {error && <div className="fin-error">{error}</div>}
        </div>
        <div className="doc-upload-foot fin-form-foot">
          <span />
          <div className="inv-row-actions">
            <button type="button" className="inv-btn" onClick={onClose} disabled={busy}>Cancel</button>
            <button type="button" className="inv-btn primary" disabled={busy || !info || (full && !fullReady)}
              onClick={() => { const err = validate(); if (err) setError(err); else setConfirm(true) }}>
              {busy ? (full ? 'Making check…' : 'Printing…') : full ? (downloadNow ? '⬇ Make & download check' : 'Save check') : form.sign && canSignNow ? 'Print signed check' : 'Print check'}
            </button>
          </div>
        </div>
      </div>
      {confirm && full && (
        <ConfirmModal
          message={`Make ${form.sign && canSignNow ? 'signed' : 'unsigned (sign by hand)'} check #${form.checkNumber} to ${form.payee.trim()} for $${formatCheckAmount(amountNum)}?\n\nCheck #${form.checkNumber} will be recorded as used${invoice ? ` and invoice ${invoice.invoice_number} marked Paid` : ''}. ${downloadNow ? ' The PDF downloads right away — keep it private.' : ' Print it later from the Checks list (up to 3 on one sheet).'}`}
          confirmLabel={downloadNow ? 'Make & download' : 'Save check'}
          onConfirm={makeFull}
          onCancel={() => setConfirm(false)}
        />
      )}
      {confirm && !full && (
        <ConfirmModal
          message={`Print check #${form.checkNumber} to ${form.payee.trim()} for $${formatCheckAmount(amountNum)}${form.sign && canSignNow ? ' WITH the signature' : ' (unsigned)'}?\n\nCheck #${form.checkNumber} will be recorded as used. If the printer jams, use Reprint or Void in Finance → Checks.`}
          confirmLabel={form.sign && canSignNow ? 'Print signed check' : 'Print check'}
          onConfirm={print}
          onCancel={() => setConfirm(false)}
        />
      )}
    </div>,
    document.body
  )
}

// Rough on-screen look of the printed check (pre-printed parts drawn faintly).
function CheckPreview({ check, signed, bank = null, checkNumber = '' }) {
  if (bank) {
    // Complete check: everything is printed by us, so it's drawn solid.
    return (
      <div className="chk-preview full" aria-label="Check preview">
        <div className="chk-full-band" />
        <img className="chk-full-logo" src={appPath('/logo.png')} alt="" onError={e => { e.currentTarget.style.display = 'none' }} />
        <div className="chk-full-company"><strong>{bank.companyName || 'Company name'}</strong><br />{[bank.companyLine2, bank.address1, bank.address2].filter(Boolean).map((l, i) => <span key={i}>{l}<br /></span>)}</div>
        <div className="chk-full-frac">{bank.fractional}</div>
        <div className="chk-full-no"><strong>Check No.</strong> {checkNumber || '····'}</div>
        <div className="chk-pre chk-pre-datelbl">Date</div>
        <div className="chk-val chk-date">{formatCheckDate(check.check_date)}</div>
        <div className="chk-pre chk-pre-pay">Pay to the<br />Order of</div>
        <div className="chk-val chk-payee">{check.payee}</div>
        <div className="chk-amount-box"><span className="chk-val">${formatCheckAmount(check.amount)}*</span></div>
        <div className="chk-val chk-words">{amountInWords(check.amount)}*****</div>
        <div className="chk-pre chk-pre-dollars">DOLLARS</div>
        <div className="chk-full-bank"><strong>{bank.bankName || 'Bank name'}</strong><br />{[bank.bankLine2, bank.bankLine3].filter(Boolean).map((l, i) => <span key={i}>{l}<br /></span>)}</div>
        <div className="chk-pre chk-pre-memo">Memo</div>
        <div className="chk-val chk-memo">{check.memo}</div>
        <div className="chk-sigline">{signed && <span className="chk-sig-mark">✍ signature</span>}</div>
        <div className="chk-full-micr">⑆{bank.routing || '·········'}⑆ {bank.account || '·········'}⑈{checkNumber}</div>
      </div>
    )
  }
  return (
    <div className="chk-preview" aria-label="Check preview">
      <div className="chk-pre chk-pre-company">INTERNATIONAL FOOD MARKET</div>
      <div className="chk-pre chk-pre-no">Check No. ····</div>
      <div className="chk-pre chk-pre-datelbl">Date</div>
      <div className="chk-val chk-date">{formatCheckDate(check.check_date)}</div>
      <div className="chk-pre chk-pre-pay">Pay to the<br />Order of</div>
      <div className="chk-val chk-payee">{check.payee}</div>
      <div className="chk-amount-box"><span className="chk-val">${formatCheckAmount(check.amount)}*</span></div>
      <div className="chk-val chk-words">{amountInWords(check.amount)}*****</div>
      <div className="chk-pre chk-pre-dollars">DOLLARS</div>
      <div className="chk-pre chk-pre-memo">Memo</div>
      <div className="chk-val chk-memo">{check.memo}</div>
      <div className="chk-sigline">{signed ? <span className="chk-sig-mark">✍ signature</span> : <span className="chk-pre">sign by hand</span>}</div>
    </div>
  )
}

// ─── Specimen signature panel ───────────────────────────────────────────────
function SignaturePanel({ token, signature, onChange, toast }) {
  const [preview, setPreview] = useState(null) // dataUrl of the stored one
  const [pending, setPending] = useState(null) // { dataUrl } picked, not yet saved
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [confirmRemove, setConfirmRemove] = useState(false)

  useEffect(() => {
    let live = true
    setPreview(null)
    if (signature) fetchFinanceCheckSignature(token).then(res => { if (live && res.ok && res.signature) setPreview(res.signature.dataUrl) })
    return () => { live = false }
  }, [token, signature?.id]) // eslint-disable-line react-hooks/exhaustive-deps

  async function pick(e) {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    setError('')
    try { setPending(await prepareSignatureImage(file)) } catch (err) { setError(err.message) }
  }

  async function save() {
    setBusy(true)
    const res = await uploadFinanceCheckSignature(token, pending.dataUrl)
    setBusy(false)
    if (!res.ok) return setError(res.error || 'Could not save the signature')
    setPending(null)
    onChange(res.signature)
    toast?.success?.('Specimen signature saved')
  }

  async function remove() {
    setConfirmRemove(false)
    setBusy(true)
    const res = await removeFinanceCheckSignature(token)
    setBusy(false)
    if (!res.ok) return setError(res.error || 'Could not remove the signature')
    onChange(null)
    toast?.success?.('Signature removed — checks now print unsigned')
  }

  return (
    <div className="chk-panel">
      <h4>Specimen signature</h4>
      <p className="fin-hint">Sign in dark ink on plain white paper and take a photo or scan. The white paper is removed automatically.</p>
      <div className="chk-sig-row">
        <div className="chk-sig-frame">
          {pending ? <img src={pending.dataUrl} alt="New signature" />
            : preview ? <img src={preview} alt="Specimen signature" />
            : <span className="fin-hint">{signature ? 'Loading…' : 'No signature uploaded'}</span>}
        </div>
        <div className="chk-sig-actions">
          {pending ? <>
            <button type="button" className="inv-btn primary" disabled={busy} onClick={save}>{busy ? 'Saving…' : 'Save this signature'}</button>
            <button type="button" className="inv-btn" disabled={busy} onClick={() => setPending(null)}>Cancel</button>
          </> : <>
            <label className={`inv-btn ${busy ? 'disabled' : ''}`}>
              {signature ? 'Replace…' : 'Upload signature…'}
              <input type="file" accept="image/png,image/jpeg,image/webp" hidden disabled={busy} onChange={pick} />
            </label>
            {signature && <button type="button" className="inv-btn danger" disabled={busy} onClick={() => setConfirmRemove(true)}>Remove</button>}
          </>}
        </div>
      </div>
      {signature && !pending && <small className="fin-hint">Uploaded by {signature.uploadedBy || '—'} · {signature.uploadedAt}</small>}
      {error && <div className="fin-error">{error}</div>}
      {confirmRemove && (
        <ConfirmModal danger message={'Remove the specimen signature?\nChecks will print unsigned until a new one is uploaded. Checks already printed are not affected.'}
          confirmLabel="Remove" onConfirm={remove} onCancel={() => setConfirmRemove(false)} />
      )}
    </div>
  )
}

// ─── Company + bank details for complete checks (signers only) ──────────────
const BANK_FIELDS = [
  ['companyName', 'Company name (line 1)', 'INTERNATIONAL FOOD MARKET'],
  ['companyLine2', 'Company line 2', 'INTERNATIONAL FOOD MARKET LLC.'],
  ['address1', 'Address', 'Street address'],
  ['address2', 'City, state, ZIP', 'City, ST 00000'],
  ['bankName', 'Bank name', 'Bank name as printed on your checks'],
  ['bankLine2', 'Bank line 2', 'Optional'],
  ['bankLine3', 'Bank line 3 (website)', 'Optional'],
  ['fractional', 'Fractional number (top middle)', 'e.g. 9-32/720'],
  ['routing', 'Routing number (9 digits)', 'From the bottom line of your checks'],
  ['account', 'Account number', 'From the bottom line of your checks'],
]

function abaValid(r) {
  if (!/^\d{9}$/.test(r)) return false
  const d = r.split('').map(Number)
  return (3 * (d[0] + d[3] + d[6]) + 7 * (d[1] + d[4] + d[7]) + (d[2] + d[5] + d[8])) % 10 === 0
}

function BankPanel({ token, toast, micrFont, onChange }) {
  const [saved, setSaved] = useState(null)
  const [draft, setDraft] = useState(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [showNumbers, setShowNumbers] = useState(false)

  useEffect(() => {
    let live = true
    fetchFinanceCheckBank(token).then(res => {
      if (!live) return
      if (!res.ok) return setError(res.error || 'Could not load bank details')
      setSaved(res.bank); setDraft(res.bank)
    })
    return () => { live = false }
  }, [token])

  if (!draft) return <div className="chk-panel chk-bank"><h4>Company &amp; bank details</h4>{error ? <div className="fin-error">{error}</div> : <span className="fin-hint">Loading…</span>}</div>

  const dirty = BANK_FIELDS.some(([k]) => (draft[k] || '') !== (saved[k] || ''))
  const routingBad = draft.routing && !abaValid(draft.routing)

  async function save() {
    if (routingBad) return setError('That routing number is not valid — check the 9 digits between the ⑆ symbols on your checks.')
    setBusy(true); setError('')
    const res = await saveFinanceCheckBank(token, draft)
    setBusy(false)
    if (!res.ok) return setError(res.error || 'Could not save')
    setSaved(res.bank); setDraft(res.bank)
    onChange({ ...res.bank, account: res.bank.account ? `•••• ${res.bank.account.slice(-4)}` : '', routing: res.bank.routing ? `•••• ${res.bank.routing.slice(-4)}` : '' })
    toast?.success?.('Bank details saved')
  }

  async function pickFont(e) {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    if (file.size > 1024 * 1024) return setError('The font file must be 1 MB or smaller.')
    const buf = new Uint8Array(await file.arrayBuffer())
    let bin = ''
    for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode.apply(null, buf.subarray(i, i + 0x8000))
    setBusy(true); setError('')
    const res = await uploadFinanceMicrFont(token, file.name, btoa(bin))
    setBusy(false)
    if (!res.ok) return setError(res.error || 'Could not upload the font')
    onChange(null, res.micrFont)
    toast?.success?.('MICR font saved')
  }

  async function dropFont() {
    setBusy(true)
    const res = await removeFinanceMicrFont(token)
    setBusy(false)
    if (res.ok) onChange(null, null)
  }

  const secret = k => k === 'routing' || k === 'account'
  return (
    <div className="chk-panel chk-bank">
      <h4>Company &amp; bank details <small className="fin-hint">— printed on complete checks</small></h4>
      <p className="fin-hint">Type these exactly as they appear on your current checks. The routing and account numbers are only shown to access levels allowed to print signed checks, and changes are logged.</p>
      <div className="chk-bank-grid">
        {BANK_FIELDS.map(([k, label, ph]) => (
          <label key={k} className="inv-field fin-field"><span>{label}</span>
            <input value={draft[k] || ''} placeholder={ph} disabled={busy} autoComplete="off"
              type={secret(k) && !showNumbers ? 'password' : 'text'} inputMode={secret(k) ? 'numeric' : undefined}
              onChange={e => { const v = secret(k) ? e.target.value.replace(/\D/g, '').slice(0, k === 'routing' ? 9 : 17) : e.target.value; setDraft(d => ({ ...d, [k]: v })); setError('') }} />
            {k === 'routing' && routingBad && <small className="fin-error-text">Not a valid routing number</small>}
          </label>
        ))}
      </div>
      <label className="fin-check"><input type="checkbox" checked={showNumbers} onChange={e => setShowNumbers(e.target.checked)} /><span>Show routing / account numbers</span></label>
      <div className="chk-micr-row">
        <div>
          <strong>Bank line font (MICR)</strong>
          <p className="fin-hint">{micrFont
            ? `Using ${micrFont.file_name} (uploaded by ${micrFont.uploaded_by || '—'}).`
            : 'Using the built-in MICR characters. For the best bank reading, upload a MICR E-13B font file (.ttf) — e.g. the one from your check supplier.'}</p>
        </div>
        <div className="chk-sig-actions">
          <label className={`inv-btn ${busy ? 'disabled' : ''}`}>{micrFont ? 'Replace font…' : 'Upload .ttf…'}
            <input type="file" accept=".ttf,font/ttf" hidden disabled={busy} onChange={pickFont} />
          </label>
          {micrFont && <button type="button" className="inv-btn" disabled={busy} onClick={dropFont}>Use built-in</button>}
        </div>
      </div>
      {error && <div className="fin-error">{error}</div>}
      <div className="inv-row-actions chk-settings-actions">
        <button type="button" className="inv-btn primary" disabled={!dirty || busy} onClick={save}>{busy ? 'Saving…' : 'Save bank details'}</button>
      </div>
    </div>
  )
}

// ─── Print settings (alignment) ─────────────────────────────────────────────
// ─── Next check number (counts up by itself; can be set to the next check in the book) ──
function NextNumberControl({ token, next, canEdit, onChange, toast }) {
  const [editing, setEditing] = useState(false)
  const [value, setValue] = useState('')
  const [busy, setBusy] = useState(false)
  async function save() {
    setBusy(true)
    const res = await saveFinanceNextCheckNumber(token, value.trim())
    setBusy(false)
    if (!res.ok) return toast?.error?.(res.error || 'Could not save')
    onChange(res.nextNumber)
    setEditing(false)
    toast?.success?.(`Next check number is now #${res.nextNumber}`)
  }
  if (editing) {
    return (
      <span className="chk-next edit">
        Next check #
        <input className="inv-input" inputMode="numeric" autoFocus value={value} disabled={busy}
          onChange={e => setValue(e.target.value.replace(/[^0-9]/g, '').slice(0, 8))}
          onKeyDown={e => { if (e.key === 'Enter' && value) save(); if (e.key === 'Escape') setEditing(false) }} />
        <button type="button" className="inv-btn small primary" disabled={busy || !value} onClick={save}>Save</button>
        <button type="button" className="inv-btn small" disabled={busy} onClick={() => setEditing(false)}>Cancel</button>
      </span>
    )
  }
  return (
    <span className="chk-next" title="The number the next check gets. It goes up by 1 after every check.">
      Next check # <strong>{next || '—'}</strong>
      {canEdit && <button type="button" className="fin-link" onClick={() => { setValue(next ? String(next) : ''); setEditing(true) }}>Change</button>}
    </span>
  )
}

// ─── Exact background: scan of one blank check sheet ────────────────────────
function SheetBackgroundPanel({ token, info, canEdit, onChange, toast }) {
  const [current, setCurrent] = useState(null) // stored picture (data URL)
  const [pending, setPending] = useState(null) // { file, rotate, dataUrl } — picked, not saved
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    let live = true
    setCurrent(null)
    if (info) fetchFinanceSheetBackground(token).then(res => { if (live && res.ok) setCurrent(res.dataUrl) })
    return () => { live = false }
  }, [token, info?.uploaded_at]) // eslint-disable-line react-hooks/exhaustive-deps

  async function make(file, rotate) {
    setBusy(true); setError('')
    try { setPending({ file, rotate, ...(await prepareSheetBackground(file, rotate)) }) } catch (e) { setError(e.message || 'Could not read that file') }
    setBusy(false)
  }

  async function save() {
    setBusy(true); setError('')
    const res = await uploadFinanceSheetBackground(token, pending.file.name, pending.dataUrl)
    setBusy(false)
    if (!res.ok) return setError(res.error || 'Could not save')
    setPending(null)
    onChange(res.info)
    toast?.success?.('Check background saved — complete checks now use it')
  }

  async function remove() {
    setBusy(true)
    const res = await removeFinanceSheetBackground(token)
    setBusy(false)
    if (res.ok) { onChange(null); toast?.success?.('Check background removed') }
  }

  const shown = pending?.dataUrl || current
  return (
    <div className="chk-panel chk-bank">
      <h4>Check background <small className="fin-hint">— exact look of your check paper</small></h4>
      <p className="fin-hint">Upload a scan of ONE blank check sheet (PDF, JPG or PNG — the whole letter page, edge to edge). Each check then prints on its own part of that picture, so it looks exactly like your paper. If the preview is upside down, press Rotate.</p>
      <div className="chk-bg-row">
        <div className="chk-bg-frame">{shown ? <img src={shown} alt="Check sheet background" /> : <span className="fin-hint">{info ? 'Loading…' : 'None — the drawn green background is used'}</span>}</div>
        <div className="chk-sig-actions chk-bg-actions">
          {pending ? <>
            <button type="button" className="inv-btn" disabled={busy} onClick={() => make(pending.file, (pending.rotate + 180) % 360)}>↻ Rotate 180°</button>
            <button type="button" className="inv-btn primary" disabled={busy} onClick={save}>{busy ? 'Working…' : 'Save background'}</button>
            <button type="button" className="inv-btn" disabled={busy} onClick={() => setPending(null)}>Cancel</button>
          </> : canEdit && <>
            <label className={`inv-btn ${busy ? 'disabled' : ''}`}>{busy ? 'Reading…' : info ? 'Replace…' : 'Upload blank sheet…'}
              <input type="file" accept="application/pdf,image/jpeg,image/png" hidden disabled={busy} onChange={e => { const f = e.target.files?.[0]; e.target.value = ''; if (f) make(f, 0) }} />
            </label>
            {info && <button type="button" className="inv-btn" disabled={busy} onClick={remove}>Remove</button>}
          </>}
          {info && !pending && <small className="fin-hint">{info.file_name} · {info.uploaded_by} · {info.uploaded_at}</small>}
        </div>
      </div>
      {pending && <p className={pending.aligned ? 'chk-sent' : 'fin-hint'}>{pending.aligned ? '✓ Found the green check boxes — the picture is lined up exactly with where the writing prints.' : 'Could not find the green check bands in this picture, so it is used as it is. Try Rotate, or a straighter scan of the whole sheet.'}</p>}
      {error && <div className="fin-error">{error}</div>}
    </div>
  )
}

function PrintSettings({ token, settings, canEdit, onChange, toast }) {
  const [draft, setDraft] = useState(settings)
  const [busy, setBusy] = useState(false)
  useEffect(() => setDraft(settings), [settings])
  const dirty = JSON.stringify(draft) !== JSON.stringify(settings)

  async function save() {
    setBusy(true)
    const res = await saveFinanceCheckSettings(token, draft)
    setBusy(false)
    if (!res.ok) return toast?.error?.(res.error || 'Could not save')
    onChange(res.settings)
    toast?.success?.('Check print settings saved')
  }

  async function test() {
    const tab = openPendingTab('Check alignment test')
    const doc = await buildAlignmentTestPdf(draft)
    showPdf(doc, tab, 'Check alignment test.pdf')
  }

  const nudge = (k, label) => (
    <label className="inv-field fin-field"><span>{label}</span>
      <div className="chk-nudge">
        <input type="number" step="0.01" min="-0.5" max="0.5" value={draft[k]} disabled={!canEdit}
          onChange={e => setDraft(d => ({ ...d, [k]: e.target.value === '' ? 0 : Number(e.target.value) }))} />
        <span>in</span>
      </div>
    </label>
  )

  return (
    <div className="chk-panel">
      <h4>Print settings</h4>
      <p className="fin-hint">Print a test on plain paper and hold it behind a blank check. If the text is off, move it here (e.g. 0.05 = about 1/20 inch).</p>
      <div className="chk-settings-grid">
        {nudge('offsetX', 'Move right (− = left)')}
        {nudge('offsetY', 'Move down (− = up)')}
      </div>
      <label className="fin-check">
        <input type="checkbox" checked={!!draft.paperHasBackground} disabled={!canEdit} onChange={e => setDraft(d => ({ ...d, paperHasBackground: e.target.checked }))} />
        <span>My check paper already has the green background (VersaCheck sheets) — don't print it again on complete checks</span>
      </label>
      <label className="fin-check">
        <input type="checkbox" checked={!!draft.stubs} disabled={!canEdit} onChange={e => setDraft(d => ({ ...d, stubs: e.target.checked }))} />
        <span>Fill-in mode only: print payment details on the 2 parts below the check (only for check-on-top paper with stubs — leave OFF for your 3-checks-per-sheet paper)</span>
      </label>
      <div className="inv-row-actions chk-settings-actions">
        <button type="button" className="inv-btn" onClick={test}>Print alignment test</button>
        {canEdit && <button type="button" className="inv-btn primary" disabled={!dirty || busy} onClick={save}>{busy ? 'Saving…' : 'Save'}</button>}
      </div>
    </div>
  )
}

// ─── Checks screen ──────────────────────────────────────────────────────────
const ACTION_LABELS = { printed: 'Printed', reprinted: 'Reprinted', voided: 'Voided', signature_uploaded: 'Signature uploaded', signature_removed: 'Signature removed', emailed: 'Emailed', bank_updated: 'Bank details changed' }

export default function FinanceChecks({ token, toast, onInvoiceChanged }) {
  const [data, setData] = useState(null)
  const [error, setError] = useState('')
  const [writing, setWriting] = useState(false)
  const [voiding, setVoiding] = useState(null)
  const [busyId, setBusyId] = useState(null)
  const [showLog, setShowLog] = useState(false)
  const [log, setLog] = useState([])
  const [search, setSearch] = useState('')
  const [showSetup, setShowSetup] = useState(false)
  const [reopened, setReopened] = useState(null) // { check, doc, emailDoc } — complete check downloaded again
  const [slot] = usePersistedView('finance-check-slot', 1)
  const [picked, setPicked] = useState([]) // check ids to print together on one sheet, in tick order
  const [sheetStart, setSheetStart] = useState(1)
  const [sheetBusy, setSheetBusy] = useState(false)

  const load = useCallback(async () => {
    const res = await fetchFinanceChecks(token)
    if (!res.ok) return setError(res.error || 'Could not load checks')
    setError('')
    setData(res)
  }, [token])
  useEffect(() => { load() }, [load])
  useEffect(() => {
    if (showLog) fetchFinanceCheckLog(token).then(res => res.ok && setLog(res.log || []))
  }, [showLog, token, data])

  const checks = data?.checks || []
  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase()
    if (!q) return checks
    return checks.filter(c => [String(c.check_number), c.payee, c.memo, c.invoice_number].some(v => (v || '').toLowerCase().includes(q)))
  }, [checks, search])

  async function reprint(c) {
    if (Number(c.full_check) === 1) {
      setBusyId(c.id)
      const res = await reprintFinanceCheck(token, c.id)
      if (!res.ok) { setBusyId(null); return toast?.error?.(res.error || 'Could not open the check') }
      try {
        const { doc, emailDoc } = await fullCheckFromResponse(res, data.settings, slot)
        doc.save(checkFileName(res.check))
        setReopened({ check: res.check, doc, emailDoc })
      } catch { toast?.error?.('Could not make the check PDF') }
      setBusyId(null)
      load()
      return
    }
    const tab = openPendingTab(`Check ${c.check_number}`)
    setBusyId(c.id)
    const res = await reprintFinanceCheck(token, c.id)
    if (!res.ok) { setBusyId(null); if (tab && !tab.closed) tab.close(); return toast?.error?.(res.error || 'Could not reprint') }
    try { await printFromResponse(res, tab, data.settings) } catch { if (tab && !tab.closed) tab.close(); toast?.error?.('Could not make the check PDF') }
    setBusyId(null)
    load()
  }

  async function doVoid(c, reason) {
    setBusyId(c.id)
    const res = await voidFinanceCheck(token, c.id, reason)
    setBusyId(null)
    if (!res.ok) return toast?.error?.(res.error || 'Could not void the check')
    setVoiding(null)
    if (res.invoice) onInvoiceChanged?.(res.invoice)
    toast?.success?.(`Check #${c.check_number} voided${res.invoiceReset ? ` — invoice ${res.invoice.invoice_number} is Unpaid again` : ''}`)
    load()
  }

  const canPrint = !!data?.canPrint
  const canSheet = canPrint && !!data?.canSign
  const roomOnSheet = 4 - sheetStart
  const pickable = c => canSheet && Number(c.full_check) === 1 && c.status !== 'void'
  function togglePick(c) {
    if (picked.includes(c.id)) return setPicked(list => list.filter(id => id !== c.id))
    if (picked.length >= roomOnSheet) return toast?.error?.(`Only ${roomOnSheet} check${roomOnSheet === 1 ? '' : 's'} fit from the ${SLOT_LABELS[sheetStart].toLowerCase()} of the sheet`)
    setPicked(list => [...list, c.id])
  }

  // Ticked complete checks → one sheet, in tick order, from the chosen starting place.
  // Each one goes through Reprint, so every check on the sheet is logged.
  async function printSheet() {
    setSheetBusy(true)
    const items = []
    let extras = null
    for (const [i, id] of picked.entries()) {
      const res = await reprintFinanceCheck(token, id)
      if (!res.ok) { setSheetBusy(false); load(); return toast?.error?.(res.error || 'Could not get one of the checks') }
      items.push({ check: res.check, signature: res.signature, slot: sheetStart + i })
      extras = res
    }
    try {
      const logo = await loadPdfLogo()
      const doc = await buildFullSheetPdf(items, { bank: extras.bank, micrFont: extras.micrFont, sheetBackground: extras.sheetBackground, logo, settings: data.settings })
      doc.save(`Checks ${items.map(i => i.check.check_number).join(', ')}.pdf`)
      toast?.success?.(`Sheet with ${items.length} check${items.length === 1 ? '' : 's'} downloaded — print it on a blank check sheet at 100%`)
      setPicked([])
    } catch (e) {
      console.error('Check sheet PDF failed', e)
      toast?.error?.('Could not make the sheet PDF')
    }
    setSheetBusy(false)
    load()
  }

  const cols = useTableColumns('finance-checks', [
    ...(canSheet ? [{ id: 'pick', label: '', locked: true, width: 40, render: c => pickable(c) && (
      <input type="checkbox" className="chk-pick" aria-label={`Put check ${c.check_number} on a sheet`}
        checked={picked.includes(c.id)} onClick={e => e.stopPropagation()} onChange={() => togglePick(c)} />
    ) }] : []),
    { id: 'number', label: 'Check #', locked: true, width: 96, render: c => <strong>{c.check_number}</strong>, sortValue: c => Number(c.check_number) },
    { id: 'date', label: 'Date', width: 104, nowrap: true, render: c => formatCheckDate(c.check_date), sortValue: c => c.check_date },
    { id: 'payee', label: 'Pay to', render: c => c.payee, sortValue: c => (c.payee || '').toLowerCase() },
    { id: 'memo', label: 'Memo / Invoice', render: c => <span className="fin-clip" title={c.memo || ''}>{c.invoice_number ? `Invoice ${c.invoice_number}` : (c.memo || '—')}</span> },
    { id: 'amount', label: 'Amount', align: 'right', width: 120, nowrap: true, render: c => `$${formatCheckAmount(c.amount)}`, sortValue: c => Number(c.amount) },
    { id: 'signed', label: 'Signed', width: 84, render: c => Number(c.signed) === 1 ? <span className="fin-flag info">{Number(c.full_check) === 1 ? '✍ Complete' : '✍ Signed'}</span> : '—' },
    {
      id: 'status', label: 'Status', width: 150, render: c => c.status === 'void'
        ? <span className="inv-pay-pill unpaid" title={`${c.void_reason || ''} — ${c.voided_by || ''}`}>Void</span>
        : <span title={`Printed by ${c.printed_by || '—'}${Number(c.print_count) > 1 ? ` · printed ${c.print_count}× (last ${c.last_printed_by})` : ''}`}>
            Printed{Number(c.print_count) > 1 ? ` ×${c.print_count}` : ''}<small className="chk-by"> · {c.printed_by}</small>
          </span>,
    },
    {
      id: 'actions', label: '', width: 190, render: c => canPrint && c.status !== 'void' && (
        <span className="inv-row-actions" onClick={e => e.stopPropagation()}>
          <button type="button" className="inv-btn small" disabled={busyId === c.id} onClick={() => reprint(c)}>{Number(c.full_check) === 1 ? 'Download / Email' : 'Reprint'}</button>
          <button type="button" className="inv-btn small danger" disabled={busyId === c.id} onClick={() => setVoiding(c)}>Void</button>
        </span>
      ),
    },
  ])
  const sorter = useTableSort(filtered, cols.columns)
  const activeTotal = filtered.filter(c => c.status !== 'void').reduce((t, c) => t + Number(c.amount || 0), 0)

  return (
    <div className="chk-tab">
      <div className="fin-filters">
        <div className="fin-toolbar">
          <label className="fin-tool fin-search"><span>Search</span>
            <input className="inv-input" value={search} onChange={e => setSearch(e.target.value)} placeholder="Check #, payee, memo, invoice…" />
          </label>
          <div className="inv-row-actions chk-toolbar-actions">
            {data && <NextNumberControl token={token} next={data.nextNumber} canEdit={canPrint} toast={toast} onChange={n => setData(d => ({ ...d, nextNumber: n }))} />}
            <button type="button" className={`inv-btn ${showSetup ? 'active' : ''}`} onClick={() => setShowSetup(s => !s)}>⚙ Signature &amp; print settings</button>
            <button type="button" className={`inv-btn ${showLog ? 'active' : ''}`} onClick={() => setShowLog(s => !s)}>History</button>
            {canPrint && <button type="button" className="inv-btn primary" onClick={() => setWriting(true)}>+ Write check</button>}
          </div>
        </div>
      </div>

      {error && <div className="fin-error">{error}</div>}

      {canSheet && (
        <div className={`chk-sheet-bar ${picked.length ? 'on' : ''}`}>
          {picked.length === 0
            ? <span className="fin-hint">Tick up to 3 complete checks to print them together on one blank sheet.</span>
            : <>
              <strong>{picked.length} check{picked.length === 1 ? '' : 's'} for one sheet</strong>
              <span className="fin-hint">#{picked.map(id => checks.find(c => c.id === id)?.check_number).join(', #')}</span>
            </>}
          <span className="chk-sheet-start">Start at
            <span className="inv-status-filter-pills">
              {[1, 2, 3].map(n => <button key={n} type="button" className={sheetStart === n ? 'active' : ''}
                disabled={picked.length > 4 - n} onClick={() => setSheetStart(n)}>{SLOT_LABELS[n]}</button>)}
            </span>
          </span>
          {picked.length > 0 && <>
            <button type="button" className="inv-btn" disabled={sheetBusy} onClick={() => setPicked([])}>Clear</button>
            <button type="button" className="inv-btn primary" disabled={sheetBusy} onClick={printSheet}>{sheetBusy ? 'Making sheet…' : `⬇ Print ${picked.length} on one sheet`}</button>
          </>}
        </div>
      )}

      {showSetup && data && (
        <div className="chk-setup">
          {data.canSign
            ? <SignaturePanel token={token} signature={data.signature} toast={toast} onChange={sig => setData(d => ({ ...d, signature: sig }))} />
            : <div className="chk-panel"><h4>Specimen signature</h4><p className="fin-hint">{data.signature ? 'A signature is on file. ' : ''}Only access levels with “Print signed checks” can see, upload or print the signature. Your checks print unsigned.</p></div>}
          {data.canSign && <BankPanel token={token} toast={toast} micrFont={data.micrFont} onChange={(bank, micrFont) => setData(d => ({ ...d, bank: bank ?? d.bank, micrFont: micrFont === undefined ? d.micrFont : micrFont }))} />}
          <PrintSettings token={token} settings={data.settings} canEdit={canPrint} toast={toast} onChange={s => setData(d => ({ ...d, settings: s }))} />
          <SheetBackgroundPanel token={token} info={data.sheetBackground} canEdit={canPrint} toast={toast} onChange={info => setData(d => ({ ...d, sheetBackground: info }))} />
        </div>
      )}

      {showLog && (
        <div className="chk-panel chk-log">
          <h4>History <small className="fin-hint">(last 500 — every print, reprint, void and signature change)</small></h4>
          <div className="chk-log-list">
            {log.length === 0 ? <span className="fin-hint">Nothing yet.</span> : log.map(l => (
              <div key={l.id} className="chk-log-row">
                <span className="chk-log-when">{l.done_at}</span>
                <span className={`chk-log-act ${l.action}`}>{ACTION_LABELS[l.action] || l.action}{Number(l.signed) === 1 ? ' ✍ signed' : ''}</span>
                <span>{l.check_number ? `#${l.check_number} · ${l.payee} · $${formatCheckAmount(l.amount)}` : ''}{l.detail ? ` — ${l.detail}` : ''}</span>
                <span className="chk-log-by">{l.done_by}</span>
              </div>
            ))}
          </div>
        </div>
      )}

      <DataTable
        columns={cols.columns}
        minWidth={860}
        rows={sorter.rows}
        sort={sorter.sort}
        onSort={sorter.toggle}
        rowKey="id"
        rowClassName={c => (c.status === 'void' ? 'chk-void-row' : '')}
        loading={!data && !error}
        totals={{ amount: <strong>${formatCheckAmount(activeTotal)}</strong> }}
        totalsLabel={`Total (not void) · ${filtered.length} check${filtered.length === 1 ? '' : 's'}`}
        emptyMessage={search ? 'No checks match.' : 'No checks yet. Use “+ Write check”, or open an unpaid invoice and press “Print check”.'}
      />

      {writing && (
        <CheckWriter token={token} toast={toast} onClose={() => setWriting(false)} onPrinted={(res, problem) => {
          setWriting(false)
          if (problem) toast?.error?.(problem); else if (problem !== null) toast?.success?.(`Check #${res.check.check_number} ${Number(res.check.full_check) === 1 ? 'made' : 'printed'}`)
          load()
        }} />
      )}
      {reopened && <CheckReady token={token} check={reopened.check} doc={reopened.doc} emailDoc={reopened.emailDoc} toast={toast} onClose={() => { setReopened(null); load() }} />}
      {voiding && <VoidDialog check={voiding} busy={busyId === voiding.id} onCancel={() => setVoiding(null)} onVoid={reason => doVoid(voiding, reason)} />}
    </div>
  )
}

function VoidDialog({ check, busy, onCancel, onVoid }) {
  const [reason, setReason] = useState('')
  const presets = ['Printer jam / misprint', 'Wrong amount', 'Wrong payee', 'Lost check', 'Payment cancelled']
  return createPortal(
    <div className="doc-upload-overlay" onMouseDown={e => { if (e.target === e.currentTarget && !busy) onCancel() }}>
      <div className="doc-upload-box chk-void-box">
        <div className="doc-upload-head">Void check #{check.check_number}</div>
        <div className="doc-upload-body">
          <p>{check.payee} · ${formatCheckAmount(check.amount)}{check.invoice_number ? ` · Invoice ${check.invoice_number}` : ''}</p>
          <div className="chk-presets">
            {presets.map(p => <button key={p} type="button" className={`inv-btn small ${reason === p ? 'active' : ''}`} onClick={() => setReason(p)}>{p}</button>)}
          </div>
          <label className="inv-field fin-field wide"><span>Reason<em className="fin-required"> *</em></span>
            <input value={reason} maxLength={255} onChange={e => setReason(e.target.value)} autoFocus />
          </label>
          {check.invoice_number && <p className="fin-hint">Invoice {check.invoice_number} will go back to Unpaid.</p>}
          <p className="fin-hint">Write VOID across the paper check (or shred it). The number stays used.</p>
        </div>
        <div className="doc-upload-foot fin-form-foot">
          <span />
          <div className="inv-row-actions">
            <button type="button" className="inv-btn" disabled={busy} onClick={onCancel}>Cancel</button>
            <button type="button" className="inv-btn danger" disabled={busy || !reason.trim()} onClick={() => onVoid(reason.trim())}>{busy ? 'Voiding…' : 'Void check'}</button>
          </div>
        </div>
      </div>
    </div>,
    document.body
  )
}
