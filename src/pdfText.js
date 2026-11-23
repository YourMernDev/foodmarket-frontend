// Text measuring helpers shared by the generated PDFs.

// Word-wraps `str` to `maxW` (in the document's units) using the font that is
// currently set on `doc`, and also breaks any single word that is itself wider than
// the column — so text can never run past its cell into a neighbouring one.
export function wrapText(doc, str, maxW) {
  const lines = []
  let line = ''
  const flush = () => { if (line) { lines.push(line); line = '' } }
  for (const word of String(str).split(/\s+/).filter(Boolean)) {
    let rest = word
    while (doc.getTextWidth(rest) > maxW && rest.length > 1) {
      let cut = rest.length - 1
      while (cut > 1 && doc.getTextWidth(rest.slice(0, cut)) > maxW) cut--
      flush()
      lines.push(rest.slice(0, cut))
      rest = rest.slice(cut)
    }
    const candidate = line ? `${line} ${rest}` : rest
    if (doc.getTextWidth(candidate) <= maxW) line = candidate
    else { flush(); line = rest }
  }
  flush()
  return lines.length ? lines : ['']
}
