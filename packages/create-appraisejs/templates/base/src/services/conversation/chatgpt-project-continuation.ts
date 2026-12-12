import { z } from 'zod'

import { canonicalContractJson } from '@/lib/catalog-contracts'
import type { ConversationRecord } from '@/lib/conversation/workspace-records'

import { chatGptFunctionCall, readChatGptResponseTerminal } from './chatgpt-read-provider'
import type { ProjectChatTools } from './project-chat-tools'

export const projectChatToolLimit = 4
export const projectChatDeadlineMs = 45_000
const maxRecords = 8
const maxObservationLength = 1_800

const message = z.object({
  type: z.literal('message'),
  role: z.literal('assistant'),
  content: z.array(z.object({ type: z.literal('output_text'), text: z.string() })),
})
const reasoning = z.object({ type: z.literal('reasoning') })
const encryptedReasoning = reasoning.extend({
  id: z.string().min(1).max(256),
  encrypted_content: z.string().min(1),
})
const interrupted = 'Appraise stopped checking tools before the turn finished.'
const permission = 'Review the Appraise card to continue.'

export function terminalOutput(event: Awaited<ReturnType<typeof readChatGptResponseTerminal>>) {
  return event?.type === 'response.completed' && event.response.status === 'completed'
    ? (event.response.output ?? [])
    : undefined
}

export function replyText(output: unknown[]) {
  const parsed = z
    .array(message)
    .min(1)
    .safeParse(output.filter(item => !reasoning.safeParse(item).success))
  return parsed.success
    ? parsed.data
        .flatMap(item => item.content.map(part => part.text))
        .join('\n')
        .trim()
    : ''
}

/** Bound local reads as well as transport. A late read may finish, but cannot start another tool or publish UI. */
function untilAborted<T>(signal: AbortSignal, work: () => Promise<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason)
    const abort = () => reject(signal.reason)
    signal.addEventListener('abort', abort, { once: true })
    Promise.resolve()
      .then(() => {
        signal.throwIfAborted()
        return work()
      })
      .then(resolve, reject)
      .finally(() => signal.removeEventListener('abort', abort))
  })
}

function recordKey(record: ConversationRecord) {
  return JSON.stringify([record.kind, record.id, record.destination, record.reportStepId, record.stepReference])
}

export async function settleProjectChat(
  firstOutput: unknown[],
  input: Array<{ role: string; content: string }>,
  projectTools: ProjectChatTools,
  accountIsCurrent: () => Promise<boolean>,
  signal: AbortSignal,
  requestContinuation: (input: unknown[], allowTools: boolean) => Promise<unknown[] | undefined>,
  onObserved?: (text: string) => void,
) {
  const history: unknown[] = [...input]
  const observations: string[] = []
  const records = new Map<string, ConversationRecord>()
  const calls = new Set<string>()
  const operations = new Set<string>()
  let reviewRecords: ConversationRecord[] = []
  const settle = (note?: string) => {
    const reviewKeys = new Set(reviewRecords.map(recordKey))
    const collected = [...records.entries()].filter(([key]) => !reviewKeys.has(key)).map(([, value]) => value)
    return {
      status: 'grounded' as const,
      text: [...observations, ...(note ? [note] : [])].join('\n\n'),
      records: [...collected.slice(0, maxRecords - reviewRecords.length), ...reviewRecords],
    }
  }

  type ToolExecution = Awaited<ReturnType<ProjectChatTools['execute']>>
  let output: unknown[] | undefined = firstOutput
  try {
    for (;;) {
      signal.throwIfAborted()
      if (!output)
        return observations.length
          ? settle('ChatGPT did not confirm the follow-up.')
          : { status: 'unconfirmed' as const }
      const actions: unknown[] = output.filter(
        item => !reasoning.safeParse(item).success && !message.safeParse(item).success,
      )
      if (!actions.length) {
        if (observations.length) return settle()
        const text = replyText(output).slice(0, 7900)
        return text ? ({ status: 'completed', text } as const) : ({ status: 'unconfirmed' } as const)
      }
      if (calls.size === projectChatToolLimit)
        return settle('The per-message tool limit was reached. Send a follow-up to continue.')
      const call = actions.length === 1 ? chatGptFunctionCall.safeParse(actions[0]) : null
      if (!call?.success)
        return observations.length
          ? settle('Appraise rejected an invalid follow-up tool request.')
          : { status: 'invalid_tool' as const }
      if (!(await untilAborted(signal, accountIsCurrent)))
        return observations.length
          ? settle('The ChatGPT connection changed. Send a new message after reconnecting.')
          : { status: 'connect' as const }

      let argumentsKey: string
      try {
        argumentsKey = canonicalContractJson(JSON.parse(call.data.arguments))
      } catch {
        return observations.length
          ? settle('Appraise rejected invalid follow-up tool arguments.')
          : { status: 'invalid_tool' as const }
      }
      const operation = call.data.name + ':' + argumentsKey
      if (calls.has(call.data.call_id) || operations.has(operation))
        return settle('Appraise stopped a repeated tool request. Send a follow-up to continue.')
      calls.add(call.data.call_id)
      operations.add(operation)

      const execution = await untilAborted<ToolExecution>(signal, () =>
        projectTools.execute(call.data.name, call.data.arguments),
      )
      if (execution.status === 'invalid')
        return observations.length
          ? settle('Appraise rejected an invalid follow-up tool request.')
          : { status: 'invalid_tool' as const }
      if (execution.status === 'scope_unavailable')
        return observations.length
          ? settle('The selected project is no longer available.')
          : { status: 'scope_unavailable' as const }
      if (execution.status === 'ok') {
        observations.push(execution.result.text.slice(0, maxObservationLength))
        if (execution.requiresReview) {
          reviewRecords = [...new Map(execution.result.records.map(record => [recordKey(record), record])).values()]
          return settle(permission)
        }
        for (const record of execution.result.records) {
          const key = recordKey(record)
          if (!records.has(key)) records.set(key, record)
        }
      } else {
        observations.push('Appraise could not read this project right now. Try again.')
      }
      onObserved?.(observations.join('\n\n'))
      if (!(await untilAborted(signal, accountIsCurrent)))
        return settle('The ChatGPT connection changed. Send a new message after reconnecting.')
      const opaque = output.flatMap(item => {
        const parsed = encryptedReasoning.safeParse(item)
        return parsed.success ? [{ ...parsed.data, summary: [] }] : []
      })
      // Only the current request, validated calls, opaque reasoning and bounded projections re-enter the model.
      history.push(...opaque, call.data, {
        type: 'function_call_output',
        call_id: call.data.call_id,
        output: JSON.stringify(execution.status === 'ok' ? execution.projection : { status: 'unavailable' }),
      })
      const allowTools: boolean = execution.status === 'ok' && calls.size < projectChatToolLimit
      output = await untilAborted<unknown[] | undefined>(signal, () => requestContinuation(history.slice(), allowTools))
      if (execution.status !== 'ok') return settle()
    }
  } catch {
    if (!observations.length)
      return signal.aborted ? { status: 'interrupted' as const } : { status: 'unconfirmed' as const }
    return settle(signal.aborted ? interrupted : 'ChatGPT did not confirm the follow-up.')
  }
}
