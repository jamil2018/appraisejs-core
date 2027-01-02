import {
  catalogueScope,
  chatTurnPolicy,
  currentChatSession,
  priorChatContext,
  memoryLines,
  delegateMarker,
  delegationFor,
  nativeDelegationArgs,
  synthesisPrompt,
} from './chat-turn-policy'
import { chatReplyProgress, markChat } from './chat-reply-progress'
import { z } from 'zod'
import type { ConversationRecord } from '@/lib/conversation/workspace-records'
import { prepareCommandEvidence } from './chat-command-evidence'
import { nativeProjectRead } from './native-project-read'
import { bindProjectChatTools } from './project-chat-tools'

import {
  chatReplyProviderNames,
  type ChatReplyCatalog,
  type NativeChatReplyProvider,
} from '@/lib/conversation/reply-selection'
import { parseManagedWorkerPreferences } from '@/lib/quality-journey/managed-worker-preferences'
import { managedJourneyProviderEnabled } from '@/services/coordinator/app-managed-provider-sender'
import { getManagedJourneyModelOptions } from '@/services/coordinator/app-managed-journey-models'
import { ClaudeCodeJourneyFailure } from '@/services/provider-connection/claude-code-cli'
import { bindClaudeCodeChatSender } from '@/services/provider-connection/claude-code-journey-sender'
import { bindCursorJourney } from '@/services/provider-connection/cursor-connection-service'
import { ServiceError } from '@/services/shared/errors'

export async function readNativeChatReplyModels(
  provider: NativeChatReplyProvider,
): Promise<ChatReplyCatalog[NativeChatReplyProvider]> {
  if (!managedJourneyProviderEnabled(provider)) return { models: [], state: 'unsupported' }
  const models = (await getManagedJourneyModelOptions(provider)) ?? []
  return { models, state: models.length ? 'available' : 'unavailable' }
}

