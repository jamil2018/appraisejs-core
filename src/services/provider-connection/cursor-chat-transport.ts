import { journeyRuntimeIdleMs } from './journey-runtime'
import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { markChat } from '@/services/conversation/chat-reply-progress'
import type { CursorCli } from './cursor-cli'
import {
  prepareCursorChatSession,
  requestCursorJourney,
  requestCursorModelOptions,
  retainPreparedCursorChatModels,
} from './cursor-acp'

type Channel = { child: ChildProcessWithoutNullStreams; cwd: string }
type Prompt = {
  prompt: string
  continuationPrompt?: string
  sessionKey?: string
  previousTurn?: string
  turn?: string
  model?: string
  secondaryModel?: string
  onChatText: (text: string) => void
}

// Keep lookup's supervisor, private workspace, profile lease and relay together.
// A completed prompt returns the transport to the idle slot. Sessions stay in its
// bounded child-local cache only for a matching confirmed turn.
function open(cli: CursorCli, key: string) {
  const lifetime = new AbortController()
  const ready = Promise.withResolvers<Channel>()
  const done = Promise.withResolvers<void>()
  let channel: Channel | undefined
  let childClosed = false
  const closed = cli
    .lookup(
      async (child, cwd) => {
        channel = { child, cwd }
        child.once('close', () => {
          childClosed = true
          done.resolve()
        })
        ready.resolve(channel)
        await done.promise
      },
      lifetime.signal,
      { journey: true },
    )
    .catch(() => {
      ready.reject(new Error('Grok Build Chat could not open its transport.'))
    })
  return {
    key,
    childClosed: () => childClosed,
    ready: ready.promise,
    preparation: Promise.resolve(true),
    reserved: false,
    preferredModels: [] as (string | undefined)[],
    prepare(models: readonly (string | undefined)[]) {
      const current = channel
      if (!current) return
      this.preparation = this.preparation
        .then(async ready => {
          if (!ready) return false
          retainPreparedCursorChatModels(current.child, models)
          for (const model of models) {
            // A claim takes priority after the current ACP request. A speculative
            // second session must not delay a ready primary send.
            if (this.reserved) break
            // The initial ACP handshake may include remote discovery. Subsequent
            // replenishment has a shorter budget.
            const timeout = setTimeout(() => lifetime.abort(), this.claimed ? 15_000 : 35_000)
            timeout.unref?.()
            try {
              await prepareCursorChatSession(current.child, current.cwd, lifetime.signal, model)
            } finally {
              clearTimeout(timeout)
            }
          }
          return true
        })
        .then(
          ready => ready,
          () => {
            lifetime.abort()
            done.resolve()
            return false
          },
        )
    },
    claimed: false,
    identity: key,
    expires: Date.now() + 2 * 60 * 60_000,
    healthy() {
      const child = channel?.child
      return (
        child &&
        !childClosed &&
        !child.killed &&
        child.exitCode == null &&
        child.stdin.writable &&
        child.stdout.readable &&
        !lifetime.signal.aborted
      )
    },
    close() {
      lifetime.abort()
      done.resolve()
      return closed
    },
  }
}

// Journey leases are separate from Chat. Only the process can be reused.
// requestCursorJourney resumes only when the exact confirmed turn matches.
export function createCursorJourneyTransport() {
  type Lease = { transport: ReturnType<typeof open>; scope: string; fingerprint: string; until: number }
  let idle: Lease | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let generation = new AbortController()

  function take() {
    clearTimeout(timer)
    const previous = idle
    idle = undefined
    return previous
  }
  async function clear() {
    generation.abort()
    generation = new AbortController()
    await take()?.transport.close()
  }
  function lease(scope: string) {
    if (idle?.scope === scope && idle.until > Date.now() && idle.transport.healthy()) return idle
  }
  async function send(
    cli: CursorCli,
    scope: string,
    fingerprint: string,
    signal: AbortSignal,
    input: Parameters<typeof requestCursorJourney>[3],
    onChildClosed: () => void,
    expected?: Lease,
  ) {
    signal.throwIfAborted()
    const epoch = generation
    signal = AbortSignal.any([signal, epoch.signal])
    // The caller checked expiry immediately before this synchronous take.
    // Never silently open a different process on the strength of that check.
    if (
      expected &&
      (idle !== expected ||
        expected.scope !== scope ||
        expected.fingerprint !== fingerprint ||
        !expected.transport.healthy())
    )
      throw new Error('Grok Build connection changed.')
    const reuse = !!expected || lease(scope)?.fingerprint === fingerprint
    const previous = take()
    if (previous && !reuse) await previous.transport.close()
    signal.throwIfAborted()
    if (epoch !== generation) throw new Error('Grok Build connection changed.')
    const transport = reuse && previous ? previous.transport : open(cli, scope)
    const cancel = () => {
      void transport.close()
    }
    signal.addEventListener('abort', cancel, { once: true })
    let parked = false
    try {
      input.reportProgress?.(reuse ? 'RUNTIME_REUSED' : 'RUNTIME_STARTING')
      const { child, cwd } = await transport.ready
      signal.throwIfAborted()
      if (epoch !== generation) throw new Error('Grok Build connection changed.')
      const reply = await requestCursorJourney(child, cwd, signal, input)
      signal.throwIfAborted()
      if (epoch === generation && transport.healthy() && !idle && transport.expires > Date.now()) {
        const until = Math.min(transport.expires, Date.now() + journeyRuntimeIdleMs)
        idle = { transport, scope, fingerprint, until }
        timer = setTimeout(() => {
          if (idle?.transport === transport) void take()?.transport.close()
        }, until - Date.now())
        timer.unref?.()
        parked = true
      }
      return reply
    } finally {
      signal.removeEventListener('abort', cancel)
      if (!parked) {
        await transport.close()
        if (transport.childClosed()) onChildClosed()
      }
    }
  }
  return {
    clear,
    lease,
    send,
    get epoch() {
      return generation.signal
    },
  }
}

