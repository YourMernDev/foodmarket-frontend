import { appPath } from '../frontEnd.js'
import { INVENTORY_PERMISSION_SECTIONS } from '../inventoryAccess.js'
import { useEffect, useId, useMemo, useState, useCallback, useRef } from 'react'
import ConfirmModal from './ConfirmModal.jsx'
import { API_BASE, fetchInventoryProducts } from '../api.js'
import { clearSavedSession } from '../session.js'
import { parseBarcode } from '../barcode.js'
import { CATALOG_UNITS, WEIGHT_UNITS, getCatalogUnit, getCatalogUnitPrice, normalizeCatalog, unitLabel, unitPriceLabel } from '../catalog.js'
import { useRegisterGlobalSave } from '../globalSave.js'
import { workspaceOrderDepts } from '../salesOrders.js'
import { seedMeasurementPermissions } from '../permissions.js'

const COLORS = ['#f97316','#10b981','#3b82f6','#8b5cf6','#ef4444','#f59e0b','#06b6d4','#ec4899','#84cc16','#6366f1']

const ORDER_FILTERS = [
  { value: 'all', label: 'See all customer orders' },
  { value: 'none', label: 'Does not handle customer orders' },
]

const DEFAULT_ITEM_CATALOG = [
  { id: 'lamb-shoulder', name: 'Lamb shoulder', category: 'Meat items', unit: 'kg', defaultToDept: 'meat' },
  { id: 'whole-chicken', name: 'Whole chicken', category: 'Meat items', unit: 'pcs', defaultToDept: 'meat' },
  { id: 'ground-beef', name: 'Ground beef', category: 'Meat items', unit: 'kg', defaultToDept: 'meat' },
  { id: 'plastic-trays', name: 'Plastic trays', category: 'Packaging', unit: 'case', defaultToDept: 'manager' },
  { id: 'nitrile-gloves', name: 'Nitrile gloves', category: 'Kitchen supplies', unit: 'box', defaultToDept: 'manager' },
  { id: 'cling-wrap', name: 'Cling wrap', category: 'Packaging', unit: 'roll', defaultToDept: 'manager' },
  { id: 'degreaser', name: 'Degreaser', category: 'Cleaning supplies', unit: 'bottle', defaultToDept: 'office' },
  { id: 'paper-towels', name: 'Paper towels', category: 'Cleaning supplies', unit: 'case', defaultToDept: 'office' },
  { id: 'printer-paper', name: 'Printer paper', category: 'Office supplies', unit: 'ream', defaultToDept: 'office' },
]

const DEFAULT_ITEM_CATEGORIES = [
  'Meat items',
  'Kitchen supplies',
  'Packaging',
  'Cleaning supplies',
  'Office supplies',
  'Products',
  'Other',
]

const RECOMMENDED_ROLES = [
  { id: 'owner', name: 'Owner', description: 'Full access to every area.', permissions: ['*'] },
  {
    id: 'admin_manager',
    name: 'Admin Manager',
    description: 'Manages daily operations, orders, requests, catalog, employees, access levels, and settings.',
    permissions: [
      'onlineOrders.viewAll',
      'onlineOrders.updateStatus',
      'onlineOrders.fulfill',
      'onlineOrders.archive',
      'onlineOrders.trash',
      'requisitions.create',
      'requisitions.viewAll',
      'requisitions.updateStatus',
      'requisitions.archive',
      'requisitions.trash',
      'catalog.view',
      'catalog.manageItems',
      'catalog.manageCategories',
      'settings.departments',
      'settings.employees',
      'settings.roles',
      'settings.appearance',
      'settings.salesApi',
      'balanceSheet.submit',
      'balanceSheet.viewToday',
      'balanceSheet.enterExpected',
      'balanceSheet.viewOpeningExpected',
      'balanceSheet.enterDeposit',
      'balanceSheet.viewHistory',
      'balanceSheet.manageStations',
      'timeClock.clockSelf',
      'timeClock.viewAll',
      'timeClock.payrollExport',
      'catering.viewAll',
      'catering.create',
      'catering.updateStatus',
      'catering.viewPayment',
      'catering.manage',
      'inventory.view',
      'inventory.products.manage',
      'inventory.vendors.manage',
      'inventory.invoices.create',
      'inventory.invoices.edit',
      'inventory.invoices.delete',
      'inventory.invoices.markPaid',
      'inventory.returns.manage',
      'inventory.priceChanges.view',
      'inventory.priceChanges.approve',
      'inventory.posEntry',
      'inventory.count.do',
      'inventory.count.manage',
      'inventory.count.viewValues',
      'inventory.measurements.view',
      'inventory.measurements.enter',
      'inventory.sales.view',
      'inventory.reports.view',
      'creditMemo.vendor',
      'creditMemo.customer',
    ],
  },
  {
    id: 'store_manager',
    name: 'Store Manager',
    description: 'Views and manages orders, requests, history, and catalog operations.',
    permissions: [
      'onlineOrders.viewAll',
      'onlineOrders.updateStatus',
      'onlineOrders.fulfill',
      'onlineOrders.archive',
      'onlineOrders.trash',
      'requisitions.create',
      'requisitions.viewAll',
      'requisitions.updateStatus',
      'requisitions.archive',
      'requisitions.trash',
      'catalog.view',
      'catalog.manageItems',
      'catalog.manageCategories',
      'balanceSheet.submit',
      'balanceSheet.viewToday',
      'balanceSheet.enterExpected',
      'balanceSheet.viewOpeningExpected',
      'balanceSheet.enterDeposit',
      'balanceSheet.viewHistory',
      'timeClock.clockSelf',
      'timeClock.viewAll',
      'timeClock.payrollExport',
      'catering.viewAll',
      'catering.create',
      'catering.updateStatus',
      'catering.viewPayment',
      'catering.manage',
      'inventory.view',
      'inventory.products.manage',
      'inventory.vendors.manage',
      'inventory.invoices.create',
      'inventory.invoices.edit',
      'inventory.invoices.markPaid',
      'inventory.returns.manage',
      'inventory.priceChanges.view',
      'inventory.priceChanges.approve',
      'inventory.posEntry',
      'inventory.count.do',
      'inventory.count.manage',
      'inventory.measurements.view',
      'inventory.measurements.enter',
      'inventory.reports.view',
      'creditMemo.vendor',
      'creditMemo.customer',
    ],
  },
  {
    id: 'department_lead',
    name: 'Department Lead',
    description: 'Manages work assigned to their own department.',
    permissions: [
      'onlineOrders.viewOwn',
      'onlineOrders.updateStatus',
      'onlineOrders.fulfill',
      'requisitions.create',
      'requisitions.viewOwn',
      'requisitions.updateStatus',
      'catalog.view',
      'balanceSheet.submit',
      'balanceSheet.viewToday',
      'timeClock.clockSelf',
      'timeClock.viewOwnDept',
      'timeClock.postSchedule',
      'catering.viewOwn',
      'catering.create',
      'catering.updateStatus',
      'inventory.view',
      'inventory.invoices.create',
      'inventory.priceChanges.view',
    ],
  },
  {
    id: 'staff',
    name: 'Staff',
    description: 'Creates requests and handles assigned department work.',
    permissions: [
      'onlineOrders.viewOwn',
      'requisitions.create',
      'requisitions.viewOwn',
      'catalog.view',
      'balanceSheet.submit',
      'catering.viewOwn',
    ],
  },
  {
    id: 'office_admin',
    name: 'Office Admin',
    description: 'Handles online orders, requests, reports, PDFs, and general office operations.',
    permissions: [
      'onlineOrders.viewAll',
      'onlineOrders.updateStatus',
      'onlineOrders.fulfill',
      'onlineOrders.archive',
      'onlineOrders.trash',
      'requisitions.create',
      'requisitions.viewAll',
      'requisitions.updateStatus',
      'requisitions.archive',
      'requisitions.trash',
      'catalog.view',
      'catalog.manageItems',
      'settings.appearance',
      'balanceSheet.submit',
      'balanceSheet.viewToday',
      'balanceSheet.enterExpected',
      'balanceSheet.viewOpeningExpected',
      'balanceSheet.enterDeposit',
      'balanceSheet.viewHistory',
      'balanceSheet.manageStations',
      'catering.viewAll',
      'catering.create',
      'catering.updateStatus',
      'catering.viewPayment',
      'catering.manage',
      'inventory.view',
      'inventory.products.manage',
      'inventory.vendors.manage',
      'inventory.invoices.create',
      'inventory.invoices.edit',
      'inventory.invoices.markPaid',
      'inventory.returns.manage',
      'inventory.priceChanges.view',
      'inventory.reports.view',
      'creditMemo.vendor',
      'creditMemo.customer',
    ],
  },
  {
    id: 'remote_team',
    name: 'Remote Team',
    description: 'Works off-site: manages online orders, requests, catering, and reports. No cash counts, time clock, or in-store fulfillment.',
    permissions: [
      'onlineOrders.viewAll',
      'onlineOrders.updateStatus',
      'requisitions.create',
      'requisitions.viewAll',
      'requisitions.updateStatus',
      'catalog.view',
      'catering.viewAll',
      'catering.create',
      'catering.updateStatus',
      'inventory.view',
      'inventory.priceChanges.view',
      'inventory.reports.view',
      'creditMemo.vendor',
      'creditMemo.customer',
      'jobs.viewOwn',
    ],
  },
  {
    id: 'cashier',
    name: 'Cashier',
    description: 'Counts registers and views/completes tasks assigned by office or management.',
    permissions: [
      'requisitions.viewOwn',
      'requisitions.updateStatus',
      'balanceSheet.submit',
      'balanceSheet.viewToday',
      'inventory.viewSection',
      'inventory.productDetails.enter',
      'inventory.measurements.view',
      'inventory.measurements.enter',
    ],
  },
  {
    id: 'api_setup',
    name: 'API Setup',
    description: 'Can manage WooCommerce and POS sales API connection settings only.',
    permissions: ['settings.woocommerce', 'settings.salesApi'],
  },
]

// My Dashboard now has a page-level access toggle. Recommended access levels
// keep the page enabled by default; administrators can then untick it per role.
for (const role of RECOMMENDED_ROLES) {
  if (!role.permissions.includes('*') && !role.permissions.includes('dashboard.viewSection')) {
    role.permissions.unshift('dashboard.viewSection')
    role._dashboardAccessSeeded = true
  }
}

const SETTINGS_NAV = [
  { id: 'business', label: 'General', icon: '🏪', sub: 'Business name, timezone, and cache' },
  { id: 'appearance', label: 'Appearance', icon: '🎨', sub: 'Theme and layout options' },
  { id: 'apis', label: 'APIs', icon: '🔌', sub: 'WooCommerce & Market Pos connections' },
  { id: 'inventory_pages', label: 'Inventory Pages', icon: 'Inv', sub: 'Rename inventory workspaces' },
  { id: 'departments', label: 'Administration', icon: 'Admin', sub: 'Work areas, employees & access levels' },
  { id: 'routing', label: 'Order Routing', icon: '🧭', sub: 'Keywords by department' },
]

SETTINGS_NAV.splice(6, 0, { id: 'catalog', label: 'Item Catalog', icon: 'Box', sub: 'Requestable items and units' })
SETTINGS_NAV.splice(7, 0, { id: 'kitchen_menu', label: 'Kitchen Menu', icon: '🍽️', sub: 'Menu items and prices for wastage tracking' })
SETTINGS_NAV.splice(8, 0, { id: 'balance_stations', label: 'Balance Sheet', icon: '💵', sub: 'Cash stations and thresholds' })
SETTINGS_NAV.splice(9, 0, { id: 'time_clock', label: 'Time Clock', icon: 'Time', sub: 'Clock-only employee IDs and rates' })
SETTINGS_NAV.splice(10, 0, { id: 'email', label: 'Email (SMTP)', icon: '✉️', sub: 'Email sender for credit memos' })

const DEFAULT_INVENTORY_WORKSPACES = [
  { id: 'inventory1', name: 'Inventory 1' },
  { id: 'inventory2', name: 'Inventory 2' },
]

function StatusPill({ type = 'neutral', children }) {
  return <span className={`settings-status-pill ${type}`}>{children}</span>
}

function ClockPageLink() {
  const [copied, setCopied] = useState(false)
  const url = window.location.origin + appPath('/clock.html')
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div className="settings-help-box">
        Open this link on a tablet or kiosk for employees to clock in and out. No login required — employees use their 4-digit ID.
      </div>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
        <input className="form-input" readOnly value={url} style={{ flex: 1, fontFamily: 'monospace', fontSize: 13 }} onClick={e => e.target.select()} />
        <button className="settings-secondary-btn" onClick={() => { navigator.clipboard.writeText(url); setCopied(true); setTimeout(() => setCopied(false), 2000) }}>
          {copied ? 'Copied!' : 'Copy'}
        </button>
        <a href={url} target="_blank" rel="noopener noreferrer" className="settings-secondary-btn" style={{ textDecoration: 'none', textAlign: 'center' }}>Open</a>
      </div>
    </div>
  )
}

function LogoUpload({ token, config }) {
  const [logo, setLogo] = useState(config.logo || '')
  const [uploading, setUploading] = useState(false)
  const [msg, setMsg] = useState('')
  const fileRef = useCallback(node => { if (node) node.value = '' }, [])

  const logoUrl = logo ? `${API_BASE}/${logo}` : ''

  async function handleUpload(e) {
    const file = e.target.files?.[0]
    if (!file) return
    if (file.size > 2 * 1024 * 1024) { setMsg('Logo must be 2MB or smaller.'); return }
    setUploading(true); setMsg('')
    const form = new FormData()
    form.append('logo', file)
    try {
      const r = await fetch(`${API_BASE}/uploads/logo`, {
        method: 'POST',
        headers: { 'Authorization': `Bearer ${token}` },
        body: form
      })
      const d = await r.json()
      if (d.ok) { setLogo(d.logo); setMsg('Logo saved!') }
      else setMsg(d.error || 'Upload failed.')
    } catch { setMsg('Upload failed.') }
    setUploading(false)
  }

  async function handleRemove() {
    setUploading(true); setMsg('')
    try {
      await fetch(`${API_BASE}/uploads/logo`, {
        method: 'DELETE',
        headers: { 'Authorization': `Bearer ${token}` }
      })
      setLogo(''); setMsg('Logo removed.')
    } catch { setMsg('Failed to remove.') }
    setUploading(false)
  }

  return (
    <div className="settings-form-grid">
      <div style={{ display: 'flex', alignItems: 'center', gap: 20 }}>
        {logoUrl ? (
          <div style={{ position: 'relative' }}>
            <img
              src={logoUrl}
              alt="Business logo"
              style={{ maxWidth: 260, maxHeight: 70, objectFit: 'contain', borderRadius: 8, border: '1px solid var(--border)', padding: 8, background: 'var(--surface)' }}
            />
          </div>
        ) : (
          <div style={{ width: 200, height: 60, borderRadius: 8, border: '2px dashed var(--border)', display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--text3)', fontSize: 13 }}>
            No logo uploaded
          </div>
        )}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <label className="settings-secondary-btn" style={{ cursor: 'pointer', textAlign: 'center', opacity: uploading ? 0.5 : 1 }}>
            {uploading ? 'Uploading...' : (logo ? 'Change Logo' : 'Upload Logo')}
            <input type="file" accept="image/png,image/jpeg,image/webp" onChange={handleUpload} ref={fileRef} style={{ display: 'none' }} disabled={uploading} />
          </label>
          {logo && (
            <button type="button" className="settings-danger-btn" onClick={handleRemove} disabled={uploading} style={{ fontSize: 12 }}>
              Remove
            </button>
          )}
        </div>
      </div>
      {msg && <div className="settings-help-box" style={{ color: msg.includes('fail') || msg.includes('Failed') ? '#dc2626' : '#10b981' }}>{msg}</div>}
      <div className="form-label-hint">PNG or JPG, max 2MB. Appears on credit memo PDFs, customer emails, and the public credit lookup page.</div>
    </div>
  )
}

function SmtpSection({ token, config }) {
  const [host, setHost] = useState('smtp.hostinger.com')
  const [port, setPort] = useState(465)
  const [encryption, setEncryption] = useState('ssl')
  const [username, setUsername] = useState('')
  const [fromEmail, setFromEmail] = useState('')
  const [password, setPassword] = useState('')
  const [fromName, setFromName] = useState(config.businessName || '')
  const [hasPassword, setHasPassword] = useState(false)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [msg, setMsg] = useState('')
  const [testEmail, setTestEmail] = useState('')
  const [testing, setTesting] = useState(false)
  const [loginCode, setLoginCode] = useState(true)
  const [pinLoginCode, setPinLoginCode] = useState(false)

  useEffect(() => {
    if (!API_BASE || !token) return
    fetch(`${API_BASE}/settings/smtp`, { headers: { 'Authorization': `Bearer ${token}` } })
      .then(r => r.json())
      .then(d => {
        setHost(d.host || 'smtp.hostinger.com')
        setPort(d.port || 465)
        setEncryption(d.encryption || ((d.port || 465) === 465 ? 'ssl' : 'tls'))
        setUsername(d.username || '')
        setFromEmail(d.fromEmail || '')
        setFromName(d.fromName || '')
        setHasPassword(!!d.hasPassword)
        setLoginCode(d.loginCode !== false)
        setPinLoginCode(!!d.pinLoginCode)
        setLoading(false)
      })
      .catch(() => setLoading(false))
  }, [token])

  async function handleSave() {
    setSaving(true); setMsg('')
    try {
      const r = await fetch(`${API_BASE}/settings/smtp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` },
        body: JSON.stringify({ host, port, encryption, username, password: password || undefined, fromEmail: fromEmail.trim(), fromName, loginCode, pinLoginCode })
      })
      const d = await r.json()
      if (d.ok) { setMsg('Saved!'); setHasPassword(true); setPassword('') }
      else setMsg(d.error ? `Failed to save: ${d.error}` : 'Failed to save.')
    } catch { setMsg('Failed to save.') }
    setSaving(false)
  }

  async function handleTest() {
    if (!testEmail.includes('@')) return
    setTesting(true); setMsg('')
    try {
      const r = await fetch(`${API_BASE}/settings/smtp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` },
        body: JSON.stringify({ host, port, encryption, username, password: password || undefined, fromEmail: fromEmail.trim(), fromName, test: true, testEmail })
      })
      const d = await r.json()
      setMsg(d.testSent ? `Test email sent to ${testEmail}!` : `Test failed — ${d.testError || 'check credentials.'}`)
    } catch { setMsg('Test failed.') }
    setTesting(false)
  }

  if (loading) return <div style={{ padding: 24, color: 'var(--text3)' }}>Loading SMTP settings...</div>

  return (
    <SectionCard
      title="Email (SMTP)"
      subtitle="Configure the email account used to send customer credit memos and vendor credit requests (Credit Memo → Email Credit). The password is stored on the server only and is never sent back to the browser."
      action={<StatusPill type={hasPassword && username ? 'success' : 'warning'}>{hasPassword && username ? 'Configured' : 'Not Set Up'}</StatusPill>}
    >
      <div className="settings-form-grid">
        <div>
          <label className="form-label">SMTP Host</label>
          <input className="form-input" value={host} onChange={e => setHost(e.target.value)} placeholder="smtp.hostinger.com" />
        </div>
        <div>
          <label className="form-label">Port</label>
          <select className="form-input" value={port} onChange={e => { const p = Number(e.target.value); setPort(p); setEncryption(p === 465 ? 'ssl' : 'tls') }}>
            <option value={465}>465 (SSL)</option>
            <option value={587}>587 (TLS)</option>
            {![465, 587].includes(port) && <option value={port}>{port}</option>}
          </select>
        </div>
        <div>
          <label className="form-label">Encryption</label>
          <select className="form-input" value={encryption} onChange={e => setEncryption(e.target.value)}>
            <option value="ssl">SSL (port 465)</option>
            <option value="tls">STARTTLS (port 587)</option>
            <option value="none">None (local testing only)</option>
          </select>
        </div>
        <div>
          <label className="form-label">Email Address (username)</label>
          <input className="form-input" type="email" value={username} onChange={e => setUsername(e.target.value)} placeholder="contact@shop.ifmorlando.com" />
        </div>
        <div>
          <label className="form-label">Password {hasPassword && <span style={{ color: '#10b981', fontSize: 12 }}>(saved — leave blank to keep)</span>}</label>
          <input className="form-input" type="password" value={password} onChange={e => setPassword(e.target.value)} placeholder={hasPassword ? '••••••••' : 'Enter password'} />
        </div>
        <div>
          <label className="form-label">From Email <span className="form-label-hint">(optional)</span></label>
          <input className="form-input" type="email" value={fromEmail} onChange={e => setFromEmail(e.target.value)} placeholder={username || 'same as username'} />
          <div className="form-label-hint" style={{ marginTop: 4 }}>Leave blank to send from the username mailbox. Hostinger only accepts addresses that mailbox is allowed to send as.</div>
        </div>
        <div>
          <label className="form-label">Sender Display Name</label>
          <input className="form-input" value={fromName} onChange={e => setFromName(e.target.value)} placeholder="IFM Orlando" />
          <div className="form-label-hint" style={{ marginTop: 4 }}>Recipients will see emails from "{fromName || 'IFM Orlando'} &lt;{fromEmail.trim() || username || 'email'}&gt;"</div>
        </div>
        <div style={{ gridColumn: '1 / -1' }}>
          <label style={{ display: 'flex', gap: 8, alignItems: 'center', fontWeight: 600 }}>
            <input type="checkbox" checked={loginCode} onChange={e => setLoginCode(e.target.checked)} />
            Email a sign-in code on new devices
          </label>
          <div className="form-label-hint" style={{ marginTop: 4 }}>
            Email + password logins from a device that hasn't been verified get a 6-digit code sent to the employee's email; the device is then remembered for 15 days for that employee. Employees without an email can't sign in on new devices. Only applies while SMTP is fully set up (username and password). Click Save to apply.
          </div>
          <label style={{ display: 'flex', gap: 8, alignItems: 'center', fontWeight: 600, marginTop: 10, opacity: loginCode ? 1 : 0.5 }}>
            <input type="checkbox" checked={pinLoginCode} disabled={!loginCode} onChange={e => setPinLoginCode(e.target.checked)} />
            Also for 5-digit PIN sign-ins
          </label>
          <div className="form-label-hint" style={{ marginTop: 4 }}>
            Off: a PIN signs straight in on any device, no email code. On: a PIN on a new device needs the emailed code too.
          </div>
        </div>

        {msg && <div className="settings-help-box" style={{ color: msg.includes('fail') || msg.includes('Failed') ? '#dc2626' : '#10b981' }}>{msg}</div>}

        <div className="settings-actions-row">
          <button type="button" onClick={handleSave} className="settings-primary-btn" disabled={saving || !username}>
            {saving ? 'Saving...' : 'Save SMTP Settings'}
          </button>
        </div>

        <div style={{ borderTop: '1px solid #e2e8f0', paddingTop: 16, marginTop: 8 }}>
          <label className="form-label">Send Test Email</label>
          <div style={{ display: 'flex', gap: 8 }}>
            <input className="form-input" type="email" value={testEmail} onChange={e => setTestEmail(e.target.value)} placeholder="your@email.com" style={{ flex: 1 }} />
            <button type="button" onClick={handleTest} className="settings-secondary-btn" disabled={testing || !testEmail.includes('@') || !username}>
              {testing ? 'Sending...' : 'Send Test'}
            </button>
          </div>
        </div>
      </div>
    </SectionCard>
  )
}

