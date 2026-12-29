import { z } from 'zod'
import { maxToolArguments } from './chat-catalogue'
import { markChat, recordChatUsage } from './chat-reply-progress'

import { chatReplyModels } from '@/lib/conversation/reply-selection-models'
import type { WorkspaceRequest } from '@/lib/conversation/workspace-request'

import { readChatGptStreamEvent } from './chatgpt-read-stream'
import {
  ChatGptRequestError,
  chatGptEventError,
  chatGptRequestError,
  chatGptResponseError,
} from '../provider-connection/chatgpt-request-error'
import type { ConversationLookupProvider } from './conversation-read-service'

const endpoint = 'https://api.openai.com/v1/responses'
const modelsEndpoint = 'https://api.openai.com/v1/models'
const toolName = 'workspace_record_search'
export const chatGptToolNamespace = 'appraise'
// The account catalog includes full model metadata, even though lookup uses only the visible slugs.
const maxCatalogBytes = 4 * 1024 * 1024
const maxStreamBytes = 256 * 1024
const supportedModels = chatReplyModels.map(model => model.value)
const modelCatalog = z.union([
  z
    .object({ models: z.array(z.object({ slug: z.string(), visibility: z.string() })) })
    .transform(({ models }) => models.filter(model => model.visibility === 'list').map(model => model.slug)),
  z
    .object({ models: z.never().optional(), data: z.array(z.object({ id: z.string() })) })
    .transform(({ data }) => data.map(model => model.id)),
])

const terminalEvent = z.object({
  type: z.enum(['response.completed', 'response.failed', 'response.incomplete']),
  response: z.object({ id: z.string().min(1).max(256), status: z.string(), output: z.array(z.unknown()).optional() }),
})

export const chatGptFunctionCall = z.object({
  type: z.literal('function_call'),
  call_id: z.string().min(1).max(256),
  id: z.string().min(1).max(256).optional(),
  name: z.string().min(1).max(64),
  namespace: z.literal(chatGptToolNamespace).optional(),
  status: z.literal('completed').optional(),
  arguments: z.string().max(maxToolArguments),
})
const toolCall = chatGptFunctionCall.extend({ name: z.literal(toolName), arguments: z.string().max(64) })

function inferenceRequest({ kind, query }: WorkspaceRequest, model: string) {
  return {
    model,
    store: false,
    stream: true,
    parallel_tool_calls: false,
    instructions:
      'Call appraise.workspace_record_search once with an empty JSON object. Appraise has bound the requested kind and title query.',
    input: [{ role: 'user', content: JSON.stringify({ kind, query }) }],
    tool_choice: 'required',
    tools: [
      {
        type: 'namespace',
        name: chatGptToolNamespace,
        description: 'Read the requested project records.',
        tools: [
          {
            type: 'function',
            name: toolName,
            description: 'Find Appraise records within the preselected project.',
            strict: true,
            parameters: { type: 'object', properties: {}, additionalProperties: false, required: [] },
          },
        ],
      },
    ],
  }
}

export async function readListedChatGptModels(transport: typeof fetch, authorization: string, signal: AbortSignal) {
  const response = await transport(modelsEndpoint, {
    headers: { Authorization: authorization, Accept: 'application/json' },
    redirect: 'error',
    signal,
  })
  if (!response.ok) throw await chatGptResponseError(response)
  if (!response.body) return undefined
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let bytes = 0
  try {
    for (;;) {
      const chunk = await reader.read()
      if (chunk.done) break
      bytes += chunk.value.byteLength
      if (bytes > maxCatalogBytes) return undefined
      chunks.push(chunk.value)
    }
    const catalog = modelCatalog.parse(JSON.parse(Buffer.concat(chunks).toString('utf8')))
    return new Set(catalog)
  } finally {
    await reader.cancel().catch(() => undefined)
  }
}

export async function readListedChatGptLookupModel(
  transport: typeof fetch,
  authorization: string,
  signal: AbortSignal,
  candidates: readonly string[] = supportedModels,
) {
  const listed = await readListedChatGptModels(transport, authorization, signal)
  return candidates.find(model => listed?.has(model))
}

const errorEvent = z.object({ type: z.literal('error') })
const textDeltaEvent = z.object({ type: z.literal('response.output_text.delta'), delta: z.string() })

