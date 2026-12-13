/** Offline contract experiment. No production path imports this module. */
export type ClaudeWorkerScope = Readonly<{
  project: string
  conversation: string
  workspace: string
  account: string
  revision: string
  runtime: string
  profile: string
  model: string
  policy: string
}>

export type ClaudeWorkerAttestation = ClaudeWorkerScope & Readonly<{ workerId: string }>

export type ClaudeWorker = {
  /** Must query the same live worker that will receive send. Cached metadata is insufficient. */
  attest: () => Promise<Partial<ClaudeWorkerAttestation>>
  send: (prompt: string, onText: (text: string) => void, signal: AbortSignal) => Promise<string>
  cancel: () => Promise<void>
  close: () => Promise<void>
}

type Entry = {
  scope: ClaudeWorkerScope
  opening: Promise<ClaudeWorker>
  workerId?: string
  busy: boolean
  generation: number
  retired: boolean
  active?: AbortController
  timer?: ReturnType<typeof setTimeout>
  closing?: Promise<void>
}

const fields = [
  'project',
  'conversation',
  'workspace',
  'account',
  'revision',
  'runtime',
  'profile',
  'model',
  'policy',
] as const
function validScope(scope: ClaudeWorkerScope) {
  return fields.every(field => typeof scope[field] === 'string' && scope[field].length > 0)
}

function sameScope(a: ClaudeWorkerScope, b: ClaudeWorkerScope) {
  return fields.every(field => a[field] === b[field])
}

function attested(scope: ClaudeWorkerScope, attestation: Partial<ClaudeWorkerAttestation>, workerId?: string) {
  return (
    typeof attestation.workerId === 'string' &&
    attestation.workerId.length > 0 &&
    fields.every(
      field =>
        typeof attestation[field] === 'string' && attestation[field]!.length > 0 && attestation[field] === scope[field],
    ) &&
    (!workerId || attestation.workerId === workerId)
  )
}

/** One logical worker per conversation; a failed or interrupted turn is never replayed. */
export class ClaudeWorkerPrototype {
  private readonly entries = new Map<string, Entry>()

  constructor(
    private readonly open: (scope: ClaudeWorkerScope) => Promise<ClaudeWorker>,
    private readonly limit = 4,
    private readonly idleMs = 120_000,
  ) {}

  private async retire(entry: Entry) {
    if (entry.closing) return entry.closing
    entry.retired = true
    entry.generation++
    entry.active?.abort()
    clearTimeout(entry.timer)
    const wasBusy = entry.busy
    entry.closing = entry.opening.then(
      async worker => {
        if (wasBusy) await worker.cancel().catch(() => undefined)
        await worker.close()
        if (this.entries.get(entry.scope.conversation) === entry) this.entries.delete(entry.scope.conversation)
      },
      error => {
        // No worker exists to close when open rejected. Release the slot even
        // though the original caller still receives the open failure.
        if (this.entries.get(entry.scope.conversation) === entry) this.entries.delete(entry.scope.conversation)
        throw error
      },
    )
    return entry.closing
  }

  private idle(entry: Entry) {
    if (entry.retired) return
    clearTimeout(entry.timer)
    entry.timer = setTimeout(() => void this.retire(entry).catch(() => undefined), this.idleMs)
    entry.timer.unref?.()
  }

  async send(scope: ClaudeWorkerScope, prompt: string, onText: (text: string) => void, signal?: AbortSignal) {
    const requestScope = Object.freeze({ ...scope })
    if (!validScope(requestScope) || !prompt || signal?.aborted) throw new Error('Invalid Claude worker request.')
    let entry = this.entries.get(requestScope.conversation)
    while (entry && (entry.retired || !sameScope(entry.scope, requestScope))) {
      await this.retire(entry)
      if (signal?.aborted) throw new Error('Claude worker retired.')
      entry = this.entries.get(requestScope.conversation)
    }
    if (!entry) {
      if (this.entries.size >= this.limit) throw new Error('Claude worker capacity reached.')
      entry = {
        scope: requestScope,
        opening: Promise.resolve().then(() => this.open(requestScope)),
        busy: false,
        generation: 0,
        retired: false,
      }
      this.entries.set(requestScope.conversation, entry)
    }
    if (entry.busy) throw new Error('Claude conversation busy.')
    entry.busy = true
    clearTimeout(entry.timer)
    const turn = ++entry.generation
    const controller = new AbortController()
    entry.active = controller
    let worker: ClaudeWorker | undefined
    const abort = () => {
      void this.retire(entry!).catch(() => undefined)
    }
    signal?.addEventListener('abort', abort, { once: true })
    try {
      worker = await entry.opening
      if (entry.retired || signal?.aborted || this.entries.get(requestScope.conversation) !== entry)
        throw new Error('Claude worker retired.')
      const identity = await worker.attest()
      if (!attested(requestScope, identity, entry.workerId))
        throw new Error('Claude worker identity unavailable or changed.')
      entry.workerId = identity.workerId
      if (
        entry.retired ||
        signal?.aborted ||
        entry.generation !== turn ||
        this.entries.get(requestScope.conversation) !== entry
      )
        throw new Error('Claude worker retired.')
      const result = await worker.send(
        prompt,
        text => {
          if (
            !entry.retired &&
            entry.generation === turn &&
            !controller.signal.aborted &&
            this.entries.get(requestScope.conversation) === entry
          )
            onText(text)
        },
        controller.signal,
      )
      if (
        entry.retired ||
        signal?.aborted ||
        entry.generation !== turn ||
        this.entries.get(requestScope.conversation) !== entry
      )
        throw new Error('Claude worker retired.')
      return result
    } catch (error) {
      await this.retire(entry)
      throw error
    } finally {
      signal?.removeEventListener('abort', abort)
      entry.busy = false
      if (entry.active === controller) entry.active = undefined
      if (!entry.retired) this.idle(entry)
    }
  }

  async invalidate(matches: (scope: ClaudeWorkerScope) => boolean) {
    await Promise.all([...this.entries.values()].filter(entry => matches(entry.scope)).map(entry => this.retire(entry)))
  }
}