function SectionCard({ title, subtitle, action, children }) {
  return (
    <section className="settings-card">
      <div className="settings-card-header">
        <div>
          <h3>{title}</h3>
          {subtitle && <p>{subtitle}</p>}
        </div>
        {action && <div className="settings-card-action">{action}</div>}
      </div>
      <div className="settings-card-body">{children}</div>
    </section>
  )
}

function SummaryCard({ label, value, helper, icon, status }) {
  return (
    <div className="settings-summary-card">
      <div className="settings-summary-icon">{icon}</div>
      <div>
        <div className="settings-summary-label">{label}</div>
        <div className="settings-summary-value">{value}</div>
        {helper && <div className="settings-summary-helper">{helper}</div>}
      </div>
      {status && <div className="settings-summary-status">{status}</div>}
    </div>
  )
}


function PasswordInput({ value, onChange, isExisting }) {
  const [show, setShow] = useState(false)
  const [editing, setEditing] = useState(false)

  if (isExisting && !editing) {
    return (
      <div className="settings-pin-row">
        <div className="settings-pin-set">
          <span className="settings-pin-dots">••••••••</span>
          <span className="settings-pin-saved">Password set</span>
        </div>
        <button type="button" onClick={() => setEditing(true)} className="settings-secondary-btn">
          Change
        </button>
      </div>
    )
  }

  return (
    <div className="settings-pin-row">
      <input
        type={show ? 'text' : 'password'}
        value={value}
        onChange={e => onChange(e.target.value)}
        placeholder="Min 8 chars, upper, lower, number, symbol"
        className="form-input settings-pin-input"
        autoFocus={editing}
      />
      <button type="button" onClick={() => setShow(s => !s)} className="settings-secondary-btn">
        {show ? 'Hide' : 'Show'}
      </button>
      {editing && <button type="button" onClick={() => { setEditing(false); onChange('') }} className="settings-secondary-btn">Cancel</button>}
    </div>
  )
}

function PinInput({ value, onChange, isExisting, onRemove }) {
  const [show, setShow] = useState(false)
  const [editing, setEditing] = useState(false)

  if (isExisting && !editing) {
    return (
      <div className="settings-pin-row">
        <div className="settings-pin-set">
          <span className="settings-pin-dots">•••••</span>
          <span className="settings-pin-saved">PIN set</span>
        </div>
        <button type="button" onClick={() => setEditing(true)} className="settings-secondary-btn">
          Change
        </button>
        <button type="button" onClick={onRemove} className="settings-secondary-btn">
          Remove
        </button>
      </div>
    )
  }

  return (
    <div className="settings-pin-row">
      <input
        type={show ? 'text' : 'password'}
        inputMode="numeric"
        style={{ letterSpacing: show ? 'normal' : '0.2em' }}
        value={value}
        onChange={e => { if (/^\d{0,5}$/.test(e.target.value)) onChange(e.target.value) }}
        placeholder="5 digits"
        maxLength={5}
        className="form-input settings-pin-input"
        autoFocus={editing}
      />
      <button type="button" onClick={() => setShow(s => !s)} className="settings-secondary-btn">
        {show ? 'Hide' : 'Show'}
      </button>
      {editing && <button type="button" onClick={() => { setEditing(false); onChange('') }} className="settings-secondary-btn">Cancel</button>}
    </div>
  )
}

function nextEmployeeId(employees) {
  const ids = employees
    .map(emp => Number.parseInt(emp.id, 10))
    .filter(id => Number.isFinite(id))
  return String((ids.length ? Math.max(...ids) : 1000) + 1)
}

function nextClockEmployeeId(employees) {
  const ids = employees
    .map(emp => Number.parseInt(emp.employeeId, 10))
    .filter(id => Number.isFinite(id))
  return String((ids.length ? Math.max(...ids) : 1000) + 1)
}

function cleanRoles(roles) {
  // Keep ALL roles from config — even incomplete ones so the user can see and fix them.
  // Only fall back to defaults when there are literally no roles at all.
  const all = (roles || []).filter(role => role.id)
  if (!all.length) return JSON.parse(JSON.stringify(RECOMMENDED_ROLES))
  // New built-in role: add Remote Team once if this config predates it
  const savedRemote = all.find(role => role.id === 'remote_team')
  if (!savedRemote) {
    const remoteTeam = RECOMMENDED_ROLES.find(role => role.id === 'remote_team')
    if (remoteTeam) all.push(JSON.parse(JSON.stringify(remoteTeam)))
  } else if (!(savedRemote.permissions || []).some(p => p.startsWith('jobs.'))) {
    // Saved before Tasks access was added to the role
    savedRemote.permissions = [...(savedRemote.permissions || []), 'jobs.viewOwn']
  }
  return all
}

// Multi-select dropdown for "Who can request this item". Empty value = all departments.
function DeptAccessDropdown({ departments, value, onChange }) {
  const [open, setOpen] = useState(false)
  const wrapRef = useRef(null)

  useEffect(() => {
    if (!open) return
    const close = e => { if (wrapRef.current && !wrapRef.current.contains(e.target)) setOpen(false) }
    const onKey = e => { if (e.key === 'Escape') setOpen(false) }
    document.addEventListener('mousedown', close)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', close)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])

  const names = departments.filter(d => value.includes(d.id)).map(d => d.name || d.id)
  const summary = names.length === 0 ? 'All departments'
    : names.length <= 2 ? names.join(', ')
    : `${names.slice(0, 2).join(', ')} +${names.length - 2} more`

  const toggle = id => onChange(value.includes(id) ? value.filter(x => x !== id) : [...value, id])

  return (
    <div className="dept-access-dropdown" ref={wrapRef}>
      <button
        type="button"
        className={`form-input dept-access-trigger${open ? ' open' : ''}`}
        onClick={() => setOpen(o => !o)}
        aria-haspopup="listbox"
        aria-expanded={open}
      >
        <span className="dept-access-summary">{summary}</span>
        {names.length > 0 && <span className="dept-access-count">{names.length}</span>}
        <span className="dept-access-caret" aria-hidden="true">▾</span>
      </button>
      {open && (
        <div className="dept-access-menu" role="listbox" aria-multiselectable="true">
          <label className="dept-access-option dept-access-option-all">
            <input type="checkbox" checked={value.length === 0} onChange={() => onChange([])} />
            <span>All departments</span>
          </label>
          {departments.map(dept => (
            <label key={dept.id} className="dept-access-option">
              <input type="checkbox" checked={value.includes(dept.id)} onChange={() => toggle(dept.id)} />
              <span>{dept.name || dept.id}</span>
            </label>
          ))}
        </div>
      )}
    </div>
  )
}

function cleanEmployees(employees, roles) {
  // Keep ALL employees from config unchanged — never silently reassign roles.
  // Validation at save time will catch any mismatched role IDs.
  return (employees || []).map(employee => ({ ...employee, _existing: !!employee.id }))
}

// "Also manages these departments" — extra departments this sign-in manages
// besides its own: their schedules (with "Manage schedule for own department"),
// Schedule → Team + Messages for those teams, and those departments' manager
// schedule emails. Stored server-side (GET/PUT /employees/:id/extra-departments).
function EmployeeExtraDepartments({ token, employeeId, ownDept, departments, rolePerms }) {
  const [picked, setPicked] = useState([])
  const [saved, setSaved] = useState([])
  const [state, setState] = useState('loading') // loading | ready | saving | hidden | error
  const [msg, setMsg] = useState('')

  useEffect(() => {
    let cancelled = false
    setState('loading')
    fetch(`${API_BASE}/employees/${encodeURIComponent(employeeId)}/extra-departments`, { headers: { 'Authorization': `Bearer ${token}` } })
      .then(async res => {
        if (cancelled) return
        if (res.status === 403 || res.status === 404) { setState('hidden'); return }
        if (!res.ok) throw new Error()
        const data = await res.json()
        const list = data.departments || []
        setPicked(list); setSaved(list); setState('ready')
      })
      .catch(() => { if (!cancelled) { setState('error'); setMsg('Could not load.') } })
    return () => { cancelled = true }
  }, [token, employeeId])

  if (state === 'hidden') return null
  const perms = rolePerms || []
  const allAccess = perms.includes('*') || perms.includes('timeClock.scheduleManageAll') || (perms.includes('timeClock.postSchedule') && perms.includes('timeClock.viewAll'))
  const canManageOwn = perms.includes('timeClock.scheduleManageOwn') || perms.includes('timeClock.postSchedule')
  const others = (departments || []).filter(d => d.id && d.id !== ownDept)
  const dirty = [...picked].sort().join(',') !== [...saved].sort().join(',')
  const toggle = id => { setMsg(''); setPicked(p => (p.includes(id) ? p.filter(x => x !== id) : [...p, id])) }

  const save = async () => {
    setState('saving'); setMsg('')
    try {
      const res = await fetch(`${API_BASE}/employees/${encodeURIComponent(employeeId)}/extra-departments`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` },
        body: JSON.stringify({ departments: picked }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data.error || 'Could not save.')
      setPicked(data.departments || []); setSaved(data.departments || []); setState('ready'); setMsg('Saved.')
    } catch (err) {
      setState('ready'); setMsg(err.message || 'Could not save.')
    }
  }

  return (
    <div className="emp-extra-depts" style={{ marginBottom: 16 }}>
      <label className="form-label">Also manages these departments <span style={{ fontWeight: 400, color: 'var(--text3)' }}>(besides their own)</span></label>
      {allAccess ? (
        <div className="emp-extra-note">Their access level already covers <strong>every department</strong>, so there's nothing to add here.</div>
      ) : (
        <>
          <div className="emp-extra-chips" role="group" aria-label="Also manages these departments">
            {others.map(d => (
              <button key={d.id} type="button" aria-pressed={picked.includes(d.id)} disabled={state === 'loading' || state === 'saving'} onClick={() => toggle(d.id)}>
                {picked.includes(d.id) ? '✓ ' : ''}{d.name}
              </button>
            ))}
            {others.length === 0 && <small style={{ color: 'var(--text3)' }}>No other departments.</small>}
          </div>
          <small className="emp-extra-help">They can manage those departments' schedules, see and message those teams in Schedule and Messages, and get their “Schedule posted” manager emails (if they have an email).</small>
          {!canManageOwn && picked.length > 0 && (
            <div className="emp-extra-warn">⚠ Their access level doesn't have <strong>Manage schedule for own department</strong> (Settings → Roles), so they can't manage these schedules or get the manager emails until it does.</div>
          )}
          <div style={{ display: 'flex', gap: 10, alignItems: 'center', marginTop: 8 }}>
            <button type="button" className="btn btn-primary" disabled={state !== 'ready' || !dirty} onClick={save}>
              {state === 'saving' ? 'Saving…' : 'Save departments'}
            </button>
            {msg && <small style={{ color: /could not|not allowed/i.test(msg) ? 'var(--red, #dc2626)' : 'var(--text3)' }}>{msg}</small>}
          </div>
        </>
      )}
    </div>
  )
}

// Private manager notes, stored server-side and fetched on demand — never part
// of the config payload, which every page load receives.
function EmployeeNotes({ token, employeeId }) {
  const [notes, setNotes] = useState('')
  const [saved, setSaved] = useState('')
  const [state, setState] = useState('loading') // loading | ready | saving | hidden | error
  const [msg, setMsg] = useState('')

  useEffect(() => {
    let cancelled = false
    setState('loading')
    fetch(`${API_BASE}/employees/${encodeURIComponent(employeeId)}/notes`, { headers: { 'Authorization': `Bearer ${token}` } })
      .then(async res => {
        if (cancelled) return
        if (res.status === 403 || res.status === 404) { setState('hidden'); return }
        if (!res.ok) throw new Error()
        const data = await res.json()
        setNotes(data.notes || ''); setSaved(data.notes || ''); setState('ready')
      })
      .catch(() => { if (!cancelled) { setState('error'); setMsg('Could not load notes.') } })
    return () => { cancelled = true }
  }, [token, employeeId])

  if (state === 'hidden') return null

  const save = async () => {
    setState('saving'); setMsg('')
    try {
      const res = await fetch(`${API_BASE}/employees/${encodeURIComponent(employeeId)}/notes`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` },
        body: JSON.stringify({ notes }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data.error || 'Could not save notes.')
      setSaved(notes); setState('ready'); setMsg('Notes saved.')
    } catch (err) {
      setState('ready'); setMsg(err.message || 'Could not save notes.')
    }
  }

  return (
    <div style={{ marginBottom: 16 }}>
      <label className="form-label">Internal notes <span style={{ fontWeight: 400, color: 'var(--text3)' }}>(only visible to people who can manage employees)</span></label>
      <textarea
        className="form-input"
        rows={4}
        value={notes}
        disabled={state === 'loading'}
        onChange={e => { setNotes(e.target.value); setMsg('') }}
        placeholder={state === 'loading' ? 'Loading…' : 'e.g. PIN reset 10/21, availability, reminders'}
        style={{ resize: 'vertical', minHeight: 90 }}
      />
      <div style={{ display: 'flex', gap: 10, alignItems: 'center', marginTop: 8 }}>
        <button type="button" className="btn btn-primary" disabled={state !== 'ready' || notes === saved} onClick={save}>
          {state === 'saving' ? 'Saving…' : 'Save notes'}
        </button>
        {msg && <small style={{ color: state === 'error' || /could not|too long|not allowed/i.test(msg) ? 'var(--red, #dc2626)' : 'var(--text3)' }}>{msg}</small>}
      </div>
    </div>
  )
}

function describeDevice(ua = '') {
  const os = /iPhone|iPad/.test(ua) ? 'iPhone/iPad' : /Android/.test(ua) ? 'Android' : /Windows/.test(ua) ? 'Windows' : /Mac OS/.test(ua) ? 'Mac' : /Linux/.test(ua) ? 'Linux' : 'Device'
  const browser = /Edg\//.test(ua) ? 'Edge' : /Chrome\//.test(ua) ? 'Chrome' : /Firefox\//.test(ua) ? 'Firefox' : /Safari\//.test(ua) ? 'Safari' : ''
  return browser ? `${browser} on ${os}` : os
}

// Where an employee is signed in, with a manager "sign out everywhere".
function EmployeeSessions({ token, employeeId, onConfirm }) {
  const [sessions, setSessions] = useState(null) // null = loading
  const [devices, setDevices] = useState([]) // remembered after an emailed sign-in code
  const [hidden, setHidden] = useState(false)
  const [msg, setMsg] = useState('')

  const load = useCallback(() => {
    fetch(`${API_BASE}/employees/${encodeURIComponent(employeeId)}/sessions`, { headers: { 'Authorization': `Bearer ${token}` } })
      .then(async res => {
        if (res.status === 403) { setHidden(true); return }
        if (!res.ok) throw new Error()
        const data = await res.json()
        setSessions(data.sessions || [])
        setDevices(data.trustedDevices || [])
      })
      .catch(() => setMsg('Could not load signed-in devices.'))
  }, [token, employeeId])

  useEffect(() => { load() }, [load])
  if (hidden) return null

  const signOutAll = () => onConfirm('Sign this employee out on every device? They will need to log in again, and email logins will need a new emailed code on each device.', async () => {
    setMsg('')
    try {
      const res = await fetch(`${API_BASE}/employees/${encodeURIComponent(employeeId)}/sessions/revoke`, { method: 'POST', headers: { 'Authorization': `Bearer ${token}` } })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data.error)
      setMsg(data.revoked ? `Signed out on ${data.revoked} device${data.revoked === 1 ? '' : 's'}.` : 'They were not signed in anywhere.')
      load()
    } catch (err) {
      setMsg(err.message || 'Could not sign them out.')
    }
  })

  return (
    <div style={{ marginBottom: 16 }}>
      <label className="form-label">Signed-in devices</label>
      {sessions === null ? (
        <small style={{ color: 'var(--text3)' }}>{msg || 'Loading…'}</small>
      ) : sessions.length === 0 ? (
        <small style={{ color: 'var(--text3)' }}>Not signed in anywhere right now.</small>
      ) : (
        <ul style={{ margin: '0 0 8px', paddingLeft: 18, fontSize: 13 }}>
          {sessions.map((s, i) => (
            <li key={i}>
              {describeDevice(s.device)} · {s.method === 'pin' ? 'PIN' : 'password'} · signed in {new Date(s.signedIn).toLocaleString()} · last active {new Date(s.lastSeen).toLocaleTimeString()}
            </li>
          ))}
        </ul>
      )}
      {devices.length > 0 && (
        <>
          <label className="form-label" style={{ marginTop: 8 }}>Remembered devices (no email code needed)</label>
          <ul style={{ margin: '0 0 8px', paddingLeft: 18, fontSize: 13 }}>
            {devices.map((d, i) => (
              <li key={i}>
                {describeDevice(d.device)} · verified {new Date(d.verified).toLocaleDateString()} · last used {new Date(d.lastUsed).toLocaleString()} · until {new Date(d.expires).toLocaleDateString()}
              </li>
            ))}
          </ul>
        </>
      )}
      <div style={{ display: 'flex', gap: 10, alignItems: 'center', marginTop: 6 }}>
        <button type="button" className="settings-danger-btn" disabled={!sessions?.length && !devices.length} onClick={signOutAll}>Log out everywhere</button>
        {msg && sessions !== null && <small style={{ color: 'var(--text3)' }}>{msg}</small>}
      </div>
    </div>
  )
}

const CLOCK_PICKER_FILTERS = [['all', 'All'], ['free', 'Not linked yet'], ['linked', 'Linked']]

function ClockAvatarIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
      <path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2" />
      <circle cx="12" cy="7" r="4" />
    </svg>
  )
}

