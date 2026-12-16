import { useCallback, useEffect, useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import QRCode from 'qrcode'
import {
  API_BASE, fetchWalletOverview, saveWalletSettings, uploadWalletFile, deleteWalletFile, checkWallet, refreshWallet,
  fetchWalletCustomer, emailWalletCard, walletImageUrl,
} from '../api.js'

// Wallet card — customers keep their Markt POS loyalty card (card number + points) in
// Apple Wallet / Google Wallet (staff-api/wallet.php). This file has the setup page
// (Customers → Wallet card) and the card section in a customer's details.

function ago(iso) {
  if (!iso) return ''
  const sec = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000)
  if (sec < 60) return 'just now'
  if (sec < 3600) return `${Math.round(sec / 60)} min ago`
  if (sec < 86400) return `${Math.round(sec / 3600)} hr ago`
  return new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
}
const day = iso => (iso ? new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : '')

function Modal({ title, onClose, children, footer }) {
  useEffect(() => {
    const k = e => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', k)
    return () => window.removeEventListener('keydown', k)
  }, [onClose])
  return createPortal(
    <div className="nws-modal-back wlt-modal-back" onMouseDown={e => { if (e.target === e.currentTarget) onClose() }}>
      <div className="nws-modal" role="dialog" aria-label={title}>
        <div className="nws-modal-head"><h3>{title}</h3><button type="button" className="inv-drawer-close" onClick={onClose} aria-label="Close">✕</button></div>
        <div className="nws-modal-body">{children}</div>
        {footer && <div className="nws-modal-foot">{footer}</div>}
      </div>
    </div>,
    document.body,
  )
}

function QrImage({ text, size = 300 }) {
  const [src, setSrc] = useState('')
  useEffect(() => { if (text) QRCode.toDataURL(text, { width: size, margin: 1 }).then(setSrc).catch(() => setSrc('')) }, [text, size])
  return src ? <img src={src} width={size} height={size} alt="QR code" className="wlt-qr" /> : <div className="wlt-qr wlt-qr-empty" style={{ width: size, height: size }} />
}

// ── pictures: made in the browser from a logo, uploaded as PNG ──
function loadImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image()
    img.crossOrigin = 'anonymous'
    img.onload = () => resolve(img)
    img.onerror = () => reject(new Error('That picture could not be opened'))
    img.src = src
  })
}
function fileToUrl(file) {
  return new Promise((resolve, reject) => {
    const r = new FileReader()
    r.onload = () => resolve(r.result)
    r.onerror = () => reject(new Error('Could not read the file'))
    r.readAsDataURL(file)
  })
}
// Draw img inside w×h. fit: 'contain' (padding pad 0–0.5) or 'cover'. bg: color or null (transparent).
function draw(img, w, h, { fit = 'contain', pad = 0, bg = null } = {}) {
  const c = document.createElement('canvas')
  c.width = w
  c.height = h
  const g = c.getContext('2d')
  if (bg) { g.fillStyle = bg; g.fillRect(0, 0, w, h) }
  const bw = w * (1 - 2 * pad)
  const bh = h * (1 - 2 * pad)
  const scale = fit === 'cover' ? Math.max(w / img.width, h / img.height) : Math.min(bw / img.width, bh / img.height)
  const dw = img.width * scale
  const dh = img.height * scale
  g.imageSmoothingQuality = 'high'
  g.drawImage(img, fit === 'cover' ? (w - dw) / 2 : (w - dw) / 2, fit === 'cover' ? (h - dh) / 2 : (h - dh) / 2, dw, dh)
  return c.toDataURL('image/png')
}
// Logo box: keep the logo's shape, at most 160×50 (×2, ×3), no empty space around it.
function drawLogo(img, scale) {
  const maxW = 160 * scale
  const maxH = 50 * scale
  const s = Math.min(maxW / img.width, maxH / img.height)
  return draw(img, Math.max(1, Math.round(img.width * s)), Math.max(1, Math.round(img.height * s)))
}

