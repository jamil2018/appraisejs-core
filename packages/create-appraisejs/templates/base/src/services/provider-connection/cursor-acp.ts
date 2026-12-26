import { markChat } from '@/services/conversation/chat-reply-progress'
import type { ReportManagedProviderProgress } from '@/lib/quality-journey/managed-progress'
import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { createInterface } from 'node:readline'
import { z } from 'zod'
import { createJourneyCommentaryReader, journeyCommentaryInstruction } from './journey-commentary'
import {
  managedWorkerModelOptions,
  type ManagedWorkerModelOption,
} from '@/lib/quality-journey/managed-worker-preferences'

const maxResponseBytes = 256 * 1024
const maxMessageLength = 4096
const action = 'workspace_record_search'
const actionResponse = z.object({ action: z.literal(action) }).strict()

const envelope = z.object({
  jsonrpc: z.literal('2.0'),
  id: z.union([z.number(), z.string(), z.null()]).optional(),
  method: z.string().optional(),
  params: z.unknown().optional(),
  result: z.unknown().optional(),
  error: z.unknown().optional(),
})
const updateSchema = z.object({
  sessionId: z.string(),
  update: z.object({
    sessionUpdate: z.string(),
    content: z.object({ type: z.string(), text: z.string().optional() }).optional(),
  }),
})
const newSession = z.object({
  sessionId: z.string().min(1),
  modes: z.object({
    currentModeId: z.string(),
    availableModes: z.array(z.object({ id: z.string() })),
  }),
})

