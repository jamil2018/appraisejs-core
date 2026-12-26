import { headers } from 'next/headers'
import { APPRAISE_PATHNAME_HEADER } from '@/lib/project-scope'
import prisma from '@/config/db-config'
import { requireActiveProjectForMutation } from '@/lib/active-project'
import { chatReplySelectionSchema } from '@/lib/conversation/reply-selection'
import {
  chatGptConnection,
  isChatGptConnectionSupported,
  isChatGptReviewMode,
} from '@/services/provider-connection/chatgpt-connection-service'
import { contextSchema, digest } from './contracts'
import type { Context, View, Decision, ReviewDecision } from './types'
import { reconcile, record, snapshot } from './ledger'

async function connection() {
  if (!isChatGptConnectionSupported() || isChatGptReviewMode()) return
  return chatGptConnection.readLookupProfile()
}
async function bindingFor(context: Context, key?: string) {
  const targetProjectId = context.projectId
  if (context.journeyId) {
    const journey = await prisma.qualityJourney.findFirstOrThrow({
      where: { id: context.journeyId, targetProjectId },
      select: {
        managedWorkerProvider: true,
        managedChatGptAccountKey: true,
        managedWorkerModel: true,
        hostingMode: true,
        status: true,
      },
    })
    const eligible =
      journey.hostingMode === 'APP_SERVER_LOCAL_V1' &&
      journey.status === 'ACTIVE' &&
      journey.managedWorkerProvider === 'CHATGPT' &&
      key === journey.managedChatGptAccountKey
    return { eligible, model: journey.managedWorkerModel ?? undefined }
  }
  if (context.conversationId) {
    const row = await prisma.projectConversation.findFirstOrThrow({
      where: { id: context.conversationId, targetProjectId },
      select: { replySelectionJson: true },
    })
    const selection = chatReplySelectionSchema.safeParse(JSON.parse(row.replySelectionJson ?? 'null'))
    if (selection.success) return { eligible: selection.data.provider === 'CHATGPT', model: selection.data.model }
    return { eligible: false }
  }
  return { eligible: true }
}

export async function access(input: Context) {
  const context = contextSchema.parse(input)
  const project = await requireActiveProjectForMutation()
  if (project.id !== context.projectId || (context.conversationId && context.journeyId)) throw Error('Invalid context')
  const page = (await headers()).get(APPRAISE_PATHNAME_HEADER)
  const chat = '/conversations/' + encodeURIComponent(context.conversationId ?? 'new')
  const journey = '/quality-journeys/' + encodeURIComponent(context.journeyId ?? 'new')
  const providerPage = context.journeyId
    ? page === journey
    : context.conversationId
      ? page === chat
      : page === chat || page === journey
  const profile = await connection()
  const accountKey = profile?.key
  const { eligible, model } = await bindingFor(context, accountKey)
  const scope = { projectId: project.id, accountKey }
  const canAsk = providerPage && !!profile && eligible
  const account = profile ? 'ChatGPT · ' + (profile.account ?? 'Selected account') : 'Local only'
  const stamp = digest(page, context, accountKey, canAsk, model)
  return { context, scope, stamp, canAsk, account, model }
}
type Access = Awaited<ReturnType<typeof access>>
function present(a: Access, state: Awaited<ReturnType<typeof snapshot>>): View {
  const { entries, messages, environments, limited } = state
  const binding = digest(
    a.stamp,
    state.before,
    state.older,
    state.sourceVersion,
    entries,
    environments,
    messages,
    limited,
  )
  return {
    binding,
    before: state.before,
    older: state.older,
    sourceVersion: state.sourceVersion,
    entries,
    messages: messages.map(({ id, text }) => ({ id, text })),
    environments: environments.map(({ id, name }) => ({ id, name })),
    limited,
    atCapacity: state.atCapacity,
    partial: state.partial,
    account: a.account,
    model: a.model,
    canAsk: a.canAsk && !limited && !state.before,
  }
}
export async function viewFor(a: Access, index = false, before?: string) {
  const state = await prisma.$transaction(tx => snapshot(tx, a.scope, index, before))
  if ((await connection())?.key !== a.scope.accountKey) throw Error('Account changed')
  return present(a, state)
}

export async function change(
  a: Access,
  input: Decision | ReviewDecision | { forget: string; binding: string; before?: string },
) {
  await prisma.$transaction(async tx => {
    const state = await snapshot(tx, a.scope, false, 'forget' in input ? input.before : undefined)
    if (present(a, state).binding !== input.binding) throw Error('View changed')
    if ('choice' in input) return reconcile(tx, a.scope, input, state)
    if ('forget' in input) {
      const row = state.entries.find(e => e.id === input.forget)
      if (!row || !['ASSERTION', 'INFERENCE'].includes(row.kind)) throw Error('Not editable')
      await tx.projectMemoryRevision.delete({ where: { id: row.id, targetProjectId: a.scope.projectId } })
    } else await record(tx, a.scope, input, state)
  })
  return viewFor(a)
}
