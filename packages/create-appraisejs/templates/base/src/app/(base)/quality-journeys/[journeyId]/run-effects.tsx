const plainEffects: Record<string, string> = {
  'browser.navigation.goto@1': 'open pages',
  'browser.mouse.click@1': 'click controls',
  'browser.forms.fill@1': 'fill in fields',
  'browser.keyboard.press.key.on.element@1': 'press keys',
}

/** What the person allows these tests to do. An unfamiliar operation keeps its own name, so nothing is hidden. */
export function RunEffects({ actions }: { actions: string[] }) {
  const known = new Set<string>()
  const other = new Set<string>()
  for (const action of actions) {
    const [kind, ...rest] = action.split(':')
    const operation = rest.join(':')
    const plain = kind === 'CREDENTIAL_USE' ? 'use saved sign-in details' : plainEffects[operation]
    if (plain) known.add(plain)
    else other.add(operation || kind.toLowerCase().replaceAll('_', ' '))
  }
  if (!known.size && !other.size) return null
  return (
    <div className="space-y-1 text-sm [overflow-wrap:anywhere]">
      {known.size > 0 && <p>The tests can {new Intl.ListFormat('en', { type: 'conjunction' }).format(known)}.</p>}
      {other.size > 0 && (
        <p>
          {known.size > 0 ? 'They also use' : 'The tests use'}: {[...other].join(', ')}.
        </p>
      )}
    </div>
  )
}
