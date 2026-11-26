export function getRole(config, session) {
  return (config.roles || []).find(role => role.id === session?.employee?.roleId)
}

// The old shared cap for front end sign-ins — retired, filtered out of access levels.
export const FRONT_END_ROLE_ID = 'front_end'

export function getFrontEndRole(config, session) {
  return (config.frontEndRoles || []).find(role => role.id === session?.frontEndRoleId)
}

export function getPermissions(config, session) {
  const role = getRole(config, session)
  // Signed in by clock number on a front end device: only their Front End Access
  // Level applies (see index.php frontEndSessionPerms); their access level doesn't.
  const frontEnd = !!session?.frontEnd
  const permissions = frontEnd ? (getFrontEndRole(config, session)?.permissions || []) : (role?.permissions || [])
  const all = permissions.includes('*')
  // 5-digit PIN sign-in: all of Schedule is hidden unless the access level has
  // "Also show Schedule when signed in with a 5-digit PIN" (matches availability.php).
  const scheduleBlocked = !frontEnd && !all && isPinSession(session) && !permissions.includes('availability.pinSignIn')
  const allowed = permission => {
    if (scheduleBlocked && permission.startsWith('availability.')) return false
    return all || permissions.includes(permission)
  }
  return {
    role,
    permissions,
    frontEnd,
    has: allowed,
    any(list) {
      return list.some(allowed)
    },
  }
}

// True when the session token came from a 5-digit PIN sign-in (server sets claim pin=1).
export function isPinSession(session) {
  try {
    const part = String(session?.token || '').split('.')[1]
    if (!part) return false
    const json = atob(part.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(part.length / 4) * 4, '='))
    return !!JSON.parse(json).pin
  } catch {
    return false
  }
}

// Old "manager / office department sees everything" shortcut — never on a front end device.
export function legacyAdmin(dept, access) {
  if (access?.frontEnd) return false
  return ['manager', 'office'].includes(dept?.id)
}
