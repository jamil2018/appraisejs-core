import type { createChatCatalogue } from './chat-catalogue'
import { z } from 'zod'

import { canonicalContractJson } from '@/lib/catalog-contracts'
import type { ConversationRecord } from '@/lib/conversation/workspace-records'

import { independentProjectReads } from './independent-project-reads'
import { chatGptFunctionCall, readChatGptResponseTerminal } from './chatgpt-read-provider'
import { asChatGptRequestError } from '../provider-connection/chatgpt-request-error'
import type { ProjectChatTools } from './project-chat-tools'

export const projectChatToolLimit = 6
export const projectChatDeadlineMs = 120_000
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
  catalogue?: ReturnType<typeof createChatCatalogue>,
) {
  const history: unknown[] = [...input]
  const observations: string[] = []
  const records = new Map<string, ConversationRecord>()
  const calls = new Set<string>()
  const operations = new Set<string>()
  let reviewRecords: ConversationRecord[] = []
  // The provider writes the answer only when it has seen the result of every lookup.
  let shared = true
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
        if (observations.length) {
          const answer = shared && replyText(output).slice(0, 7900)
          return answer
            ? ({
                status: 'completed',
                text: answer,
                records: [...records.values()].slice(0, maxRecords),
                lookup: true,
              } as const)
            : settle()
        }
        const text = replyText(output).slice(0, 7900)
        return text ? ({ status: 'completed', text } as const) : ({ status: 'unconfirmed' } as const)
      }
      if (calls.size === projectChatToolLimit)
        return settle('The per-message tool limit was reached. Send a follow-up to continue.')
      const batch = z
        .array(chatGptFunctionCall)
        .max(projectChatToolLimit - calls.size)
        .safeParse(actions)
      const invalid = () =>
        observations.length
          ? settle('Appraise rejected an invalid follow-up tool request.')
          : { status: 'invalid_tool' as const }
      if (!batch.success) return invalid()
      const parallel = batch.data.length > 1
      const allowed = parallel ? independentProjectReads(projectTools) : []
      for (const call of batch.data) {
        let key: string
        try {
          key = canonicalContractJson(JSON.parse(call.arguments))
        } catch {
          return invalid()
        }
        if (parallel && (key !== '{}' || !allowed.some(item => item.name === call.name))) return invalid()
        const operation = call.name + ':' + key
        if (calls.has(call.call_id) || operations.has(operation))
          return observations.length
            ? settle('Appraise stopped a repeated tool request. Send a follow-up to continue.')
            : invalid()
        calls.add(call.call_id)
        operations.add(operation)
      }
      if (!(await untilAborted(signal, accountIsCurrent)))
        return observations.length
          ? settle('The ChatGPT connection changed. Send a new message after reconnecting.')
          : { status: 'connect' as const }

      const discovery = batch.data.find(call => call.name === 'discover_tools')
      if (discovery) {
        if (!catalogue || parallel) return invalid()
        const parsed = z
          .object({ categories: z.array(z.string()).min(1).max(2) })
          .strict()
          .safeParse(JSON.parse(discovery.arguments))
        const selected = parsed.success && catalogue.discover(parsed.data.categories)
        if (!selected) return invalid()
        const opaque = output.flatMap(item => {
          const reasoning = encryptedReasoning.safeParse(item)
          return reasoning.success ? [{ ...reasoning.data, summary: [] }] : []
        })
        history.push(...opaque, discovery, {
          type: 'function_call_output',
          call_id: discovery.call_id,
          output: JSON.stringify({ available: selected.map(tool => tool.name) }),
        })
        // A discovery that uses the last call unlocks nothing more, so ask for the closing reply.
        const allowTools = calls.size < projectChatToolLimit
        output = await untilAborted(signal, () => requestContinuation(history.slice(), allowTools))
        continue
      }
      if (catalogue && batch.data.some(call => !catalogue.allowed(call.name))) return invalid()
      const executions = await untilAborted<ToolExecution[]>(signal, () =>
        Promise.all(batch.data.map(call => projectTools.execute(call.name, call.arguments))),
      )
      signal.throwIfAborted()
      for (const execution of executions) {
        // The lookup found nothing to show. After an answer, tell ChatGPT so it can correct the request or finish.
        if (execution.status === 'invalid') {
          if (!observations.length) return { status: 'invalid_tool' as const }
          continue
        }
        if (execution.status === 'scope_unavailable')
          return observations.length
            ? settle('The selected project is no longer available.')
            : { status: 'scope_unavailable' as const }
        if (execution.status === 'ok') {
          if ((execution.requiresReview || execution.saved) && shared) {
            // Those lookups only led here. The review or the saved tests are the answer.
            observations.length = 0
            records.clear()
          }
          observations.push(execution.result.text.slice(0, maxObservationLength))
          if (execution.requiresReview || execution.saved) {
            reviewRecords = [...new Map(execution.result.records.map(record => [recordKey(record), record])).values()]
            return settle(execution.saved ? undefined : permission)
          }
          shared &&= execution.shared === true
          for (const record of execution.result.records) {
            const key = recordKey(record)
            if (!records.has(key)) records.set(key, record)
          }
        } else {
          observations.push('Appraise could not read this project right now. Try again.')
        }
      }
      if (!shared) onObserved?.(observations.join('\n\n'))
      if (!(await untilAborted(signal, accountIsCurrent)))
        return settle('The ChatGPT connection changed. Send a new message after reconnecting.')
      const opaque = output.flatMap(item => {
        const parsed = encryptedReasoning.safeParse(item)
        return parsed.success ? [{ ...parsed.data, summary: [] }] : []
      })
      // Only the current request, validated calls, opaque reasoning and bounded projections re-enter the model.
      history.push(...opaque, ...batch.data)
      for (const [index, execution] of executions.entries()) {
        history.push({
          type: 'function_call_output',
          call_id: batch.data[index].call_id,
          output: JSON.stringify(execution.status === 'ok' ? execution.projection : { status: execution.status }),
        })
      }
      const available = executions.every(execution => execution.status !== 'unavailable')
      const allowTools: boolean = available && calls.size < projectChatToolLimit
      output = await untilAborted<unknown[] | undefined>(signal, () => requestContinuation(history.slice(), allowTools))
      if (!available) return settle()
    }
  } catch (error) {
    const failure = signal.aborted ? undefined : asChatGptRequestError(error)
    if (failure && !observations.length) throw failure
    if (failure) return settle('ChatGPT did not confirm the follow-up. ' + failure.message)
    if (!observations.length)
      return signal.aborted ? { status: 'interrupted' as const } : { status: 'unconfirmed' as const }
    return settle(signal.aborted ? interrupted : 'ChatGPT did not confirm the follow-up.')
  }
}
