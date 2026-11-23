// Feet and inches helpers for the map (all map data is in decimal feet).

// 23.333 → "23 ft 4 in"; 0.5 → "6 in"; 12 → "12 ft 0 in"
export function formatFeetInches(feet) {
  const total = Math.round(Math.abs(Number(feet) || 0) * 12) // whole inches
  const ft = Math.floor(total / 12), inch = total % 12
  return ft === 0 ? `${inch} in` : `${ft} ft ${inch} in`
}

// Decimal feet for the panels: 12.5 → "12.5"
export const fmtFt = n => (Math.round((Number(n) || 0) * 10) / 10).toString()
