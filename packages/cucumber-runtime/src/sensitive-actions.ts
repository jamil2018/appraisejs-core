const seriousWords =
  /\b(?:buy|purchas\w*|pay|pays|paying|payments?|check ?out|donat\w*|charge|refund|transfer|reserv\w*|bookings?|delet\w*|remov\w*|eras\w*|destroy\w*|wipe|(?:place|submit|confirm|complete|send)(?: \w+){0,2} orders?|orders? now|book now|close (?:\w+ )?account)\b/i

function plainWords(text: string) {
  return text
    .normalize('NFKC')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
}

/** A control whose name says that it orders, pays or deletes. Clearing a search or a filter only changes the view. */
export function seriousControl(label: string) {
  const words = plainWords(label)
  return seriousWords.test(words) && !/^remove(?: all)? (?:search|filters?|facets?|sorting|sort order)$/i.test(words)
}

export type ActionRequest = { method: string; path: string; body?: string }

/**
 * An order, a payment or a deletion is often impossible to undo, so the person sees that before they answer.
 * The request counts as well as the control, because a harmless label can hide one.
 */
export function hardToUndo(control: string, { method, path, body = '' }: ActionRequest) {
  if (seriousControl(control)) return true
  if (method === 'DELETE') return true
  const address = plainWords(path)
  if (seriousWords.test(address) || /\borders?\b/i.test(address)) return true
  // Only fields that name a command count. A product called “Payment diary” is data.
  const command =
    /["']?\b(?:_?method|action|intent|operation(?:Name)?|command|cmd|query|mutation)["']?\s*[:=]\s*("(?:[^"\\]|\\.)*"|[^&,}]*)/gi
  return [...body.matchAll(command)].some(([, value]) => seriousWords.test(plainWords(value)))
}

export type PermissionAnswer = 'ALLOWED' | 'REFUSED' | 'EXPIRED'
export type PermissionRequest = { method: string; url: string; body: string }
