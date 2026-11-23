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
  return {
    role,
    permissions,
    frontEnd,
    has(permission) {
      return permissions.includes('*') || permissions.includes(permission)
    },
    any(list) {
      return permissions.includes('*') || list.some(permission => permissions.includes(permission))
    },
  }
}

// Old "manager / office department sees everything" shortcut — never on a front end device.
export function legacyAdmin(dept, access) {
  if (access?.frontEnd) return false
  return ['manager', 'office'].includes(dept?.id)
}