/** Bind the same verified account, executable and isolated tool-free transport that Journey uses. */
export async function bindNativeChatReply(
  provider: NativeChatReplyProvider,
  model: string,
  onAccount?: () => void,
  targetProjectId?: string,
  partner?: string,
  discussion = false,
) {
  const name = chatReplyProviderNames[provider]
  const unavailable = () =>
    new ServiceError(`Check ${name} in Settings → AI providers, then return and send your draft.`, 'CONFLICT')
  if (!managedJourneyProviderEnabled(provider))
    throw new ServiceError(
      `${name} replies require a supported runtime on this computer. Your draft is still here.`,
      'CONFLICT',
    )
  const bind = (selected = model) =>
    provider === 'CLAUDE_CODE'
      ? bindClaudeCodeChatSender()
      : bindCursorJourney(
          targetProjectId
            ? {
                project: targetProjectId,
                model: selected,
                ...(partner ? { secondaryModel: selected === model ? partner : model } : {}),
              }
            : undefined,
        )
  const sender = await bind().catch(() => {
    throw unavailable()
  })
  const release = async (binding: typeof sender) => {
    if ('dispose' in binding) await binding.dispose?.()
  }
  try {
    onAccount?.()
    const models = await sender.modelOptions().catch(() => undefined)
    if (!models?.length) throw unavailable()
    if (!models.some(option => option.value === model))
      throw new ServiceError(
        `The selected ${name} model is unavailable. Choose an available model and send again.`,
        'CONFLICT',
      )
    const ask = async (content: string, signal: AbortSignal, onDelta?: (text: string) => void) => {
      signal.throwIfAborted()
      const preferences = parseManagedWorkerPreferences(provider, {
        managedWorkerModel: model,
        managedWorkerEffort: chatTurnPolicy.getStore()?.selection.effort,
      })
      const evidence =
        targetProjectId && !discussion ? await prepareCommandEvidence(content, targetProjectId, signal) : undefined
      const message = discussion
        ? [...priorChatContext(), ...memoryLines(), content].join('\n')
        : (evidence?.prompt ?? content)
      const delegate = evidence || discussion ? undefined : delegationFor(content)
      const read =
        targetProjectId && !discussion && !evidence
          ? nativeProjectRead(
              bindProjectChatTools(targetProjectId, { shareResults: true }),
              message,
              onDelta,
              catalogueScope(JSON.stringify(sender.identity)),
              !!delegate && models.some(item => item.value === delegate.model),
            )
          : undefined
      const session = currentChatSession()
      const chatSession =
        discussion && session
          ? { ...session, continuationPrompt: [...memoryLines(), content].join('\n') }
          : !evidence && !delegate && read && session
            ? { ...session, continuationPrompt: read.continuationPrompt }
            : undefined
      let raw: string
      let providerStarted = false
      const providerDelta = (text: string) => {
        if (evidence && !providerStarted) onDelta?.('\n\n')
        providerStarted = true
        onDelta?.(text)
      }
      let sendCount = 0
      const send = async (prompt: string, delta?: (text: string) => void, selected = model, signalForCall = signal) => {
        signalForCall.throwIfAborted()
        const current = sendCount++ === 0 ? sender : await bind(selected)
        try {
          signalForCall.throwIfAborted()
          if (JSON.stringify(current.identity) !== JSON.stringify(sender.identity)) throw unavailable()
          if (current !== sender) {
            const currentModels = await current.modelOptions()
            signalForCall.throwIfAborted()
            if (!currentModels?.some(option => option.value === selected)) throw unavailable()
          }
          return await current.run(
            prompt,
            undefined,
            selected === model
              ? preferences
              : parseManagedWorkerPreferences(provider, { managedWorkerModel: selected }),
            signalForCall,
            undefined,
            text => {
              if (signalForCall.aborted) return
              if (text) markChat('firstProviderText')
              delta?.(text)
            },
            ...(sendCount === 1 && selected === model && chatSession ? ([chatSession] as const) : ([] as const)),
          )
        } finally {
          await release(current)
        }
      }
      try {
        raw = await send(read?.prompt ?? message, read?.delta ?? providerDelta)
        if (read && raw.trim().startsWith(delegateMarker)) {
          const data = raw.trim().slice(delegateMarker.length).trim()
          if (!delegate || !models.some(item => item.value === delegate.model)) throw unavailable()
          // Keep the parent activity visible. The transport's generic startup
          // events and all worker output are private to this nested call.
          const analysis = (prompt: string, selected: string, child: AbortSignal) =>
            chatReplyProgress.run(
              () => {},
              () => send(prompt, undefined, selected, child),
            )
          const results = await delegate.run(nativeDelegationArgs(data), signal, (prompt, child) =>
            analysis(prompt, delegate.model, child),
          )
          if (!results) {
            markChat('invalidDelegation')
            return {
              status: 'completed' as const,
              text: 'Appraise could not validate the delegation request. No secondary worker was started.',
            }
          }
          signal.throwIfAborted()
          const final = (await analysis(synthesisPrompt(content, results), model, signal)).trim()
          signal.throwIfAborted()
          if (!final || final.includes('APPRAISE_')) throw unavailable()
          return { status: 'completed' as const, text: final.slice(0, 7900) }
        }
        const resolved = read
          ? await read.resolveWithDiscovery(raw.trim(), signal, (prompt, delta) => send(prompt, delta))
          : { text: raw, records: [] as readonly ConversationRecord[], lookup: undefined }
        signal.throwIfAborted()
        const answer = z.string().trim().min(1).parse(resolved.text)
        const text = [evidence?.text, answer].filter(Boolean).join('\n\n').slice(0, 7900)
        const records = [...(evidence?.records ?? []), ...resolved.records].slice(0, 8)
        return {
          status: 'completed',
          text,
          ...(resolved.lookup ? { lookup: true } : read?.localOutput ? { localOutput: true } : {}),
          ...(records.length ? { records } : {}),
        } as const
      } catch (error) {
        if (error instanceof ClaudeCodeJourneyFailure && error.reason === 'TERMINAL_AUTHORIZATION')
          return { status: 'connect' } as const
        throw error
      }
    }
    return Object.assign(ask, { identity: sender.identity, dispose: () => release(sender) })
  } catch (error) {
    await release(sender)
    throw error
  }
}