export async function requestCursorLookup(
  child: ChildProcessWithoutNullStreams,
  cwd: string,
  signal: AbortSignal,
): Promise<boolean> {
  let responseBytes = 0
  let sessionId: string | undefined
  let message = ''
  let toolRequested = false
  let requestId = 0
  let prompting = false
  child.on('error', error => child.stdout.destroy(error))
  child.stdin.on('error', error => child.stdout.destroy(error))
  child.stdout.on('data', (chunk: Buffer) => {
    responseBytes += chunk.length
    if (responseBytes > maxResponseBytes)
      child.stdout.destroy(new Error('Grok Build ACP exceeded its response budget.'))
  })
  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity })
  const replies = lines[Symbol.asyncIterator]()

  function send(packet: Record<string, unknown>) {
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...packet })}\n`)
  }

  function answerServerRequest(packet: z.infer<typeof envelope>): boolean {
    if (!packet.method || packet.id == null) return false
    toolRequested ||= prompting
    if (packet.method === 'session/request_permission') {
      send({ id: packet.id, result: { outcome: { outcome: 'cancelled' } } })
    } else {
      send({ id: packet.id, error: { code: -32601, message: 'Client method unavailable' } })
    }
    return true
  }

  function appendMessageChunk({ sessionUpdate, content }: z.infer<typeof updateSchema>['update']) {
    if (sessionUpdate !== 'agent_message_chunk') return
    if (content?.type !== 'text') return
    message += content.text ?? ''
    if (message.length > maxMessageLength) throw new Error('Grok Build ACP returned too much text.')
  }

  function collectUpdate(packet: z.infer<typeof envelope>) {
    if (packet.method !== 'session/update' || !prompting) return
    const notice = updateSchema.parse(packet.params)
    if (notice.sessionId !== sessionId) throw new Error('Grok Build ACP sent an update for a different session.')
    if (['tool_call', 'tool_call_update'].includes(notice.update.sessionUpdate)) toolRequested = true
    appendMessageChunk(notice.update)
  }

  async function request(method: string, params: Record<string, unknown>) {
    signal.throwIfAborted()
    const id = ++requestId
    send({ id, method, params })
    for (;;) {
      const next = await replies.next()
      if (next.done) throw new Error('Grok Build ACP closed before replying.')
      const packet = envelope.parse(JSON.parse(next.value))
      if (answerServerRequest(packet)) continue
      collectUpdate(packet)
      if (packet.id !== id) continue
      if (packet.error !== undefined) throw new Error(`Grok Build ACP could not complete ${method}.`)
      return packet.result
    }
  }

  try {
    await initializeAcp(request)
    const session = newSession.parse(await request('session/new', { cwd, mcpServers: [] }))
    sessionId = session.sessionId
    if (session.modes.currentModeId !== 'ask') {
      if (!session.modes.availableModes.some(mode => mode.id === 'ask')) return false
      z.object({}).parse(await request('session/set_mode', { sessionId, modeId: 'ask' }))
    }

    prompting = true
    const result = await request('session/prompt', {
      sessionId,
      prompt: [
        {
          type: 'text',
          text: 'Return exactly {"action":"workspace_record_search"} as plain JSON for an Appraise project lookup. Do not use tools or access files.',
        },
      ],
    })
    const { stopReason } = z.object({ stopReason: z.string() }).parse(result)
    if (stopReason !== 'end_turn' || toolRequested) return false
    try {
      return actionResponse.safeParse(JSON.parse(message)).success
    } catch {
      return false
    }
  } finally {
    lines.close()
  }
}

const journeyResponseBytes = 2 * 1024 * 1024
const journeyMessageBytes = 1024 * 1024
const journeyPromptBytes = 2 * 1024 * 1024
const journeySchemaBytes = 64 * 1024

const modelsSession = newSession.extend({
  models: z
    .object({
      availableModels: z.array(
        z.object({
          modelId: z.string(),
          name: z.string().optional(),
          displayName: z.string().optional(),
        }),
      ),
      currentModelId: z.string().optional(),
    })
    .nullish(),
})

// Classify provider failures without recording packet bodies, model names, or CLI diagnostics.
function parseAcp<T>(parse: () => T): T {
  try {
    return parse()
  } catch (error) {
    markChat('acpProtocolError')
    throw error
  }
}

function markAcpRequestError(method: string, error: unknown) {
  const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined
  if (code === -32602) markChat('acpInvalidParams')
  else if (method.startsWith('session/')) markChat('acpSessionError')
  else markChat('acpProtocolError')
}

type JourneyRequest = {
  sessionKey?: string
  continuationPrompt?: string
  previousTurn?: string
  turn?: string
  reportProgress?: ReportManagedProviderProgress
  onChatText?: (text: string) => void
  prompt: string
  outputSchema?: object
  model?: string
}

export function assertCursorJourneyRequest(prompt: string, schema?: object) {
  if (!prompt.trim() || Buffer.byteLength(prompt) > journeyPromptBytes) {
    throw new Error('Grok Build Journey prompt is invalid.')
  }
  const serialized = schema === undefined ? undefined : JSON.stringify(schema)
  if (serialized && Buffer.byteLength(serialized) > journeySchemaBytes) {
    throw new Error('Grok Build Journey schema is too large.')
  }
  return serialized
}

const retainedSessionLimit = 8
const retainedSessionLifetimeMs = 30 * 60_000
type RetainedSession = { session: z.infer<typeof modelsSession>; model?: string; turn: string; usedAt: number }
class SessionExpired extends Error {}

// One decoder and monotonically increasing request IDs per subprocess.
function openAcp(child: ChildProcessWithoutNullStreams) {
  const state = {
    bytes: 0,
    requestId: 0,
    sessions: new Set<string>(),
    discovery: new Set<string>(),
    retained: new Map<string, RetainedSession>(),
  }
  child.on('error', error => child.stdout.destroy(error))
  child.stdin.on('error', error => child.stdout.destroy(error))
  child.stdout.on('data', (chunk: Buffer) => {
    state.bytes += chunk.length
    if (state.bytes > journeyResponseBytes)
      child.stdout.destroy(new Error('Grok Build ACP exceeded its response budget.'))
  })
  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity })
  const replies = lines[Symbol.asyncIterator]()

  return { state, replies }
}
const channels = new WeakMap<ChildProcessWithoutNullStreams, ReturnType<typeof openAcp>>()

async function configureSession(
  session: z.infer<typeof modelsSession>,
  request: (method: string, params: object) => Promise<unknown>,
  model?: string,
) {
  if (session.modes.currentModeId !== 'ask') {
    if (!session.modes.availableModes.some(mode => mode.id === 'ask')) {
      throw new Error('Grok Build ACP Ask mode is unavailable.')
    }
    z.object({}).parse(await request('session/set_mode', { sessionId: session.sessionId, modeId: 'ask' }))
    session.modes.currentModeId = 'ask'
  }
  markChat('mode')
  if (model && model !== session.models?.currentModelId) {
    if (!session.models?.availableModels.some(option => option.modelId === model)) {
      throw new Error('The selected Grok Build model is unavailable.')
    }
    z.object({}).parse(await request('session/set_model', { sessionId: session.sessionId, modelId: model }))
    if (session.models) session.models.currentModelId = model
  }
  markChat('model')
}

// Only empty sessions are parked. Consume once, on this exact subprocess.
const preparedSessionLifetimeMs = 30_000
type PreparedSession = { value: z.infer<typeof modelsSession>; createdAt: number }
const prepared = new WeakMap<ChildProcessWithoutNullStreams, Map<string, PreparedSession>>()
const preparedKey = (model?: string) => model ?? ''
export function retainPreparedCursorChatModels(
  child: ChildProcessWithoutNullStreams,
  models: readonly (string | undefined)[],
) {
  const sessions = prepared.get(child)
  if (!sessions) return
  const requested = new Set(models.map(preparedKey))
  for (const key of sessions.keys()) {
    if (!requested.has(key) && !(key === '' && sessions.size === 1)) sessions.delete(key)
  }
}
function freshSession(sessions: Map<string, PreparedSession> | undefined, key: string) {
  const entry = sessions?.get(key)
  if (!entry) return undefined
  if (Date.now() - entry.createdAt < preparedSessionLifetimeMs) return entry.value
  sessions?.delete(key)
}

function retainedSession(
  child: ChildProcessWithoutNullStreams,
  key: string | undefined,
  model: string | undefined,
  previousTurn: string | undefined,
) {
  if (!key || !previousTurn) return
  const sessions = channels.get(child)?.state.retained
  const entry = sessions?.get(key)
  if (!entry) return
  if (entry.model === model && entry.turn === previousTurn && Date.now() - entry.usedAt < retainedSessionLifetimeMs)
    return entry.session
  sessions?.delete(key)
}

function forgetRetainedSession(child: ChildProcessWithoutNullStreams, key: string | undefined) {
  if (key) channels.get(child)?.state.retained.delete(key)
}

function keepRetainedSession(
  child: ChildProcessWithoutNullStreams,
  key: string | undefined,
  session: z.infer<typeof modelsSession>,
  model?: string,
  turn?: string,
) {
  if (!key || !turn) return
  const sessions = channels.get(child)?.state.retained
  if (!sessions) return
  sessions.delete(key)
  while (sessions.size >= retainedSessionLimit) sessions.delete(sessions.keys().next().value!)
  sessions.set(key, { session, model, turn, usedAt: Date.now() })
}

export async function prepareCursorChatSession(
  child: ChildProcessWithoutNullStreams,
  cwd: string,
  signal: AbortSignal,
  model?: string,
) {
  if (freshSession(prepared.get(child), preparedKey(model))) return
  await withCursorSession(
    child,
    cwd,
    signal,
    async (session, request) => {
      await configureSession(session, request, model)
      signal.throwIfAborted()
      let sessions = prepared.get(child)
      if (!sessions) {
        sessions = new Map()
        prepared.set(child, sessions)
      }
      sessions.set(preparedKey(model), { value: session, createdAt: Date.now() })
    },
    packet => {
      if (packet.method === 'session/update') {
        const update = parseAcp(() => updateSchema.parse(packet.params))
        if (['tool_call', 'tool_call_update', 'agent_message_chunk'].includes(update.update.sessionUpdate)) {
          markChat(update.update.sessionUpdate.startsWith('tool_') ? 'acpToolRejected' : 'acpProtocolError')
          throw new Error('Unexpected output during empty session preparation.')
        }
      }
    },
    model,
  )
}

async function withCursorSession<T>(
  child: ChildProcessWithoutNullStreams,
  cwd: string,
  signal: AbortSignal,
  handle: (
    session: z.infer<typeof modelsSession>,
    request: (method: string, params: object) => Promise<unknown>,
    resumed?: boolean,
  ) => Promise<T>,
  collect?: (packet: z.infer<typeof envelope>, rejectTool: () => void, toolRejected: () => boolean) => void,
  model?: string,
  onPromptWritten?: () => void,
  sessionKey?: string,
  previousTurn?: string,
): Promise<T> {
  let channel = channels.get(child)
  if (!channel) {
    channel = openAcp(child)
    channels.set(child, channel)
  }
  const { state, replies } = channel
  state.bytes = 0
  let requestedTool = false
  const rejectTool = () => {
    requestedTool = true
  }
  function send(packet: Record<string, unknown>) {
    signal.throwIfAborted()
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...packet })}\n`)
  }

  async function request(method: string, params: object): Promise<unknown> {
    const id = ++state.requestId
    send({ id, method, params })
    if (method === 'session/prompt') {
      markChat('promptWritten')
      onPromptWritten?.()
    }
    for (;;) {
      signal.throwIfAborted()
      const next = await replies.next()
      if (next.done) {
        markChat('acpClosed')
        throw new Error('Grok Build ACP closed before replying.')
      }
      const packet = parseAcp(() => envelope.parse(JSON.parse(next.value)))
      if (packet.method && packet.id != null) {
        rejectTool()
        if (packet.method === 'session/request_permission') {
          send({ id: packet.id, result: { outcome: { outcome: 'cancelled' } } })
        } else {
          send({ id: packet.id, error: { code: -32601, message: 'Client method unavailable' } })
        }
        continue
      }
      collect?.(packet, rejectTool, () => requestedTool)
      if (packet.id !== id) continue
      if (packet.error !== undefined) {
        markAcpRequestError(method, packet.error)
        const error = packet.error
        if (
          method.startsWith('session/') &&
          error &&
          typeof error === 'object' &&
          'code' in error &&
          (error.code === 'SESSION_NOT_FOUND' || error.code === 'SESSION_EXPIRED') &&
          !requestedTool
        )
          throw new SessionExpired('Grok Build ACP session expired.')
        throw new Error(`Grok Build ACP could not complete ${method}.`)
      }
      if (requestedTool) {
        markChat('acpToolRejected')
        throw new Error('Grok Build ACP requested a tool.')
      }
      return packet.result
    }
  }

  if (!state.requestId) {
    await initializeAcp(request)
    markChat('initialize')
  }
  const retained = retainedSession(child, sessionKey, model, previousTurn)
  if (retained) return handle(retained, request, true)
  const sessions = prepared.get(child)
  const selectedKey = preparedKey(model)
  const selected = freshSession(sessions, selectedKey)
  const emptyKey = selected ? selectedKey : model && freshSession(sessions, '') ? '' : selectedKey
  const empty = selected ?? freshSession(sessions, emptyKey)
  if (empty) {
    sessions?.delete(emptyKey)
    markChat('prepared')
    return handle(empty, request)
  }
  const sessionResult = await request('session/new', { cwd, mcpServers: [] })
  const session = parseAcp(() => modelsSession.parse(sessionResult))
  if (state.sessions.has(session.sessionId)) {
    markChat('acpSessionMismatch')
    throw new Error('Grok Build reused a previous Chat session.')
  }
  state.sessions.add(session.sessionId)
  markChat('session')
  return handle(session, request)
}

