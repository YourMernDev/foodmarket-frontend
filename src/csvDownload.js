// Quotes a CSV cell and stops spreadsheet formula injection.
export function csvCell(value) {
  let text = String(value ?? '')
  if (/^[=+\-@]/.test(text) && isNaN(Number(text))) text = `'${text}`
  return `"${text.replace(/"/g, '""')}"`
}

export function downloadCsv(lines, filename) {
  const url = URL.createObjectURL(new Blob(['﻿' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' }))
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  link.click()
  URL.revokeObjectURL(url)
}
