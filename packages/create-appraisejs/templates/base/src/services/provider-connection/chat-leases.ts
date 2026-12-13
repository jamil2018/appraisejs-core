// Opaque, non-secret identity supplied by the verified binding. Ordinary text only.
export type ChatScope = Readonly<{
  project: string
  conversation: string
  workspace: string
  provider: string
  account: string
  revision: string
  runtime: string
  model: string
  policy: string
}>
export type TextAgent = {
  send: (prompt: string, delta: (chunk: string) => void) => Promise<string>
  cancel: () => Promise<'confirmed' | 'unknown'>
  close: () => Promise<void>
}
type Entry = {
  scope: ChatScope
  opening: Promise<TextAgent>
  abort: AbortController
  owner?: string
  timer?: ReturnType<typeof setTimeout>
  closing?: Promise<void>
}

function compatible(a: ChatScope, b: ChatScope) {
  return (Object.keys(a) as (keyof ChatScope)[]).every(k => a[k] === b[k])
}

export class ChatLeases {
  private readonly entries = new Map<string, Entry>()
  constructor(
    private readonly limit = 4,
    private readonly idleMs = 120000,
  ) {}
  async acquire(scope: ChatScope, open: () => Promise<TextAgent>): Promise<ReturnType<ChatLeases['handle']>> {
    const key = scope.conversation
    if (!key || !scope.project) throw new Error('Missing chat scope')
    let entry = this.entries.get(key)
    if (entry && !compatible(entry.scope, scope)) {
      await this.retire(entry)
      return this.acquire(scope, open)
    }
    if (!entry) {
      if (this.entries.size >= this.limit) throw new Error('Chat capacity reached')
      entry = { scope: { ...scope }, opening: Promise.resolve().then(open), abort: new AbortController() }
      this.entries.set(key, entry)
    }
    const current = entry
    const agent = await current.opening.catch(error => {
      if (this.entries.get(key) === current) this.entries.delete(key)
      throw error
    })
    current.abort.signal.throwIfAborted()
    if (!current.owner) this.idle(current)
    return this.handle(current, agent)
  }
  private handle(entry: Entry, agent: TextAgent) {
    return {
      claim: (generation: string) => {
        entry.abort.signal.throwIfAborted()
        if (!generation || entry.owner) throw new Error('Chat busy')
        clearTimeout(entry.timer)
        entry.owner = generation
        return {
          agent,
          signal: entry.abort.signal,
          release: (reuse = false) => {
            if (entry.owner !== generation) return
            entry.owner = undefined
            if (!reuse) return this.retire(entry)
            this.idle(entry)
          },
        }
      },
    }
  }
  private idle(entry: Entry) {
    clearTimeout(entry.timer)
    if (entry.abort.signal.aborted) return
    entry.timer = setTimeout(() => {
      void this.retire(entry).catch(() => {})
    }, this.idleMs)
    entry.timer.unref?.()
  }
  private retire(entry: Entry) {
    if (entry.closing) return entry.closing
    clearTimeout(entry.timer)
    entry.closing = entry.opening
      .then(agent => agent.close())
      .then(() => {
        if (this.entries.get(entry.scope.conversation) === entry) this.entries.delete(entry.scope.conversation)
      })
    entry.abort.abort()
    return entry.closing
  }
  async invalidate(matches: (scope: ChatScope) => boolean) {
    await Promise.all([...this.entries.values()].filter(e => matches(e.scope)).map(e => this.retire(e)))
  }
}