function createModelTransport() {
  type Connection = ReturnType<typeof open>
  let idle: Connection | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  const tabs = new Map<string, number>()
  let deadline = 0
  let rotateUntil = 0
  let expiredWhileOpen = false
  let closedAt: number | undefined
  let generation = 0
  let lastResume = -Infinity
  const busy = new Set<Connection>()
  let warming: { key: string; done: Promise<void>; transport?: Connection; requested: boolean } | undefined

  function take() {
    const current = idle
    idle = undefined
    if (current) current.reserved = true
    clearTimeout(timer)
    return current
  }
  async function clear() {
    generation++
    expiredWhileOpen = false
    rotateUntil = 0
    const pending = warming
    pending?.transport?.close()
    await Promise.all([take()?.close(), pending?.done])
  }
  function reusable(key: string) {
    return idle?.key === key && deadline > Date.now() && idle.healthy()
  }
  function sameProjectScope(first: string, second: string) {
    try {
      const [firstScope] = JSON.parse(first)
      const [secondScope] = JSON.parse(second)
      const [firstProject] = JSON.parse(firstScope)
      const [secondProject] = JSON.parse(secondScope)
      return typeof firstProject === 'string' && firstProject === secondProject
    } catch {
      return false
    }
  }
  function canPrewarm(key: string, discoveryKey: string) {
    return (
      !busy.size &&
      (!idle ||
        reusable(key) ||
        (idle.identity === discoveryKey &&
          ((!idle.claimed && idle.key === discoveryKey && reusable(discoveryKey)) || sameProjectScope(idle.key, key))))
    )
  }

  function schedule(until: number) {
    const transport = idle
    if (!transport) return
    clearTimeout(timer)
    deadline = Math.min(until, transport.expires)
    timer = setTimeout(
      () => {
        if (idle !== transport) return
        expiredWhileOpen = tabs.size > 0
        if (transport.expires <= Date.now()) rotateUntil = until
        void take()?.close()
      },
      Math.max(0, deadline - Date.now()),
    )
    timer.unref?.()
  }

  // Use the server clock. Explicitly closing the last tab gets a short grace
  // period. A missing pagehide (crash or suspended browser) expires by itself.
  function latestPulse() {
    const now = Date.now()
    for (const [tab, until] of tabs) if (until <= now) tabs.delete(tab)
    return Math.max(0, ...tabs.values())
  }

  async function presence(tab: string, event: 'open' | 'close' | 'resume') {
    const now = Date.now()
    const known = tabs.has(tab)
    const previous = latestPulse()
    if (event === 'close') {
      if (tabs.delete(tab)) {
        const until = latestPulse() || now + 60_000
        if (idle) schedule(until)
        if (!tabs.size) {
          rotateUntil = 0
          expiredWhileOpen = false
          closedAt = now
        }
      }
      return false
    }
    if (tabs.size >= 128 && !tabs.has(tab)) return false
    closedAt = undefined
    tabs.set(tab, now + 90_000)
    const resume = event === 'resume' && now - lastResume > 30_000
    if (resume) lastResume = now
    if (idle && (deadline <= now || !idle.healthy())) {
      const replace = previous > now
      await clear()
      return replace
    }
    if (idle) {
      schedule(latestPulse())
      // Discovery may finish before the first browser pulse. Prepare its
      // unused session once the tab becomes active.
      if (!previous && !idle.claimed) {
        const transport = idle
        transport.prepare(transport.preferredModels.length ? transport.preferredModels : [undefined])
        void transport.preparation.then(ready => {
          if (!ready && idle === transport) void take()?.close()
        })
      }
    }
    const rotate = rotateUntil > now || (known && resume && expiredWhileOpen)
    expiredWhileOpen = false
    rotateUntil = 0
    return rotate
  }

  function keep(transport: Connection, epoch: number, models?: readonly (string | undefined)[], prepareAfter = true) {
    if (epoch !== generation || idle || !transport.healthy()) return false
    const until =
      latestPulse() || (closedAt !== undefined ? closedAt + 60_000 : Date.now() + (transport.claimed ? 60_000 : 20_000))
    if (until <= Date.now()) return false
    if (transport.expires <= Date.now()) {
      rotateUntil = until
      return false
    }
    if (models) transport.preferredModels = [...models]
    expiredWhileOpen = false
    transport.reserved = false
    idle = transport
    rotateUntil = 0
    schedule(until)
    // A recent send keeps the transport for a short grace period even after
    // the last tab closes. Prepare its next empty session during that period
    // too, so a new conversation can claim it without session setup.
    if (prepareAfter && (tabs.size || transport.claimed)) {
      transport.prepare(transport.preferredModels.length ? transport.preferredModels : [undefined])
      void transport.preparation.then(ready => {
        // Remove a failed spare instead of letting each heartbeat relaunch it.
        if (!ready && idle === transport) take()
      })
    }
    return true
  }
  async function claim(previous: Connection, signal: AbortSignal) {
    const cancel = () => {
      void previous.close()
    }
    signal.addEventListener('abort', cancel, { once: true })
    try {
      return (await previous.preparation) && !signal.aborted && previous.healthy() && Date.now() < previous.expires
    } finally {
      signal.removeEventListener('abort', cancel)
    }
  }
  // Discovery has no user prompt, project or model selection. Allow exactly
  // one compatible first send to claim its process, never its ACP session.
  async function discover(cli: CursorCli, discoveryKey: string, signal: AbortSignal) {
    signal.throwIfAborted()
    if (warming) await warming.done
    signal.throwIfAborted()
    const epoch = generation
    // A catalogue refresh may borrow its own verified account's idle process.
    // It cannot change the project or model a claimed process is bound to.
    const previous = take()
    if (previous) busy.add(previous)
    const match =
      previous?.identity === discoveryKey &&
      deadline > Date.now() &&
      previous.healthy() &&
      (await claim(previous, signal))
    if (previous && !match) {
      await previous.close()
      busy.delete(previous)
    }
    signal.throwIfAborted()
    const transport = match && previous ? previous : open(cli, discoveryKey)
    busy.add(transport)
    const cancel = () => {
      void transport.close()
    }
    signal.addEventListener('abort', cancel, { once: true })
    let retained = false
    try {
      const { child, cwd } = await transport.ready
      const models = await requestCursorModelOptions(child, cwd, signal)
      signal.throwIfAborted()
      if (models.length) retained = keep(transport, epoch)
      return models
    } finally {
      busy.delete(transport)
      signal.removeEventListener('abort', cancel)
      if (!retained) await transport.close()
    }
  }
  async function send(cli: CursorCli, key: string, signal: AbortSignal, input: Prompt, discoveryKey?: string) {
    signal.throwIfAborted()
    markChat('transportWaitStart')
    if (warming) {
      const pending = warming
      pending.requested = true
      if (pending.transport) pending.transport.reserved = true
      await pending.done
      signal.throwIfAborted()
    }
    const epoch = generation
    const compatible = reusable(key) || (discoveryKey && idle && !idle.claimed && reusable(discoveryKey))
    const previous = take()
    if (previous) busy.add(previous)
    const hit = compatible && previous && (await claim(previous, signal))
    if (previous && !hit) {
      await previous.close()
      busy.delete(previous)
    }
    signal.throwIfAborted()
    const transport = hit && previous ? previous : open(cli, key)
    busy.add(transport)
    transport.key = key
    transport.identity = discoveryKey ?? key
    markChat('transportWaitEnd')
    if (hit && !transport.claimed) markChat('firstTransportUse')
    markChat(hit ? 'warm' : 'cold')
    const cancel = () => {
      void transport.close()
    }
    signal.addEventListener('abort', cancel, { once: true })
    let retained = false
    try {
      const { child, cwd } = await transport.ready
      signal.throwIfAborted()
      const text = await requestCursorJourney(child, cwd, signal, input)
      signal.throwIfAborted()
      transport.claimed = true
      retained = keep(transport, epoch, [input.model])
      return text
    } finally {
      busy.delete(transport)
      signal.removeEventListener('abort', cancel)
      if (!retained) await transport.close()
    }
  }
  async function runPrewarm(
    cli: CursorCli,
    key: string,
    discoveryKey: string,
    models: readonly string[],
    signal: AbortSignal,
  ) {
    signal.throwIfAborted()
    if (!models.length || models.length > 2 || new Set(models).size !== models.length) return false
    // Never displace a process bound to a different project or account.
    if (!canPrewarm(key, discoveryKey)) return false
    const epoch = generation
    const previous = take()
    const compatible = previous && (await claim(previous, signal))
    if (previous && !compatible) await previous.close()
    signal.throwIfAborted()
    const transport = compatible && previous ? previous : open(cli, key)
    if (epoch !== generation) {
      await transport.close()
      return false
    }
    if (warming?.key === key) warming.transport = transport
    busy.add(transport)
    transport.key = key
    transport.identity = discoveryKey
    transport.reserved = warming?.requested ?? false
    const cancel = () => {
      void transport.close()
    }
    signal.addEventListener('abort', cancel, { once: true })
    let retained = false
    try {
      await transport.ready
      transport.prepare(models)
      if (!(await transport.preparation) || signal.aborted) return false
      retained = keep(transport, epoch, models, !warming?.requested)
      return retained
    } finally {
      busy.delete(transport)
      signal.removeEventListener('abort', cancel)
      if (!retained) await transport.close()
    }
  }
  function prewarm(cli: CursorCli, key: string, discoveryKey: string, models: readonly string[], signal: AbortSignal) {
    if (warming) return Promise.resolve(false)
    const current = { key, done: Promise.resolve(), requested: false, transport: undefined as Connection | undefined }
    warming = current
    const running = runPrewarm(cli, key, discoveryKey, models, signal)
    const done = running.then(
      () => undefined,
      () => undefined,
    )
    current.done = done
    void done.then(() => {
      if (warming === current) warming = undefined
    })
    return running
  }
  return { send, clear, reusable, discover, presence, prewarm, canPrewarm }
}

