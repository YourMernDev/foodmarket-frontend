import { useState, useEffect, useRef } from 'react'
import { fetchMyDashboard, API_BASE } from '../api.js'
import { getPermissions } from '../permissions.js'

const MODULE_META = {
  orders:       { label: 'Orders',       color: '#3b82f6', bg: 'rgba(59,130,246,0.13)' },
  requisitions: { label: 'Requisitions', color: '#8b5cf6', bg: 'rgba(139,92,246,0.13)' },
  timeclock:    { label: 'Time Clock',   color: '#10b981', bg: 'rgba(16,185,129,0.13)' },
  wastage:      { label: 'Wastage',      color: '#f97316', bg: 'rgba(249,115,22,0.13)' },
  'credit-memo':{ label: 'Credit Memo',  color: '#0891b2', bg: 'rgba(8,145,178,0.13)' },
  inventory:    { label: 'Inventory',    color: '#059669', bg: 'rgba(5,150,105,0.13)' },
  'balance-sheet':{ label: 'Balance Sheet', color: '#7c3aed', bg: 'rgba(124,58,237,0.13)' },
}

function timeAgo(ts) {
  const diff = Math.floor((Date.now() - new Date(ts + 'Z').getTime()) / 1000)
  if (diff < 60) return `${diff}s ago`
  if (diff < 3600) return `${Math.floor(diff/60)}m ago`
  if (diff < 86400) return `${Math.floor(diff/3600)}h ago`
  return `${Math.floor(diff/86400)}d ago`
}

function ActivityFeed({ token }) {
  const [entries, setEntries] = useState([])
  const [module, setModule] = useState('all')
  const [loading, setLoading] = useState(true)
  const [fetchError, setFetchError] = useState(false)
  const intervalRef = useRef(null)

  const load = async (mod) => {
    try {
      const res = await fetch(`${API_BASE}/activity-log?module=${mod}&limit=50`, {
        headers: { Authorization: `Bearer ${token}` }
      })
      if (res.ok) {
        const d = await res.json()
        setEntries(d.entries || [])
        setFetchError(false)
      } else {
        setFetchError(true)
      }
    } catch(e) { setFetchError(true) }
    setLoading(false)
  }

  useEffect(() => {
    load(module)
    // Skip while the tab is hidden — every poll is a PHP request on the shared host.
    intervalRef.current = setInterval(() => { if (!document.hidden) load(module) }, 60000)
    return () => clearInterval(intervalRef.current)
  }, [module])

  return (
    <div className="admin-quick-actions" style={{ gap: 0, height: 400, maxHeight: 400, overflow: 'hidden', display: 'flex', flexDirection: 'column' }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '14px 16px', borderBottom: '1px solid var(--border)' }}>
        <h4 style={{ margin: 0, fontSize: 14, fontWeight: 800, color: 'var(--text1)' }}>Activity Feed</h4>
        <select value={module} onChange={e => setModule(e.target.value)}
          style={{ fontSize: 12, padding: '4px 8px', border: '1px solid var(--border)', borderRadius: 6, background: 'var(--surface2)', color: 'var(--text2)', cursor: 'pointer' }}>
          <option value="all">All Modules</option>
          {Object.entries(MODULE_META).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
        </select>
      </div>
      <div style={{ overflowY: 'auto', flex: '1 1 0', minHeight: 0, padding: '8px 0' }}>
        {loading && <div style={{ padding: '20px', textAlign: 'center', color: 'var(--text3)', fontSize: 13 }}>Loading…</div>}
        {!loading && fetchError && (
          <div style={{ padding: '32px 16px', textAlign: 'center', color: 'var(--danger)', fontSize: 13 }}>Could not load activity feed. Check permissions or try refreshing.</div>
        )}
        {!loading && !fetchError && entries.length === 0 && (
          <div style={{ padding: '32px 16px', textAlign: 'center', color: 'var(--text3)', fontSize: 13 }}>No activity yet — actions like logins, orders, and wastage entries will appear here.</div>
        )}
        {entries.map(e => {
          const meta = MODULE_META[e.module] || { label: e.module, color: 'var(--text3)', bg: 'var(--surface2)' }
          return (
            <div key={e.id} style={{ display: 'flex', alignItems: 'flex-start', gap: 10, padding: '10px 16px', borderBottom: '1px solid var(--border)' }}>
              <div style={{ width: 8, height: 8, borderRadius: '50%', background: meta.color, flexShrink: 0, marginTop: 6 }} />
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontSize: 13, color: 'var(--text1)', fontWeight: 600, lineBreak: 'anywhere' }}>{e.action}</div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 3, flexWrap: 'wrap' }}>
                  <span style={{ fontSize: 11, fontWeight: 700, color: meta.color, background: meta.bg, padding: '1px 6px', borderRadius: 4 }}>{meta.label}</span>
                  <span style={{ fontSize: 11, color: 'var(--text3)' }}>{e.employee_name}</span>
                  <span style={{ fontSize: 11, color: 'var(--text3)' }}>·</span>
                  <span style={{ fontSize: 11, color: 'var(--text3)' }}>{timeAgo(e.created_at)}</span>
                </div>
                {e.details && <div style={{ fontSize: 11, color: 'var(--text3)', marginTop: 2 }}>{e.details}</div>}
              </div>
            </div>
          )
        })}
      </div>
    </div>
  )
}

