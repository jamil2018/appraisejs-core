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

type JourneyRequest = {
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

async function withCursorSession<T>(
  child: ChildProcessWithoutNullStreams,
  cwd: string,
  signal: AbortSignal,
  handle: (
    session: z.infer<typeof modelsSession>,
    request: (method: string, params: object) => Promise<unknown>,
  ) => Promise<T>,
  collect?: (packet: z.infer<typeof envelope>, rejectTool: () => void, toolRejected: () => boolean) => void,
): Promise<T> {
  let receivedBytes = 0
  let requestId = 0
  let requestedTool = false
  const rejectTool = () => {
    requestedTool = true
  }
  child.on('error', error => child.stdout.destroy(error))
  child.stdin.on('error', error => child.stdout.destroy(error))
  child.stdout.on('data', (chunk: Buffer) => {
    receivedBytes += chunk.length
    if (receivedBytes > journeyResponseBytes)
      child.stdout.destroy(new Error('Grok Build ACP exceeded its response budget.'))
  })
  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity })
  const replies = lines[Symbol.asyncIterator]()

  function send(packet: Record<string, unknown>) {
    signal.throwIfAborted()
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...packet })}\n`)
  }

  async function request(method: string, params: object): Promise<unknown> {
    const id = ++requestId
    send({ id, method, params })
    if (method === 'session/prompt') markChat('promptWritten')
    for (;;) {
      signal.throwIfAborted()
      const next = await replies.next()
      if (next.done) throw new Error('Grok Build ACP closed before replying.')
      const packet = envelope.parse(JSON.parse(next.value))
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
      if (packet.error !== undefined) throw new Error(`Grok Build ACP could not complete ${method}.`)
      if (requestedTool) throw new Error('Grok Build ACP requested a tool.')
      return packet.result
    }
  }

  try {
    await initializeAcp(request)
    markChat('initialize')
    const session = modelsSession.parse(await request('session/new', { cwd, mcpServers: [] }))
    markChat('session')
    return await handle(session, request)
  } finally {
    lines.close()
  }
}

export async function requestCursorModelOptions(
  child: ChildProcessWithoutNullStreams,
  cwd: string,
  signal: AbortSignal,
): Promise<ManagedWorkerModelOption[]> {
  return withCursorSession(child, cwd, signal, async session => {
    if (!session.models) throw new Error('Grok Build ACP did not report model options.')
    return managedWorkerModelOptions(
      'CURSOR',
      session.models.availableModels.map(model => ({ value: model.modelId, label: model.name ?? model.displayName })),
    )
  })
}

function promptInstructions(input: JourneyRequest, serializedSchema?: string) {
  return input.onChatText
    ? `Answer the Appraise Chat user message in plain text. Do not use tools or access files.\n\n${input.prompt}`
    : serializedSchema
      ? `Return exactly one JSON object matching this schema. Do not use tools or access files. Schema: ${serializedSchema}\n\n${input.prompt}`
      : `Return exactly one JSON object. Do not use tools or access files.\n\n${input.prompt}`
}

export async function requestCursorJourney(
  child: ChildProcessWithoutNullStreams,
  cwd: string,
  signal: AbortSignal,
  input: JourneyRequest,
): Promise<string> {
  const serializedSchema = assertCursorJourneyRequest(input.prompt, input.outputSchema)
  const commentary = input.reportProgress && createJourneyCommentaryReader(input.reportProgress)
  let message = ''
  let messageBytes = 0
  let activeSession: string | undefined

  const result = await withCursorSession(
    child,
    cwd,
    signal,
    async (session, request) => {
      if (session.modes.currentModeId !== 'ask') {
        if (!session.modes.availableModes.some(mode => mode.id === 'ask')) {
          throw new Error('Grok Build ACP Ask mode is unavailable.')
        }
        z.object({}).parse(await request('session/set_mode', { sessionId: session.sessionId, modeId: 'ask' }))
      }
      markChat('mode')
      if (input.model && input.model !== session.models?.currentModelId) {
        if (!session.models?.availableModels.some(model => model.modelId === input.model)) {
          throw new Error('The selected Grok Build model is unavailable.')
        }
        z.object({}).parse(await request('session/set_model', { sessionId: session.sessionId, modelId: input.model }))
      }
      markChat('model')
      const instructions = promptInstructions(input, serializedSchema)
      activeSession = session.sessionId
      return z.object({ stopReason: z.literal('end_turn') }).parse(
        await request('session/prompt', {
          sessionId: session.sessionId,
          prompt: [
            { type: 'text', text: commentary ? `${instructions}\n\n${journeyCommentaryInstruction}` : instructions },
          ],
        }),
      )
    },
    (packet, rejectTool, toolRejected) => {
      if (packet.method !== 'session/update') return
      const update = updateSchema.parse(packet.params)
      if (update.update.sessionUpdate === 'tool_call' || update.update.sessionUpdate === 'tool_call_update') {
        rejectTool()
        return
      }
      if (toolRejected()) return
      if (!activeSession) return
      if (update.sessionId !== activeSession) throw new Error('Grok Build ACP sent an update for a different session.')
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
  )
  void result
  if (commentary) message += commentary.finish()
  if (input.onChatText) {
    if (!message.trim()) throw new Error('Grok Build Chat response was empty.')
    return message
  }
  let proposal: unknown
  try {
    proposal = JSON.parse(message)
  } catch {
    throw new Error('Grok Build Journey response is invalid JSON.')
  }
  if (!proposal || typeof proposal !== 'object' || Array.isArray(proposal)) {
    throw new Error('Grok Build Journey response must be a JSON object.')
  }
  return message
}

async function initializeAcp(request: (method: string, params: Record<string, unknown>) => Promise<unknown>) {
  const initialized = await request('initialize', {
    protocolVersion: 1,
    clientCapabilities: {},
    clientInfo: { name: 'appraisejs', version: '0.5' },
  })
  z.object({ protocolVersion: z.literal(1) }).parse(initialized)
}
