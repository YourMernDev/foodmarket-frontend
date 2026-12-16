import { useMemo, useState } from 'react'
import ConfirmModal from './ConfirmModal.jsx'

const STORAGE_KEY = 'orvion_catering_orders_v1'

const STATUS_OPTIONS = [
  ['new', 'New'],
  ['accepted', 'Accepted'],
  ['preparing', 'Preparing'],
  ['ready', 'Ready'],
  ['picked_up', 'Picked up'],
  ['delivered', 'Delivered'],
  ['cancelled', 'Cancelled'],
]

const PAYMENT_OPTIONS = [
  ['unpaid', 'Unpaid'],
  ['deposit', 'Deposit paid'],
  ['paid', 'Paid'],
  ['balance_due', 'Balance due'],
  ['refunded', 'Refunded'],
]

const SOURCE_OPTIONS = [
  ['manual', 'Manual'],
  ['whatsapp', 'WhatsApp'],
  ['phone', 'Phone'],
  ['toast', 'Toast receipt'],
  ['website', 'Website'],
  ['other', 'Other'],
]

function today(d = new Date()) {
  // Local date: toISOString() is UTC, which is already tomorrow after 7 PM Eastern.
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

function makeId() {
  return `cat_${Date.now()}_${Math.random().toString(16).slice(2, 7)}`
}

function orderNumber() {
  const d = new Date()
  const stamp = today(d).replaceAll('-', '')
  return `CAT-${stamp}-${Math.floor(100 + Math.random() * 900)}`
}

function emptyItem() {
  return { id: makeId(), description: '', qty: 1, unit: 'tray', notes: '' }
}

function readOrders() {
  try {
    const saved = localStorage.getItem(STORAGE_KEY)
    if (!saved) return []
    return JSON.parse(saved)
  } catch {
    return []
  }
}

function labelFor(options, value) {
  return options.find(([id]) => id === value)?.[1] || value
}

function formatDateTime(date, time) {
  if (!date) return 'No date set'
  return `${date}${time ? ` at ${time}` : ''}`
}

function isSameDay(date, target) {
  return date === target
}

function isUpcoming(date) {
  return date && date > today()
}

export default function CateringOrdersTab({ config, dept, session, access, adminOverride = false }) {
  const [orders, setOrders] = useState(readOrders)
  const [view, setView] = useState('today')
  const [message, setMessage] = useState('')
  const [formError, setFormError] = useState('')
  const [editingId, setEditingId] = useState(null)
  const [form, setForm] = useState(() => makeDraft(config, dept, session))
  const [confirmModal, setConfirmModal] = useState(null)

  const canViewOwn = adminOverride || access.has('catering.viewOwn')
  const canViewAll = adminOverride || access.has('catering.viewAll')
  const canCreate = adminOverride || access.has('catering.create')
  const canUpdateStatus = adminOverride || access.has('catering.updateStatus')
  const canSeePayment = adminOverride || access.has('catering.viewPayment')
  const canManage = adminOverride || access.has('catering.manage')

  const departments = config.departments || []
  const visibleOrders = useMemo(() => {
    return orders
      .filter(order => {
        if (canViewAll) return true
        if (!canViewOwn) return false
        return order.assignedDeptId === dept.id || order.createdDeptId === dept.id
      })
      .filter(order => {
        if (view === 'today') return isSameDay(order.dueDate, today())
        if (view === 'upcoming') return isUpcoming(order.dueDate)
        if (view === 'open') return !['picked_up', 'delivered', 'cancelled'].includes(order.status)
        return true
      })
      .sort((a, b) => `${a.dueDate || ''} ${a.dueTime || ''}`.localeCompare(`${b.dueDate || ''} ${b.dueTime || ''}`))
  }, [orders, canViewAll, canViewOwn, dept.id, view])

  const stats = useMemo(() => {
    return {
      today: orders.filter(o => isSameDay(o.dueDate, today())).length,
      open: orders.filter(o => !['picked_up', 'delivered', 'cancelled'].includes(o.status)).length,
      ready: orders.filter(o => o.status === 'ready').length,
    }
  }, [orders])

  function save(next, msg) {
    setOrders(next)
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next))
    if (msg) {
      setMessage(msg)
      setTimeout(() => setMessage(''), 2600)
    }
  }

  function updateForm(patch) {
    setForm(current => ({ ...current, ...patch }))
  }

  function updateItem(itemId, patch) {
    updateForm({
      items: form.items.map(item => item.id === itemId ? { ...item, ...patch } : item),
    })
  }

  function addItem() {
    updateForm({ items: [...form.items, emptyItem()] })
  }

  function removeItem(itemId) {
    if (form.items.length === 1) return
    updateForm({ items: form.items.filter(item => item.id !== itemId) })
  }

  function resetForm() {
    setEditingId(null)
    setForm(makeDraft(config, dept, session))
    setFormError('')
  }

  function submitOrder() {
    setFormError('')
    const cleanItems = form.items
      .map(item => ({ ...item, description: item.description.trim() }))
      .filter(item => item.description)

    if (!form.customerName.trim()) {
      setFormError('Customer name is required.')
      return
    }
    if (!form.dueDate) {
      setFormError('Due date is required.')
      return
    }
    if (!cleanItems.length) {
      setFormError('Add at least one item with a description.')
      return
    }

    const nextOrder = {
      ...form,
      customerName: form.customerName.trim(),
      phone: form.phone.trim(),
      notes: form.notes.trim(),
      items: cleanItems,
      updatedAt: new Date().toISOString(),
    }

    if (editingId) {
      save(orders.map(order => order.id === editingId ? nextOrder : order), 'Catering order updated.')
    } else {
      save([{ ...nextOrder, id: makeId(), orderNo: orderNumber(), createdAt: new Date().toISOString() }, ...orders], 'Catering order created.')
    }
    resetForm()
  }

  function editOrder(order) {
    if (!canManage) return
    setEditingId(order.id)
    setForm(JSON.parse(JSON.stringify(order)))
    window.scrollTo({ top: 0, behavior: 'smooth' })
  }

  function updateStatus(orderId, status) {
    if (!canUpdateStatus) return
    save(orders.map(order => order.id === orderId ? { ...order, status, updatedAt: new Date().toISOString() } : order), 'Catering status updated.')
  }

  function deleteOrder(orderId) {
    if (!canManage) return
    setConfirmModal({
      msg: 'Delete this catering order?',
      onConfirm: () => {
        save(orders.filter(order => order.id !== orderId), 'Catering order deleted.')
        if (editingId === orderId) resetForm()
      }
    })
  }

  return (
    <div className="cat-wrap">
      <div className="cat-header">
        <div>
          <h2>Catering Orders</h2>
        </div>
        {message && <span className="cat-message">{message}</span>}
      </div>

      <div className="cat-shell">
        {canCreate && (
          <section className="cat-panel cat-compose">
            <div className="cat-panel-head">
              <div>
                <span className="cat-section-label">Order entry</span>
                <h3>{editingId ? 'Edit Order' : 'New Order'}</h3>
              </div>
              {editingId && <button type="button" className="cat-btn" onClick={resetForm}>Cancel</button>}
            </div>

            <div className="cat-form-grid">
              <Field label="Customer"><input value={form.customerName} onChange={e => updateForm({ customerName: e.target.value })} /></Field>
              <Field label="Phone"><input value={form.phone} onChange={e => updateForm({ phone: e.target.value })} /></Field>
              <Field label="Due date"><input type="date" value={form.dueDate} onChange={e => updateForm({ dueDate: e.target.value })} /></Field>
              <Field label="Due time"><input type="time" value={form.dueTime} onChange={e => updateForm({ dueTime: e.target.value })} /></Field>
              <Field label="Type">
                <select value={form.fulfillmentType} onChange={e => updateForm({ fulfillmentType: e.target.value })}>
                  <option value="pickup">Pickup</option>
                  <option value="delivery">Delivery</option>
                </select>
              </Field>
              <Field label="Send to">
                <select value={form.assignedDeptId} onChange={e => updateForm({ assignedDeptId: e.target.value })}>
                  {departments.map(d => <option key={d.id} value={d.id}>{d.name}</option>)}
                </select>
              </Field>
              <Field label="Source">
                <select value={form.source} onChange={e => updateForm({ source: e.target.value })}>
                  {SOURCE_OPTIONS.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
                </select>
              </Field>
              {canSeePayment && (
                <Field label="Payment">
                  <select value={form.paymentStatus} onChange={e => updateForm({ paymentStatus: e.target.value })}>
                    {PAYMENT_OPTIONS.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
                  </select>
                </Field>
              )}
              <Field label="Attachment">
                <input type="file" onChange={e => updateForm({ receiptName: e.target.files?.[0]?.name || '' })} />
              </Field>
            </div>

            <div className="cat-items">
              <div className="cat-items-head">
                <span>Item</span>
                <span>Qty</span>
                <span>Unit</span>
                <span />
              </div>
              {form.items.map(item => (
                <div className="cat-item-row" key={item.id}>
                  <input value={item.description} onChange={e => updateItem(item.id, { description: e.target.value })} placeholder="Medium tray chicken biryani" />
                  <input type="number" min="0" step="0.01" value={item.qty} onChange={e => updateItem(item.id, { qty: e.target.value })} />
                  <input value={item.unit} onChange={e => updateItem(item.id, { unit: e.target.value })} />
                  <button type="button" className="cat-icon-btn" onClick={() => removeItem(item.id)}>x</button>
                </div>
              ))}
              <button type="button" className="cat-add-line" onClick={addItem}>+ Add item</button>
            </div>

            <Field label="Notes">
              <textarea value={form.notes} onChange={e => updateForm({ notes: e.target.value })} placeholder="Address, instructions, receipt details, or WhatsApp notes" />
            </Field>

            {formError && (
              <div className="cat-form-error">⚠ {formError}</div>
            )}
            <div className="cat-actions">
              <button type="button" className="cat-btn primary" onClick={submitOrder}>
                {editingId ? 'Save Order' : 'Create Order'}
              </button>
            </div>
          </section>
        )}

        <section className="cat-board">
          <div className="cat-board-head">
            <div>
              <span className="cat-section-label">Order board</span>
              <h3>{labelFor([['today', 'Today'], ['open', 'Open'], ['upcoming', 'Upcoming'], ['all', 'All']], view)} Orders</h3>
            </div>
            <div className="cat-mini-stats">
              <span>Today <strong>{stats.today}</strong></span>
              <span>Open <strong>{stats.open}</strong></span>
              <span>Ready <strong>{stats.ready}</strong></span>
            </div>
          </div>

          <div className="cat-tabs">
            {[
              ['today', 'Today'],
              ['open', 'Open'],
              ['upcoming', 'Upcoming'],
              ['all', 'All'],
            ].map(([id, label]) => (
              <button key={id} type="button" className={view === id ? 'active' : ''} onClick={() => setView(id)}>{label}</button>
            ))}
          </div>

          <div className="cat-list">
            {visibleOrders.length ? visibleOrders.map(order => (
              <CateringCard
                key={order.id}
                order={order}
                departments={departments}
                canUpdateStatus={canUpdateStatus}
                canSeePayment={canSeePayment}
                canManage={canManage}
                onStatus={updateStatus}
                onEdit={editOrder}
                onDelete={deleteOrder}
              />
            )) : (
              <div className="cat-empty">
                <strong>No catering orders here.</strong>
                <span>Create an order or switch the date view.</span>
              </div>
            )}
          </div>
        </section>
      </div>

      {confirmModal && (
        <ConfirmModal
          message={confirmModal.msg}
          danger
          confirmLabel="Yes, delete"
          onConfirm={() => { confirmModal.onConfirm(); setConfirmModal(null) }}
          onCancel={() => setConfirmModal(null)}
        />
      )}
    </div>
  )
}

function makeDraft(config, dept, session) {
  return {
    customerName: '',
    phone: '',
    fulfillmentType: 'pickup',
    dueDate: today(),
    dueTime: '',
    assignedDeptId: config.departments?.find(d => d.id === 'kitchen')?.id || dept.id,
    createdDeptId: dept.id,
    createdBy: session?.employee?.displayName || session?.employee?.id || 'Current user',
    source: 'manual',
    status: 'new',
    paymentStatus: 'unpaid',
    receiptName: '',
    notes: '',
    items: [emptyItem()],
  }
}

function Field({ label, children }) {
  return (
    <label className="cat-field">
      <span>{label}</span>
      {children}
    </label>
  )
}

function CateringCard({ order, departments, canUpdateStatus, canSeePayment, canManage, onStatus, onEdit, onDelete }) {
  const assigned = departments.find(d => d.id === order.assignedDeptId)
  const created = departments.find(d => d.id === order.createdDeptId)

  return (
    <article className={`cat-card status-${order.status}`}>
      <div className="cat-card-top">
        <div>
          <strong>{order.orderNo}</strong>
          <span>{formatDateTime(order.dueDate, order.dueTime)} | {order.fulfillmentType}</span>
        </div>
        <div className="cat-card-pills">
          <span className={`cat-pill ${order.status}`}>{labelFor(STATUS_OPTIONS, order.status)}</span>
          {canSeePayment && <span className={`cat-pill payment-${order.paymentStatus}`}>{labelFor(PAYMENT_OPTIONS, order.paymentStatus)}</span>}
        </div>
      </div>

      <div className="cat-card-main">
        <div>
          <h3>{order.customerName}</h3>
          <p>{order.phone || 'No phone'} | {labelFor(SOURCE_OPTIONS, order.source)}</p>
          <p>{created?.name || order.createdDeptId} to {assigned?.name || order.assignedDeptId}</p>
        </div>
        <div className="cat-card-actions">
          {canUpdateStatus && (
            <select value={order.status} onChange={e => onStatus(order.id, e.target.value)}>
              {STATUS_OPTIONS.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
            </select>
          )}
          {canManage && <button type="button" className="cat-btn" onClick={() => onEdit(order)}>Edit</button>}
          {canManage && <button type="button" className="cat-btn danger" onClick={() => onDelete(order.id)}>Delete</button>}
        </div>
      </div>

      <div className="cat-card-items">
        {order.items.map(item => (
          <div key={item.id}>
            <strong>{item.description}</strong>
            <span>{item.qty} {item.unit}{item.notes ? ` - ${item.notes}` : ''}</span>
          </div>
        ))}
      </div>

      {(order.notes || order.receiptName) && (
        <div className="cat-card-note">
          {order.notes && <span>{order.notes}</span>}
          {order.receiptName && <span>Receipt/photo: {order.receiptName}</span>}
        </div>
      )}
    </article>
  )
}