// Searchable "Time Clock employee" picker (same look as the Hours Summary
// employee picker). value = timeclock row id, '' = not linked.
function ClockEmployeePicker({ clockEmployees, accountId, value, onChange }) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState('all')
  const [highlight, setHighlight] = useState(0)
  const wrapRef = useRef(null)
  const fieldRef = useRef(null)
  const searchRef = useRef(null)
  const listId = useId()

  const linkedElsewhere = tc => !!tc.portalEmployeeId && tc.portalEmployeeId !== accountId
  const sorted = useMemo(() => [...clockEmployees].sort((a, b) => String(a.name || '').localeCompare(String(b.name || ''))), [clockEmployees])
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    return sorted.filter(tc => {
      if (filter === 'free' && tc.portalEmployeeId) return false
      if (filter === 'linked' && !tc.portalEmployeeId) return false
      return !q || String(tc.name || '').toLowerCase().includes(q) || String(tc.employeeId || '').includes(q)
    })
  }, [sorted, query, filter])
  // Index 0 is the "Not linked" row, 1..n the filtered employees.
  const options = useMemo(() => [null, ...filtered], [filtered])
  const selected = value ? clockEmployees.find(tc => tc.id === value) : null

  useEffect(() => {
    if (!open) return
    function onDocMouseDown(e) {
      if (wrapRef.current && !wrapRef.current.contains(e.target)) setOpen(false)
    }
    document.addEventListener('mousedown', onDocMouseDown)
    return () => document.removeEventListener('mousedown', onDocMouseDown)
  }, [open])

  useEffect(() => {
    if (!open) return
    setQuery('')
    setFilter('all')
    searchRef.current?.focus()
  }, [open])

  useEffect(() => { if (open) setHighlight(0) }, [open, query, filter])

  function pick(tc) {
    onChange(tc ? tc.id : '')
    // Deferred so this click finishes before the panel unmounts (see EmployeePickerField).
    setTimeout(() => { setOpen(false); fieldRef.current?.focus() }, 0)
  }

  function onSearchKeyDown(e) {
    if (e.key === 'ArrowDown') { e.preventDefault(); setHighlight(i => Math.min(i + 1, options.length - 1)) }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setHighlight(i => Math.max(i - 1, 0)) }
    else if (e.key === 'Enter') { e.preventDefault(); pick(options[highlight]) }
    else if (e.key === 'Escape') { e.preventDefault(); setOpen(false); fieldRef.current?.focus() }
  }

  useEffect(() => {
    if (open) document.getElementById(`${listId}-${highlight}`)?.scrollIntoView({ block: 'nearest' })
  }, [open, highlight, listId])

  const describe = tc => [
    `Clock ${tc.employeeId}`,
    linkedElsewhere(tc) ? `linked to ${tc.portalEmployeeId}` : (tc.portalEmployeeId ? 'linked to this account' : null),
    tc.active === false ? 'inactive' : null,
  ].filter(Boolean).join(' · ')

  return (
    <div className="tc-emp-picker clock-link-picker" ref={wrapRef}>
      <button
        type="button"
        ref={fieldRef}
        className={`tc-emp-picker-field ${selected ? 'has-value' : ''}`}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={listId}
        onClick={() => setOpen(v => !v)}
        onKeyDown={e => { if (e.key === 'ArrowDown' || e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setOpen(true) } }}
      >
        {selected ? (
          <span className="tc-emp-picker-field-selected">
            <span className="tc-emp-avatar"><ClockAvatarIcon /></span>
            <span className="tc-emp-picker-field-text">
              <strong>{selected.name}</strong>
              <small>{describe(selected)}</small>
            </span>
          </span>
        ) : (
          <span className="tc-emp-picker-field-placeholder">Not linked — choose a Time Clock employee</span>
        )}
        {selected ? (
          <span
            role="button"
            tabIndex={0}
            className="tc-emp-picker-clear"
            aria-label="Unlink Time Clock employee"
            title="Unlink"
            onClick={e => { e.stopPropagation(); onChange('') }}
            onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); onChange('') } }}
          >×</span>
        ) : (
          <svg className="tc-emp-picker-chevron" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5"><path d="M6 9l6 6 6-6" /></svg>
        )}
      </button>
      {selected && linkedElsewhere(selected) && (
        <small className="clock-link-warning">Saving moves this clock number from account {selected.portalEmployeeId} to this one.</small>
      )}

      {open && (
        <div className="tc-emp-picker-panel">
          <div className="tc-emp-picker-panel-title">Time Clock employee · {clockEmployees.length}</div>
          <input
            ref={searchRef}
            className="form-input tc-emp-picker-search"
            placeholder="Search by name or clock number..."
            value={query}
            onChange={e => setQuery(e.target.value)}
            onKeyDown={onSearchKeyDown}
            aria-controls={listId}
            aria-activedescendant={`${listId}-${highlight}`}
          />
          <div className="tc-emp-picker-chips" role="group" aria-label="Filter">
            {CLOCK_PICKER_FILTERS.map(([key, label]) => (
              <button key={key} type="button" className={`tc-emp-chip ${filter === key ? 'is-active' : ''}`} onClick={() => setFilter(key)}>{label}</button>
            ))}
          </div>
          <div className="tc-emp-picker-list" role="listbox" id={listId}>
            <div
              id={`${listId}-0`}
              role="option"
              aria-selected={!value}
              className={`tc-emp-picker-all ${highlight === 0 ? 'is-active' : ''} ${!value ? 'is-selected' : ''}`}
              onMouseDown={e => e.preventDefault()}
              onMouseEnter={() => setHighlight(0)}
              onClick={() => pick(null)}
            >
              <span className="tc-emp-picker-check">{!value ? '✓' : ''}</span>
              Not linked
            </div>
            {filtered.length > 0 ? filtered.map((tc, i) => {
              const idx = i + 1
              const isSelected = value === tc.id
              return (
                <div
                  key={tc.id}
                  id={`${listId}-${idx}`}
                  role="option"
                  aria-selected={isSelected}
                  className={`tc-emp-picker-card ${highlight === idx ? 'is-active' : ''} ${isSelected ? 'is-selected' : ''} ${tc.active === false ? 'is-inactive' : ''}`}
                  onMouseDown={e => e.preventDefault()}
                  onMouseEnter={() => setHighlight(idx)}
                  onClick={() => pick(tc)}
                >
                  <span className="tc-emp-avatar"><ClockAvatarIcon /></span>
                  <span className="tc-emp-picker-card-text">
                    <strong>{tc.name}</strong>
                    <small>{describe(tc)}</small>
                  </span>
                  {linkedElsewhere(tc) && !isSelected && <span className="clock-link-tag">Linked</span>}
                  <span className="tc-emp-picker-check">{isSelected ? '✓' : ''}</span>
                </div>
              )
            }) : (
              <div className="tc-emp-select-empty">No Time Clock employees match "{query}".</div>
            )}
          </div>
        </div>
      )}
    </div>
  )
}