// ── card preview (looks like the Apple Wallet store card) ──
function CardPreview({ s, version, hasLogo, hasStrip, storeName }) {
  const v = `?v=${version}`
  return (
    <div className="wlt-card" style={{ background: s.bgColor, color: s.fgColor }}>
      <div className="wlt-card-top">
        <div className="wlt-card-logo">
          {hasLogo ? <img src={walletImageUrl('logo2x') + v} alt="" /> : null}
          {(s.showLogoText || !hasLogo) && <span>{s.showLogoText ? s.programName : storeName}</span>}
        </div>
        <div className="wlt-card-pts"><small style={{ color: s.labelColor }}>{s.pointsLabel}</small><b>250</b></div>
      </div>
      {hasStrip && <img className="wlt-card-strip" src={walletImageUrl('strip2x') + v} alt="" />}
      <div className="wlt-card-fields">
        <div><small style={{ color: s.labelColor }}>{s.memberLabel}</small><b>Maria Sample</b></div>
      </div>
      <div className="wlt-card-fields">
        <div><small style={{ color: s.labelColor }}>{s.cardLabel}</small><span>0041180590276</span></div>
      </div>
      <div className="wlt-card-code">
        {s.barcode === 'qr' ? <div className="wlt-fake-qr" /> : <div className="wlt-fake-bars" />}
        <span>0041180590276</span>
      </div>
    </div>
  )
}

function Field({ label, hint, children }) {
  return <div className="nws-field"><label>{label}{hint && <small className="rcp-muted"> {hint}</small>}</label>{children}</div>
}
function Ready({ ok, children }) {
  return <span className={`wlt-ready ${ok ? 'is-ok' : 'is-no'}`}>{ok ? '✓ ' : ''}{children}</span>
}
function FileRow({ label, info, has, accept, onPick, onRemove, disabled, hint }) {
  return (
    <div className="wlt-file">
      <div><b>{label}</b>{hint && <small className="rcp-muted"> {hint}</small>}<div className="rcp-small rcp-muted">{has ? (info || 'Uploaded') : 'Not uploaded'}</div></div>
      <div className="wlt-file-actions">
        <label className={`rcp-btn ${disabled ? 'is-disabled' : ''}`}>{has ? 'Replace' : 'Upload'}<input type="file" accept={accept} hidden disabled={disabled} onChange={e => { const f = e.target.files?.[0]; e.target.value = ''; if (f) onPick(f) }} /></label>
        {has && onRemove && <button type="button" className="rcp-btn rf-delete-btn" disabled={disabled} onClick={onRemove}>Remove</button>}
      </div>
    </div>
  )
}

