import { chatActionGuidance } from '@/lib/conversation/chat-next-step'
import { delegateMarker, delegationFor, priorChatContext } from './chat-turn-policy'
import { z } from 'zod'

import type { ConversationRecord } from '@/lib/conversation/workspace-records'

import { createChatCatalogue } from './chat-catalogue'
import { chatReplyProgress } from './chat-reply-progress'
import { independentProjectReads } from './independent-project-reads'
import type { ProjectChatTools } from './project-chat-tools'

const readMarker = 'APPRAISE_READ:'
const discoverMarker = 'APPRAISE_DISCOVER:'
const toolMarker = 'APPRAISE_TOOL:'
const markers = [readMarker, discoverMarker, toolMarker, delegateMarker]
const toolCall = z.object({ name: z.string().min(1).max(100), arguments: z.record(z.string(), z.unknown()) }).strict()

type NativeResult = { text: string; records: readonly ConversationRecord[] }

function resultText(result: Awaited<ReturnType<ProjectChatTools['execute']>>): NativeResult {
  return result.status === 'ok'
    ? { text: result.result.text, records: result.result.records }
    : { text: 'Appraise could not read this project. Check the selected project and try again.', records: [] }
}

export function nativeProjectRead(
  tools: ProjectChatTools,
  message: string,
  preview?: (text: string) => void,
  scope?: string,
  canDelegate = true,
) {
  let localOutput = false
  const allowed = independentProjectReads(tools)
  const catalogue = createChatCatalogue(tools, scope)
  const delegation = canDelegate && delegationFor(message)
  const lines = [
    'Appraise testing assistant. Reply in plain text. For project facts return only APPRAISE_READ:name (comma-separate independent names, no spaces).',
    ...allowed.map(tool => tool.name + '=' + tool.label),
    'For any other Appraise capability return only APPRAISE_DISCOVER:category (comma-separate at most two categories, no spaces).',
    'For how a feature tested, discover reports then call investigate_feature_results. Preserve any explicit project name separately. Never substitute project-wide results. For changes since testing, shared dependency impact or retest scope, discover reports and call review_feature_history.',
    catalogue.summary,
    ...(catalogue.remembered
      ? [
          'Already discovered. Call directly with APPRAISE_TOOL:{"name":"tool_name","arguments":{...}} using these definitions: ' +
            JSON.stringify(catalogue.remembered),
        ]
      : []),
    ...(delegation ? [delegation.instructions] : []),
    'Never invent data or claim changes. Clarify unsupported requests. For new testing work, give concrete checks and expected outcomes. Never reply with just a title or a restatement. Continue the last unfinished task when asked to continue.',
    chatActionGuidance(message),
    'User message: ' + JSON.stringify(message),
  ]
  const history = priorChatContext()
  const prompt = [...lines.slice(0, -1), ...history, lines.at(-1)!].join('\n')
  const continuationPrompt = lines.join('\n')
  let pending = ''
  let plain = false
  const resetPreview = () => {
    pending = ''
    plain = false
  }
  const delta = (text: string) => {
    if (plain) return preview?.(text)
    pending += text
    const start = pending.trimStart()
    if (markers.some(marker => marker.startsWith(start) || start.startsWith(marker))) return
    plain = true
    preview?.(pending)
    pending = ''
  }
  const executeReads = async (names: string[], signal: AbortSignal): Promise<NativeResult> => {
    if (
      names.length > allowed.length ||
      new Set(names).size !== names.length ||
      !names.every(name => allowed.some(tool => tool.name === name))
    )
      return { text: 'Appraise could not verify the requested lookup. No lookup ran.', records: [] }
    localOutput = true
    const results = await Promise.all(names.map(name => tools.execute(name, '{}')))
    signal.throwIfAborted()
    const resolved = results.map(resultText)
    const text = resolved.map(result => result.text).join('\n\n')
    chatReplyProgress.getStore()?.({ kind: 'tool_result', text: text.slice(0, 7900) })
    return { text, records: resolved.flatMap(result => result.records).slice(0, 8) }
  }
  const direct = async (answer: string, signal: AbortSignal): Promise<NativeResult> => {
    signal.throwIfAborted()
    if (answer.startsWith(discoverMarker) || answer.startsWith(toolMarker) || answer.startsWith(delegateMarker))
      return { text: 'Appraise rejected an unexpected tool request.', records: [] }
    if (!answer.startsWith(readMarker)) return { text: answer, records: [] }
    return executeReads(answer.slice(readMarker.length).split(','), signal)
  }
  return {
    prompt,
    continuationPrompt,
    get localOutput() {
      return localOutput
    },
    delta,
    async resolve(answer: string, signal: AbortSignal) {
      return (await direct(answer, signal)).text
    },
    async resolveWithDiscovery(
      answer: string,
      signal: AbortSignal,
      send: (prompt: string, onDelta: (text: string) => void) => Promise<string>,
    ): Promise<NativeResult> {
      signal.throwIfAborted()
      const reuse = answer.startsWith(toolMarker) && catalogue.remembered
      if (!reuse && !answer.startsWith(discoverMarker)) return direct(answer, signal)
      const categories = reuse ? [] : answer.slice(discoverMarker.length).split(',')
      if (categories.length > 2 || new Set(categories).size !== categories.length)
        return { text: 'Appraise could not verify the requested tool category.', records: [] }
      const discovered = reuse || catalogue.discover(categories)
      if (!discovered?.length) return { text: 'Appraise could not verify the requested tool category.', records: [] }
      const names = new Set(discovered.map(item => item.name))
      resetPreview()
      const followup = [
        'Appraise testing assistant. Choose one tool from this exact discovered list. Return only APPRAISE_TOOL:{"name":"tool_name","arguments":{...}} with valid JSON and no other text. If no tool applies, answer in plain text.',
        'Each tool runs inside Appraise. It may return a read result or a human review card. You cannot confirm or apply a review.',
        'Tools: ' + JSON.stringify(discovered),
        ...priorChatContext(),
        'User message: ' + JSON.stringify(message),
      ].join('\n')
      const next = reuse ? answer : (await send(followup, delta)).trim()
      signal.throwIfAborted()
      if (!next.startsWith(toolMarker))
        return markers.some(marker => next.startsWith(marker))
          ? { text: 'Appraise rejected an unexpected tool request.', records: [] }
          : { text: next, records: [] }
      const raw = next.slice(toolMarker.length)
      if (raw.length > 2048) return { text: 'Appraise rejected an invalid tool request.', records: [] }
      let parsed: z.infer<typeof toolCall>
      try {
        parsed = toolCall.parse(JSON.parse(raw))
      } catch {
        return { text: 'Appraise rejected an invalid tool request.', records: [] }
      }
      if (!names.has(parsed.name) || !catalogue.allowed(parsed.name))
        return { text: 'Appraise rejected an unavailable tool.', records: [] }
      localOutput = true
      const executed = await tools.execute(parsed.name, JSON.stringify(parsed.arguments))
      signal.throwIfAborted()
      const result = resultText(executed)
      if (executed.status === 'ok' && executed.requiresReview)
        result.text += '\n\nReview the Appraise card to continue.'
      chatReplyProgress.getStore()?.({ kind: 'tool_result', text: result.text.slice(0, 7900) })
      return { text: result.text, records: result.records.slice(0, 8) }
    },
  }
}
