import { chatActionGuidance } from '@/lib/conversation/chat-next-step'
import { delegateMarker, delegationFor, priorChatContext } from './chat-turn-policy'
import { z } from 'zod'

import type { ConversationRecord } from '@/lib/conversation/workspace-records'

import { createChatCatalogue, maxToolArguments } from './chat-catalogue'
import { chatReplyProgress } from './chat-reply-progress'
import { independentProjectReads } from './independent-project-reads'
import type { ProjectChatTools } from './project-chat-tools'

const readMarker = 'APPRAISE_READ:'
const discoverMarker = 'APPRAISE_DISCOVER:'
const toolMarker = 'APPRAISE_TOOL:'
const markers = [readMarker, discoverMarker, toolMarker, delegateMarker]
const toolCall = z.object({ name: z.string().min(1).max(100), arguments: z.record(z.string(), z.unknown()) }).strict()

const commandLine = /^[ \t]*(?=APPRAISE_)/m

/**
 * Some models explain a command before or after giving it. Take the first command that starts a
 * line and drop everything else, so one reply still runs one command at most. Several direct reads
 * stay whole, so they are refused: independent reads belong in one comma-separated command.
 */
function firstCommand(answer: string) {
  const text = answer.trim()
  const start = text.search(commandLine)
  const command = start < 0 ? '' : text.slice(start).trimStart()
  if (!markers.some(marker => command.startsWith(marker))) return text
  if (command.startsWith(readMarker) && command.split(/^[ \t]*APPRAISE_READ:/m).length > 2) return command
  const line = command.split(/\n|\sAPPRAISE_/, 1)[0].trim()
  // Keep indented JSON whole.
  return command.startsWith(toolMarker) && !line.endsWith('}') ? command : line
}

/** How much of a partial reply can be shown without revealing a command. */
function previewLength(text: string) {
  const command = text.search(commandLine)
  if (command >= 0) return command
  const lastLine = text.lastIndexOf('\n') + 1
  return 'APPRAISE_'.startsWith(text.slice(lastLine).trimStart()) ? lastLine : text.length
}

const commandNames = (list: string) => list.split(',').map(name => name.trim())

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
    'For any other Appraise capability return only APPRAISE_DISCOVER:category (comma-separate at most two categories, no spaces). Give a command alone, with no explanation.',
    'For how a feature tested, discover reports then call investigate_feature_results. Preserve any explicit project name separately. Never substitute project-wide results. For changes since testing, shared dependency impact or retest scope, discover reports and call review_feature_history.',
    catalogue.summary,
    ...(catalogue.remembered
      ? [
          'Already discovered. Call directly with APPRAISE_TOOL:{"name":"tool_name","arguments":{...}} using these definitions: ' +
            JSON.stringify(catalogue.remembered),
        ]
      : []),
    ...(delegation ? [delegation.instructions] : []),
    'Never invent data or claim changes. Clarify unsupported requests, but follow simple directions about the reply itself, such as its wording or length. When asked to write tests, save them with save_drafted_tests from the scenarios group. For testing advice, give concrete checks and expected outcomes. Never reply with just a title or a restatement. Continue the last unfinished task when asked to continue.',
    chatActionGuidance(message),
    'User message: ' + JSON.stringify(message),
  ]
  const history = priorChatContext()
  const prompt = [...lines.slice(0, -1), ...history, lines.at(-1)!].join('\n')
  const continuationPrompt = lines.join('\n')
  let received = ''
  let shown = 0
  const resetPreview = () => {
    received = ''
    shown = 0
  }
  const delta = (text: string) => {
    received += text
    const visible = previewLength(received)
    if (visible <= shown) return
    preview?.(received.slice(shown, visible))
    shown = visible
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
    return executeReads(commandNames(answer.slice(readMarker.length)), signal)
  }
  return {
    prompt,
    continuationPrompt,
    get localOutput() {
      return localOutput
    },
    delta,
    async resolve(answer: string, signal: AbortSignal) {
      return (await direct(firstCommand(answer), signal)).text
    },
    async resolveWithDiscovery(
      reply: string,
      signal: AbortSignal,
      send: (prompt: string, onDelta: (text: string) => void) => Promise<string>,
    ): Promise<NativeResult> {
      signal.throwIfAborted()
      const answer = firstCommand(reply)
      const reuse = answer.startsWith(toolMarker) && catalogue.remembered
      if (!reuse && !answer.startsWith(discoverMarker)) return direct(answer, signal)
      const categories = reuse ? [] : commandNames(answer.slice(discoverMarker.length))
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
      const next = reuse ? answer : firstCommand(await send(followup, delta))
      signal.throwIfAborted()
      if (!next.startsWith(toolMarker))
        return markers.some(marker => next.startsWith(marker))
          ? { text: 'Appraise rejected an unexpected tool request.', records: [] }
          : { text: next, records: [] }
      const raw = next.slice(toolMarker.length)
      if (raw.length > maxToolArguments) return { text: 'Appraise rejected an invalid tool request.', records: [] }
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