// ─────────────────────────────────────────────────────────── setup page
export default function WalletCardTab({ session, toast }) {
  const token = session.token
  const [ov, setOv] = useState(null)
  const [form, setForm] = useState(null)
  const [busy, setBusy] = useState('')
  const [p12, setP12] = useState(null)
  const [p12Pw, setP12Pw] = useState('')
  const [checks, setChecks] = useState({})
  const [signOpen, setSignOpen] = useState(false)

  const load = useCallback(async () => {
    const r = await fetchWalletOverview(token)
    if (!r.ok) { toast?.error?.(r.error); return }
    setOv(r)
    setForm(r.settings)
  }, [token, toast])
  useEffect(() => { load() }, [load])

  const files = useMemo(() => (Array.isArray(ov?.status?.files) ? {} : ov?.status?.files || {}), [ov])
  const can = !!ov?.canManage
  const dirty = ov && form && JSON.stringify(form) !== JSON.stringify(ov.settings)
  const set = (k, v) => setForm(f => ({ ...f, [k]: v }))
  const applyResult = r => setOv(o => ({ ...o, settings: r.settings, status: r.status }))

  async function save(extra = {}) {
    setBusy('save')
    const r = await saveWalletSettings(token, { ...form, ...extra })
    setBusy('')
    if (!r.ok) { toast?.error?.(r.error); return false }
    applyResult(r)
    setForm(r.settings)
    toast?.success?.('Saved')
    return true
  }
  async function upload(name, body, quiet) {
    const r = await uploadWalletFile(token, name, body)
    if (!r.ok) { toast?.error?.(r.error); return false }
    applyResult(r)
    setForm(f => ({ ...f, applePassTypeId: r.settings.applePassTypeId, appleTeamId: r.settings.appleTeamId, version: r.settings.version }))
    if (!quiet) toast?.success?.('Uploaded')
    return true
  }
  async function remove(name) {
    const r = await deleteWalletFile(token, name)
    if (!r.ok) { toast?.error?.(r.error); return }
    applyResult(r)
    setForm(f => ({ ...f, version: r.settings.version }))
  }
  async function uploadText(name, file, extra = {}) {
    const data = await fileToUrl(file)
    return upload(name, { data, ...extra })
  }

  // Pictures from a logo (the store logo by default).
  async function makePictures(file) {
    setBusy('pics')
    try {
      const img = await loadImage(file ? await fileToUrl(file) : `${API_BASE}/nl/logo?t=${Date.now()}`)
      const bg = form.bgColor
      const out = {
        icon: draw(img, 29, 29, { pad: 0.1, bg }), icon2x: draw(img, 58, 58, { pad: 0.1, bg }), icon3x: draw(img, 87, 87, { pad: 0.1, bg }),
        logo: drawLogo(img, 1), logo2x: drawLogo(img, 2), logo3x: drawLogo(img, 3),
        glogo: draw(img, 660, 660, { pad: 0.2, bg: '#ffffff' }),
      }
      for (const [name, data] of Object.entries(out)) if (!await upload(name, { data }, true)) return
      toast?.success?.('Card pictures made')
    } catch (e) {
      toast?.error?.(file ? e.message : 'Could not open the store logo — upload a logo file instead (PNG or JPG).')
    } finally {
      setBusy('')
    }
  }
  async function makeStrip(file) {
    setBusy('strip')
    try {
      const img = await loadImage(await fileToUrl(file))
      for (const [name, w, h] of [['strip', 375, 123], ['strip2x', 750, 246], ['strip3x', 1125, 369]]) {
        if (!await upload(name, { data: draw(img, w, h, { fit: 'cover' }) }, true)) return
      }
      toast?.success?.('Banner added')
    } catch (e) { toast?.error?.(e.message) } finally { setBusy('') }
  }
  async function removeStrip() { for (const n of ['strip', 'strip2x', 'strip3x']) await remove(n) }

  async function runCheck(which) {
    if (dirty && !await save()) return
    setBusy(`check-${which}`)
    const r = await checkWallet(token, which)
    setBusy('')
    setChecks(c => ({ ...c, [which]: r }))
    load()
  }
  async function refreshNow() {
    setBusy('refresh')
    const r = await refreshWallet(token)
    setBusy('')
    if (!r.ok) { toast?.error?.(r.error); return }
    if (r.busy) { toast?.info?.('Already updating — try again in a minute'); return }
    toast?.success?.(`Checked ${r.checked} cards · ${r.changed} changed${r.apple ? ` · ${r.apple} iPhone updates sent` : ''}${r.google ? ` · ${r.google} Google updates` : ''}`)
    if (r.errors?.length) toast?.error?.(r.errors[0])
    load()
  }

  if (!ov || !form) return <div className="rcp-loading"><span className="rcp-spinner" aria-hidden="true" /> Loading the Wallet card…</div>
  const st = ov.status
  const anyReady = st.apple.ready || st.google.ready
  const hasLogo = !!files.logo2x
  const hasStrip = !!files.strip2x

  return (
    <div className="wlt-page">
      <div className="wlt-top">
        <div>
          <h3 className="wlt-title">💳 Wallet card</h3>
          <p className="rcp-muted rcp-small">Customers keep their store card in Apple Wallet or Google Wallet: name, points and a barcode of their Markt POS card number for the cashier to scan. Points on the card update by themselves.</p>
        </div>
        <label className={`wlt-switch ${form.enabled ? 'is-on' : ''}`}>
          <input type="checkbox" checked={form.enabled} disabled={!can || busy === 'save'} onChange={e => save({ enabled: e.target.checked })} />
          <span>{form.enabled ? 'On — customers can get their card' : 'Off — only staff can hand out cards'}</span>
        </label>
      </div>

      <div className="nws-strip wlt-stats">
        <div><b>{ov.stats.appleCards}</b><span>cards on iPhones</span></div>
        <div><b>{ov.stats.googleOpened}</b><span>opened in Google Wallet</span></div>
        <div><b>{ov.stats.cards}</b><span>card links made</span></div>
        <div><b>{ov.pos.withCard.toLocaleString()}</b><span>POS customers with a card # ({ov.pos.withEmail.toLocaleString()} with email)</span></div>
      </div>
      <div className="wlt-refresh rcp-small">
        <span className="rcp-muted">{ov.lastRefresh ? `Points last checked ${ago(ov.lastRefresh)} — every 15 minutes while someone has a card` : 'Points are checked every 15 minutes once someone adds a card.'}</span>
        {can && <button type="button" className="rcp-link" disabled={busy === 'refresh'} onClick={refreshNow}>{busy === 'refresh' ? 'Checking…' : 'Check points now'}</button>}
      </div>

      {!ov.https && <div className="rcp-alert">⚠ This copy runs at {ov.publicBase}. Apple and Google need a public <b>https</b> address for cards to update and for the Google logo — set Newsletter → Settings → Public address on the live site. Cards still download here for testing.</div>}
      {!anyReady && <div className="nws-note">Set up Apple Wallet and/or Google Wallet below. Until then the card page still works: customers can show the barcode on their phone.</div>}

      <div className="wlt-grid">
        <div className="wlt-left">
          <section className="wlt-sec">
            <h4>Design</h4>
            <fieldset className="nws-fs" disabled={!can}>
              <Field label="Card name"><input value={form.programName} maxLength={60} onChange={e => set('programName', e.target.value)} /></Field>
              <div className="nws-row3">
                <Field label="Points label"><input value={form.pointsLabel} maxLength={20} onChange={e => set('pointsLabel', e.target.value)} /></Field>
                <Field label="Name label"><input value={form.memberLabel} maxLength={20} onChange={e => set('memberLabel', e.target.value)} /></Field>
                <Field label="Card # label"><input value={form.cardLabel} maxLength={20} onChange={e => set('cardLabel', e.target.value)} /></Field>
              </div>
              <div className="nws-row3">
                <Field label="Card color"><input type="color" value={form.bgColor} onChange={e => set('bgColor', e.target.value)} /></Field>
                <Field label="Text color"><input type="color" value={form.fgColor} onChange={e => set('fgColor', e.target.value)} /></Field>
                <Field label="Label color"><input type="color" value={form.labelColor} onChange={e => set('labelColor', e.target.value)} /></Field>
              </div>
              <Field label="Barcode" hint="the register scans the POS card number">
                <select value={form.barcode} onChange={e => set('barcode', e.target.value)}>
                  <option value="qr">QR code — our register scanner reads this</option>
                  <option value="code128">Barcode (Code 128) — handheld scanner only</option>
                </select>
              </Field>
              <Field label="Back of the card"><textarea rows={3} value={form.backText} maxLength={1000} onChange={e => set('backText', e.target.value)} /></Field>
              <label className="nws-check"><input type="checkbox" checked={form.showLogoText} onChange={e => set('showLogoText', e.target.checked)} /> Show the card name next to the logo</label>
              <details className="wlt-more">
                <summary>Lock-screen reminder near the store (optional)</summary>
                <p className="rcp-muted rcp-small">iPhones show the card on the lock screen when the customer is near the store. Get the numbers from Google Maps: right-click the store → the first line.</p>
                <div className="nws-row3">
                  <Field label="Latitude"><input value={form.latitude} placeholder="28.5383" onChange={e => set('latitude', e.target.value)} /></Field>
                  <Field label="Longitude"><input value={form.longitude} placeholder="-81.3792" onChange={e => set('longitude', e.target.value)} /></Field>
                </div>
                <Field label="Lock-screen message"><input value={form.nearText} maxLength={120} onChange={e => set('nearText', e.target.value)} /></Field>
              </details>
            </fieldset>
            {can && <div className="wlt-save"><button type="button" className="rcp-btn rcp-btn-primary" disabled={!dirty || busy === 'save'} onClick={() => save()}>{busy === 'save' ? 'Saving…' : dirty ? 'Save design' : 'Saved'}</button>{dirty && <span className="rcp-small rcp-muted">Cards on phones update with the next points check.</span>}</div>}

            <h4>Pictures</h4>
            <div className="wlt-file">
              <div><b>Logo + app icon</b><div className="rcp-small rcp-muted">{hasLogo ? `Made ${ago(files.logo2x?.updated_at)}${files.logo2x?.updated_by ? ` by ${files.logo2x.updated_by}` : ''}` : 'Needed for Apple Wallet'}</div></div>
              {can && (
                <div className="wlt-file-actions">
                  <button type="button" className="rcp-btn" disabled={!!busy} onClick={() => makePictures(null)}>{busy === 'pics' ? 'Making…' : 'Use store logo'}</button>
                  <label className="rcp-btn">Upload a logo<input type="file" accept="image/png,image/jpeg,image/webp" hidden onChange={e => { const f = e.target.files?.[0]; e.target.value = ''; if (f) makePictures(f) }} /></label>
                </div>
              )}
            </div>
            <FileRow label="Banner across the card" hint="optional, wide picture" has={hasStrip} info={hasStrip ? `Added ${ago(files.strip2x?.updated_at)}` : ''} accept="image/png,image/jpeg,image/webp" disabled={!can || !!busy} onPick={makeStrip} onRemove={removeStrip} />
          </section>

          <section className="wlt-sec">
            <div className="wlt-sec-head"><h4>Apple Wallet</h4><Ready ok={st.apple.ready}>{st.apple.ready ? `Ready${st.apple.expires ? ` · certificate good until ${day(st.apple.expires + 'T12:00:00')}` : ''}` : 'Not set up'}</Ready></div>
            {!st.apple.ready && <div className="rcp-small wlt-why">{st.apple.error}</div>}
            <details className="wlt-steps">
              <summary>How to set it up (once)</summary>
              <ol>
                <li>Join the <b>Apple Developer Program</b> as the store (developer.apple.com → Enroll, $99 a year).</li>
                <li>In Certificates, Identifiers &amp; Profiles → <b>Identifiers</b> → ＋ → <b>Pass Type IDs</b>. Enter a description and an ID like <code>pass.com.yourstore.rewards</code>.</li>
                <li>Open that Pass Type ID → <b>Create Certificate</b>. On a Mac, make the request file with Keychain Access → Certificate Assistant → Request a Certificate from a Certificate Authority (saved to disk). Upload it, download the certificate, double-click it.</li>
                <li>In Keychain Access, find “Pass Type ID: pass.…”, right-click → <b>Export</b> → .p12, pick a password. Upload that file here with the password.</li>
                <li>Download Apple’s <b>Worldwide Developer Relations – G4</b> certificate from apple.com/certificateauthority and upload it here.</li>
                <li>Press <b>Check Apple</b>, then open a customer’s card on an iPhone to try it.</li>
              </ol>
            </details>
            <fieldset className="nws-fs" disabled={!can}>
              <div className="wlt-file">
                <div><b>Pass certificate (.p12)</b><div className="rcp-small rcp-muted">{files.apple_p12 ? files.apple_p12.info : files.apple_cert ? 'Using certificate + key files' : 'Not uploaded'}</div></div>
                <div className="wlt-file-actions wlt-p12">
                  <label className="rcp-btn">{p12 ? p12.name : 'Choose .p12'}<input type="file" accept=".p12,.pfx,application/x-pkcs12" hidden onChange={e => { setP12(e.target.files?.[0] || null); e.target.value = '' }} /></label>
                  {p12 && <input type="password" placeholder="Password" value={p12Pw} onChange={e => setP12Pw(e.target.value)} autoComplete="new-password" aria-label=".p12 password" />}
                  {p12 && <button type="button" className="rcp-btn rcp-btn-primary" disabled={busy === 'p12'} onClick={async () => { setBusy('p12'); if (await uploadText('apple_p12', p12, { password: p12Pw })) { setP12(null); setP12Pw('') } setBusy('') }}>Upload</button>}
                </div>
              </div>
              <FileRow label="Apple WWDR G4 certificate" hint="(.cer)" has={!!files.apple_wwdr} info={files.apple_wwdr?.info} accept=".cer,.crt,.pem" disabled={!can} onPick={f => uploadText('apple_wwdr', f)} onRemove={() => remove('apple_wwdr')} />
              <details className="wlt-more">
                <summary>Can’t use a .p12? Upload the certificate and key instead</summary>
                <FileRow label="Pass certificate" hint="(.cer / .pem)" has={!!files.apple_cert} info={files.apple_cert?.info} accept=".cer,.crt,.pem" disabled={!can} onPick={f => uploadText('apple_cert', f)} onRemove={() => remove('apple_cert')} />
                <FileRow label="Private key" hint="(.pem, no password)" has={!!files.apple_key} info={files.apple_key?.info} accept=".pem,.key" disabled={!can} onPick={f => uploadText('apple_key', f)} onRemove={() => remove('apple_key')} />
              </details>
              <div className="nws-row3">
                <Field label="Pass Type ID" hint="fills in from the certificate"><input value={form.applePassTypeId} placeholder="pass.com.yourstore.rewards" onChange={e => set('applePassTypeId', e.target.value.trim())} /></Field>
                <Field label="Team ID"><input value={form.appleTeamId} placeholder="ABCDE12345" maxLength={10} onChange={e => set('appleTeamId', e.target.value.trim().toUpperCase())} /></Field>
              </div>
            </fieldset>
            {can && <div className="wlt-save"><button type="button" className="rcp-btn" disabled={busy === 'check-apple'} onClick={() => runCheck('apple')}>{busy === 'check-apple' ? 'Checking…' : 'Check Apple'}</button><CheckResult r={checks.apple} /></div>}
          </section>

          <section className="wlt-sec">
            <div className="wlt-sec-head"><h4>Google Wallet</h4><Ready ok={st.google.ready}>{st.google.ready ? 'Ready' : 'Not set up'}</Ready></div>
            {!st.google.ready && <div className="rcp-small wlt-why">{st.google.error}</div>}
            <details className="wlt-steps">
              <summary>How to set it up (once)</summary>
              <ol>
                <li>Go to <b>pay.google.com/business/console</b> (Google Pay &amp; Wallet Console) with the store’s Google account, open <b>Google Wallet API</b> and finish the business profile. Copy the <b>Issuer ID</b> into the box below.</li>
                <li>In <b>console.cloud.google.com</b>: make a project, turn on the <b>Google Wallet API</b>, then IAM &amp; Admin → <b>Service accounts</b> → Create. Open it → Keys → Add key → <b>JSON</b>. Upload that .json file here.</li>
                <li>Back in the Wallet Console → <b>Users</b> → invite the service account’s email (…iam.gserviceaccount.com) as <b>Developer</b>.</li>
                <li>Press <b>Check Google</b>. Until Google approves the card for everyone (request it in the console), only Wallet Console users and test accounts can add it.</li>
              </ol>
            </details>
            <fieldset className="nws-fs" disabled={!can}>
              <Field label="Issuer ID"><input value={form.googleIssuerId} placeholder="3388000000012345678" inputMode="numeric" onChange={e => set('googleIssuerId', e.target.value.trim())} /></Field>
              <FileRow label="Service account key" hint="(.json)" has={!!files.google_key} info={files.google_key?.info} accept=".json,application/json" disabled={!can} onPick={f => uploadText('google_key', f)} onRemove={() => remove('google_key')} />
            </fieldset>
            {can && <div className="wlt-save"><button type="button" className="rcp-btn" disabled={busy === 'check-google'} onClick={() => runCheck('google')}>{busy === 'check-google' ? 'Checking…' : 'Check Google'}</button><CheckResult r={checks.google} /></div>}
          </section>
        </div>

        <div className="wlt-right">
          <div className="wlt-sticky">
            <div className="rcp-small rcp-muted">How the card looks (sample customer)</div>
            <CardPreview s={form} version={form.version} hasLogo={hasLogo} hasStrip={hasStrip} storeName={ov.storeName} />
            <section className="wlt-sec">
              <h4>How customers get it</h4>
              <ul className="wlt-how rcp-small">
                <li><b>At the register:</b> open the customer in Customers → <i>Show QR</i>. They scan it with the phone camera and tap Add to Wallet.</li>
                <li><b>By email:</b> Customers → the customer → <i>Email card</i>, or add the <i>Wallet card</i> block to a newsletter (each customer gets their own button).</li>
                <li><b>On their own:</b> the “Get your card” page — they type their email or phone and get a code by email.{!form.enabled && ' (Turn the card On first.)'}</li>
              </ul>
              <div className="wlt-link">
                <input readOnly value={ov.findUrl} onFocus={e => e.target.select()} aria-label="Get your card page" />
                <button type="button" className="rcp-btn" onClick={() => { navigator.clipboard?.writeText(ov.findUrl); toast?.success?.('Link copied') }}>Copy</button>
                <button type="button" className="rcp-btn" onClick={() => setSignOpen(true)}>Counter sign</button>
              </div>
            </section>
            {ov.log?.length > 0 && (
              <details className="wlt-sec wlt-log">
                <summary>Recent messages ({ov.log.length})</summary>
                {ov.log.map((l, i) => <div key={i} className="rcp-small"><span className="rcp-muted">{ago(l.at)}</span> — {l.message}</div>)}
              </details>
            )}
          </div>
        </div>
      </div>
      {signOpen && <CounterSign url={ov.findUrl} name={form.programName} onClose={() => setSignOpen(false)} />}
    </div>
  )
}

