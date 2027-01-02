import { z } from 'zod'
import { ServiceError } from '@/services/shared/errors'

const settings = 'Settings → AI providers'

// OpenAI's own message is never kept: it can quote keys, account names or the request itself.
// Only a recognized code, or an identifier in one of these shapes, can reach the screen or a log.
const identifier = z.string().max(64)
const safeCode = identifier.regex(/^[a-z]+(?:_[a-z]+)+$/)
const safeParameter = identifier.regex(/^[a-z]+(?:_[a-z]+)*(?:\.[a-z]+(?:_[a-z]+)*|\[\d{1,4}\])*$/)
const namedParameter = /^(?:Unsupported|Unknown|Invalid) parameter: ['"`]?([a-z_.[\]\d]+?)['"`]?(?:[.\s]|$)/

const error = z.object({
  code: z.unknown().optional(),
  type: z.unknown().optional(),
  param: z.unknown().optional(),
  message: z.unknown().optional(),
})
// HTTP and WebSocket errors nest the fields, documented SSE errors do not, and a failed response carries its own.
const payload = z.object({
  error: error.nullish(),
  status: z.number().optional(),
  response: z
    .object({ error: error.nullish(), incomplete_details: z.object({ reason: z.unknown() }).nullish() })
    .optional(),
})

const reasons = {
  signIn: `ChatGPT didn’t accept the saved sign-in. Check the connection in ${settings}.`,
  restricted: `ChatGPT plan usage isn’t allowed for this account or workspace. Check the account in ${settings}.`,
  usageLimit: 'ChatGPT’s usage limit for this account was reached. Check ChatGPT Settings → Usage.',
  rateLimit: 'ChatGPT is limiting requests right now. Wait before trying again, or check ChatGPT Settings → Usage.',
  model: 'ChatGPT can’t use the selected model for this request. Choose another model.',
  tooLong: 'This request is too long for the selected model. Shorten it or choose another model.',
  policy: 'OpenAI’s content policy blocked this request. Reword it before trying again.',
  incomplete: 'ChatGPT reached its output limit before it finished. Ask for something smaller.',
  unavailable: 'ChatGPT is temporarily unavailable or overloaded. Try again in a few minutes.',
  timeout: 'ChatGPT didn’t finish within the time limit. The outcome is unknown.',
  unreachable: 'Appraise couldn’t reach ChatGPT. Check your internet connection, VPN or proxy.',
  expired: 'The earlier ChatGPT session has expired. Send a new request to start another.',
  closed: 'ChatGPT did not confirm a reply before the connection closed. The outcome is unknown.',
}
type Reason = keyof typeof reasons

const codes = new Map<string, Reason>([
  ['subscription_sharing_invalid_user', 'signIn'],
  ['invalid_api_key', 'signIn'],
  ['token_expired', 'signIn'],
  ['subscription_sharing_user_not_eligible', 'restricted'],
  ['subscription_sharing_route_not_supported', 'restricted'],
  ['chatpass_v2_scope_not_authorized', 'restricted'],
  ['chatpass_v2_invalid_authorization_context', 'restricted'],
  ['subscription_sharing_usage_limit_exceeded', 'usageLimit'],
  ['insufficient_quota', 'usageLimit'],
  ['credit_balance_exhausted', 'usageLimit'],
  ['rate_limit_exceeded', 'rateLimit'],
  ['slow_down', 'rateLimit'],
  ['model_not_found', 'model'],
  ['context_length_exceeded', 'tooLong'],
  ['content_policy_violation', 'policy'],
  ['misalignment_policy_violation', 'policy'],
  ['content_filter', 'policy'],
  ['max_output_tokens', 'incomplete'],
  ['subscription_sharing_usage_unavailable', 'unavailable'],
  ['subscription_sharing_user_unavailable', 'unavailable'],
  ['previous_response_not_found', 'expired'],
  ['websocket_connection_limit_reached', 'expired'],
  ['server_error', 'unavailable'],
  ['server_is_overloaded', 'unavailable'],
])

function reasonForStatus(status: number | undefined): Reason | undefined {
  if (status === 401) return 'signIn'
  if (status === 403) return 'restricted'
  if (status === 404) return 'model'
  if (status === 408) return 'timeout'
  if (status === 429) return 'rateLimit'
  if (status !== undefined && status >= 500) return 'unavailable'
}

/** An expected provider failure. Its message is written by Appraise and is safe to show and save. */
export class ChatGptRequestError extends ServiceError {
  constructor(
    message: string,
    /** OpenAI answered with a client error, so it did not run the request. */
    readonly refused = false,
    /** The request is over and no reply will follow, so sending it again cannot create a second result. */
    readonly ended = refused,
  ) {
    super(message, 'CONFLICT')
    this.name = 'ChatGptRequestError'
  }
}

export function chatGptRequestError(reason: Reason) {
  return new ChatGptRequestError(reasons[reason])
}

function readDetails(value: unknown) {
  const body = payload.safeParse(value).data
  const details = body?.response?.error ?? body?.error ?? error.safeParse(value).data
  return { ...details, code: body?.response?.incomplete_details?.reason ?? details?.code }
}

function knownReason(details: ReturnType<typeof readDetails>, status: number | undefined) {
  for (const code of [details.code, details.type]) {
    const reason = typeof code === 'string' && codes.get(code)
    if (reason) return reason
  }
  return reasonForStatus(status)
}

function rejectedParameter({ param, message }: ReturnType<typeof readDetails>) {
  const named = typeof message === 'string' ? namedParameter.exec(message)?.[1] : undefined
  return safeParameter.safeParse(param ?? named).data
}

function describe(value: unknown, status: number | undefined) {
  const details = readDetails(value)
  const reason = knownReason(details, status)
  if (reason) return reasons[reason]
  const advice = 'Choose another model or update Appraise.'
  const parameter = rejectedParameter(details)
  if (parameter)
    return `OpenAI rejected a setting that Appraise sent: ${parameter}. Your account isn’t the cause. ${advice}`
  const code = safeCode.safeParse(details.code).data
  return code
    ? `OpenAI rejected this request with the code ${code}. ${advice}`
    : `OpenAI rejected this request without a reason that Appraise can show. ${advice}`
}

/** Read an error, response.failed or response.incomplete event. */
export function chatGptEventError(event: unknown) {
  const status = payload.safeParse(event).data?.status
  const refused = status !== undefined && status >= 400 && status < 500
  return new ChatGptRequestError(describe(event, status), refused, true)
}

const maxErrorBytes = 64 * 1024

async function errorBody(response: Response): Promise<unknown> {
  const reader = response.body?.getReader()
  if (!reader) return
  const chunks: Uint8Array[] = []
  let bytes = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) return JSON.parse(Buffer.concat(chunks).toString('utf8'))
      bytes += value.byteLength
      if (bytes > maxErrorBytes) return
      chunks.push(value)
    }
  } catch {
    // The HTTP status still identifies the failure.
  } finally {
    await reader.cancel().catch(() => undefined)
  }
}

export async function chatGptResponseError(response: Response) {
  const { status } = response
  const body = await errorBody(response)
  const refused = status >= 400 && status < 500 && status !== 408
  // A gateway can return JSON while the upstream request is still running.
  // Only an identified provider refusal proves non-execution on a 5xx.
  const overloaded = status === 503 && payload.safeParse(body).data?.error?.code === 'server_is_overloaded'
  return new ChatGptRequestError(describe(body, status), refused, refused || overloaded)
}

// These happen before any part of the request can leave this computer.
const notConnected = z.object({
  code: z.enum(['ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED', 'ENETUNREACH', 'EHOSTUNREACH', 'UND_ERR_CONNECT_TIMEOUT']),
})

/** Name a failure raised by the transport itself. Anything else stays private and unclassified. */
export function asChatGptRequestError(cause: unknown) {
  if (cause instanceof ChatGptRequestError) return cause
  if (cause instanceof Error && cause.name === 'TimeoutError') return chatGptRequestError('timeout')
  if (cause instanceof TypeError && cause.message === 'fetch failed')
    return new ChatGptRequestError(reasons.unreachable, false, notConnected.safeParse(cause.cause).success)
}
