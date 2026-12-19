import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, mkdir, open } from 'node:fs/promises'
import { join } from 'node:path'
import { ZodError } from 'zod'
import { ServiceError } from '@/services/shared/errors'

const events = [
  'design.cache',
  'design.verified',
  'design.question',
  'design.finding',
  'design.answer',
  'design.operation',
  'design.failed',
  'continuation.started',
  'continuation.paused',
  'continuation.limit',
  'continuation.failed',
  'queue.waiting',
  'queue.resumed',
  'queue.failed',
  'role.started',
  'role.returned',
  'role.paused',
  'role.failed',
  'worker.reserved',
  'worker.released',
  'worker.retained',
  'worker.failed',
  'dispatch.started',
  'dispatch.progress',
  'dispatch.pending',
  'dispatch.returned',
  'dispatch.failed',
  'dispatch.timeout',
  'dispatch.cleanup',
  'validation.started',
  'validation.accepted',
  'validation.rejected',
  'validation.retry',
  'validation.failed',
] as const

const roles = [
  'DISCOVERY_CAPTURE',
  'REQUIREMENT_ANALYZER',
  'SCOUT',
  'RESOURCE_EXPLORER',
  'SCENARIO_COVERAGE_REPAIR',
  'TEST_SCENARIO_DESIGNER',
  'AUTOMATOR',
  'EXPLORE_PREPARATION_RECOVERY',
  'TRIAGER',
  'VERIFIED_AUTOMATION_REPAIR',
]
const stages = [
  'RESERVATION',
  'PAGE_EVIDENCE',
  'NATIVE_SEND',
  'OUTPUT_VALIDATION',
  'CONTRACT_PREFLIGHT',
  'SEMANTIC_VALIDATION',
  'CANONICAL_SUBMISSION',
  'REVIEW_PUBLICATION',
  'VERIFYING_ACCOUNT',
  'RUNTIME_STARTING',
  'RUNTIME_REUSED',
  'SENDING_REQUEST',
  'REQUEST_SENT',
  'TURN_STARTED',
  'RESPONSE_STARTED',
]
const reasons = [
  'HIT',
  'MISS',
  'STALE',
  'SHARED',
  'VERIFIED',
  'UNRESOLVED',
  'MISMATCH',
  'PERMISSION',
  'UNKNOWN',
  'DESIGN_WAITING',
  'ACTIVE',
  'RECONCILIATION',
  'CAPACITY',
  'INACTIVE',
  'STALE_STATE',
  'BLOCKERS',
  'QUESTIONS',
  'PROVIDER_DISABLED',
  'SESSION',
  'NO_ELIGIBLE_WORK',
  'INSPECTING',
  'RECOVERY_REQUIRED',
  'MANUAL_REQUIRED',
]
const issueCodes = [
  'RESOURCE_INDEX',
  'REQUIREMENT_INDEX',
  'DUPLICATE_PAIR',
  'DESTINATION',
  'OWNERSHIP',
  'PINNED_OPERATION',
  'COVERAGE',
  'INVALID_SHAPE',
]
const providers = ['CHATGPT', 'CLAUDE_CODE', 'CURSOR', 'CODEX']

type Context = {
  journeyId: string
  attemptId?: string
  role?: string
  provider?: string
  stage?: string
  reason?: string
  elapsedMs?: number
  issueCode?: string
  issueCount?: number
  error?: unknown
}

function digest(id: string) {
  return createHash('sha256').update(id).digest('hex').slice(0, 16)
}

function count(value?: number) {
  return value !== undefined && Number.isSafeInteger(value) && value >= 0 ? value : undefined
}

function category(error: unknown) {
  if (error instanceof ServiceError)
    return (
      ['NOT_FOUND', 'VALIDATION', 'UNAUTHORIZED', 'CONFLICT', 'INTERNAL'].find(code => code === error.code) ??
      'UNEXPECTED'
    )
  if (error instanceof ZodError) return 'SCHEMA'
  if (error instanceof SyntaxError) return 'SYNTAX'
  return 'UNEXPECTED'
}

// Best effort only. Bound memory as well as disk when the server's filesystem is slow.
let pending = Promise.resolve()
let queued = 0
async function appendLine(directory: string, line: string) {
  if (!constants.O_NOFOLLOW || !process.getuid) return
  await mkdir(directory, { recursive: true, mode: 0o700 })
  const parent = await lstat(directory)
  if (!parent.isDirectory() || parent.uid !== process.getuid() || (parent.mode & 0o022) !== 0) return
  const flags =
    constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT | constants.O_NOFOLLOW | constants.O_NONBLOCK
  const handle = await open(join(directory, 'journey.jsonl'), flags, 0o600)
  try {
    const file = await handle.stat()
    if (!file.isFile() || file.uid !== parent.uid || file.nlink !== 1 || (file.mode & 0o077) !== 0) return
    if (file.size + Buffer.byteLength(line) > 2 * 1024 * 1024) await handle.truncate(0)
    await handle.writeFile(line)
  } finally {
    await handle.close()
  }
}

function persist(line: string) {
  if (queued >= 128 || process.env.NODE_ENV === 'test') return
  const directory = join(/* turbopackIgnore: true */ process.cwd(), '.appraisejs')
  queued++
  pending = pending
    .then(() => appendLine(directory, line + '\n'))
    .catch(() => undefined)
    .finally(() => {
      queued--
    })
}

/** Never serialize the caller's object, message, stack, issue paths or arbitrary error codes. */
export function logManagedJourney(event: (typeof events)[number], context: Context) {
  try {
    const failure = event === 'continuation.failed' || event === 'queue.failed'
    const debug = process.env.APPRAISE_JOURNEY_DEBUG === 'true'
    if (!events.includes(event)) return
    if (
      !debug &&
      !event.endsWith('.failed') &&
      !['dispatch.pending', 'dispatch.timeout', 'worker.retained', 'validation.rejected'].includes(event)
    )
      return
    const { journeyId, attemptId, role, provider, stage, reason, elapsedMs, issueCount, error } = context
    const line = JSON.stringify({
      source: 'appraise.journey',
      time: new Date().toISOString(),
      event,
      journey: digest(journeyId),
      attempt: attemptId ? digest(attemptId) : undefined,
      role: roles.find(value => value === role),
      provider: providers.find(value => value === provider),
      stage: stages.find(value => value === stage),
      reason: reasons.find(value => value === reason),
      elapsedMs: count(elapsedMs),
      issueCode: issueCodes.find(value => value === context.issueCode),
      issueCount: count(issueCount ?? (error instanceof ZodError ? error.issues.length : undefined)),
      code: error === undefined ? undefined : category(error),
    })
    persist(line)
    if (failure) console.error(line)
    else if (debug) console.info(line)
    return pending
  } catch {
    // Diagnostics must never interrupt a reservation, dispatch, or cleanup.
  }
}