function CheckResult({ r }) {
  if (!r) return null
  return (
    <div className={`wlt-check ${r.ok ? 'is-ok' : 'is-no'}`}>
      {r.ok ? '✅ ' : '⛔ '}{r.ok ? r.message : r.error}
      {r.notes?.map((n, i) => <div key={i} className="rcp-small">⚠ {n}</div>)}
    </div>
  )
}

function CounterSign({ url, name, onClose }) {
  const [src, setSrc] = useState('')
  useEffect(() => { QRCode.toDataURL(url, { width: 600, margin: 1 }).then(setSrc) }, [url])
  function print() {
    const w = window.open('', '_blank')
    if (!w) return
    w.document.write(`<!DOCTYPE html><html><head><title>${name}</title><style>body{font-family:Arial,sans-serif;text-align:center;padding:40px}h1{font-size:44px;margin:0 0 10px}p{font-size:24px;margin:8px 0}img{width:420px;height:420px;margin:24px auto;display:block}</style></head><body><h1>Get your ${name} card</h1><p>Scan with your phone camera</p><img src="${src}" alt=""><p>Add it to Apple Wallet or Google Wallet — your points update by themselves.</p><script>window.onload=()=>{window.print()}<\/script></body></html>`)
    w.document.close()
  }
  return (
    <Modal title="Counter sign" onClose={onClose} footer={<><button type="button" className="rcp-btn" onClick={onClose}>Close</button><button type="button" className="rcp-btn rcp-btn-primary" disabled={!src} onClick={print}>Print</button></>}>
      <p className="rcp-muted rcp-small">A sign for the register: customers scan it, type their email or phone, and get their card.</p>
      <div className="wlt-qr-box">{src && <img src={src} alt="QR code to get your card" className="wlt-qr" width={260} height={260} />}</div>
    </Modal>
  )
}