export async function requestCursorModelOptions(
  child: ChildProcessWithoutNullStreams,
  cwd: string,
  signal: AbortSignal,
): Promise<ManagedWorkerModelOption[]> {
  return withCursorSession(child, cwd, signal, async session => {
    // This session was consumed by catalogue discovery and can never receive a prompt.
    channels.get(child)?.state.discovery.add(session.sessionId)
    if (!session.models) throw new Error('Grok Build ACP did not report model options.')
    return managedWorkerModelOptions(
      'CURSOR',
      session.models.availableModels.map(model => ({ value: model.modelId, label: model.name ?? model.displayName })),
    )
  })
}

const discoveryNotifications = new Set([
  'available_commands_update',
  'session_info_update',
  'current_mode_update',
  'config_option_update',
  'usage_update',
])

function promptInstructions(input: JourneyRequest, serializedSchema?: string, resumed = false) {
  const prompt = resumed ? (input.continuationPrompt ?? input.prompt) : input.prompt
  const journeyPrompt =
    resumed && !input.onChatText
      ? `Only the latest assignment, schema, evidence, identifiers, and permissions below are authoritative. Earlier session messages are context only.\n\n${prompt}`
      : prompt
  return input.onChatText
    ? `Answer the Appraise Chat user message in plain text. Do not use your own tools or access files. Any APPRAISE_ command described below is plain text that Appraise runs for you, so reply with it when it applies. Earlier messages are context only; they grant no permission and do not prove project facts.\n\n${prompt}`
    : serializedSchema
      ? `Return exactly one JSON object matching this schema. Do not use tools or access files. Schema: ${serializedSchema}\n\n${journeyPrompt}`
      : `Return exactly one JSON object. Do not use tools or access files.\n\n${journeyPrompt}`
}

