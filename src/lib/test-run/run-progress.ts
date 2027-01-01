import type { TestRunResult, TestRunStatus } from '@prisma/client'
import { z } from 'zod'

const stepStates = ['RUNNING', 'PASSED', 'FAILED', 'SKIPPED', 'PENDING', 'UNDEFINED'] as const
export type RunStepState = (typeof stepStates)[number]
export type RunCaseState = 'RUNNING' | 'PASSED' | 'FAILED' | 'QUEUED' | 'CANCELLED' | 'NO_RESULT'

export type RunProgressStep = { index: number; label: string; state: RunStepState; error?: string }

export type RunProgress = {
  name: string
  status: TestRunStatus
  result: TestRunResult
  cases: Array<{ id: string; title: string; state: RunCaseState; currentStep?: string }>
  selected: {
    id: string
    title: string
    source: 'live' | 'report' | null
    totalSteps: number
    steps: RunProgressStep[]
  } | null
  permission?: RunPermissionRequest
  permissionTest?: string
}

/** A change a running test wants to send. It waits for a person's answer. */
export type RunPermissionRequest = {
  state: 'WAITING'
  requestId: string
  caseId: string
  control: string
  /** An order, a payment or a deletion. */
  hardToUndo: boolean
  method: string
  url: string
  body: string
  /** Managed fixture credential submission; the request body is intentionally not exposed. */
  protectedCredential?: true
  expiresAt: string
}

const identifier = z.string().min(1).max(256)
const runtimeStepEvent = z
  .object({
    event: z.literal('appraise.runtime.step/v1'),
    data: z.object({
      caseId: identifier,
      suiteId: identifier,
      attemptId: identifier,
      index: z.number().int().nonnegative(),
      total: z.number().int().positive().max(10_000),
      title: z.string().max(240),
      label: z.string().max(240),
      status: z.enum(stepStates),
    }),
  })
  .refine(event => event.data.index < event.data.total)

const permissionPrefix = '{"event":"appraise.runtime.permission/v1",'
const permissionEvent = z.object({
  data: z.discriminatedUnion('state', [
    z.object({
      state: z.literal('WAITING'),
      requestId: z.uuid(),
      caseId: identifier,
      control: z.string().max(1000),
      hardToUndo: z.boolean(),
      method: z.string().max(16),
      url: z.url({ protocol: /^https?$/ }).max(4096),
      body: z.string().max(4096),
      expiresAt: z.iso.datetime(),
    }),
    z.object({ state: z.enum(['ALLOWED', 'REFUSED', 'EXPIRED']), requestId: z.uuid() }),
  ]),
})

function parsePermission(line: string) {
  const text = line.trim()
  if (text.length > 32_768 || !text.startsWith(permissionPrefix)) return
  try {
    return permissionEvent.safeParse(JSON.parse(text)).data?.data
  } catch {
    return
  }
}

/** Whether one line of runner output is a test starting to wait for a person. */
export function isRunPermissionRequest(line: string) {
  return parsePermission(line)?.state === 'WAITING'
}

/** The oldest request still waiting. Later lines settle earlier ones, so read from the end. */
export function readRunPermission(lines: readonly string[], now = Date.now()): RunPermissionRequest | undefined {
  const settled = new Set<string>()
  let waiting: RunPermissionRequest | undefined
  for (let i = lines.length - 1; i >= 0; i--) {
    const event = parsePermission(lines[i])
    if (!event) continue
    if (event.state !== 'WAITING') settled.add(event.requestId)
    else if (!settled.has(event.requestId) && Date.parse(event.expiresAt) > now) {
      waiting = event
    }
  }
  return waiting
}

export type LiveRunProgressCase = {
  attemptId: string
  title: string
  totalSteps: number
  steps: Map<number, RunProgressStep>
}

export function runProgressCaseKey(caseId: string, suiteId: string | null) {
  return JSON.stringify([caseId, suiteId])
}

type StepObservation = z.infer<typeof runtimeStepEvent>['data']

function parseObservation(line: string) {
  const text = line.trim()
  if (text.length > 4096 || !text.startsWith('{"event":"appraise.runtime.step/v1",')) return
  try {
    return runtimeStepEvent.safeParse(JSON.parse(text)).data?.data
  } catch {
    // Truncated lines and older formats carry no step observation.
    return
  }
}

// The spawner owns one stdout array per process. Reuse validated events only
// while their exact source lines remain in the current observation window.
const observations = new WeakMap<readonly string[], Map<number, { line: string; event: StepObservation }>>()

/** Observations only. Only the run record and its report can settle the final result. */
export function readLiveRunProgress(lines: readonly string[]) {
  const cases = new Map<string, LiveRunProgressCase>()
  const previousEvents = observations.get(lines)
  const events = new Map<number, { line: string; event: StepObservation }>()
  for (let i = Math.max(0, lines.length - 16_384); i < lines.length; i++) {
    const line = lines[i]
    const cached = previousEvents?.get(i)
    const event = cached?.line === line ? cached.event : parseObservation(line)
    if (!event) continue
    events.set(i, { line, event })
    const { caseId, suiteId, attemptId, index, total, title, label, status } = event
    const key = runProgressCaseKey(caseId, suiteId)
    const previous = cases.get(key)
    const current =
      previous?.attemptId === attemptId ? previous : { attemptId, title, totalSteps: total, steps: new Map() }
    current.steps.set(index, { index, label, state: status })
    cases.set(key, current)
  }
  observations.set(lines, events)
  return cases
}
