// Only show text already disclosed in verified report steps. Binding bodies
// contain invocation arguments, selectors and application-specific data.
export function journeyCodeExcerpt(role: 'feature' | 'binding', bytes: Buffer, labels: string[]) {
  const allowed = new Set<string>()
  for (const label of labels) {
    const parts = /^(Given|When|Then|And|But) ([^\r\n]+)$/i.exec(label)
    if (!parts) continue
    const keyword = parts[1][0].toUpperCase() + parts[1].slice(1).toLowerCase()
    if (role === 'feature') allowed.add('    ' + keyword + ' ' + parts[2])
    else {
      const pattern = parts[2].replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      allowed.add(
        'registrations[' +
          JSON.stringify(keyword) +
          '](new RegExp(' +
          JSON.stringify('^' + pattern + '$') +
          '), async function () {',
      )
    }
  }
  const lines: string[] = []
  for (const line of bytes.toString('utf8').split('\n')) {
    const prefix = role === 'feature' ? line : line.split(' await dispatch(this, ', 1)[0]
    if (allowed.has(prefix)) lines.push(prefix)
  }
  return lines.join('\n').slice(0, 16000)
}