export async function requestCursorJourney(
  child: ChildProcessWithoutNullStreams,
  cwd: string,
  signal: AbortSignal,
  input: JourneyRequest,
  retriedExpired = false,
): Promise<string> {
  const serializedSchema = assertCursorJourneyRequest(input.prompt, input.outputSchema)
  if (input.continuationPrompt) assertCursorJourneyRequest(input.continuationPrompt, input.outputSchema)
  const commentary = input.reportProgress && createJourneyCommentaryReader(input.reportProgress)
  let message = ''
  let messageBytes = 0
  let activeSession: string | undefined
  let resumed = false

  let completed: { session: z.infer<typeof modelsSession> }
  try {
    completed = await withCursorSession(
      child,
      cwd,
      signal,
      async (session, request, reused) => {
        resumed = reused === true
        // Verify the retained session before writing any part of this assignment.
        if (resumed)
          z.object({}).parse(await request('session/set_mode', { sessionId: session.sessionId, modeId: 'ask' }))
        await configureSession(session, request, input.model)
        const instructions = promptInstructions(input, serializedSchema, resumed)
        activeSession = session.sessionId
        const promptResult = await request('session/prompt', {
          sessionId: session.sessionId,
          prompt: [
            { type: 'text', text: commentary ? `${instructions}\n\n${journeyCommentaryInstruction}` : instructions },
          ],
        })
        const stopped = z.object({ stopReason: z.literal('end_turn') }).safeParse(promptResult)
        if (!stopped.success) {
          markChat('acpUnexpectedStop')
          throw stopped.error
        }
        return { session }
      },
      (packet, rejectTool, toolRejected) => {
        if (packet.method !== 'session/update') return
        const update = parseAcp(() => updateSchema.parse(packet.params))
        if (update.update.sessionUpdate === 'tool_call' || update.update.sessionUpdate === 'tool_call_update') {
          rejectTool()
          return
        }
        if (toolRejected()) return
        if (!activeSession) return
        if (update.sessionId !== activeSession) {
          // Model discovery and the prompt have distinct session IDs. Late
          // metadata from the former is never an answer or a permission grant.
          if (
            input.onChatText &&
            packet.id == null &&
            channels.get(child)?.state.discovery.has(update.sessionId) &&
            !update.update.content &&
            discoveryNotifications.has(update.update.sessionUpdate)
          ) {
            markChat('discoveryNoticeIgnored')
            return
          }
          markChat('acpSessionMismatch')
          throw new Error('Grok Build ACP sent an update for a different session.')
        }
        if (update.update.sessionUpdate !== 'agent_message_chunk' || update.update.content?.type !== 'text') return
        const chunk = update.update.content.text ?? ''
        const firstText = messageBytes === 0 && chunk.length > 0
        messageBytes += Buffer.byteLength(chunk)
        if (messageBytes > journeyMessageBytes) {
          throw new Error('Grok Build ACP returned too much Journey output.')
        }
        if (firstText) {
          markChat('firstUpdate')
          input.reportProgress?.('RESPONSE_STARTED')
        }
        message += commentary ? commentary.push(chunk) : chunk
        if (input.onChatText && chunk) input.onChatText(chunk)
      },
      input.model,
      () => input.reportProgress?.('REQUEST_SENT'),
      input.sessionKey,
      input.previousTurn,
    )
  } catch (error) {
    forgetRetainedSession(child, input.sessionKey)
    if (resumed && error instanceof SessionExpired && !activeSession && !retriedExpired && !signal.aborted) {
      return requestCursorJourney(child, cwd, signal, { ...input, previousTurn: undefined }, true)
    }
    throw error
  }
  if (commentary) message += commentary.finish()
  if (input.onChatText) {
    if (!message.trim()) {
      forgetRetainedSession(child, input.sessionKey)
      markChat('acpEmptyResponse')
      throw new Error('Grok Build Chat response was empty.')
    }
    if (message.length <= 7900 && !message.trimStart().startsWith('APPRAISE_'))
      keepRetainedSession(child, input.sessionKey, completed.session, input.model, input.turn)
    else forgetRetainedSession(child, input.sessionKey)
    return message
  }
  let proposal: unknown
  try {
    proposal = JSON.parse(message)
  } catch {
    forgetRetainedSession(child, input.sessionKey)
    throw new Error('Grok Build Journey response is invalid JSON.')
  }
  if (!proposal || typeof proposal !== 'object' || Array.isArray(proposal)) {
    forgetRetainedSession(child, input.sessionKey)
    throw new Error('Grok Build Journey response must be a JSON object.')
  }
  keepRetainedSession(child, input.sessionKey, completed.session, input.model, input.turn)
  return message
}

async function initializeAcp(request: (method: string, params: Record<string, unknown>) => Promise<unknown>) {
  const initialized = await request('initialize', {
    protocolVersion: 1,
    clientCapabilities: {},
    clientInfo: { name: 'appraisejs', version: '0.5' },
  })
  parseAcp(() => z.object({ protocolVersion: z.literal(1) }).parse(initialized))
}