function EmployeeEditor({ employee, departments, roles, frontEndRoles = [], clockEmployees = [], onChange, onDelete, isOnly, onConfirmDelete, onSave, token }) {
  const [expanded, setExpanded] = useState(false)
  const [sendingPasswordLink, setSendingPasswordLink] = useState(false)
  const [passwordLinkNotice, setPasswordLinkNotice] = useState('')
  const [passwordLinkError, setPasswordLinkError] = useState('')
  async function sendPasswordLink() {
    setSendingPasswordLink(true); setPasswordLinkNotice(''); setPasswordLinkError('')
    try {
      const res = await fetch(`${API_BASE}/employees/${encodeURIComponent(employee.id)}/password-link`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ email: employee.email }),
      })
      const data = await res.json()
      if (!res.ok || !data.ok) throw new Error(data.error || 'Could not send the password link.')
      setPasswordLinkNotice(`Password link sent to ${data.email}. Expires in one hour.`)
    } catch (err) { setPasswordLinkError(err.message || 'Could not connect. Please try again.') }
    finally { setSendingPasswordLink(false) }
  }
  // clockRowId is only set once the dropdown is changed; until then show the saved link.
  const linkedClockRowId = employee.clockRowId !== undefined
    ? employee.clockRowId
    : (clockEmployees.find(tc => tc.portalEmployeeId === employee.id)?.id || '')
  const dept = departments.find(d => d.id === employee.departmentId)
  const role = roles.find(r => r.id === employee.roleId)
  const name = employee.displayName || `${employee.firstName || ''} ${employee.lastName || ''}`.trim()
  const deptWorkAreas = dept?.workAreas || []

  return (
    <div className={`settings-dept-card ${expanded ? 'expanded' : ''}`}>
      <button type="button" className="settings-dept-top" onClick={() => setExpanded(e => !e)}>
        <span className="settings-dept-dot" style={{ background: dept?.color || '#f97316' }} />
        <span className="settings-dept-main">
          <strong>{name || 'Unnamed employee'}</strong>
          <small>ID {employee.id || 'new'} · {dept?.name || 'No department'}{employee.workArea ? ` › ${employee.workArea}` : ''} · {employee.jobTitle || role?.name || 'No title'}</small>
        </span>
        <span className={`settings-pin-badge ${employee.active === false ? 'danger' : ''}`}>
          {employee.active === false ? 'Inactive' : 'Active'}
        </span>
        <span className="settings-expand-icon">{expanded ? '▲' : '▼'}</span>
      </button>

      {expanded && (
        <div className="settings-dept-body">
          <div className="settings-form-grid two settings-employee-grid">
            <div>
              <label className="form-label">Employee ID</label>
              <input
                className="form-input"
                value={employee.id}
                disabled={employee._existing}
                title={employee._existing ? 'Employee ID cannot be changed after the account is created.' : ''}
                onChange={e => onChange({ ...employee, id: e.target.value.replace(/\D/g, '').slice(0, 8) })}
                placeholder="e.g. 1007"
              />
            </div>

            <div>
              <label className="form-label">Email</label>
              <input
                className="form-input"
                type="email"
                value={employee.email || ''}
                onChange={e => onChange({ ...employee, email: e.target.value })}
                placeholder="employee@example.com"
              />
            </div>

            <div>
              <label className="form-label">Password</label>
              <PasswordInput value={employee.password || ''} onChange={v => onChange({ ...employee, password: v })} isExisting={!employee.password && !!employee.hasPassword} />
              <div className="employee-password-link">
                <button type="button" className="settings-secondary-btn" disabled={sendingPasswordLink || !employee._existing || !employee.email || employee.active === false || !!employee.password} onClick={sendPasswordLink}>
                  {sendingPasswordLink ? 'Sending…' : employee.hasPassword ? 'Send reset password link' : 'Send create password link'}
                </button>
                <small>{employee._existing ? 'Emails a private link to the saved employee email. Save any email changes first.' : 'Save this employee first, then send a link so they can choose their password.'}</small>
                {passwordLinkNotice && <span role="status">{passwordLinkNotice}</span>}
                {passwordLinkError && <span role="alert" className="password-link-error">{passwordLinkError}</span>}
              </div>
            </div>

            {/* Links this account to its clock number (clock-number keypad on front end devices). */}
            <div>
              <label className="form-label">Time Clock employee</label>
              <ClockEmployeePicker
                clockEmployees={clockEmployees}
                accountId={employee.id}
                value={linkedClockRowId}
                onChange={clockRowId => onChange({ ...employee, clockRowId })}
              />
            </div>

            {/* Personal 5-digit PIN: signs in on any device (/staff → "Sign in with your 5-digit PIN"). */}
            <div>
              <label className="form-label">5-digit PIN (optional)</label>
              <PinInput
                value={employee.pin || ''}
                onChange={v => onChange({ ...employee, pin: v, removePin: false })}
                isExisting={!employee.pin && employee.hasPin && !employee.removePin}
                onRemove={() => onChange({ ...employee, pin: '', removePin: true })}
              />
              {employee.removePin && <div className="form-label-hint" style={{ marginTop: 4 }}>PIN will be removed when you save.</div>}
            </div>

            <div>
              <label className="form-label">First name</label>
              <input
                className="form-input"
                value={employee.firstName || ''}
                onChange={e => onChange({ ...employee, firstName: e.target.value })}
                placeholder="First name"
              />
            </div>

            <div>
              <label className="form-label">Last name</label>
              <input
                className="form-input"
                value={employee.lastName || ''}
                onChange={e => onChange({ ...employee, lastName: e.target.value })}
                placeholder="Last name"
              />
            </div>

            <div>
              <label className="form-label">Display name</label>
              <input
                className="form-input"
                value={employee.displayName || ''}
                onChange={e => onChange({ ...employee, displayName: e.target.value })}
                placeholder="Name shown in the portal"
              />
            </div>

            <div>
              <label className="form-label">Job Title</label>
              <input
                className="form-input"
                value={employee.jobTitle || ''}
                onChange={e => onChange({ ...employee, jobTitle: e.target.value })}
                placeholder="e.g. Cashier, Order Receiver, Meat Cutter"
              />
            </div>

            <div>
              <label className="form-label">Hourly Rate</label>
              <input
                className="form-input"
                type="number"
                min="0"
                step="0.01"
                value={employee.hourlyRate || ''}
                onChange={e => onChange({ ...employee, hourlyRate: e.target.value })}
                placeholder="e.g. 15.00"
              />
            </div>

            <div>
              <label className="form-label">Status</label>
              <label className="settings-check-item">
                <input
                  type="checkbox"
                  checked={employee.active !== false}
                  onChange={e => onChange({ ...employee, active: e.target.checked })}
                />
                <span>{employee.active === false ? 'Inactive employee' : 'Active employee'}</span>
              </label>
            </div>

            <div>
              <label className="form-label">Department</label>
              <select
                className="form-select"
                value={employee.departmentId || ''}
                onChange={e => onChange({ ...employee, departmentId: e.target.value, workArea: '' })}
              >
                <option value="">Choose department</option>
                {departments.map(d => (
                  <option key={d.id} value={d.id}>{d.name}</option>
                ))}
              </select>
            </div>

            <div>
              <label className="form-label">Work Area <span style={{ fontWeight: 400, color: 'var(--text3)' }}>(optional)</span></label>
              {deptWorkAreas.length > 0 ? (
                <select
                  className="form-select"
                  value={employee.workArea || ''}
                  onChange={e => onChange({ ...employee, workArea: e.target.value })}
                >
                  <option value="">— No specific work area —</option>
                  {deptWorkAreas.map(area => (
                    <option key={area} value={area}>{area}</option>
                  ))}
                </select>
              ) : (
                <div className="form-input" style={{ color: 'var(--text3)', fontSize: 13, cursor: 'default' }}>
                  {employee.departmentId ? 'No work areas defined for this department yet' : 'Select a department first'}
                </div>
              )}
            </div>

            {/* Back end + front end access levels side by side (like a POS's back office vs register). */}
            <div className="settings-form-grid two" style={{ gridColumn: '1 / -1' }}>
              <div>
                <label className="form-label">Access Level</label>
                <select
                  className="form-select"
                  value={employee.roleId || ''}
                  onChange={e => onChange({ ...employee, roleId: e.target.value })}
                >
                  <option value="">Choose access level</option>
                  {roles.filter(r => r.id !== 'front_end').map(r => (
                    <option key={r.id} value={r.id}>{r.name}</option>
                  ))}
                </select>
              </div>

              <div>
                <label className="form-label">Front End Access Level</label>
                <select
                  className="form-select"
                  value={employee.frontEndRoleId || ''}
                  onChange={e => onChange({ ...employee, frontEndRoleId: e.target.value })}
                >
                  <option value="">No front end access</option>
                  {frontEndRoles.map(r => (
                    <option key={r.id} value={r.id}>{r.name || 'Unnamed front end access level'}</option>
                  ))}
                </select>
              </div>
            </div>
          </div>

          {employee._existing && token && (
            <EmployeeExtraDepartments token={token} employeeId={employee.id} ownDept={employee.departmentId} departments={departments}
              rolePerms={(roles.find(r => r.id === employee.roleId) || {}).permissions} />
          )}
          {employee._existing && token && <EmployeeNotes token={token} employeeId={employee.id} />}
          {employee._existing && token && <EmployeeSessions token={token} employeeId={employee.id} onConfirm={onConfirmDelete} />}

          <div style={{ display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap' }}>
            {!isOnly && employee.active !== false && (
              <div className="settings-danger-zone" style={{ margin: 0 }}>
                <button
                  type="button"
                  onClick={() => {
                    onConfirmDelete(`Remove employee "${name || employee.id}"? They become inactive and can no longer sign in once you press Save All Changes. Their records are kept.`, () => onDelete(employee.id))
                  }}
                  className="settings-danger-btn"
                >
                  Remove employee
                </button>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  )
}

// Front End Access Levels (front end devices / clock number) — a separate list from the
// back-end access levels, like Markt POS's front end vs back office. Saved in the
// database (app_settings.frontEndRoles); the API sends a starter level when none exist.
function cleanFrontEndRoles(frontEndRoles) {
  return (frontEndRoles || []).filter(role => role.id).map(seedMeasurementPermissions)
}

// Search box over the access level list.
function AccessLevelSearch({ value, onChange, shown, total }) {
  return (
    <div style={{ margin: '12px 0' }}>
      <input className="form-input" type="search" value={value} onChange={e => onChange(e.target.value)} placeholder="Search by access level or permission…" aria-label="Search access levels" />
      {value.trim() && <small style={{ display: 'block', marginTop: 6, opacity: 0.7 }}>{shown ? `${shown} of ${total} access levels` : 'No access level matches.'}</small>}
    </div>
  )
}

// null = the access level does not match the search; [] = it matches by name; otherwise the matching permission labels it has.
function accessLevelMatch(role, permissionGroups, search) {
  const query = search.trim().toLowerCase()
  if (!query) return []
  if (`${role.name || ''} ${role.description || ''}`.toLowerCase().includes(query)) return []
  const granted = role.permissions || []
  const labels = []
  permissionGroups.forEach(group => (group.permissions || []).forEach(permission => {
    if ((granted.includes('*') || granted.includes(permission.id)) && (permission.label.toLowerCase().includes(query) || group.label.toLowerCase().includes(query))) labels.push(permission.label)
  }))
  return labels.length ? labels : null
}

function RoleEditor({ role, permissionGroups, onChange, onDelete, isOnly, onConfirmDelete, frontEndLevel = false, search = '', matched = [] }) {
  const [expanded, setExpanded] = useState(false)
  const [typedPermSearch, setPermSearch] = useState(null)
  const permSearch = typedPermSearch ?? (matched.length ? search.trim() : '')
  const permissions = role.permissions || []
  const levelWord = frontEndLevel ? 'front end access level' : 'access level'
  const fullAccess = permissions.includes('*')

  function togglePermission(permissionId, checked) {
    const next = checked
      ? [...permissions.filter(id => id !== '*'), permissionId]
      : permissions.filter(id => id !== permissionId)
    onChange({ ...role, permissions: [...new Set(next)] })
  }

  return (
    <div className={`settings-dept-card ${expanded ? 'expanded' : ''}`}>
      <button type="button" className="settings-dept-top" onClick={() => setExpanded(e => !e)}>
        <span className="settings-dept-dot" style={{ background: frontEndLevel ? '#d97706' : fullAccess ? '#10b981' : '#3b82f6' }} />
        <span className="settings-dept-main">
          <strong>{role.name || `Unnamed ${levelWord}`}</strong>
          <small>
            {fullAccess ? 'Full access' : `${permissions.length} permissions`}
            {matched.length > 0 && !fullAccess ? ` · has ${matched.slice(0, 3).join(', ')}${matched.length > 3 ? ` +${matched.length - 3} more` : ''}` : ''}
          </small>
        </span>
        <span className="settings-expand-icon">{expanded ? '▲' : '▼'}</span>
      </button>

      {expanded && (
        <div className="settings-dept-body">
          <div className="settings-form-grid two">
            <div>
              <label className="form-label">{frontEndLevel ? 'Front end access level name' : 'Access level name'}</label>
              <input
                className="form-input"
                value={role.name}
                onChange={e => onChange({ ...role, name: e.target.value })}
                placeholder={frontEndLevel ? 'e.g. Front End Manager' : 'e.g. Kitchen Lead'}
              />
            </div>

            <div>
              <label className="form-label">{frontEndLevel ? 'Front end access level ID' : 'Access level ID'}</label>
              <input className="form-input" value={role.id} disabled />
            </div>
          </div>

          <div>
            <label className="form-label">Description</label>
            <input
              className="form-input"
              value={role.description || ''}
              onChange={e => onChange({ ...role, description: e.target.value })}
              placeholder={`What this ${levelWord} is allowed to do`}
            />
          </div>

          {frontEndLevel ? (
            <label className="settings-check-item">
              <input
                type="checkbox"
                checked={fullAccess}
                onChange={e => onChange({ ...role, permissions: e.target.checked ? ['*'] : [] })}
              />
              <span>Full access to every area on front end devices</span>
            </label>
          ) : (
            <label className="settings-check-item">
              <input
                type="checkbox"
                checked={fullAccess}
                onChange={e => onChange({ ...role, permissions: e.target.checked ? ['*'] : [] })}
              />
              <span>Full access to every area</span>
            </label>
          )}

          {!fullAccess && (
            <div className="settings-permission-groups">
              <input
                className="form-input"
                placeholder="Search permissions..."
                value={permSearch}
                onChange={e => setPermSearch(e.target.value)}
                style={{ marginBottom: 12 }}
              />
              {permissionGroups.map(group => {
                const q = permSearch.toLowerCase()
                const filtered = (group.permissions || []).filter(p =>
                  p.label.toLowerCase().includes(q) || group.label.toLowerCase().includes(q)
                )
                if (filtered.length === 0) return null
                // Inventory is long: split it under the same headings as its screens.
                let parts = [['', filtered]]
                if (group.id === 'inventory') {
                  const byId = new Map(filtered.map(p => [p.id, p]))
                  parts = INVENTORY_PERMISSION_SECTIONS.map(([title, ids]) => [title, ids.map(id => byId.get(id)).filter(Boolean)])
                  const listed = new Set(INVENTORY_PERMISSION_SECTIONS.flatMap(([, ids]) => ids))
                  parts.push(['Other', filtered.filter(p => !listed.has(p.id))])
                  parts = parts.filter(([, list]) => list.length)
                }
                return (
                  <div key={group.id} className="settings-permission-group">
                    <strong>{group.label}</strong>
                    {group.id === 'inventory' && <small>“View inventory module” opens every Inventory screen. To give only some screens, leave it off and tick them below.</small>}
                    {parts.map(([title, list]) => (
                      <div key={title} className="settings-permission-part">
                        {title && <span>{title}</span>}
                        <div className="settings-check-grid">
                          {list.map(permission => (
                            <label key={permission.id} className="settings-check-item">
                              <input
                                type="checkbox"
                                checked={permissions.includes(permission.id)}
                                onChange={e => togglePermission(permission.id, e.target.checked)}
                              />
                              <span>{permission.label}</span>
                            </label>
                          ))}
                        </div>
                      </div>
                    ))}
                  </div>
                )
              })}
            </div>
          )}

          {!isOnly && (
            <div className="settings-danger-zone">
              <button
                type="button"
                onClick={() => {
                  onConfirmDelete(`Delete ${levelWord} "${role.name}"? This cannot be undone.`, () => onDelete(role.id))
                }}
                className="settings-danger-btn"
              >
                Delete {levelWord}
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  )
}

function DeptEditor({ dept, allDepts, onChange, onDelete, isOnly, onConfirmDelete, onSave }) {
  const [expanded, setExpanded] = useState(false)
  const [newWorkArea, setNewWorkArea] = useState('')
  const workAreas = dept.workAreas || []

  function addWorkArea() {
    const name = newWorkArea.trim()
    if (!name || workAreas.includes(name)) return
    onChange({ ...dept, workAreas: [...workAreas, name] })
    setNewWorkArea('')
  }

  function removeWorkArea(name) {
    onChange({ ...dept, workAreas: workAreas.filter(w => w !== name) })
  }

  return (
    <div className={`settings-dept-card ${expanded ? 'expanded' : ''}`}>
      <button type="button" className="settings-dept-top" onClick={() => setExpanded(e => !e)}>
        <span className="settings-dept-dot" style={{ background: dept.color }} />
        <span className="settings-dept-main">
          <strong>{dept.name || 'Unnamed department'}</strong>
          <small>
            {dept.orderFilter === 'all' ? 'Sees all customer orders' : dept.orderFilter === 'none' ? 'No customer orders' : `Sees ${dept.orderFilter} orders`}
            {workAreas.length > 0 && ` · ${workAreas.length} work area${workAreas.length > 1 ? 's' : ''}`}
          </small>
        </span>
        <span className="settings-expand-icon">{expanded ? '▲' : '▼'}</span>
      </button>

      {expanded && (
        <div className="settings-dept-body">
          <div>
            <label className="form-label">Department name</label>
            <input
              className="form-input"
              value={dept.name}
              onChange={e => onChange({ ...dept, name: e.target.value })}
              placeholder="e.g. Meat Dept"
            />
          </div>

          <div className="settings-form-grid two">
            <div>
              <label className="form-label">Request icon (emoji)</label>
              <input
                className="form-input"
                value={dept.emoji || ''}
                onChange={e => onChange({ ...dept, emoji: e.target.value })}
                placeholder="e.g. 🥩"
                maxLength={4}
              />
            </div>
            <div>
              <label className="form-label">Request card description</label>
              <input
                className="form-input"
                value={dept.requestDesc || ''}
                onChange={e => onChange({ ...dept, requestDesc: e.target.value })}
                placeholder="Shown on the New Request “Send to” card"
              />
            </div>
          </div>

          <div>
            <label className="form-label">Customer orders visibility</label>
            <select
              className="form-select"
              value={dept.orderFilter}
              onChange={e => onChange({ ...dept, orderFilter: e.target.value })}
            >
              {ORDER_FILTERS.map(o => (
                <option key={o.value} value={o.value}>{o.label}</option>
              ))}
              {allDepts.map(d => (
                <option key={`filter_${d.id}`} value={d.id}>
                  Sees {d.name || d.id} orders only
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="form-label">Can send requests to</label>
            <div className="settings-check-grid">
              {allDepts.filter(d => d.id !== dept.id).map(d => (
                <label key={d.id} className="settings-check-item">
                  <input
                    type="checkbox"
                    checked={dept.canSubmitTo?.includes(d.id) || false}
                    onChange={e => {
                      const cur = dept.canSubmitTo || []
                      onChange({
                        ...dept,
                        canSubmitTo: e.target.checked
                          ? [...cur, d.id]
                          : cur.filter(x => x !== d.id)
                      })
                    }}
                    style={{ accentColor: dept.color }}
                  />
                  <span className="settings-mini-dot" style={{ background: d.color }} />
                  <span>{d.name}</span>
                </label>
              ))}
            </div>
          </div>

          <div>
            <label className="form-label">Work Areas</label>
            <p style={{ fontSize: 12, color: 'var(--text3)', marginBottom: 10 }}>
              Define specific roles within this department (e.g. Line Cook, Prep, Cashier).
            </p>
            <div className="settings-work-areas">
              {workAreas.map(area => (
                <span key={area} className="settings-work-area-tag" style={{ borderColor: dept.color + '66', color: dept.color }}>
                  {area}
                  <button type="button" onClick={() => removeWorkArea(area)}>×</button>
                </span>
              ))}
            </div>
            <div className="settings-work-area-add">
              <input
                className="form-input"
                placeholder="e.g. Line Cook, Prep, Cashier..."
                value={newWorkArea}
                onChange={e => setNewWorkArea(e.target.value)}
                onKeyDown={e => e.key === 'Enter' && (e.preventDefault(), addWorkArea())}
              />
              <button
                type="button"
                className="settings-secondary-btn"
                onClick={addWorkArea}
                disabled={!newWorkArea.trim()}
              >
                + Add
              </button>
            </div>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '10px 0', borderTop: '1px solid var(--border)' }}>
            <label style={{ display: 'flex', alignItems: 'center', gap: 10, cursor: 'pointer', userSelect: 'none' }}>
              <span style={{ fontSize: 13, color: 'var(--text2)', fontWeight: 500 }}>Show in Wastage Tab</span>
              <span
                role="switch"
                aria-checked={!!dept.showInWastage}
                onClick={() => onChange({ ...dept, showInWastage: !dept.showInWastage })}
                style={{
                  display: 'inline-flex', alignItems: 'center',
                  width: 42, height: 24, borderRadius: 12, padding: 2, cursor: 'pointer',
                  background: dept.showInWastage ? 'var(--accent)' : 'var(--border)',
                  transition: 'background 0.2s',
                  flexShrink: 0,
                }}
              >
                <span style={{
                  display: 'block', width: 20, height: 20, borderRadius: '50%',
                  background: 'var(--surface)',
                  transform: dept.showInWastage ? 'translateX(18px)' : 'translateX(0)',
                  transition: 'transform 0.2s',
                  boxShadow: '0 1px 3px rgba(0,0,0,.3)',
                }} />
              </span>
            </label>
          </div>

          <div className="settings-danger-zone">
            {!isOnly && (
              <button
                type="button"
                onClick={() => {
                  onConfirmDelete(`Delete department "${dept.name}"? This cannot be undone.`, () => onDelete(dept.id))
                }}
                className="settings-danger-btn"
              >
                🗑 Delete department
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  )
}

function WooCommerceSection({ token, config, onSave }) {
  const [url, setUrl] = useState(config.woocommerce?.url || '')
  const [key, setKey] = useState(config.woocommerce?.consumerKey || '')
  const [secret, setSecret] = useState(config.woocommerce?.consumerSecret || '')
  const [showKey, setShowKey] = useState(true)
  const [showSec, setShowSec] = useState(true)
  const [testing, setTesting] = useState(false)
  const [testResult, setResult] = useState(null)
  const [saving, setSaving] = useState(false)
  const [saveResult, setSaveResult] = useState(null)

  async function testConnection() {
    if (!url || !key || !secret) {
      setResult({ ok: false, msg: 'Please fill in Store URL, Consumer Key, and Consumer Secret first.' })
      return
    }

    setTesting(true)
    setResult(null)

    try {
      const apiUrl = API_BASE

      if (apiUrl) {
        const res = await fetch(`${apiUrl}/test-woo`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` },
          body: JSON.stringify({ url, consumerKey: key, consumerSecret: secret })
        })

        const data = await res.json()
        setResult({
          ok: data.ok,
          msg: data.ok ? `Connected successfully. Found ${data.orderCount} orders.` : data.error || 'Connection failed.'
        })
      } else {
        setResult({ ok: true, msg: 'Demo mode. It will connect when the live API URL is available.' })
      }
    } catch {
      setResult({ ok: false, msg: 'Could not reach the server.' })
    }

    setTesting(false)
  }

  async function save() {
    const updated = { ...config, woocommerce: { url, consumerKey: key, consumerSecret: secret } }
    setSaving(true)
    setSaveResult(null)
    const result = await onSave(updated)
    setSaving(false)

    if (result?.ok) {
      setSaveResult({
        ok: true,
        msg: result.mode === 'backend'
          ? 'WooCommerce settings saved to backend config.'
          : 'WooCommerce settings saved locally for prototype mode.',
      })
    } else {
      setSaveResult({ ok: false, msg: result?.error || 'WooCommerce settings were not saved.' })
    }
  }

  return (
    <SectionCard
      title="WooCommerce Connection"
      subtitle="Connect IFM online orders with the staff portal."
      action={url ? <StatusPill type="success">Configured</StatusPill> : <StatusPill>Not configured</StatusPill>}
    >
      <div className="settings-form-grid">
        <div>
          <label className="form-label">Store URL</label>
          <input
            className="form-input"
            value={url}
            onChange={e => setUrl(e.target.value)}
            placeholder="https://shop.ifmorlando.com"
          />
        </div>

        <div>
          <label className="form-label">Consumer Key</label>
          <div className="settings-secret-row">
            <input
              className="form-input"
              type={showKey ? 'text' : 'password'}
              value={key}
              onChange={e => setKey(e.target.value)}
              placeholder="ck_..."
            />
            <button type="button" onClick={() => setShowKey(s => !s)} className="settings-secondary-btn">
              {showKey ? 'Hide' : 'Show'}
            </button>
          </div>
        </div>

        <div>
          <label className="form-label">Consumer Secret</label>
          <div className="settings-secret-row">
            <input
              className="form-input"
              type={showSec ? 'text' : 'password'}
              value={secret}
              onChange={e => setSecret(e.target.value)}
              placeholder="cs_..."
            />
            <button type="button" onClick={() => setShowSec(s => !s)} className="settings-secondary-btn">
              {showSec ? 'Hide' : 'Show'}
            </button>
          </div>
        </div>

        <div className="settings-help-box">
          Get keys from WordPress Admin → WooCommerce → Settings → Advanced → REST API → Add Key.
        </div>

        {testResult && (
          <div className={`settings-alert ${testResult.ok ? 'success' : 'danger'}`}>
            {testResult.ok ? '✓ ' : '⚠️ '}
            {testResult.msg}
          </div>
        )}

        {saveResult && (
          <div className={`settings-alert ${saveResult.ok ? 'success' : 'danger'}`}>
            {saveResult.ok ? 'Saved: ' : 'Not saved: '}
            {saveResult.msg}
          </div>
        )}

        <div className="settings-actions-row">
          <button type="button" onClick={testConnection} disabled={testing} className="settings-secondary-btn large">
            {testing ? 'Testing...' : '🔌 Test Connection'}
          </button>
          <button type="button" onClick={save} disabled={saving} className="settings-primary-btn">
            {saving ? 'Saving...' : 'Save WooCommerce'}
          </button>
        </div>
      </div>
    </SectionCard>
  )
}

function HelpAssistantSection({ config, onSave }) {
  const current = config.anthropic || {}
  const hasSavedApiKey = Boolean(current.hasApiKey)
  const [apiKey, setApiKey] = useState('')
  const [model, setModel] = useState(current.model || 'claude-haiku-4-5-20251001')
  const [showKey, setShowKey] = useState(false)
  const [saving, setSaving] = useState(false)
  const [saveResult, setSaveResult] = useState(null)

  async function save() {
    if (!apiKey.trim() && !hasSavedApiKey) {
      setSaveResult({ ok: false, msg: 'Please enter the Anthropic API key before saving.' })
      return
    }

    const updated = {
      ...config,
      anthropic: {
        apiKey,
        model,
      },
    }
    setSaving(true)
    setSaveResult(null)
    const result = await onSave(updated)
    setSaving(false)

    if (result?.ok) {
      setSaveResult({
        ok: true,
        msg: result.mode === 'backend'
          ? 'Help Assistant saved to backend config.'
          : 'Help Assistant saved locally for prototype mode.',
      })
    } else {
      setSaveResult({ ok: false, msg: result?.error || 'Help Assistant was not saved.' })
    }
  }

  return (
    <SectionCard
      title="Help Assistant"
      subtitle="Connect an Anthropic API key so staff can ask the Help Assistant questions about the portal."
      action={hasSavedApiKey ? <StatusPill type="success">Configured</StatusPill> : <StatusPill>Setup needed</StatusPill>}
    >
      <div className="settings-form-grid">
        <div>
          <label className="form-label">Anthropic API key</label>
          <div className="settings-secret-row">
            <input
              className="form-input"
              type={showKey ? 'text' : 'password'}
              value={apiKey}
              onChange={e => setApiKey(e.target.value)}
              placeholder={hasSavedApiKey ? 'Saved on server - enter new key to replace' : 'sk-ant-...'}
            />
            <button type="button" onClick={() => setShowKey(s => !s)} className="settings-secondary-btn">
              {showKey ? 'Hide' : 'Show'}
            </button>
          </div>
          {hasSavedApiKey && !apiKey && (
            <div className="settings-help-box">
              An API key is already saved on the server. Leave this blank to keep it, or enter a new key to replace it.
            </div>
          )}
        </div>

        <div>
          <label className="form-label">Model</label>
          <input className="form-input" value={model} onChange={e => setModel(e.target.value)} placeholder="claude-haiku-4-5-20251001" />
        </div>

        <div className="settings-help-box">
          Get a key from the Anthropic Console (console.anthropic.com) under API Keys. Staff use this in the Help tab to ask questions about how the portal works.
        </div>

        {saveResult && (
          <div className={`settings-alert ${saveResult.ok ? 'success' : 'danger'}`}>
            {saveResult.ok ? 'Saved: ' : 'Not saved: '}
            {saveResult.msg}
          </div>
        )}

        <div className="settings-actions-row">
          <button type="button" onClick={save} disabled={saving} className="settings-primary-btn">
            {saving ? 'Saving...' : 'Save Help Assistant'}
          </button>
        </div>
      </div>
    </SectionCard>
  )
}

function SalesApiSection({ config, onSave, token }) {
  const current = config.salesApi || {}
  const hasSavedBearerToken = Boolean(current.hasBearerToken)
  const hasSavedPassword = Boolean(current.hasPassword)
  const [provider, setProvider] = useState(current.provider || 'IT Retail')
  const [baseUrl, setBaseUrl] = useState(current.baseUrl || 'https://retailnext.itretail.com/api')
  const [authType, setAuthType] = useState(current.authType || 'bearer')
  const [bearerToken, setBearerToken] = useState(current.bearerToken || '')
  const [username, setUsername] = useState(current.username || '')
  const [password, setPassword] = useState(current.password || '')
  const [enabled, setEnabled] = useState(Boolean(current.enabled))
  const [showToken, setShowToken] = useState(false)
  const [showPassword, setShowPassword] = useState(false)
  const [saving, setSaving] = useState(false)
  const [saveResult, setSaveResult] = useState(null)
  const [testing, setTesting] = useState(false)
  const [testResult, setTestResult] = useState(null)

  async function testConnection() {
    const apiUrl = API_BASE

    if (!baseUrl.trim()) {
      setTestResult({ ok: false, msg: 'Please enter the base API URL first.' })
      return
    }
    if (authType === 'bearer' && !bearerToken.trim() && !(apiUrl && hasSavedBearerToken)) {
      setTestResult({ ok: false, msg: 'Please enter the bearer token first.' })
      return
    }
    if (authType === 'username_password' && (!username.trim() || (!password.trim() && !(apiUrl && hasSavedPassword)))) {
      setTestResult({ ok: false, msg: 'Please enter the username/email and password first.' })
      return
    }

    setTesting(true)
    setTestResult(null)

    try {
      if (apiUrl) {
        const res = await fetch(`${apiUrl}/test-sales-api`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${token}`,
          },
          body: JSON.stringify({ baseUrl, authType, bearerToken, username, password }),
        })
        const data = await res.json()
        setTestResult({
          ok: data.ok,
          msg: data.ok ? (data.message || `Connected successfully. Found ${data.rowCount} product movement rows.`) : data.error || 'Connection failed.',
        })
      } else {
        setTestResult({ ok: true, msg: 'Demo mode. The live backend will test this against the POS API.' })
      }
    } catch {
      setTestResult({ ok: false, msg: 'Could not reach the backend test route.' })
    }

    setTesting(false)
  }

  async function save() {
    const apiUrl = API_BASE

    if (!provider.trim()) {
      setSaveResult({ ok: false, msg: 'Please enter the API provider name before saving.' })
      return
    }
    if (!baseUrl.trim()) {
      setSaveResult({ ok: false, msg: 'Please enter the base API URL before saving.' })
      return
    }
    if (authType === 'bearer' && !bearerToken.trim() && !(apiUrl && hasSavedBearerToken)) {
      setSaveResult({ ok: false, msg: 'Please enter the bearer token before saving.' })
      return
    }
    if (authType === 'username_password' && (!username.trim() || (!password.trim() && !(apiUrl && hasSavedPassword)))) {
      setSaveResult({ ok: false, msg: 'Please enter the username/email and password before saving.' })
      return
    }

    const updated = {
      ...config,
      salesApi: {
        provider,
        baseUrl,
        authType,
        bearerToken,
        username,
        password,
        enabled,
      },
    }
    setSaving(true)
    setSaveResult(null)
    const result = await onSave(updated)
    setSaving(false)

    if (result?.ok) {
      setSaveResult({
        ok: true,
        msg: result.mode === 'backend'
          ? 'Market Pos saved to backend config.'
          : 'Market Pos saved locally for prototype mode.',
      })
    } else {
      setSaveResult({ ok: false, msg: result?.error || 'Market Pos was not saved.' })
    }
  }

  return (
    <SectionCard
      title="Market Pos Connection"
      subtitle="Connect POS product movement so inventory can later subtract sold items from QOH."
      action={enabled && baseUrl ? <StatusPill type="success">Configured</StatusPill> : <StatusPill>Setup needed</StatusPill>}
    >
      <div className="settings-form-grid">
        <div>
          <label className="form-label">Provider</label>
          <input className="form-input" value={provider} onChange={e => setProvider(e.target.value)} placeholder="IT Retail" />
        </div>

        <div>
          <label className="form-label">Base API URL</label>
          <input className="form-input" value={baseUrl} onChange={e => setBaseUrl(e.target.value)} placeholder="https://retailnext.itretail.com/api" />
        </div>

        <div>
          <label className="form-label">Authentication type</label>
          <select className="form-select" value={authType} onChange={e => setAuthType(e.target.value)}>
            <option value="bearer">Bearer token</option>
            <option value="username_password">Username / password</option>
          </select>
        </div>

        {authType === 'bearer' && (
          <div>
            <label className="form-label">Bearer token</label>
            <div className="settings-secret-row">
              <input
                className="form-input"
                type={showToken ? 'text' : 'password'}
                value={bearerToken}
                onChange={e => setBearerToken(e.target.value)}
                placeholder={hasSavedBearerToken ? 'Saved on server - enter new token to replace' : 'Paste token here'}
              />
              <button type="button" onClick={() => setShowToken(s => !s)} className="settings-secondary-btn">
                {showToken ? 'Hide' : 'Show'}
              </button>
            </div>
            {hasSavedBearerToken && !bearerToken && (
              <div className="settings-help-box">
                A bearer token is already saved on the server. Leave this blank to keep it, or enter a new token to replace it.
              </div>
            )}
          </div>
        )}

        {authType === 'username_password' && (
          <>
            <div>
              <label className="form-label">Username / email</label>
              <input className="form-input" value={username} onChange={e => setUsername(e.target.value)} placeholder="API username or email" />
            </div>

            <div>
              <label className="form-label">Password</label>
              <div className="settings-secret-row">
                <input
                  className="form-input"
                  type={showPassword ? 'text' : 'password'}
                  value={password}
                  onChange={e => setPassword(e.target.value)}
                  placeholder={hasSavedPassword ? 'Saved on server - enter new password to replace' : 'API password'}
                />
                <button type="button" onClick={() => setShowPassword(s => !s)} className="settings-secondary-btn">
                  {showPassword ? 'Hide' : 'Show'}
                </button>
              </div>
              {hasSavedPassword && !password && (
                <div className="settings-help-box">
                  A password is already saved on the server. Leave this blank to keep it, or enter a new password to replace it.
                </div>
              )}
            </div>
          </>
        )}

        <label className="settings-check-item">
          <input type="checkbox" checked={enabled} onChange={e => setEnabled(e.target.checked)} />
          <span>Enable sales API sync when backend connection is ready</span>
        </label>

        <div className="settings-help-box">
          For security, these credentials are saved through Settings and should be used by the backend only. The Inventory Sales tab can later call the backend to sync product movement.
        </div>

        {testResult && (
          <div className={`settings-alert ${testResult.ok ? 'success' : 'danger'}`}>
            {testResult.ok ? '✓ ' : '⚠️ '}
            {testResult.msg}
          </div>
        )}

        {saveResult && (
          <div className={`settings-alert ${saveResult.ok ? 'success' : 'danger'}`}>
            {saveResult.ok ? 'Saved: ' : 'Not saved: '}
            {saveResult.msg}
          </div>
        )}

        <div className="settings-actions-row">
          <button type="button" onClick={testConnection} disabled={testing} className="settings-secondary-btn large">
            {testing ? 'Testing...' : 'Test Connection'}
          </button>
          <button type="button" onClick={save} disabled={saving} className="settings-primary-btn">
            {saving ? 'Saving...' : 'Save Market Pos'}
          </button>
        </div>
      </div>
    </SectionCard>
  )
}

const FONTS = [
  { id: 'inter',     label: 'Inter',        sample: 'Inter — clean & modern' },
  { id: 'roboto',   label: 'Roboto',        sample: 'Roboto — friendly & readable' },
  { id: 'spartan',  label: 'League Spartan', sample: 'League Spartan — bold & geometric' },
  { id: 'mono',     label: 'Monospace',     sample: 'Monospace — technical look' },
  { id: 'georgia',  label: 'Georgia',       sample: 'Georgia — classic serif' },
  { id: 'system',   label: 'System Default',sample: 'System default font' },
  { id: 'times',    label: 'Times New Roman', sample: 'Times New Roman — classic print' },
]

function applyFont(fontId) {
  document.body.setAttribute('data-font', fontId || 'inter')
}

function AppearanceSection() {
  const [theme, setTheme] = useState(() => localStorage.getItem('staff_theme') || localStorage.getItem('orvion_theme_preference') || 'light')
  const [layout, setLayout] = useState(() => localStorage.getItem('orvion_dashboard_layout') || 'cards')
  const [orderView, setOrderView] = useState(() => localStorage.getItem('orvion_order_view') || 'cards')
  const [font, setFont] = useState(() => localStorage.getItem('orvion_font') || 'inter')
  const [saved, setSaved] = useState(false)

  useEffect(() => { applyFont(font) }, [font])

  function applyAppearance(nextTheme = theme, nextLayout = layout, nextOrderView = orderView) {
    const resolvedTheme = nextTheme === 'system'
      ? (window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light')
      : nextTheme

    localStorage.setItem('staff_theme', nextTheme)
    localStorage.setItem('orvion_theme_preference', nextTheme)
    localStorage.setItem('orvion_dashboard_layout', nextLayout)
    localStorage.setItem('orvion_order_view', nextOrderView)

    document.documentElement.setAttribute('data-theme', resolvedTheme)
    document.body.setAttribute('data-theme', resolvedTheme)

    const dash = document.querySelector('.dash')

    if (dash) {
      dash.classList.remove('layout-cards', 'layout-compact', 'layout-table', 'layout-wide')
      dash.classList.add(`layout-${nextLayout}`)
      dash.setAttribute('data-layout', nextLayout)
    }

    window.dispatchEvent(
      new CustomEvent('orvion-appearance-change', {
        detail: {
          theme: nextTheme,
          layout: nextLayout,
          orderView: nextOrderView,
        },
      })
    )
  }

  useEffect(() => {
    applyAppearance(theme, layout, orderView)
  }, [theme, layout, orderView])

  function saveAppearance() {
    applyAppearance(theme, layout, orderView)
    localStorage.setItem('orvion_font', font)
    applyFont(font)
    setSaved(true)
    setTimeout(() => setSaved(false), 2500)
  }

  return (
    <SectionCard
      title="Appearance Settings"
      subtitle="Control the staff portal theme, dashboard layout, and order display style."
      action={<StatusPill type="success">Ready</StatusPill>}
    >
      <div className="settings-option-grid">
        <label className={`settings-option-card ${theme === 'light' ? 'active' : ''}`}>
          <input
            type="radio"
            name="theme"
            value="light"
            checked={theme === 'light'}
            onChange={e => setTheme(e.target.value)}
          />
          <span>☀️</span>
          <strong>Light Mode</strong>
          <small>Clean daytime view</small>
        </label>

        <label className={`settings-option-card ${theme === 'dark' ? 'active' : ''}`}>
          <input
            type="radio"
            name="theme"
            value="dark"
            checked={theme === 'dark'}
            onChange={e => setTheme(e.target.value)}
          />
          <span>🌙</span>
          <strong>Dark Mode</strong>
          <small>Better for night use</small>
        </label>

        <label className={`settings-option-card ${theme === 'system' ? 'active' : ''}`}>
          <input
            type="radio"
            name="theme"
            value="system"
            checked={theme === 'system'}
            onChange={e => setTheme(e.target.value)}
          />
          <span>💻</span>
          <strong>System</strong>
          <small>Follow device setting</small>
        </label>
      </div>

      <div className="settings-form-grid two" style={{ marginTop: 18 }}>
        <div>
          <label className="form-label">Dashboard layout</label>
          <select
            className="form-select"
            value={layout}
            onChange={e => setLayout(e.target.value)}
          >
            <option value="cards">Cards layout</option>
            <option value="compact">Compact layout</option>
            <option value="table">Table layout</option>
            <option value="wide">Wide layout</option>
          </select>
        </div>

        <div>
          <label className="form-label">Order view</label>
          <select
            className="form-select"
            value={orderView}
            onChange={e => setOrderView(e.target.value)}
          >
            <option value="cards">Order cards</option>
            <option value="rows">Order rows</option>
            <option value="compact">Compact orders</option>
          </select>
        </div>
      </div>

      <div style={{ marginTop: 18 }}>
        <label className="form-label">Font Style <small style={{ fontWeight: 400, color: 'var(--text3)' }}>(personal — only affects your view)</small></label>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, marginTop: 8 }}>
          {FONTS.map(f => (
            <label
              key={f.id}
              style={{
                display: 'flex', flexDirection: 'column', gap: 2, padding: '10px 16px',
                border: `2px solid ${font === f.id ? 'var(--accent)' : 'var(--border)'}`,
                borderRadius: 10, cursor: 'pointer', background: font === f.id ? 'var(--accent-light, rgba(251,191,36,0.08))' : 'var(--surface2)',
                minWidth: 120, flex: '1 1 120px',
              }}
            >
              <input type="radio" name="font" value={f.id} checked={font === f.id} onChange={() => setFont(f.id)} style={{ display: 'none' }} />
              <strong style={{ fontSize: 13, color: 'var(--text1)' }}>{f.label}</strong>
              <span style={{ fontSize: 11, color: 'var(--text3)' }}>{f.sample}</span>
            </label>
          ))}
        </div>
      </div>

      <div className="settings-help-box" style={{ marginTop: 18 }}>
        Dashboard layout changes apply automatically. Font changes apply after saving. Each staff member's font is saved to their own device only.
      </div>

      <div className="settings-actions-row" style={{ marginTop: 18 }}>
        <button type="button" onClick={saveAppearance} className="settings-primary-btn">
          Save Appearance
        </button>
        {saved && <span className="settings-saved-msg">✓ Appearance saved</span>}
      </div>
    </SectionCard>
  )
}

function ServiceRoutingSection({ config, onSave }) {
  const depts = config.departments || []
  const [deptId, setDeptId] = useState(config.serviceRoutingDeptId || '')
  const [saved, setSaved] = useState(false)

  function save() {
    onSave({ ...config, serviceRoutingDeptId: deptId })
    setSaved(true)
    setTimeout(() => setSaved(false), 2500)
  }

  const selected = depts.find(d => d.id === deptId)

  return (
    <SectionCard
      title="Service Request Routing"
      subtitle="Default department for service requests. POS/website issues route to Remote Team and most other categories route to Office automatically - this is only used as a fallback."
    >
      <div className="settings-help-box">
        Service requests are routed automatically by category (POS/website issues to Remote Team, repairs/maintenance/equipment/plumbing/electrical/cleaning/other to Office).
        The department you select here is only used as a fallback if a category isn't covered by that automatic routing.
      </div>

      <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginTop: 8 }}>
        {selected && <span className="settings-mini-dot" style={{ background: selected.color || 'var(--accent)', width: 10, height: 10, borderRadius: '50%', display: 'inline-block', flexShrink: 0 }} />}
        <select
          className="form-input"
          style={{ maxWidth: 280 }}
          value={deptId}
          onChange={e => setDeptId(e.target.value)}
        >
          <option value="">— Select department —</option>
          {depts.map(d => (
            <option key={d.id} value={d.id}>{d.name}</option>
          ))}
        </select>
      </div>

      <div className="settings-actions-row">
        <button type="button" onClick={save} className="settings-primary-btn" disabled={!deptId}>
          Save Service Routing
        </button>
        {saved && <span className="settings-saved-msg">✓ Saved</span>}
      </div>
    </SectionCard>
  )
}

function OrderRoutingSection({ config, onSave }) {
  const initialRouting = config.orderDeptMap || {}
  const [routing, setRouting] = useState(() => {
    const copy = {}
    Object.keys(initialRouting).forEach(key => {
      copy[key] = Array.isArray(initialRouting[key]) ? initialRouting[key].join(', ') : ''
    })
    return copy
  })
  const [saved, setSaved] = useState(false)

  const departmentIds = useMemo(() => {
    const ids = (config.departments || []).map(d => d.id)
    return Array.from(new Set([...ids, ...Object.keys(routing)]))
  }, [config.departments, routing])

  function updateRouting(deptId, value) {
    setRouting(r => ({ ...r, [deptId]: value }))
  }

  function saveRouting() {
    const updatedMap = {}
    Object.keys(routing).forEach(key => {
      updatedMap[key] = routing[key]
        .split(',')
        .map(x => x.trim())
        .filter(Boolean)
    })

    onSave({ ...config, orderDeptMap: updatedMap })
    setSaved(true)
    setTimeout(() => setSaved(false), 2500)
  }

  return (
    <SectionCard
      title="Order Routing"
      subtitle="Keywords decide which department sees which WooCommerce products."
      action={<StatusPill type="neutral">Keyword matching</StatusPill>}
    >
      <div className="settings-help-box">
        Example: If “chicken” is listed under Meat Dept, then WooCommerce products with chicken in the name can be routed to Meat Dept.
      </div>

      <div className="settings-routing-list">
        {departmentIds.map(deptId => {
          const dept = (config.departments || []).find(d => d.id === deptId)
          return (
            <div key={deptId} className="settings-routing-card">
              <div className="settings-routing-title">
                <span className="settings-mini-dot" style={{ background: dept?.color || 'var(--accent)' }} />
                <strong>{dept?.name || deptId}</strong>
              </div>
              <textarea
                className="form-input settings-routing-textarea"
                value={routing[deptId] || ''}
                onChange={e => updateRouting(deptId, e.target.value)}
                placeholder="chicken, lamb, beef, biryani"
              />
              <small>Separate keywords using commas.</small>
            </div>
          )
        })}
      </div>

      <div className="settings-actions-row">
        <button type="button" onClick={saveRouting} className="settings-primary-btn">
          Save Routing
        </button>
        {saved && <span className="settings-saved-msg">✓ Routing saved</span>}
      </div>
    </SectionCard>
  )
}

function ItemCatalogSection({ catalog, categories, departments, onCatalogChange, onCategoriesChange, onSave, token }) {
  const [section, setSection] = useState('items')
  const [message, setMessage] = useState('')
  const [deptFilter, setDeptFilter] = useState('all')
  const [invSearch, setInvSearch] = useState('')
  const [invResults, setInvResults] = useState([])
  const [invLoading, setInvLoading] = useState(false)
  const [invOpen, setInvOpen] = useState(false)
  const [priceRefreshing, setPriceRefreshing] = useState({})

  function showMessage(text) {
    setMessage(text)
    setTimeout(() => setMessage(''), 2500)
  }

  // Debounced search of the POS inventory mirror for "Add from Inventory"
  useEffect(() => {
    const q = invSearch.trim()
    if (q.length < 2 || !token) { setInvResults([]); setInvLoading(false); return }
    setInvLoading(true)
    const t = setTimeout(async () => {
      const res = await fetchInventoryProducts(token, { search: q, limit: 8 })
      setInvResults(res?.ok ? (res.products || []) : [])
      setInvLoading(false)
    }, 350)
    return () => clearTimeout(t)
  }, [invSearch, token])

  function addFromInventory(product) {
    const name = (product.description || '').trim()
    if (!name) return
    const itemCode = String(product.item_code || '').trim()
    const barcode = String(product.upc || '').trim()
    const sku = itemCode || barcode
    const dupe = catalog.find(i =>
      (sku && String(i.sku || '').trim() === sku) ||
      (barcode && String(i.barcode || '').trim() === barcode) ||
      i.name.trim().toLowerCase() === name.toLowerCase()
    )
    if (dupe) {
      showMessage(`"${name}" is already in the catalog.`)
      setInvSearch(''); setInvResults([]); setInvOpen(false)
      return
    }
    const newId = `item-${Date.now()}-${Math.floor(Math.random() * 10000)}`
    const isScaleItem = Boolean(product.is_scale_item) || parseBarcode(barcode)?.type === 'meat'
    const hasPrice = Number(product.normal_price) > 0
    const unit = isScaleItem ? 'lb' : 'each'
    const unitPrice = hasPrice ? Number(product.normal_price) : null
    onCatalogChange([
      {
        id: newId,
        name,
        category: categories[0] || DEFAULT_ITEM_CATEGORIES[0],
        unit,
        unit_price: unitPrice,
        fulfillment_type: isScaleItem ? 'weight' : 'quantity',
        weight_based: isScaleItem,
        defaultToDept: deptFilter !== 'all' && deptFilter !== 'unassigned' ? deptFilter : (departments[0]?.id || ''),
        sku,
        barcode,
      },
      ...catalog,
    ])
    showMessage(unitPrice
      ? `Added "${name}" from inventory at $${unitPrice.toFixed(2)}/${unit}. Set its department, then Save.`
      : `Added "${name}" from inventory. Set its unit and department, then Save.`)
    setInvSearch(''); setInvResults([]); setInvOpen(false)
    setTimeout(() => {
      document.getElementById(`catalog-row-${newId}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' })
    }, 60)
  }

  // Look up a catalog item's SKU against the POS mirror and refresh its price.
  // Used for items whose SKU was typed in manually (or set before pricing existed)
  // rather than added through "Add from Inventory". Meat SKUs get a $/lb rate;
  // everything else gets a per-unit price — same source field (normal_price),
  // just written to a different catalog column depending on item type.
  async function refreshPriceFromPos(item) {
    const sku = String(item.sku || '').trim()
    const barcode = String(item.barcode || '').trim()
    const code = barcode || sku
    if (!code || !token) return
    setPriceRefreshing(prev => ({ ...prev, [item.id]: true }))
    const res = await fetchInventoryProducts(token, { search: code, limit: 5 })
    setPriceRefreshing(prev => ({ ...prev, [item.id]: false }))
    const match = (res?.products || []).find(p =>
      (barcode && String(p.upc || '').trim() === barcode) ||
      (sku && String(p.item_code || '').trim() === sku) ||
      (sku && String(p.upc || '').trim() === sku)
    )
    if (!match) {
      showMessage(`No POS product found for SKU ${code}.`)
      return
    }
    if (!(Number(match.normal_price) > 0)) {
      showMessage(`"${match.description}" has no price set in the POS.`)
      return
    }
    const unit = getCatalogUnit(item)
    updateItem(item.id, { unit_price: Number(match.normal_price) })
    showMessage(`Updated price to $${Number(match.normal_price).toFixed(2)}/${unit} from POS.`)
  }

  function makeId(name) {
    const base = name
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')

    return base || `item-${Date.now()}`
  }

  function updateItem(id, patch) {
    onCatalogChange(catalog.map(item => {
      if (item.id !== id) return item
      const updated = { ...item, ...patch }
      if (patch.unit && patch.fulfillment_type === undefined) {
        updated.fulfillment_type = WEIGHT_UNITS.has(patch.unit) ? 'weight' : 'quantity'
        updated.weight_based = updated.fulfillment_type === 'weight'
      }
      if (patch.fulfillment_type) updated.weight_based = patch.fulfillment_type === 'weight'
      if (patch.name && (!item.id || item.id.startsWith('item-'))) {
        const nextId = makeId(patch.name)
        // Never let two items share an id — typing a duplicate name keeps the unique id
        if (!catalog.some(other => other.id === nextId && other !== item)) {
          updated.id = nextId
        }
      }
      return updated
    }))
  }

  function addItem() {
    const newId = `item-${Date.now()}-${Math.floor(Math.random() * 10000)}`
    onCatalogChange([
      {
        id: newId,
        name: '',
        category: categories[0] || DEFAULT_ITEM_CATEGORIES[0],
        unit: 'lb',
        unit_price: null,
        fulfillment_type: 'weight',
        weight_based: true,
        defaultToDept: deptFilter !== 'all' && deptFilter !== 'unassigned' ? deptFilter : (departments[0]?.id || ''),
      },
      ...catalog,
    ])
    showMessage('New catalog item added. Fill it in, then save.')
    // Bring the new row into view and put the cursor in its name field
    setTimeout(() => {
      const row = document.getElementById(`catalog-row-${newId}`)
      row?.scrollIntoView({ behavior: 'smooth', block: 'center' })
      row?.querySelector('input')?.focus()
    }, 60)
  }

  function deleteItem(id) {
    onCatalogChange(catalog.filter(item => item.id !== id))
    showMessage('Item deleted. Click Save Item Catalog to confirm.')
  }

  function resetDefaults() {
    onCatalogChange(normalizeCatalog(JSON.parse(JSON.stringify(DEFAULT_ITEM_CATALOG))))
    onCategoriesChange([...DEFAULT_ITEM_CATEGORIES])
    showMessage('Default catalog restored. Click Save Item Catalog to confirm.')
  }

  function addCategory() {
    const name = `New category ${categories.length + 1}`
    onCategoriesChange([...categories, name])
    showMessage('New category added. Rename it, then save.')
  }

  function updateCategory(index, value) {
    const next = categories.map((category, i) => i === index ? value : category)
    onCategoriesChange(next)
  }

  function deleteCategory(index) {
    const deleted = categories[index]
    const nextCategories = categories.filter((_, i) => i !== index)
    onCategoriesChange(nextCategories)
    onCatalogChange(catalog.map(item => item.category === deleted ? { ...item, category: nextCategories[0] || '' } : item))
    showMessage('Category deleted. Affected items moved to the first available category.')
  }

  async function handleSave() {
    onSave()
    showMessage('Item catalog saved.')
  }

  return (
    <SectionCard
      title="Item Catalog"
      subtitle="Items staff can search and request from the New Request page."
      action={<StatusPill type="neutral">{catalog.length} items</StatusPill>}
    >
      <div className="settings-help-box">
        Add menu items, supplies, packaging, cleaning products, office supplies, or other requestable products here.
      </div>

      <div className="settings-subtabs">
        <button type="button" className={section === 'items' ? 'active' : ''} onClick={() => setSection('items')}>
          Items
        </button>
        <button type="button" className={section === 'categories' ? 'active' : ''} onClick={() => setSection('categories')}>
          Categories
        </button>
      </div>

      {section === 'items' && (
        <>
          <div className="catalog-top-actions">
            <button type="button" onClick={addItem} className="settings-add-btn compact">+ Add Catalog Item</button>
            <div className="catalog-inv-search">
              <input
                className="form-input"
                placeholder="Add from Inventory — search POS products by name, UPC, or item code…"
                value={invSearch}
                onChange={e => { setInvSearch(e.target.value); setInvOpen(true) }}
                onFocus={() => setInvOpen(true)}
              />
              {invSearch.trim() && (
                <button type="button" className="catalog-inv-clear" onClick={() => { setInvSearch(''); setInvResults([]); setInvOpen(false) }}>✕</button>
              )}
              {invOpen && invSearch.trim().length >= 2 && (
                <div className="catalog-inv-results">
                  {invLoading && <div className="catalog-inv-empty">Searching…</div>}
                  {!invLoading && invResults.length === 0 && <div className="catalog-inv-empty">No matching products.</div>}
                  {invResults.map(p => (
                    <button type="button" key={p.upc || p.item_code} className="catalog-inv-result" onClick={() => addFromInventory(p)}>
                      <span className="catalog-inv-name">{p.description || '—'}</span>
                      <span className="catalog-inv-meta">{[p.department_name, p.item_code || p.upc].filter(Boolean).join(' · ')}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>
          <div className="settings-catalog-dept-filter">
            <button
              type="button"
              className={deptFilter === 'all' ? 'active' : ''}
              onClick={() => setDeptFilter('all')}
            >
              All <span>{catalog.length}</span>
            </button>
            {departments.map(dept => (
              <button
                key={dept.id}
                type="button"
                className={deptFilter === dept.id ? 'active' : ''}
                onClick={() => setDeptFilter(dept.id)}
              >
                {dept.name || dept.id} <span>{catalog.filter(i => i.defaultToDept === dept.id).length}</span>
              </button>
            ))}
            {catalog.some(i => !i.defaultToDept || !departments.find(d => d.id === i.defaultToDept)) && (
              <button
                type="button"
                className={deptFilter === 'unassigned' ? 'active' : ''}
                onClick={() => setDeptFilter('unassigned')}
              >
                Unassigned <span>{catalog.filter(i => !i.defaultToDept || !departments.find(d => d.id === i.defaultToDept)).length}</span>
              </button>
            )}
          </div>
          {(deptFilter === 'all'
            ? [...departments.map(d => ({ id: d.id, name: d.name || d.id })), { id: 'unassigned', name: 'Unassigned' }]
            : deptFilter === 'unassigned'
              ? [{ id: 'unassigned', name: 'Unassigned' }]
              : departments.filter(d => d.id === deptFilter).map(d => ({ id: d.id, name: d.name || d.id }))
          ).map(group => {
            const groupItems = group.id === 'unassigned'
              ? catalog.filter(i => !i.defaultToDept || !departments.find(d => d.id === i.defaultToDept))
              : catalog.filter(i => i.defaultToDept === group.id)
            if (groupItems.length === 0 && deptFilter === 'all') return null
            return (
              <div key={group.id} className="settings-catalog-dept-group">
                <div className="settings-catalog-dept-header">
                  {group.name} <span>{groupItems.length} {groupItems.length === 1 ? 'item' : 'items'}</span>
                </div>
                {groupItems.length === 0 && (
                  <div className="settings-catalog-empty">No items in this department yet.</div>
                )}
        <div className="settings-catalog-list">
          {groupItems.map(item => (
            <div key={item.id} id={`catalog-row-${item.id}`} className={`settings-catalog-row${!item.name.trim() ? ' is-new' : ''}`}>
              <div>
                <label className="form-label">Item name</label>
                <input
                  className="form-input"
                  value={item.name}
                  onChange={e => updateItem(item.id, { name: e.target.value })}
                  placeholder="e.g. Chicken breast"
                />
              </div>

              <div>
                <label className="form-label">Category</label>
                <select
                  className="form-select"
                  value={item.category}
                  onChange={e => updateItem(item.id, { category: e.target.value })}
                >
                  {categories.map(category => (
                    <option key={category} value={category}>{category}</option>
                  ))}
                </select>
              </div>

              <div>
                <label className="form-label">Unit</label>
                <select
                  className="form-select"
                  value={getCatalogUnit(item)}
                  onChange={e => updateItem(item.id, { unit: e.target.value })}
                >
                  {!CATALOG_UNITS.includes(getCatalogUnit(item)) && (
                    <option value={getCatalogUnit(item)}>{unitLabel(getCatalogUnit(item))} (legacy)</option>
                  )}
                  {CATALOG_UNITS.map(unit => <option key={unit} value={unit}>{unitLabel(unit)}</option>)}
                </select>
              </div>

              <div>
                <label className="form-label">Fulfillment type</label>
                <select
                  className="form-select"
                  value={item.fulfillment_type || (item.weight_based ? 'weight' : 'quantity')}
                  onChange={e => updateItem(item.id, { fulfillment_type: e.target.value })}
                >
                  <option value="weight">Weight</option>
                  <option value="quantity">Quantity</option>
                </select>
              </div>

              <div>
                <label className="form-label">Default send to</label>
                <select
                  className="form-select"
                  value={item.defaultToDept}
                  onChange={e => updateItem(item.id, { defaultToDept: e.target.value })}
                >
                  <option value="">Choose...</option>
                  {departments.map(dept => (
                    <option key={dept.id} value={dept.id}>{dept.name || dept.id}</option>
                  ))}
                </select>
              </div>

              <button
                type="button"
                className="settings-danger-btn"
                onClick={() => deleteItem(item.id)}
              >
                Delete
              </button>

              <div className="settings-catalog-extra">
                <div className="settings-catalog-sku">
                  <label className="form-label">Item code / SKU / PLU (optional)</label>
                  <input
                    className="form-input"
                    value={item.sku || ''}
                    onChange={e => updateItem(item.id, { sku: e.target.value })}
                    placeholder="e.g. 11016"
                  />
                </div>
                <div className="settings-catalog-sku">
                  <label className="form-label">Barcode / UPC (optional)</label>
                  <input
                    className="form-input"
                    value={item.barcode || ''}
                    onChange={e => updateItem(item.id, { barcode: e.target.value })}
                    placeholder="Scan or enter UPC"
                  />
                </div>
                <div className="settings-catalog-sku">
                  <label className="form-label">{unitPriceLabel(item.unit)}</label>
                  <div style={{ display: 'flex', gap: 6 }}>
                    <input
                      className="form-input"
                      type="number"
                      step="0.01"
                      min="0"
                      value={getCatalogUnitPrice(item) ?? ''}
                      onChange={e => updateItem(item.id, { unit_price: e.target.value === '' ? null : Number(e.target.value) })}
                      placeholder="e.g. 9.99"
                    />
                    <button
                      type="button"
                      className="settings-secondary-btn"
                      onClick={() => refreshPriceFromPos(item)}
                      disabled={priceRefreshing[item.id]}
                      title="Look up this SKU in the POS and refresh the unit price"
                      style={{ display: item.sku || item.barcode ? undefined : 'none' }}
                    >
                      {priceRefreshing[item.id] ? '…' : '🔄 POS'}
                    </button>
                  </div>
                </div>
                <div className="settings-catalog-access">
                  <label className="form-label">Who can request this item</label>
                  <DeptAccessDropdown
                    departments={departments}
                    value={item.visibleToDepts || []}
                    onChange={visibleToDepts => updateItem(item.id, { visibleToDepts })}
                  />
                </div>
              </div>
            </div>
          ))}
        </div>
              </div>
            )
          })}
        </>
      )}

      {section === 'categories' && (
        <div className="settings-category-list">
          {categories.map((category, index) => (
            <div key={`${category}_${index}`} className="settings-category-row">
              <div>
                <label className="form-label">Category name</label>
                <input
                  className="form-input"
                  value={category}
                  onChange={e => updateCategory(index, e.target.value)}
                  placeholder="e.g. Bakery"
                />
              </div>
              <span>{catalog.filter(item => item.category === category).length} items</span>
              <button type="button" className="settings-danger-btn" onClick={() => deleteCategory(index)}>
                Delete
              </button>
            </div>
          ))}
        </div>
      )}

      <div className="settings-actions-row" style={{ marginTop: 16 }}>
        {section === 'categories' && (
          <button type="button" onClick={addCategory} className="settings-add-btn compact">
            + Add Category
          </button>
        )}
        <button type="button" onClick={resetDefaults} className="settings-secondary-btn large">
          Restore Defaults
        </button>
        <button type="button" onClick={handleSave} className="settings-primary-btn">
          Save Item Catalog
        </button>
        {message && <span className="settings-saved-msg">{message}</span>}
      </div>
    </SectionCard>
  )
}

// ─── Kitchen Menu Section ────────────────────────────────────────────────────
function KitchenMenuSection({ config, onSave }) {
  const [items, setItems] = useState(() => config.kitchenMenu || [])
  const [form, setForm] = useState({ name: '', price: '' })
  const [editingId, setEditingId] = useState(null)
  const [editForm, setEditForm] = useState({})
  const [message, setMessage] = useState('')

  function addItem() {
    const name = form.name.trim()
    if (!name) { setMessage('Item name is required.'); return }
    const duplicate = items.find(i => i.name.toLowerCase() === name.toLowerCase())
    if (duplicate) { setMessage('An item with that name already exists.'); return }
    const newItem = { id: `km_${Date.now()}`, name, price: parseFloat(form.price) || 0 }
    const updated = [...items, newItem]
    setItems(updated)
    setForm({ name: '', price: '' })
    save(updated)
  }

  function startEdit(item) {
    setEditingId(item.id)
    setEditForm({ name: item.name, price: item.price })
  }

  function saveEdit(id) {
    const name = editForm.name.trim()
    if (!name) return
    const updated = items.map(i => i.id === id ? { ...i, name, price: parseFloat(editForm.price) || 0 } : i)
    setItems(updated)
    setEditingId(null)
    save(updated)
  }

  function deleteItem(id) {
    const updated = items.filter(i => i.id !== id)
    setItems(updated)
    save(updated)
  }

  async function save(updated) {
    const result = await onSave({ ...config, kitchenMenu: updated })
    setMessage(result?.ok ? 'Kitchen menu saved.' : 'Could not save.')
    setTimeout(() => setMessage(''), 3000)
  }

  return (
    <SectionCard title="Kitchen Menu" subtitle="Menu items used for wastage tracking. Prices are only visible to managers.">
      {message && <div className="settings-success">{message}</div>}

      <div className="km-list">
        {items.length === 0 && <p style={{ color: 'var(--text-muted)', fontSize: 13 }}>No items yet. Add one below.</p>}
        {items.map((item, i) => (
          <div key={item.id} className="km-row">
            <span className="km-num">{i + 1}</span>
            {editingId === item.id ? (
              <>
                <input className="km-input" value={editForm.name} onChange={e => setEditForm({ ...editForm, name: e.target.value })} placeholder="Item name" autoFocus />
                <div className="km-price-input">
                  <span className="km-dollar">$</span>
                  <input type="number" min="0" step="0.01" value={editForm.price} onChange={e => setEditForm({ ...editForm, price: e.target.value })} placeholder="0.00" />
                </div>
                <button className="settings-btn-sm primary" onClick={() => saveEdit(item.id)}>Save</button>
                <button className="settings-btn-sm" onClick={() => setEditingId(null)}>Cancel</button>
              </>
            ) : (
              <>
                <span className="km-name">{item.name}</span>
                <span className="km-price-tag">${Number(item.price || 0).toFixed(2)}</span>
                <button className="settings-btn-sm" onClick={() => startEdit(item)}>Edit</button>
                <button className="settings-btn-sm danger" onClick={() => deleteItem(item.id)}>Delete</button>
              </>
            )}
          </div>
        ))}
      </div>

      <div className="km-add-row">
        <input className="km-input" placeholder="Item name (e.g. Biryani)" value={form.name} onChange={e => setForm({ ...form, name: e.target.value })} onKeyDown={e => e.key === 'Enter' && addItem()} />
        <div className="km-price-input">
          <span className="km-dollar">$</span>
          <input type="number" min="0" step="0.01" placeholder="0.00" value={form.price} onChange={e => setForm({ ...form, price: e.target.value })} onKeyDown={e => e.key === 'Enter' && addItem()} />
        </div>
        <button className="settings-btn primary" onClick={addItem} disabled={!form.name.trim()}>Add Item</button>
      </div>
    </SectionCard>
  )
}

// ─── Balance Sheet Stations Section ─────────────────────────────────────────
function BalanceStationsSection({ config, onSave }) {
  const [stations, setStations]   = useState(() => config.balanceSheetStations || [])
  const [settings, setSettings]   = useState(() => config.balanceSheetSettings || { yellowThreshold: 5, redThreshold: 5 })
  const [newName, setNewName]     = useState('')
  const [newDept, setNewDept]     = useState('')
  const [editingId, setEditingId] = useState(null)
  const [editName, setEditName]   = useState('')
  const [message, setMessage]     = useState('')
  const depts = config.departments || []

  function showMsg(m) { setMessage(m); setTimeout(() => setMessage(''), 3000) }

  function addStation() {
    const name = newName.trim()
    if (!name) return
    const id = name.toLowerCase().replace(/\s+/g, '_').replace(/[^a-z0-9_]/g, '')
    if (stations.find(s => s.id === id)) { showMsg('A station with that name already exists.'); return }
    const updated = [...stations, { id, name, departmentId: newDept }]
    setStations(updated)
    setNewName('')
    setNewDept('')
    save(updated, settings)
  }

  function assignDept(stationId, departmentId) {
    const updated = stations.map(s => s.id === stationId ? { ...s, departmentId } : s)
    setStations(updated)
    save(updated, settings)
  }

  function deleteStation(id) {
    showConfirm('Delete this station? Past balance sheet data will remain in history.', () => {
      const updated = stations.filter(s => s.id !== id)
      setStations(updated)
      save(updated, settings)
    }, true)
    return
    const updated = stations.filter(s => s.id !== id)
    setStations(updated)
    save(updated, settings)
  }

  function startEdit(st) { setEditingId(st.id); setEditName(st.name) }

  function saveEdit(id) {
    const name = editName.trim()
    if (!name) return
    const updated = stations.map(s => s.id === id ? { ...s, name } : s)
    setStations(updated)
    setEditingId(null)
    save(updated, settings)
  }

  function saveThresholds(newSettings) {
    setSettings(newSettings)
    save(stations, newSettings)
  }

  function save(sts, stg) {
    const updated = { ...config, balanceSheetStations: sts, balanceSheetSettings: stg }
    onSave(updated)
    showMsg('Saved.')
  }

  return (
    <>
      <SectionCard
        title="Balance Sheet Stations"
        subtitle="Manage cash stations (registers, deli, etc.). Staff count their station each day."
      >
        {message && <div className="settings-success">{message}</div>}

        <div className="bs-settings-list">
          {stations.length === 0 && (
            <p style={{ color: 'var(--text-muted)', fontSize: 13 }}>No stations yet. Add one below.</p>
          )}
          {stations.map((st, i) => (
            <div key={st.id} className="bs-settings-row">
              <span className="bs-settings-num">{i + 1}</span>
              {editingId === st.id ? (
                <>
                  <input
                    className="settings-input bs-edit-input"
                    value={editName}
                    onChange={e => setEditName(e.target.value)}
                    onKeyDown={e => e.key === 'Enter' && saveEdit(st.id)}
                    autoFocus
                  />
                  <button className="settings-btn-sm primary" onClick={() => saveEdit(st.id)}>Save</button>
                  <button className="settings-btn-sm" onClick={() => setEditingId(null)}>Cancel</button>
                </>
              ) : (
                <>
                  <span className="bs-settings-name">{st.name}</span>
                  <select
                    className="bs-dept-select"
                    value={st.departmentId || ''}
                    onChange={e => assignDept(st.id, e.target.value)}
                    title="Assign department"
                  >
                    <option value="">— No dept —</option>
                    {depts.map(d => (
                      <option key={d.id} value={d.id}>{d.name}</option>
                    ))}
                  </select>
                  <button className="settings-btn-sm" onClick={() => startEdit(st)}>Rename</button>
                  <button className="settings-btn-sm danger" onClick={() => deleteStation(st.id)}>Delete</button>
                </>
              )}
            </div>
          ))}
        </div>

        <div className="bs-settings-add-row" style={{ marginTop: 12 }}>
          <input
            className="settings-input"
            placeholder="New station name (e.g. Meat Station)"
            value={newName}
            onChange={e => setNewName(e.target.value)}
            onKeyDown={e => e.key === 'Enter' && addStation()}
          />
          <select
            className="bs-dept-select"
            value={newDept}
            onChange={e => setNewDept(e.target.value)}
          >
            <option value="">— No dept —</option>
            {depts.map(d => (
              <option key={d.id} value={d.id}>{d.name}</option>
            ))}
          </select>
          <button className="settings-btn primary" onClick={addStation} disabled={!newName.trim()}>
            Add Station
          </button>
        </div>
      </SectionCard>

      <SectionCard
        title="Discrepancy Thresholds"
        subtitle="Controls when a balance sheet difference turns yellow or red."
      >
        <div className="bs-threshold-row">
          <div className="bs-threshold-field">
            <label className="settings-label">🟡 Yellow — difference up to</label>
            <div className="bs-inline-input">
              <span className="bs-dollar">$</span>
              <input
                type="number" min="0" step="1"
                className="settings-input"
                value={settings.yellowThreshold ?? 5}
                onChange={e => saveThresholds({ ...settings, yellowThreshold: Number(e.target.value) })}
              />
            </div>
          </div>
          <div className="bs-threshold-field">
            <label className="settings-label">🔴 Red — difference over</label>
            <div className="bs-inline-input">
              <span className="bs-dollar">$</span>
              <input
                type="number" min="0" step="1"
                className="settings-input"
                value={settings.redThreshold ?? 5}
                onChange={e => saveThresholds({ ...settings, redThreshold: Number(e.target.value) })}
              />
            </div>
          </div>
        </div>
      </SectionCard>
    </>
  )
}

function SystemSection() {
  const [message, setMessage] = useState('')

  async function clearCache() {
    try {
      // Clear service worker caches only — config/employee data is NOT cache
      if ('caches' in window) {
        const keys = await caches.keys()
        await Promise.all(keys.map(key => caches.delete(key)))
      }

      if ('serviceWorker' in navigator) {
        const regs = await navigator.serviceWorker.getRegistrations()
        await Promise.all(regs.map(reg => reg.update()))
      }

      setMessage('Cache cleared. Reloading…')
      setTimeout(() => window.location.reload(), 800)
    } catch {
      setMessage('Could not clear cache from this browser.')
    }
  }

  function resetLocalConfig() {
    localStorage.removeItem('staff_config_override')
    clearSavedSession()
    setMessage('Local demo settings reset. Reloading...')
    setTimeout(() => window.location.reload(), 800)
  }

  return (
    <SectionCard
      title="System Settings"
      subtitle="Tools for app version, cache, and local browser behavior."
      action={<StatusPill type="success">Frontend active</StatusPill>}
    >
      <div className="settings-system-grid">
        <div className="settings-system-box">
          <strong>API URL</strong>
          <span>{API_BASE || 'Demo / local mode'}</span>
        </div>

        <div className="settings-system-box">
          <strong>Build mode</strong>
          <span>{import.meta.env.MODE}</span>
        </div>

        <div className="settings-system-box">
          <strong>PWA cache</strong>
          <span>Service worker enabled if browser supports it</span>
        </div>
      </div>

      <div className="settings-actions-row" style={{ marginTop: 18 }}>
        <button type="button" onClick={clearCache} className="settings-secondary-btn large">
          🧹 Clear App Cache
        </button>
        {!API_BASE && (
          <button type="button" onClick={resetLocalConfig} className="settings-danger-btn">
            Reset Local Demo Settings
          </button>
        )}
        {message && <span className="settings-saved-msg">{message}</span>}
      </div>
    </SectionCard>
  )
}

const INV_NAMES_KEY = 'orvion_inventory_workspace_names'

function InventoryWorkspacesSection({ workspaces, departments, onChange, onSave }) {
  function updateWorkspace(id, patch) {
    onChange(workspaces.map(workspace => workspace.id === id ? { ...workspace, ...patch } : workspace))
  }

  function handleSave() {
    // Persist names to a standalone key so they survive config cache clears on localhost
    const names = {}
    workspaces.forEach(w => { names[w.id] = w.name })
    localStorage.setItem(INV_NAMES_KEY, JSON.stringify(names))
    onSave()
  }

  return (
    <SectionCard
      title="Inventory Pages"
      subtitle="Rename the two inventory workspaces shown inside the Inventory module."
      action={<StatusPill type="neutral">{workspaces.length} pages</StatusPill>}
    >
      <div className="settings-form-grid two">
        {workspaces.map((workspace, index) => (
          <div key={workspace.id}>
            <label className="form-label">Inventory {index + 1} name</label>
            <input
              className="form-input"
              value={workspace.name}
              onChange={e => updateWorkspace(workspace.id, { name: e.target.value })}
              placeholder={`Inventory ${index + 1}`}
            />
          </div>
        ))}
      </div>

      {workspaces.filter(workspace => workspace.id === 'inventory2').map(workspace => {
        const chosen = workspaceOrderDepts(workspace)
        return (
          <fieldset key={workspace.id} className="so-depts">
            <legend className="form-label">{workspace.name}: take purchase orders from</legend>
            {departments.map(dept => (
              <label key={dept.id}>
                <input type="checkbox" checked={chosen.includes(dept.id)}
                  onChange={e => updateWorkspace(workspace.id, { orderDepts: e.target.checked ? [...chosen, dept.id] : chosen.filter(id => id !== dept.id) })} />
                {dept.name}
              </label>
            ))}
          </fieldset>
        )
      })}

      <div className="settings-help-box" style={{ marginTop: 14 }}>
        When the Office makes a purchase order from one of these departments' vendor requests, its invoice is recorded in that inventory. Purchase orders for the other inventory page are not available yet.
      </div>

      <div className="settings-actions-row" style={{ marginTop: 16 }}>
        <button type="button" onClick={handleSave} className="settings-primary-btn">
          Save Inventory Page Names
        </button>
      </div>
    </SectionCard>
  )
}

function TimeClockEmployeesSection({ employees, departments, onChange, onSave, onConfirmDelete }) {
  function updateEmployee(index, patch) {
    onChange(employees.map((emp, i) => i === index ? { ...emp, ...patch } : emp))
  }

  function addEmployee() {
    const employeeId = nextClockEmployeeId(employees)
    onChange([
      ...employees,
      {
        id: `tc_${Date.now()}`,
        employeeId,
        name: '',
        departmentId: departments[0]?.id || '',
        hourlyRate: '',
        active: true,
      }
    ])
  }

  function deleteEmployee(index) {
    const emp = employees[index]
    onConfirmDelete(`Delete time clock employee "${emp.name || emp.employeeId}"? Existing clock logs will stay for audit history.`, () => {
      onChange(employees.filter((_, i) => i !== index))
    }, true)
  }

  return (
    <SectionCard
      title="Time Clock Employees"
      subtitle="These employees are only for clock in/out and payroll. They do not get staff portal access unless you also create them under Employees."
      action={<StatusPill type="neutral">{employees.length} clock IDs</StatusPill>}
    >
      <div className="settings-help-box">
        Use this list for workers who only need to clock in and out. The regular Employees section controls portal login, department access, and permissions.
      </div>

      <div className="tc-employee-list">
        {employees.map((employee, index) => (
          <div className="tc-employee-row" key={`${employee.id}_${index}`}>
            <div>
              <label className="form-label">Employee ID</label>
              <input
                className="form-input"
                value={employee.employeeId || ''}
                onChange={e => updateEmployee(index, { employeeId: e.target.value.replace(/\D/g, '').slice(0, 8) })}
                placeholder="e.g. 1001"
              />
            </div>
            <div>
              <label className="form-label">Name</label>
              <input
                className="form-input"
                value={employee.name || ''}
                onChange={e => updateEmployee(index, { name: e.target.value })}
                placeholder="Employee name"
              />
            </div>
            <div>
              <label className="form-label">Department</label>
              <select
                className="form-select"
                value={employee.departmentId || ''}
                onChange={e => updateEmployee(index, { departmentId: e.target.value })}
              >
                <option value="">No department</option>
                {departments.map(dept => (
                  <option key={dept.id} value={dept.id}>{dept.name}</option>
                ))}
              </select>
            </div>
            <div>
              <label className="form-label">Hourly Rate</label>
              <input
                className="form-input"
                type="number"
                min="0"
                step="0.01"
                value={employee.hourlyRate || ''}
                onChange={e => updateEmployee(index, { hourlyRate: e.target.value })}
                placeholder="Optional"
              />
            </div>
            <label className="settings-check-item tc-employee-active">
              <input
                type="checkbox"
                checked={employee.active !== false}
                onChange={e => updateEmployee(index, { active: e.target.checked })}
              />
              <span>Active</span>
            </label>
            <button type="button" className="settings-danger-btn" onClick={() => deleteEmployee(index)}>
              Delete
            </button>
          </div>
        ))}
      </div>

      <div className="settings-actions-row">
        <button type="button" onClick={addEmployee} className="settings-secondary-btn">
          + Add Clock Employee
        </button>
        <button type="button" onClick={onSave} className="settings-primary-btn">
          Save Time Clock Employees
        </button>
      </div>
    </SectionCard>
  )
}

export default function SettingsTab({ config, onSave, token }) {
  const [active, setActive] = useState('business')
  // Mobile-only: settings behave like two screens — menu list, then the section full-screen
  const [mobileSectionOpen, setMobileSectionOpen] = useState(false)
  function openSection(id) {
    setActive(id)
    setMobileSectionOpen(true)
    document.querySelector('.content')?.scrollTo({ top: 0 })
  }
  function backToMenu() {
    setMobileSectionOpen(false)
    document.querySelector('.content')?.scrollTo({ top: 0 })
  }
  // Global topbar Save All Changes triggers the same full-settings save.
  // saveOkRef reports success/failure back so the topbar can toast accordingly
  // (validation failures leave it false; a completed save sets it true).
  const saveOkRef = useRef(false)
  useRegisterGlobalSave(true, async () => { await handleSave(); return saveOkRef.current })
  const [deptSub, setDeptSub] = useState('departments')
  const [levelSearch, setLevelSearch] = useState('')
  const [biz, setBiz] = useState(config.businessName || '')
  const [bizAddress, setBizAddress] = useState(config.businessAddress || '')
  const [bizPhone, setBizPhone] = useState(config.businessPhone || '')
  const [bizEmail, setBizEmail] = useState(config.businessEmail || '')
  const [creditLookupUrl, setCreditLookupUrl] = useState(config.creditLookupUrl || '')
  const [creditEmailDefaultCc, setCreditEmailDefaultCc] = useState(config.creditEmailDefaultCc || '')
  const [timezone, setTimezone] = useState(config.timezone || 'America/New_York')
  const [depts, setDepts] = useState(JSON.parse(JSON.stringify(config.departments || [])))
  const [roles, setRoles] = useState(() => cleanRoles(config.roles))
  const [frontEndRoles, setFrontEndRoles] = useState(() => cleanFrontEndRoles(config.frontEndRoles))
  const [employees, setEmployees] = useState(() => cleanEmployees(JSON.parse(JSON.stringify(config.employees || [])), cleanRoles(config.roles)))
  const [timeClockEmployees, setTimeClockEmployees] = useState(() => JSON.parse(JSON.stringify(config.timeClockEmployees || [])))
  const [employeeSearch, setEmployeeSearch] = useState('')
  // Removing an employee only deactivates them, so inactive ones are hidden until asked for.
  // keptRows: switched off with the Active tick box just now, so the row stays put.
  const [showInactive, setShowInactive] = useState(false)
  const [keptRows, setKeptRows] = useState(() => new Set())
  const isListed = employee => showInactive || employee.active !== false || keptRows.has(employee.id)
  const matchesEmployeeSearch = employee => {
    const q = employeeSearch.trim().toLowerCase()
    if (!q) return true
    const dept = depts.find(d => d.id === employee.departmentId)
    const role = roles.find(r => r.id === employee.roleId)
    return [
      employee.displayName, employee.firstName, employee.lastName,
      `${employee.firstName || ''} ${employee.lastName || ''}`,
      employee.email, employee.id, employee.jobTitle, employee.workArea,
      dept?.name, role?.name,
    ].filter(Boolean).join(' ').toLowerCase().includes(q)
  }
  const [paymentMethods, setPaymentMethods] = useState(() => config.paymentMethods?.length ? [...config.paymentMethods] : ['Direct Deposit', 'Check', 'Cash', 'Zelle'])
  useEffect(() => {
    if (!API_BASE || !token) return
    fetch(`${API_BASE}/timeclock-employees`, { headers: { 'Authorization': `Bearer ${token}` } })
      .then(r => r.json())
      .then(d => { if (Array.isArray(d.employees) && d.employees.length) setTimeClockEmployees(d.employees) })
      .catch(() => {})
  }, [token])
  const [catalog, setCatalog] = useState(() => normalizeCatalog(JSON.parse(JSON.stringify(config.itemCatalog?.length ? config.itemCatalog : DEFAULT_ITEM_CATALOG))))
  const [categories, setCategories] = useState(() => [...(config.itemCategories?.length ? config.itemCategories : DEFAULT_ITEM_CATEGORIES)])
  const [inventoryWorkspaces, setInventoryWorkspaces] = useState(() => {
    const base = JSON.parse(JSON.stringify(config.inventoryWorkspaces?.length ? config.inventoryWorkspaces : DEFAULT_INVENTORY_WORKSPACES))
    try {
      const saved = JSON.parse(localStorage.getItem(INV_NAMES_KEY) || '{}')
      return base.map(w => saved[w.id] ? { ...w, name: saved[w.id] } : w)
    } catch { return base }
  })
  const [saved, setSaved] = useState(false)
  const [error, setError] = useState('')
  const [confirm, setConfirm] = useState(null)

  const showConfirm = useCallback((message, onConfirm, danger = false) => {
    setConfirm({ message, onConfirm, danger })
  }, [])

  const permissionGroups = config.permissionGroups || []
  const wooConfigured = Boolean(config.woocommerce?.url && config.woocommerce?.consumerKey && config.woocommerce?.consumerSecret)
  const apiMode = Boolean(API_BASE)

  function updateDept(updated) {
    setDepts(ds => ds.map(d => d.id === updated.id ? updated : d))
  }

  function deleteDept(id) {
    setDepts(ds => ds.filter(d => d.id !== id))
  }

  function addDept() {
    const newDept = {
      id: 'dept_' + Date.now(),
      name: '',
      color: COLORS[depts.length % COLORS.length],
      orderFilter: 'none',
      canSubmitTo: []
    }

    setDepts(ds => [...ds, newDept])
  }

  function updateEmployee(updated) {
    setEmployees(list => list.map(emp => emp.id === updated.id ? updated : emp))
  }

  function deleteEmployee(id) {
    setKeptRows(rows => new Set([...rows].filter(row => row !== id)))
    setEmployees(list => list.flatMap(emp => emp.id !== id ? [emp] : emp._existing ? [{ ...emp, active: false }] : []))
  }

  function addEmployee() {
    setEmployees(list => [
      ...list,
      {
        id: nextEmployeeId(list),
        firstName: '',
        lastName: '',
        displayName: '',
        departmentId: depts[0]?.id || '',
        roleId: roles.find(role => role.id === 'staff')?.id || roles[0]?.id || '',
        email: '',
        password: '',
        active: true,
      }
    ])
  }

  function updateRole(updated) {
    setRoles(list => list.map(role => role.id === updated.id ? updated : role))
  }

  function deleteRole(id) {
    setRoles(list => list.filter(role => role.id !== id))
    const replacementRole = roles.find(role => role.id !== id && role.id !== 'front_end')
    setEmployees(list => list.map(emp => emp.roleId === id ? { ...emp, roleId: replacementRole?.id || '' } : emp))
  }

  function addRole() {
    setRoles(list => [
      ...list,
      {
        id: 'role_' + Date.now(),
        name: '',
        description: '',
        permissions: ['dashboard.viewSection', 'requisitions.create', 'requisitions.viewOwn', 'catalog.view'],
        _dashboardAccessSeeded: true,
      }
    ])
  }

  function updateFrontEndRole(updated) {
    setFrontEndRoles(list => list.map(role => role.id === updated.id ? updated : role))
  }

  function deleteFrontEndRole(id) {
    setFrontEndRoles(list => list.filter(role => role.id !== id))
    setEmployees(list => list.map(emp => emp.frontEndRoleId === id ? { ...emp, frontEndRoleId: '' } : emp))
  }

  function addFrontEndRole() {
    setFrontEndRoles(list => [
      ...list,
      { id: 'fe_' + Date.now(), name: '', description: '', permissions: ['dashboard.viewSection'] },
    ])
  }

  async function handleSave() {
    setError('')
    saveOkRef.current = false

    if (!biz.trim()) {
      setError('Business name is required.')
      return
    }

    for (const d of depts) {
      if (!d.name.trim()) {
        setError('One department has no name. Please fill it in.')
        return
      }

      // Department access codes were removed; employees use their own access codes.
    }

    const employeeIds = new Set()
    for (const emp of employees) {
      const employeeName = emp.displayName || `${emp.firstName || ''} ${emp.lastName || ''}`.trim()

      if (!emp.id?.trim()) {
        setError('One employee has no Employee ID.')
        return
      }

      if (employeeIds.has(emp.id)) {
        setError(`Employee ID "${emp.id}" is used more than once.`)
        return
      }
      employeeIds.add(emp.id)

      if (!employeeName) {
        setError(`Employee "${emp.id}" needs a name.`)
        return
      }

      if (!emp.departmentId || !depts.some(d => d.id === emp.departmentId)) {
        setError(`Employee "${employeeName}" needs a department.`)
        return
      }

      if (!emp.roleId || !roles.some(role => role.id === emp.roleId)) {
        setError(`Employee "${employeeName}" needs an access level.`)
        return
      }

      const isNew = !emp._existing
      if (emp.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emp.email)) {
        setError(`Employee "${employeeName}" has an invalid email address.`)
        return
      }
      if (isNew && !emp.email) {
        setError(`Employee "${employeeName}" needs an email address.`)
        return
      }

      if (emp.password) {
        const pw = emp.password || ''
        if (pw.length < 8) { setError(`Password for "${employeeName}" must be at least 8 characters.`); return }
        if (!/[A-Z]/.test(pw)) { setError(`Password for "${employeeName}" needs an uppercase letter.`); return }
        if (!/[a-z]/.test(pw)) { setError(`Password for "${employeeName}" needs a lowercase letter.`); return }
        if (!/[0-9]/.test(pw)) { setError(`Password for "${employeeName}" needs a number.`); return }
        if (!/[^A-Za-z0-9]/.test(pw)) { setError(`Password for "${employeeName}" needs a special character.`); return }
      }

      if (emp.pin) {
        if (!/^\d{5}$/.test(emp.pin)) {
          setError(`PIN for "${employeeName}" must be exactly 5 digits.`)
          return
        }
      }
    }

    // Email identifies an account and must stay unique even when an employee is
    // inactive. Otherwise a new active record can shadow an inactive account at
    // login. Normalize whitespace/case so visually identical emails collide.
    const normalizedEmails = employees
      .filter(e => e.email?.trim())
      .map(e => e.email.trim().toLowerCase())
    const dupes = normalizedEmails.filter((em, i) => normalizedEmails.indexOf(em) !== i)
    if (dupes.length > 0) {
      setError(`Duplicate email "${dupes[0]}" — every employee must have a unique email.`)
      return
    }

    // Check for duplicate PINs
    const activePins = employees.filter(e => e.active !== false && e.pin).map(e => e.pin)
    const pinDupes = activePins.filter((p, i) => activePins.indexOf(p) !== i)
    if (pinDupes.length > 0) {
      setError(`PIN "${pinDupes[0]}" is used by more than one employee — every PIN must be unique.`)
      return
    }

    const clockIds = new Set()
    for (const emp of timeClockEmployees) {
      if (!emp.employeeId?.trim()) {
        setError('One time clock employee has no Employee ID.')
        return
      }
      if (clockIds.has(emp.employeeId)) {
        setError(`Time Clock Employee ID "${emp.employeeId}" is used more than once.`)
        return
      }
      clockIds.add(emp.employeeId)
      if (!emp.name?.trim()) {
        setError(`Time Clock Employee "${emp.employeeId}" needs a name.`)
        return
      }
    }

    for (const role of roles) {
      if (!role.name.trim()) {
        setError('One access level has no name. Please fill it in or delete it.')
        return
      }

      if (!role.permissions?.length) {
        setError(`Access level "${role.name}" needs at least one permission.`)
        return
      }
    }

    for (const role of frontEndRoles) {
      if (!role.name.trim()) {
        setError('One front end access level has no name. Please fill it in or delete it.')
        return
      }
      if (!role.permissions?.length) {
        setError(`Front end access level "${role.name}" needs at least one permission.`)
        return
      }
    }

    for (const category of categories) {
      if (!category.trim()) {
        setError('One catalog category has no name. Please fill it in or delete it.')
        return
      }
    }

    for (const item of catalog) {
      if (!item.name.trim()) {
        setError('One catalog item has no name. Please fill it in or delete it.')
        return
      }

      if (!item.category || !item.unit.trim() || !item.defaultToDept) {
        setError(`"${item.name}" needs a category, unit, and default department.`)
        return
      }
    }

    for (const workspace of inventoryWorkspaces) {
      if (!workspace.name.trim()) {
        setError('Each inventory page needs a name.')
        return
      }
    }

    const updated = {
      ...config,
      businessName: biz,
      businessAddress: bizAddress.trim(),
      businessPhone: bizPhone.trim(),
      businessEmail: bizEmail.trim(),
      creditLookupUrl: creditLookupUrl.trim(),
      creditEmailDefaultCc: creditEmailDefaultCc.split(/[\s,;]+/).filter(Boolean).join(', '),
      timezone,
      departments: depts,
      employees,
      roles,
      frontEndRoles,
      itemCatalog: normalizeCatalog(catalog),
      itemCategories: categories,
      inventoryWorkspaces,
      paymentMethods: paymentMethods.filter(m => m.trim()),
    }
    delete updated.timeClockEmployees

    // Save timeClockEmployees to DB via dedicated endpoint (only when on time clock section)
    if (API_BASE && token && active === 'time_clock') {
      try {
        const tcRes = await fetch(`${API_BASE}/timeclock-employees`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` },
          body: JSON.stringify({ employees: timeClockEmployees })
        })
        const tcData = await tcRes.json()
        if (!tcRes.ok || !tcData.ok) {
          setError(tcData.error || 'Could not save time clock employees.')
          return
        }
      } catch {
        setError('Could not reach server to save time clock employees.')
        return
      }
    }

    const result = await onSave(updated)
    if (result && result.ok === false) {
      setError(result.error || 'Settings were not saved.')
      setSaved(false)
      return
    }
    saveOkRef.current = true
    // A typed password/PIN is now stored; clear it so the next save doesn't
    // resend it (which would reset it again and sign that employee out again).
    setEmployees(list => list.map(({ clockRowId, ...emp }) => ({
      ...emp,
      hasPassword: emp.hasPassword || !!emp.password,
      hasPin: emp.removePin ? false : emp.hasPin || !!emp.pin,
      password: '',
      pin: '',
      removePin: false,
      _existing: true,
    })))
    // Time Clock links may have changed (Employees → "Time Clock employee"): reload them.
    if (API_BASE && token) {
      fetch(`${API_BASE}/timeclock-employees`, { headers: { 'Authorization': `Bearer ${token}` } })
        .then(r => r.json())
        .then(d => { if (Array.isArray(d.employees)) setTimeClockEmployees(d.employees) })
        .catch(() => {})
    }
    setSaved(true)
    setTimeout(() => setSaved(false), 2500)
  }

  // Save ONLY payment methods — independent of the full-settings validation so an
  // unrelated incomplete field (an employee, a catalog item) can't block it.
  async function savePaymentMethods() {
    setError('')
    const cleaned = paymentMethods.map(m => m.trim()).filter(Boolean)
    // Spread the current config so we don't wipe other settings (backend rewrites
    // the whole config file from the posted body).
    const result = await onSave({ ...config, paymentMethods: cleaned })
    if (result && result.ok === false) {
      setError(result.error || 'Payment methods were not saved.')
      setSaved(false)
      return
    }
    setPaymentMethods(cleaned.length ? cleaned : ['Direct Deposit', 'Check', 'Cash', 'Zelle'])
    setSaved(true)
    setTimeout(() => setSaved(false), 2500)
  }

  async function saveCatalog() {
    setError('')

    for (const category of categories) {
      if (!category.trim()) {
        setError('One catalog category has no name. Please fill it in or delete it.')
        return
      }
    }

    for (const item of catalog) {
      if (!item.name.trim()) {
        setError('One catalog item has no name. Please fill it in or delete it.')
        return
      }

      if (!item.category || !item.unit.trim() || !item.defaultToDept) {
        setError(`"${item.name}" needs a category, unit, and default department.`)
        return
      }
    }

    const normalizedCatalog = normalizeCatalog(catalog)
    const result = await onSave({ ...config, itemCatalog: normalizedCatalog, itemCategories: categories })
    if (result && result.ok === false) {
      setError(result.error || 'Item catalog was not saved.')
      setSaved(false)
      return
    }
    setCatalog(normalizedCatalog)
    setSaved(true)
    setTimeout(() => setSaved(false), 2500)
  }

  return (
    <div className={`settings-v2${mobileSectionOpen ? ' mobile-section-open' : ''}`}>
      {confirm && (
        <ConfirmModal
          message={confirm.message}
          danger={confirm.danger}
          confirmLabel={confirm.danger ? 'Delete' : 'Yes, proceed'}
          onConfirm={() => { confirm.onConfirm(); setConfirm(null) }}
          onCancel={() => setConfirm(null)}
        />
      )}
      <div className="settings-hero">
        <div>
          <p className="settings-eyebrow">Orvion Operations Platform</p>
          <h2>Settings Center</h2>
          <p>Manage store profile, departments, WooCommerce, appearance, and system tools from one place.</p>
        </div>

        <div className="settings-hero-actions">
          {error && <span className="settings-inline-error">⚠️ {error}</span>}
          {saved && <span className="settings-inline-success">✓ Saved successfully</span>}
          <button type="button" onClick={handleSave} className="settings-primary-btn">
            Save All Changes
          </button>
        </div>
      </div>

      <div className="settings-summary-grid">
        <SummaryCard
          icon="🏪"
          label="Business Profile"
          value={biz || 'Not named'}
          helper="Shown on login and staff portal"
          status={<StatusPill type={biz ? 'success' : 'danger'}>{biz ? 'Ready' : 'Missing'}</StatusPill>}
        />

        <SummaryCard
          icon="🛒"
          label="WooCommerce"
          value={wooConfigured ? 'Configured' : 'Not configured'}
          helper="Pulls customer orders from website"
          status={<StatusPill type={wooConfigured ? 'success' : 'danger'}>{wooConfigured ? 'Active' : 'Setup needed'}</StatusPill>}
        />

        <SummaryCard
          icon="👥"
          label="Departments"
          value={`${depts.length} departments`}
          helper="Work areas, colors, and request routing"
          status={<StatusPill type="neutral">Editable</StatusPill>}
        />

        <SummaryCard
          icon="⚙️"
          label="Employees"
          value={`${employees.length} employees`}
          helper="Employee ID, email, password, department, and access level"
          status={<StatusPill type="neutral">{roles.length} access levels</StatusPill>}
        />
      </div>

      <div className="settings-layout">
        <aside className="settings-sidebar">
          {SETTINGS_NAV.map(item => (
            <button
              type="button"
              key={item.id}
              onClick={() => openSection(item.id)}
              className={`settings-nav-btn ${active === item.id ? 'active' : ''}`}
            >
              <span>{item.icon}</span>
              <div>
                <strong>{item.label}</strong>
                <small>{item.sub}</small>
              </div>
            </button>
          ))}
        </aside>

        <main className="settings-main">
          <div className="settings-mobile-back-row">
            <button type="button" className="settings-mobile-back" onClick={backToMenu} aria-label="Back to settings menu">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M19 12H5M12 19l-7-7 7-7"/></svg>
            </button>
            <strong>{SETTINGS_NAV.find(item => item.id === active)?.label || 'Settings'}</strong>
          </div>
          {active === 'business' && (
            <>
            <SectionCard
              title="Business Logo"
              subtitle="Used on credit memo PDFs, customer emails, and public pages."
            >
              <LogoUpload token={token} config={config} />
            </SectionCard>

            <SectionCard
              title="General"
              subtitle="Business name, timezone, and cache tools."
              action={<StatusPill type={biz ? 'success' : 'danger'}>{biz ? 'Ready' : 'Required'}</StatusPill>}
            >
              <div className="settings-form-grid">
                <div>
                  <label className="form-label">Business name</label>
                  <input
                    className="form-input"
                    value={biz}
                    onChange={e => setBiz(e.target.value)}
                    placeholder="e.g. IFM Orlando"
                  />
                </div>

                <div>
                  <label className="form-label">Business address</label>
                  <input
                    className="form-input"
                    value={bizAddress}
                    onChange={e => setBizAddress(e.target.value)}
                    placeholder="e.g. 977 N Goldenrod Road, Orlando FL 32807"
                  />
                </div>

                <div>
                  <label className="form-label">Business phone</label>
                  <input
                    className="form-input"
                    value={bizPhone}
                    onChange={e => setBizPhone(e.target.value)}
                    placeholder="e.g. 407 866 1180"
                  />
                </div>

                <div>
                  <label className="form-label">Business email</label>
                  <input
                    className="form-input"
                    type="email"
                    value={bizEmail}
                    onChange={e => setBizEmail(e.target.value)}
                    placeholder="e.g. info@ifmorlando.com"
                  />
                  <div className="form-label-hint" style={{ marginTop: 4 }}>
                    Address, phone, and email appear in the footer of the Vendor Credit Memo PDF.
                  </div>
                </div>

                <div>
                  <label className="form-label">Timezone</label>
                  <select
                    className="form-input"
                    value={timezone}
                    onChange={e => setTimezone(e.target.value)}
                  >
                    <option value="America/New_York">Eastern Time — America/New_York</option>
                    <option value="America/Chicago">Central Time — America/Chicago</option>
                    <option value="America/Denver">Mountain Time — America/Denver</option>
                    <option value="America/Phoenix">Mountain Time (no DST) — America/Phoenix</option>
                    <option value="America/Los_Angeles">Pacific Time — America/Los_Angeles</option>
                    <option value="America/Anchorage">Alaska Time — America/Anchorage</option>
                    <option value="Pacific/Honolulu">Hawaii Time — Pacific/Honolulu</option>
                    <option value="America/Puerto_Rico">Atlantic Time — America/Puerto_Rico</option>
                  </select>
                </div>

                <div>
                  <label className="form-label">Credit Memo Lookup URL</label>
                  <input
                    className="form-input"
                    value={creditLookupUrl}
                    onChange={e => setCreditLookupUrl(e.target.value)}
                    placeholder="e.g. https://app.ifmorlando.com/staff/credit/"
                  />
                  <div className="form-label-hint" style={{ marginTop: 4 }}>
                    Public page where customers check their credit balance. Used in QR codes on credit memo PDFs.
                  </div>
                </div>

                <div>
                  <label className="form-label">Default Credit Email CC</label>
                  <input
                    className="form-input"
                    value={creditEmailDefaultCc}
                    onChange={e => setCreditEmailDefaultCc(e.target.value)}
                    placeholder="e.g. saud@ifmorlando.com, accounting@ifmorlando.com"
                  />
                  <div className="form-label-hint" style={{ marginTop: 4 }}>
                    Pre-filled as CC on Credit Memo → Vendor Credit → Email Credit. Separate addresses with commas.
                  </div>
                </div>

                <div className="settings-help-box">
                  Business name appears on the login screen. Timezone is used for time clock and balance sheet timestamps.
                </div>

                <div className="settings-actions-row">
                  <button type="button" onClick={handleSave} className="settings-primary-btn">
                    Save General Settings
                  </button>
                </div>
              </div>
            </SectionCard>
            <SystemSection />
            </>
          )}

          {active === 'appearance' && <AppearanceSection />}

          {active === 'apis' && (
            <>
              <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--text2)', textTransform: 'uppercase', letterSpacing: '0.06em', marginBottom: 12 }}>WooCommerce</div>
              <WooCommerceSection token={token} config={config} onSave={onSave} />
              <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--text2)', textTransform: 'uppercase', letterSpacing: '0.06em', margin: '28px 0 12px' }}>Market Pos</div>
              <SalesApiSection config={config} onSave={onSave} token={token} />
              <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--text2)', textTransform: 'uppercase', letterSpacing: '0.06em', margin: '28px 0 12px' }}>Help Assistant</div>
              <HelpAssistantSection config={config} onSave={onSave} />
            </>
          )}

          {active === 'inventory_pages' && (
            <InventoryWorkspacesSection
              workspaces={inventoryWorkspaces}
              onChange={setInventoryWorkspaces}
              departments={depts}
              onSave={handleSave}
            />
          )}

          {active === 'departments' && (
            <>
              <div className="settings-sub-tabs">
                {[
                  { id: 'departments', label: 'Departments', icon: <><rect x="3" y="3" width="7" height="7" rx="1.5" /><rect x="14" y="3" width="7" height="7" rx="1.5" /><rect x="3" y="14" width="7" height="7" rx="1.5" /><rect x="14" y="14" width="7" height="7" rx="1.5" /></> },
                  { id: 'employees',   label: 'Employees',   icon: <><circle cx="9" cy="8" r="3.5" /><path d="M2.5 20a6.5 6.5 0 0 1 13 0" /><path d="M16 4.5a3.5 3.5 0 0 1 0 7M18.5 20a6.5 6.5 0 0 0-3-5.5" /></> },
                  { id: 'roles',       label: 'Access Levels', icon: <><circle cx="8" cy="15" r="4" /><path d="M10.8 12.2L20 3M16 7l3 3M14 9l2 2" /></> },
                  { id: 'frontEndRoles', label: 'Front End Access Levels', icon: <><rect x="3" y="4" width="18" height="12" rx="2" /><path d="M8 20h8M12 16v4" /></> },
                ].map(t => (
                  <button key={t.id} type="button"
                    className={`settings-sub-tab ${deptSub === t.id ? 'active' : ''}`}
                    onClick={() => setDeptSub(t.id)}
                  >
                    <svg className="settings-sub-tab-icon" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{t.icon}</svg>
                    {t.label}
                  </button>
                ))}
              </div>

              {deptSub === 'departments' && (
                <SectionCard
                  title="Departments"
                  subtitle="Manage work areas, colors, order visibility, and request routing."
                  action={<StatusPill type="neutral">{depts.length} total</StatusPill>}
                >
                  <div className="settings-dept-list">
                    {depts.map(dept => (
                      <DeptEditor
                        key={dept.id}
                        dept={dept}
                        allDepts={depts}
                        onChange={updateDept}
                        onDelete={deleteDept}
                        isOnly={depts.length === 1}
                        onConfirmDelete={showConfirm}
                        onSave={handleSave}
                      />
                    ))}
                  </div>
                  <button type="button" onClick={addDept} className="settings-add-btn">+ Add Department</button>
                </SectionCard>
              )}

              {deptSub === 'employees' && (
                <SectionCard
                  title="Employees"
                  subtitle="Create each staff login and assign it to one department and one access level."
                  action={<StatusPill type="neutral">{employees.filter(e => e.active !== false).length} active</StatusPill>}
                >
                  <input
                    className="form-input"
                    placeholder="Search employees by name, email, department, title..."
                    value={employeeSearch}
                    onChange={e => setEmployeeSearch(e.target.value)}
                    style={{ marginBottom: 12 }}
                  />
                  {employees.some(e => e.active === false) && (
                    <label className="settings-show-inactive">
                      <input type="checkbox" checked={showInactive} onChange={e => { setShowInactive(e.target.checked); setKeptRows(new Set()) }} />
                      Show inactive ({employees.filter(e => e.active === false).length})
                    </label>
                  )}
                  <div className="settings-dept-list">
                    {employees.map((employee, index) => {
                      if (!isListed(employee) || !matchesEmployeeSearch(employee)) return null
                      return (
                      <EmployeeEditor
                        key={`employee_${index}`}
                        employee={employee}
                        departments={depts}
                        roles={roles}
                        frontEndRoles={frontEndRoles}
                        clockEmployees={timeClockEmployees}
                        onChange={updated => {
                          if (updated.active === false && employee.active !== false) setKeptRows(rows => new Set(rows).add(updated.id))
                          setEmployees(list => list.map((emp, i) => i === index ? updated : emp))
                        }}
                        onDelete={deleteEmployee}
                        isOnly={employees.length === 1}
                        onConfirmDelete={showConfirm}
                        token={token}
                        onSave={() => {
                          const emp = employees[index]
                          const name = emp.displayName || `${emp.firstName || ''} ${emp.lastName || ''}`.trim()
                          if (!emp.email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emp.email)) {
                            setError(`Employee "${name}" needs a valid email address.`); return
                          }
                          if (emp.password) {
                            const pw = emp.password
                            if (pw.length < 8) { setError(`Password for "${name}" must be at least 8 characters.`); return }
                            if (!/[A-Z]/.test(pw)) { setError(`Password for "${name}" needs an uppercase letter.`); return }
                            if (!/[a-z]/.test(pw)) { setError(`Password for "${name}" needs a lowercase letter.`); return }
                            if (!/[0-9]/.test(pw)) { setError(`Password for "${name}" needs a number.`); return }
                            if (!/[^A-Za-z0-9]/.test(pw)) { setError(`Password for "${name}" needs a special character.`); return }
                          }
                          if (emp.pin) {
                            if (!/^\d{5}$/.test(emp.pin)) { setError(`PIN for "${name}" must be exactly 5 digits.`); return }
                          }
                          setError('')
                          handleSave()
                        }}
                      />
                      )
                    })}
                    {employeeSearch.trim() && !employees.some(e => isListed(e) && matchesEmployeeSearch(e)) && (
                      <div className="settings-help-box">No {showInactive ? '' : 'active '}employees match "{employeeSearch.trim()}".</div>
                    )}
                  </div>
                  <button type="button" onClick={addEmployee} className="settings-add-btn">+ Add Employee</button>
                </SectionCard>
              )}

              {deptSub === 'roles' && (
                <SectionCard
                  title="Access Levels"
                  subtitle="Choose what each access level can view, change, archive, trash, or manage."
                  action={<StatusPill type="neutral">{roles.length} access levels</StatusPill>}
                >
                  <div className="settings-help-box">
                    Access levels are permission templates. Assign one access level to each employee, then that employee gets those access rules after login.
                  </div>
                  <AccessLevelSearch value={levelSearch} onChange={setLevelSearch} total={roles.length} shown={roles.filter(role => accessLevelMatch(role, permissionGroups, levelSearch)).length} />
                  <div className="settings-dept-list">
                    {roles.map(role => [role, accessLevelMatch(role, permissionGroups, levelSearch)]).filter(([, matched]) => matched).map(([role, matched]) => (
                      <RoleEditor
                        key={role.id}
                        role={role}
                        search={levelSearch}
                        matched={matched}
                        permissionGroups={permissionGroups}
                        onChange={updateRole}
                        onDelete={deleteRole}
                        isOnly={roles.length === 1}
                        onConfirmDelete={showConfirm}
                      />
                    ))}
                  </div>
                  <button type="button" onClick={addRole} className="settings-add-btn">+ Add Access Level</button>
                </SectionCard>
              )}

              {deptSub === 'frontEndRoles' && (
                <SectionCard
                  title="Front End Access Levels"
                  subtitle="Choose what people can do when they sign in with their clock number on a front end device."
                  action={<StatusPill type="neutral">{frontEndRoles.length} front end access level{frontEndRoles.length === 1 ? '' : 's'}</StatusPill>}
                >
                  <div className="settings-help-box">
                    Like a POS with a front end and a back office, each employee will have two access levels: their normal <strong>Access Level</strong> (email sign-in)
                    and a <strong>Front End Access Level</strong> (clock-number sign-in on front end devices). Pick each person's front end access level under Employees.
                    Someone with no front end access level can only sign in with email.
                  </div>
                  <AccessLevelSearch value={levelSearch} onChange={setLevelSearch} total={frontEndRoles.length} shown={frontEndRoles.filter(role => accessLevelMatch(role, permissionGroups, levelSearch)).length} />
                  <div className="settings-dept-list">
                    {frontEndRoles.map(role => [role, accessLevelMatch(role, permissionGroups, levelSearch)]).filter(([, matched]) => matched).map(([role, matched]) => (
                      <RoleEditor
                        key={role.id}
                        role={role}
                        search={levelSearch}
                        matched={matched}
                        permissionGroups={permissionGroups}
                        onChange={updateFrontEndRole}
                        onDelete={deleteFrontEndRole}
                        isOnly={frontEndRoles.length === 1}
                        onConfirmDelete={showConfirm}
                        frontEndLevel
                      />
                    ))}
                  </div>
                  <button type="button" onClick={addFrontEndRole} className="settings-add-btn">+ Add Front End Access Level</button>
                </SectionCard>
              )}            </>
          )}

          {active === 'time_clock' && (<>
            <SectionCard title="Public Clock Page" subtitle="Standalone clock-in/out page for tablets and kiosks.">
              <ClockPageLink />
            </SectionCard>
            <TimeClockEmployeesSection
              employees={timeClockEmployees}
              departments={depts}
              onChange={setTimeClockEmployees}
              onSave={handleSave}
              onConfirmDelete={showConfirm}
            />
            <SectionCard
              title="Payment Methods"
              subtitle="Manage the payment method options available when setting up employees."
              action={<StatusPill type="neutral">{paymentMethods.length} methods</StatusPill>}
            >
              <div className="settings-help-box">
                Add or remove payment methods here. These options will appear in the employee payment method dropdown in Time Clock.
              </div>
              <div className="payment-method-list">
                {paymentMethods.map((method, i) => (
                  <div key={i} className="payment-method-row">
                    <input
                      className="form-input"
                      value={method}
                      onChange={e => setPaymentMethods(prev => prev.map((m, j) => j === i ? e.target.value : m))}
                      placeholder="Payment method name"
                    />
                    <button type="button" className="settings-danger-btn" onClick={() => {
                      showConfirm(`Delete "${method}"?`, () => setPaymentMethods(prev => prev.filter((_, j) => j !== i)), true)
                    }}>Delete</button>
                  </div>
                ))}
              </div>
              <div className="settings-actions-row">
                <button type="button" className="settings-secondary-btn" onClick={() => setPaymentMethods(prev => [...prev, ''])}>
                  + Add Payment Method
                </button>
                <button type="button" onClick={savePaymentMethods} className="settings-primary-btn">
                  Save Payment Methods
                </button>
              </div>
            </SectionCard>
          </>)}

          {active === 'email' && <SmtpSection token={token} config={config} />}


          {active === 'catalog' && (
            <ItemCatalogSection
              catalog={catalog}
              categories={categories}
              departments={depts}
              onCatalogChange={setCatalog}
              onCategoriesChange={setCategories}
              onSave={saveCatalog}
              token={token}
            />
          )}

          {active === 'kitchen_menu' && (
            <KitchenMenuSection config={config} onSave={onSave} />
          )}

          {active === 'balance_stations' && (
            <BalanceStationsSection config={config} onSave={onSave} />
          )}

          {active === 'routing' && (
            <>
              <ServiceRoutingSection config={config} onSave={onSave} />
              <OrderRoutingSection config={config} onSave={onSave} />
            </>
          )}

        </main>
      </div>

      <div className="settings-footnote">
        Changes apply for staff after refresh or next login. Some appearance options are prepared here and can be connected to Dashboard layout in the next step.
      </div>
    </div>
  )
}