// ─────────────────────────────────────────────────────────── in a customer's details
export function CustomerWalletCard({ session, customerId, toast }) {
  const [d, setD] = useState(null)
  const [qr, setQr] = useState(false)
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    let live = true
    fetchWalletCustomer(session.token, customerId).then(r => { if (live) setD(r) })
    return () => { live = false }
  }, [session.token, customerId])
  if (!d) return null
  if (!d.ok) return <section className="cus-section"><h4>Wallet card</h4><div className="rcp-muted rcp-small">{d.error}</div></section>
  if (!d.card) return <section className="cus-section"><h4>Wallet card</h4><div className="rcp-muted rcp-small">{d.reason}</div></section>
  const c = d.card
  const where = [
    c.appleDevices ? `On ${c.appleDevices === 1 ? 'an iPhone' : `${c.appleDevices} iPhones`} since ${day(c.appleSince)}` : c.appleDownloads ? `Apple card downloaded ${day(c.appleDownloadedAt)} (not saved on a phone yet)` : null,
    c.googleOpenedAt ? `Google Wallet opened ${day(c.googleOpenedAt)}` : null,
  ].filter(Boolean)
  async function email() {
    setBusy(true)
    const r = await emailWalletCard(session.token, customerId)
    setBusy(false)
    if (!r.ok) { toast?.error?.(r.error); return }
    setD(r)
    toast?.success?.(`Card emailed to ${r.email}`)
  }
  return (
    <section className="cus-section wlt-cus">
      <h4>Wallet card</h4>
      <div className="rcp-small">{where.length ? where.join(' · ') : <span className="rcp-muted">Not added to a phone yet.</span>}{c.pointsShown != null && <span className="rcp-muted"> · card shows {c.pointsShown} points ({ago(c.updatedAt)})</span>}</div>
      {c.emailedAt && <div className="rcp-small rcp-muted">Emailed {day(c.emailedAt)}{c.emailedBy ? ` by ${c.emailedBy}` : ''}</div>}
      {!d.apple && !d.google && <div className="rcp-small rcp-muted">Apple / Google Wallet aren’t set up yet (Customers → Wallet card) — the card page still shows their barcode.</div>}
      <div className="wlt-cus-actions">
        <button type="button" className="rcp-btn rcp-btn-primary" onClick={() => setQr(true)}>Show QR</button>
        <button type="button" className="rcp-btn" onClick={() => { navigator.clipboard?.writeText(c.url); toast?.success?.('Card link copied — it’s private to this customer') }}>Copy link</button>
        {d.canManage && d.email && <button type="button" className="rcp-btn" disabled={busy} onClick={email}>{busy ? 'Sending…' : c.emailedAt ? 'Email again' : 'Email card'}</button>}
      </div>
      {qr && (
        <Modal title="Scan to get the card" onClose={() => setQr(false)} footer={<button type="button" className="rcp-btn" onClick={() => setQr(false)}>Done</button>}>
          <div className="wlt-qr-box"><QrImage text={c.url} size={280} /></div>
          <p className="rcp-small">Ask the customer to open the phone <b>camera</b>, point it at this code, tap the link, then <b>Add to Apple Wallet</b> or <b>Add to Google Wallet</b>.</p>
          <p className="rcp-small rcp-muted">This code opens this customer’s own card only.</p>
        </Modal>
      )}
    </section>
  )
}