const STATUS_COLORS = {
  'on-time': { bg: 'var(--success-bg)', color: 'var(--success)', label: 'On Time' },
  'late': { bg: 'var(--warn-bg)', color: 'var(--warn)', label: 'Late' },
  'absent': { bg: 'var(--danger-bg)', color: 'var(--danger)', label: 'Absent' },
  'present': { bg: 'var(--info-bg)', color: 'var(--info)', label: 'Present' },
}

function localYmd(d = new Date()) {
  // Local date: toISOString() is UTC, which is already tomorrow after 7 PM Eastern.
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

export default function MyDashboard({ session, config, orders, tasks, onNavigate }) {
  const [dashboard, setDashboard] = useState(null)
  const [month, setMonth] = useState(() => localYmd().slice(0, 7))
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    if (!session?.token) return
    // Show cached data immediately if available
    const cacheKey = `my_dash_${session.employee?.id}_${month}`
    try {
      const cached = sessionStorage.getItem(cacheKey)
      if (cached) { setDashboard(JSON.parse(cached)); setLoading(false) }
    } catch {}
    fetchMyDashboard(session.token, month)
      .then(data => {
        if (data) {
          setDashboard(data)
          try { sessionStorage.setItem(cacheKey, JSON.stringify(data)) } catch {}
        }
        setLoading(false)
      })
      .catch(() => setLoading(false))
  }, [session?.token, month])

  const emp = session?.employee || {}
  const dept = config?.departments?.find(d => d.id === emp.departmentId)
  // Same rules as the menu, including the Front end limit on store devices.
  const rolePerms = getPermissions(config || {}, session).permissions
  // Per-widget visibility toggle ("My Dashboard" permission group). '*' sees all.
  const canSee = (perm) => rolePerms.includes('*') || rolePerms.includes(perm)
  const showHours = dashboard?.hoursVisible !== false
  const roleNameLower = (emp.roleName || emp.roleId || '').toLowerCase()
  const isAdminUser = rolePerms.includes('*')
    || rolePerms.some(p => p.startsWith('onlineOrders') || p.startsWith('settings') || p.startsWith('timeclock.admin'))
    || roleNameLower.includes('owner') || roleNameLower.includes('admin') || roleNameLower.includes('manager')

  const myOrders = (orders || []).filter(o =>
    o.dept === emp.departmentId || (!o.dept && o.wc_status === 'on-hold')
  )
  const myTasks = (tasks || []).filter(t =>
    t.assignedTo === emp.id || t.departmentId === emp.departmentId
  )

  const mainContent = (
    <>
      <div className="my-dash-welcome">
        <h2>Welcome, {emp.displayName || emp.firstName || 'Staff'}</h2>
        {/* Clock-only front end staff have no access level name. */}
        <p>{[dept?.name || emp.departmentId, emp.roleName || emp.roleId].filter(Boolean).join(' • ')}</p>
      </div>

      <div className="my-dash-cards">
        <div className="my-dash-card">
          <div className="my-dash-card-icon" style={{ background: 'rgba(245,158,11,0.13)', color: '#f59e0b' }}>
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><rect x="2" y="3" width="20" height="14" rx="2"/><path d="M8 21h8M12 17v4"/></svg>
          </div>
          <div className="my-dash-card-label">My Orders</div>
          <div className="my-dash-card-value">{myOrders.length}</div>
        </div>

        <div className="my-dash-card">
          <div className="my-dash-card-icon" style={{ background: 'rgba(59,130,246,0.13)', color: '#3b82f6' }}>
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M9 11l3 3L22 4"/><path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"/></svg>
          </div>
          <div className="my-dash-card-label">My Tasks</div>
          <div className="my-dash-card-value">{myTasks.length}</div>
        </div>

        {canSee('dashboard.clockStatus') && (
        <div className="my-dash-card">
          <div className="my-dash-card-icon" style={{ background: dashboard?.clockedIn ? 'rgba(22,163,74,0.13)' : 'rgba(220,38,38,0.13)', color: dashboard?.clockedIn ? 'var(--success)' : 'var(--danger)' }}>
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><circle cx="12" cy="12" r="10"/><path d="M12 6v6l4 2"/></svg>
          </div>
          <div className="my-dash-card-label">Clock Status</div>
          <div className="my-dash-card-value" style={{ fontSize: 16, color: dashboard?.clockedIn ? '#16a34a' : '#dc2626' }}>
            {dashboard?.clockedIn ? 'Clocked In' : 'Clocked Out'}
          </div>
        </div>
        )}

        {dashboard?.todaySchedule && (
          <div className="my-dash-card">
            <div className="my-dash-card-icon" style={{ background: 'rgba(139,92,246,0.13)', color: '#8b5cf6' }}>
              <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><rect x="3" y="4" width="18" height="18" rx="2"/><path d="M16 2v4M8 2v4M3 10h18"/></svg>
            </div>
            <div className="my-dash-card-label">Today's Shift</div>
            <div className="my-dash-card-value" style={{ fontSize: 15 }}>
              {dashboard.todaySchedule.start?.slice(0,5)} - {dashboard.todaySchedule.end?.slice(0,5)}
            </div>
          </div>
        )}
      </div>

      {isAdminUser && (
        <AdminOverview orders={orders} config={config} onNavigate={onNavigate} session={session} isAdminUser={isAdminUser} canSee={canSee} />
      )}

      {!isAdminUser && (
        <div className="staff-side-panel">
          {/* Today's Schedule */}
          {canSee('dashboard.weekSchedule') && (
          <div className="admin-recent-orders" style={{ padding: 0, overflow: 'hidden' }}>
            <div style={{ padding: '14px 16px', borderBottom: '1px solid var(--border)', display: 'flex', alignItems: 'center', gap: 8 }}>
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="var(--accent)" strokeWidth="2"><rect x="3" y="4" width="18" height="18" rx="2"/><path d="M16 2v4M8 2v4M3 10h18"/></svg>
              <h4 style={{ margin: 0, fontSize: 14, fontWeight: 800, color: 'var(--text1)' }}>Today's Schedule</h4>
            </div>
            <div style={{ padding: '16px' }}>
              {dashboard?.todaySchedule ? (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <span style={{ fontSize: 13, color: 'var(--text2)' }}>Shift Start</span>
                    <span style={{ fontSize: 14, fontWeight: 700, color: 'var(--text1)' }}>{dashboard.todaySchedule.start?.slice(0,5) || '—'}</span>
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <span style={{ fontSize: 13, color: 'var(--text2)' }}>Shift End</span>
                    <span style={{ fontSize: 14, fontWeight: 700, color: 'var(--text1)' }}>{dashboard.todaySchedule.end?.slice(0,5) || '—'}</span>
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <span style={{ fontSize: 13, color: 'var(--text2)' }}>Clock Status</span>
                    <span style={{ fontSize: 13, fontWeight: 700, color: dashboard?.clockedIn ? 'var(--success)' : 'var(--danger)' }}>
                      {dashboard?.clockedIn ? '● Clocked In' : '○ Clocked Out'}
                    </span>
                  </div>
                </div>
              ) : (
                <p style={{ margin: 0, fontSize: 13, color: 'var(--text3)' }}>No shift scheduled today</p>
              )}
            </div>
          </div>

          )}

          {/* Attendance Summary */}
          {canSee('dashboard.attendance') && (
          <div className="admin-recent-orders" style={{ padding: 0, overflow: 'hidden' }}>
            <div style={{ padding: '14px 16px', borderBottom: '1px solid var(--border)', display: 'flex', alignItems: 'center', gap: 8 }}>
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="var(--accent)" strokeWidth="2"><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75"/></svg>
              <h4 style={{ margin: 0, fontSize: 14, fontWeight: 800, color: 'var(--text1)' }}>This Month</h4>
            </div>
            <div style={{ padding: '16px', display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
              {[
                { label: 'On Time', value: dashboard?.summary?.onTime ?? '—', color: 'var(--success)', bg: 'var(--success-bg)' },
                { label: 'Late', value: dashboard?.summary?.late ?? '—', color: 'var(--warn)', bg: 'var(--warn-bg)' },
                { label: 'Absent', value: dashboard?.summary?.absent ?? '—', color: 'var(--danger)', bg: 'var(--danger-bg)' },
                showHours && { label: 'Total Hours', value: dashboard?.summary?.totalHours ? `${dashboard.summary.totalHours}h` : '—', color: 'var(--info)', bg: 'var(--info-bg)' },
              ].filter(Boolean).map(({ label, value, color, bg }) => (
                <div key={label} style={{ background: bg, borderRadius: 10, padding: '10px 12px' }}>
                  <div style={{ fontSize: 20, fontWeight: 800, color }}>{value}</div>
                  <div style={{ fontSize: 11, color, opacity: 0.8, fontWeight: 600 }}>{label}</div>
                </div>
              ))}
            </div>
          </div>
          )}
        </div>
      )}

      {canSee('dashboard.weekSchedule') && (
        <WeekSchedule weekSchedule={dashboard?.weekSchedule} loading={loading} />
      )}

      {canSee('dashboard.attendance') && (dashboard || loading) && (
        <div className="my-dash-attendance">
          <div className="my-dash-attendance-header">
            <h3>Monthly Attendance</h3>
            <input type="month" value={month} onChange={e => setMonth(e.target.value)} className="form-input" style={{ width: 'auto' }} />
          </div>

          <div className="my-dash-stats">
            <div className="my-dash-stat on-time">
              <div className="my-dash-stat-value">{dashboard?.summary?.onTime ?? '—'}</div>
              <div className="my-dash-stat-label">On Time</div>
            </div>
            <div className="my-dash-stat late">
              <div className="my-dash-stat-value">{dashboard?.summary?.late ?? '—'}</div>
              <div className="my-dash-stat-label">Late</div>
            </div>
            <div className="my-dash-stat absent">
              <div className="my-dash-stat-value">{dashboard?.summary?.absent ?? '—'}</div>
              <div className="my-dash-stat-label">Absent</div>
            </div>
            {showHours && (
              <div className="my-dash-stat hours">
                <div className="my-dash-stat-value">{dashboard?.summary?.totalHours ?? '—'}</div>
                <div className="my-dash-stat-label">Total Hours</div>
              </div>
            )}
          </div>

          {loading ? (
            <div className="my-dash-loading">Loading attendance...</div>
          ) : (
            <div className="my-dash-table-wrap">
              <table className="my-dash-table">
                <thead>
                  <tr>
                    <th>Date</th>
                    <th>Scheduled</th>
                    <th>Clock In</th>
                    <th>Clock Out</th>
                    {showHours && <th>Hours</th>}
                    <th>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {(dashboard?.days || []).map(day => {
                    const s = STATUS_COLORS[day.status] || STATUS_COLORS['present']
                    return (
                      <tr key={day.date}>
                        <td>{new Date(day.date + 'T12:00:00').toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' })}</td>
                        <td>{day.scheduled ? `${day.scheduled.start?.slice(0,5)} - ${day.scheduled.end?.slice(0,5)}` : '—'}</td>
                        <td>{day.clockIn || '—'}</td>
                        <td>{day.clockOut || '—'}</td>
                        {showHours && <td>{day.hoursWorked > 0 ? day.hoursWorked.toFixed(1) + 'h' : '—'}</td>}
                        <td><span className="my-dash-status" style={{ background: s.bg, color: s.color }}>{s.label}</span></td>
                      </tr>
                    )
                  })}
                  {(dashboard?.days || []).length === 0 && (
                    <tr><td colSpan={showHours ? 6 : 5} style={{ textAlign: 'center', color: 'var(--text3)' }}>No attendance data for this month</td></tr>
                  )}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </>
  )

  const showFeed = isAdminUser && canSee('dashboard.activityFeed')

  return (
    <div className="my-dashboard">
      {showFeed ? (
        <div className="my-dash-admin-layout">
          <div className="my-dash-main-col">{mainContent}</div>
          <div className="my-dash-feed-col">
            <ActivityFeed token={session.token} />
          </div>
        </div>
      ) : (
        mainContent
      )}
    </div>
  )
}

const DAY_NAMES = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']

function WeekSchedule({ weekSchedule, loading }) {
  const today = localYmd()

  // Build a Mon–Sun grid for this week
  const now = new Date()
  const dayOfWeek = now.getDay() === 0 ? 7 : now.getDay() // 1=Mon,7=Sun
  const weekDays = Array.from({ length: 7 }, (_, i) => {
    const d = new Date(now)
    d.setDate(now.getDate() - (dayOfWeek - 1) + i)
    return localYmd(d)
  })

  const shiftMap = {}
  for (const s of weekSchedule || []) shiftMap[s.date] = s

  if (!loading && (!weekSchedule || weekSchedule.length === 0)) {
    return (
      <div className="my-dash-week">
        <h3 className="my-dash-section-title">This Week's Schedule</h3>
        <div className="my-dash-week-empty">No shifts scheduled this week.</div>
      </div>
    )
  }

  return (
    <div className="my-dash-week">
      <h3 className="my-dash-section-title">This Week's Schedule</h3>
      {loading ? (
        <div className="my-dash-loading">Loading schedule…</div>
      ) : (
        <div className="my-dash-week-grid">
          {weekDays.map((date, i) => {
            const shift = shiftMap[date]
            const isToday = date === today
            const isPast = date < today
            return (
              <div key={date} className={`my-dash-day ${isToday ? 'my-dash-day-today' : ''} ${isPast ? 'my-dash-day-past' : ''} ${shift ? 'my-dash-day-has-shift' : ''}`}>
                <div className="my-dash-day-name">{DAY_NAMES[i]}</div>
                <div className="my-dash-day-date">{new Date(date + 'T12:00:00').toLocaleDateString([], { month: 'short', day: 'numeric' })}</div>
                {shift ? (
                  <>
                    <div className="my-dash-day-shift">{shift.start?.slice(0, 5)} – {shift.end?.slice(0, 5)}</div>
                    {shift.status && !['Scheduled', 'scheduled'].includes(shift.status) && (
                      <div className="my-dash-day-status">{shift.status}</div>
                    )}
                  </>
                ) : (
                  <div className="my-dash-day-off">Off</div>
                )}
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}

function AdminOverview({ orders, config, onNavigate, session, isAdminUser, canSee }) {
  const allOrders = orders || []
  const showStats = canSee('dashboard.storeOverview')
  const showRevenue = canSee('dashboard.revenue')
  const showRecent = canSee('dashboard.recentOrders')
  if (!showStats && !showRecent) return null
  const today = localYmd()

  const pending = allOrders.filter(o => o.fulfillment_status === 'pending' || !o.fulfillment_status)
  const inProgress = allOrders.filter(o => o.fulfillment_status === 'in-progress')
  const completedToday = allOrders.filter(o => o.fulfillment_status === 'done' && (o.date_created || '').startsWith(today))
  const todayOrders = allOrders.filter(o => (o.date_created || '').startsWith(today))

  const totalRevenue = allOrders.reduce((sum, o) => sum + (parseFloat(o.total) || 0), 0)

  const recentOrders = [...allOrders]
    .sort((a, b) => (b.date_created || '').localeCompare(a.date_created || ''))
    .slice(0, 5)

  const nav = (tab) => { if (onNavigate) onNavigate(tab) }

  return (
    <div className="admin-overview">
      {showStats && (<>
      <h3 className="admin-overview-title">Store Overview</h3>

      <div className="admin-stats-grid">
        <div className="admin-stat-card" onClick={() => nav('orders')}>
          <div className="admin-stat-icon" style={{ background: 'rgba(59,130,246,0.13)', color: '#3b82f6' }}>
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><rect x="2" y="3" width="20" height="14" rx="2"/><path d="M8 21h8M12 17v4"/></svg>
          </div>
          <div className="admin-stat-info">
            <div className="admin-stat-value">{allOrders.length}</div>
            <div className="admin-stat-label">Total Orders</div>
          </div>
        </div>

        <div className="admin-stat-card" onClick={() => nav('orders')}>
          <div className="admin-stat-icon" style={{ background: 'rgba(202,138,4,0.13)', color: 'var(--warn)' }}>
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><circle cx="12" cy="12" r="10"/><path d="M12 6v6l4 2"/></svg>
          </div>
          <div className="admin-stat-info">
            <div className="admin-stat-value">{pending.length}</div>
            <div className="admin-stat-label">Pending</div>
          </div>
        </div>

        <div className="admin-stat-card" onClick={() => nav('orders')}>
          <div className="admin-stat-icon" style={{ background: 'rgba(37,99,235,0.13)', color: 'var(--info)' }}>
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M12 2v4M12 18v4M4.93 4.93l2.83 2.83M16.24 16.24l2.83 2.83M2 12h4M18 12h4M4.93 19.07l2.83-2.83M16.24 7.76l2.83-2.83"/></svg>
          </div>
          <div className="admin-stat-info">
            <div className="admin-stat-value">{inProgress.length}</div>
            <div className="admin-stat-label">In Progress</div>
          </div>
        </div>

        <div className="admin-stat-card">
          <div className="admin-stat-icon" style={{ background: 'rgba(22,163,74,0.13)', color: 'var(--success)' }}>
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"/><path d="M22 4L12 14.01l-3-3"/></svg>
          </div>
          <div className="admin-stat-info">
            <div className="admin-stat-value">{completedToday.length}</div>
            <div className="admin-stat-label">Fulfilled Today</div>
          </div>
        </div>

        <div className="admin-stat-card">
          <div className="admin-stat-icon" style={{ background: 'rgba(124,58,237,0.13)', color: 'var(--purple)' }}>
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><rect x="3" y="4" width="18" height="18" rx="2"/><path d="M16 2v4M8 2v4M3 10h18"/></svg>
          </div>
          <div className="admin-stat-info">
            <div className="admin-stat-value">{todayOrders.length}</div>
            <div className="admin-stat-label">Orders Today</div>
          </div>
        </div>

        {showRevenue && (
        <div className="admin-stat-card">
          <div className="admin-stat-icon" style={{ background: 'rgba(5,150,105,0.13)', color: 'var(--success)' }}>
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><line x1="12" y1="1" x2="12" y2="23"/><path d="M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6"/></svg>
          </div>
          <div className="admin-stat-info">
            <div className="admin-stat-value">${totalRevenue.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</div>
            <div className="admin-stat-label">Revenue</div>
          </div>
        </div>
        )}
      </div>
      </>)}

      {showRecent && (
      <div className="admin-recent-orders">
          <div className="admin-section-header">
            <h4>Recent Orders</h4>
            <button className="admin-view-all" onClick={() => nav('orders')}>View All</button>
          </div>
          {recentOrders.length === 0 && <p className="admin-empty">No orders yet</p>}
          {recentOrders.map(o => (
            <div key={o.id} className="admin-order-row" onClick={() => nav('orders')}>
              <div className="admin-order-id">#{o.number || o.id}</div>
              <div className="admin-order-customer">{o.customerName || 'Guest'}</div>
              <span className={`admin-order-type ${o._orderType === 'delivery' ? 'delivery' : o._orderType === 'shipping' ? 'shipping' : 'pickup'}`}>
                {o._orderType === 'delivery' ? 'Delivery' : o._orderType === 'shipping' ? 'Shipping' : 'Pickup'}
              </span>
              <div className="admin-order-total">${parseFloat(o.total || 0).toFixed(2)}</div>
            </div>
          ))}
      </div>
      )}
    </div>
  )
}