// ACP has one ordered response reader per process. A second model needs its
// own reader so preparing its empty session cannot hold the foreground turn.
export function createCursorChatTransport() {
  const primary = createModelTransport()
  const partner = createModelTransport()
  let pair: { key: string; other: string } | undefined
  let epoch = 0

  async function clear() {
    epoch++
    pair = undefined
    await Promise.all([primary.clear(), partner.clear()])
  }
  function canPrewarm(key: string, identity: string) {
    return primary.canPrewarm(key, identity) && partner.canPrewarm(key, identity)
  }
  async function prewarm(
    cli: CursorCli,
    key: string,
    identity: string,
    models: readonly string[],
    signal: AbortSignal,
  ) {
    signal.throwIfAborted()
    if (!models.length || models.length > 2 || new Set(models).size !== models.length || !canPrewarm(key, identity))
      return false
    const [first, second] =
      pair?.key === key && pair.other === models[0] && models.length === 2 ? [models[1], models[0]] : models
    const version = ++epoch
    pair = second ? { key, other: second } : undefined
    const results = await Promise.all([
      primary.prewarm(cli, key, identity, [first], signal),
      second ? partner.prewarm(cli, key, identity, [second], signal) : partner.clear().then(() => true),
    ])
    return version === epoch && results.every(Boolean)
  }
  async function send(cli: CursorCli, key: string, signal: AbortSignal, input: Prompt, identity?: string) {
    signal.throwIfAborted()
    if (pair && pair.key !== key) {
      pair = undefined
      epoch++
      await partner.clear()
    }
    const version = epoch
    const slot = pair?.key === key && pair.other === input.model ? partner : primary
    const result = await slot.send(cli, key, signal, input, identity)
    const other = input.secondaryModel
    if (epoch === version && !pair && identity && other && other !== input.model && primary.reusable(key)) {
      pair = { key, other }
      void partner.prewarm(cli, key, identity, [other], AbortSignal.timeout(40_000)).catch(() => false)
    }
    return result
  }
  return {
    send,
    clear,
    prewarm,
    canPrewarm,
    discover: primary.discover,
    reusable: (key: string) => primary.reusable(key) || partner.reusable(key),
    async presence(tab: string, event: 'open' | 'close' | 'resume') {
      const [rotate] = await Promise.all([primary.presence(tab, event), partner.presence(tab, event)])
      return rotate
    },
  }
}
