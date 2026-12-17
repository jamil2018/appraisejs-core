export function journeyDisplayTitle(requirement: string) {
  const firstLine = requirement.split('\n', 1)[0].trim()
  const title = firstLine
    .split(/(?<=[.!?])\s+/, 1)[0]
    .replace(/(?:\b(?:at|on|via|from|to)\s+)?https?:\/\/\S+/gi, url => url.match(/[.!?]$/)?.[0] ?? '')
    .replace(/\s+([.!?])/g, '$1')
    .replace(/\s+/g, ' ')
    .trim()
  if (!title || /^[.!?]+$/.test(title)) return 'Quality Journey'
  return title.length > 76 ? `${title.slice(0, 77).replace(/\s+\S*$/, '')}…` : title
}