async function readTerminal(body: ReadableStream<Uint8Array>, limit: number, onDelta?: (delta: string) => void) {
  const reader = body.getReader()
  const decode = new TextDecoder('utf-8', { fatal: true })
  let buffered = ''
  let bytes = 0
  let terminalSeen = false
  let firstBodyChunk = true
  let firstStreamFrame = true
  try {
    for (;;) {
      const chunk = await reader.read()
      if (chunk.done) throw chatGptRequestError('closed')
      if (firstBodyChunk) {
        firstBodyChunk = false
        markChat('firstBodyChunk')
      }
      bytes += chunk.value.byteLength
      if (bytes > limit) throw new Error('Provider reply exceeded the read limit.')
      buffered += decode.decode(chunk.value, { stream: true })
      const frames = buffered.split(/\r?\n\r?\n/)
      buffered = frames.pop() ?? ''
      for (const frame of frames) {
        if (firstStreamFrame) {
          firstStreamFrame = false
          markChat('firstStreamFrame')
        }
        const event = readChatGptStreamEvent(frame)
        if (errorEvent.safeParse(event).success) throw chatGptEventError(event)
        const terminal = terminalEvent.safeParse(event)
        if (terminal.success) {
          terminalSeen = true
          const receipt = z.object({ response: z.object({ usage: z.unknown().optional() }) }).safeParse(event)
          if (receipt.success) recordChatUsage('chatgpt', receipt.data.response.usage)
          if (terminal.data.type !== 'response.completed') throw chatGptEventError(event)
          return terminal.data
        }
        const delta = textDeltaEvent.safeParse(event)
        if (delta.success && delta.data.delta) {
          markChat('firstProviderText')
          onDelta?.(delta.data.delta)
        }
      }
    }
  } finally {
    const cleanup = reader.cancel().catch(() => undefined)
    // The complete terminal frame is authoritative. Releasing the transport
    // can continue while Chat validates that frame and publishes its answer.
    if (!terminalSeen) await cleanup
  }
}

function isExpectedOutput(output: unknown[] | undefined) {
  if (!output) return false
  const callable = output.filter(item => {
    const result = z.object({ type: z.enum(['message', 'reasoning']) }).safeParse(item)
    return !result.success
  })
  if (callable.length !== 1) return false
  const parsed = toolCall.safeParse(callable[0])
  if (!parsed.success) return false
  try {
    return z.object({}).strict().safeParse(JSON.parse(parsed.data.arguments)).success
  } catch {
    return false
  }
}

export async function readChatGptResponseTerminal(
  response: Response,
  limit = maxStreamBytes,
  onDelta?: (delta: string) => void,
) {
  if (!response.ok) throw await chatGptResponseError(response)
  const mediaType = response.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase()
  // The plan-usage endpoint can omit Content-Type. The parser still requires a valid terminal event.
  if (!response.body || (mediaType !== undefined && mediaType !== 'text/event-stream')) {
    throw new Error('Provider did not return an event stream.')
  }
  return readTerminal(response.body, limit, onDelta)
}

function confirmsRead(event: z.output<typeof terminalEvent> | undefined) {
  return (
    event?.type === 'response.completed' &&
    event.response.status === 'completed' &&
    isExpectedOutput(event.response.output)
  )
}

/** A single function request. Appraise renders its local result and sends no records back to the model. */
export function createChatGptReadProvider(
  readAccessToken: (held?: string) => Promise<string | undefined>,
  transport = fetch,
): ConversationLookupProvider {
  return async ({ query, lookup, signal }) => {
    const accessToken = await readAccessToken().catch(() => undefined)
    if (!accessToken || signal.aborted) return 'failed'
    const authorization = `Bearer ${accessToken}`
    const model = await readListedChatGptLookupModel(transport, authorization, signal).catch(() => undefined)
    if (!model || signal.aborted) return 'failed'
    if ((await readAccessToken(accessToken).catch(() => undefined)) !== accessToken || signal.aborted) return 'failed'
    const response = await transport(endpoint, {
      method: 'POST',
      headers: {
        Authorization: authorization,
        'Content-Type': 'application/json',
        Accept: 'text/event-stream',
      },
      body: JSON.stringify(inferenceRequest(query, model)),
      redirect: 'error',
      signal,
    })
    const terminal = await readChatGptResponseTerminal(response).catch((error: unknown) => {
      if (error instanceof ChatGptRequestError && error.refused) return undefined
      throw error
    })
    if (!confirmsRead(terminal)) return 'failed'
    signal.throwIfAborted()
    await lookup()
    return 'completed'
  }
}
