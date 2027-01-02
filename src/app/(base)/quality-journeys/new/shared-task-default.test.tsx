import { beforeEach, expect, it, vi } from 'vitest'

import type { JourneyProviderChoices } from '@/lib/quality-journey/journey-provider-choices'

import { ConversationComposer } from '../../conversations/conversation-composer'
import NewConversationPage from '../../conversations/new/page'
import NewQualityJourneyPage from './page'

const mocks = vi.hoisted(() => ({
  choices: vi.fn(),
  reviewMode: vi.fn(() => false),
  defaults: vi.fn(async () => ({})),
}))

vi.mock('@/services/workspace-defaults/workspace-defaults-service', () => ({ readEffectiveDefaults: mocks.defaults }))
vi.mock('@/services/environment/environment-service', () => ({ listJourneyEnvironments: async () => [] }))
vi.mock('@/lib/active-project', () => ({
  requireActiveProject: vi.fn(async () => ({ id: 'review-project', displayName: 'Checkout' })),
  listProjectNavigationOptions: vi.fn(async () => []),
}))
vi.mock('@/services/coordinator/app-managed-journey-provider-cache', () => ({
  readCurrentManagedJourneyProviderChoices: mocks.choices,
}))
vi.mock('@/services/provider-connection/chatgpt-connection-service', () => ({ isChatGptReviewMode: mocks.reviewMode }))
vi.mock('@/services/coordinator/journey-template-service', () => ({ listJourneyTemplates: vi.fn(async () => []) }))
vi.mock('../../conversations/chat-attachment', () => ({ loadChatAttachment: vi.fn(async () => undefined) }))
vi.mock('../../conversations/conversation-composer', () => ({ ConversationComposer: () => null }))
vi.mock('../../conversations/new/review-chat-draft', () => ({ ReviewChatDraft: () => null }))
vi.mock('../../quality-journeys/[journeyId]/journey-chat-focus', () => ({ JourneyChatFocus: () => null }))
vi.mock('@/services/coordinator/quality-journey-record-context', () => ({ loadJourneyRecordContext: vi.fn() }))
vi.mock('../quality-journey-create-form', () => ({ QualityJourneyCreateForm: () => null }))

beforeEach(() => {
  mocks.choices.mockReset()
  mocks.defaults.mockReset()
  mocks.reviewMode.mockReturnValue(false)
})

it('seeds both scoped destinations from the same ready pair and honors an explicit Journey-only selection', async () => {
  mocks.choices.mockResolvedValue({
    refreshing: false,
    readiness: {
      CHATGPT: {
        provider: 'CHATGPT',
        ready: false,
        state: 'sign_in',
        settingsHref: '/settings/ai-providers',
        reason: 'Connect ChatGPT',
        actionLabel: 'Connect ChatGPT',
      },
      CODEX: {
        provider: 'CODEX',
        ready: true,
        state: 'ready',
        settingsHref: '/settings/ai-providers',
        reason: null,
        actionLabel: null,
      },
      CLAUDE_CODE: {
        provider: 'CLAUDE_CODE',
        ready: true,
        state: 'ready',
        settingsHref: '/settings/ai-providers',
        reason: null,
        actionLabel: null,
      },
    },
    availableModels: {
      CHATGPT: [{ value: 'gpt-6.1-sol', label: 'GPT-6.1 Sol' }],
      CODEX: [{ value: 'gpt-6.1-sol', label: 'GPT-6.1 Sol' }],
      CLAUDE_CODE: [{ value: 'sonnet', label: 'Claude Sonnet' }],
    },
  } satisfies JourneyProviderChoices)

  const chat = await NewConversationPage({ searchParams: Promise.resolve({ project: 'review-project' }) })
  const journey = await NewQualityJourneyPage({ searchParams: Promise.resolve({ project: 'review-project' }) })
  const explicit = await NewQualityJourneyPage({
    searchParams: Promise.resolve({ project: 'review-project', assistant: 'CODEX' }),
  })

  const pair = { provider: 'CLAUDE_CODE', model: 'sonnet' }
  expect(
    chat.props.children
      .find((child: { props?: { composer?: unknown } }) => child?.props?.composer)
      .props.composer.props.children.find(
        (child: { type?: unknown } | false) => child && child.type === ConversationComposer,
      )?.props.initialReplySelection,
  ).toEqual(pair)
  expect(journey.props.defaultSelection).toEqual(pair)
  expect(explicit.props.preferredProvider).toBe('CODEX')
  expect(explicit.props.defaultSelection).toBeUndefined()
  expect(mocks.choices.mock.calls.map(([scope]) => scope)).toEqual([
    { targetProjectId: 'review-project', returnTo: '/conversations/new?project=review-project' },
    { targetProjectId: 'review-project', returnTo: '/quality-journeys/new?project=review-project' },
    { targetProjectId: 'review-project', returnTo: '/quality-journeys/new?project=review-project' },
  ])
})

it('loads distinct settings for new work, leaving explicit Journey routes authoritative', async () => {
  const chat = { provider: 'CHATGPT', model: 'gpt-6.2-sol', effort: 'high' }
  const journey = { provider: 'CLAUDE_CODE', model: 'opus', effort: 'low' }
  mocks.defaults.mockResolvedValue({ chat, journey, autonomy: 'BALANCED' })
  mocks.choices.mockResolvedValue({
    refreshing: false,
    readiness: {},
    availableModels: { CHATGPT: [{ value: chat.model, label: 'Primary' }] },
  })
  const searchParams = Promise.resolve({ project: 'review-project' })
  const page = await NewConversationPage({ searchParams })
  const composer = page.props.children
    .find((child: { props?: { composer?: unknown } }) => child?.props?.composer)
    .props.composer.props.children.find(
      (child: { type?: unknown } | false) => child && child.type === ConversationComposer,
    )
  expect(composer.props).toMatchObject({
    initialReplySelection: chat,
    useJourneyDefaults: true,
    defaultAutonomy: 'BALANCED',
    savedModelDefault: true,
  })
  expect((await NewQualityJourneyPage({ searchParams })).props).toMatchObject({
    defaultSelection: journey,
    defaultAutonomy: 'BALANCED',
    savedModelDefault: true,
  })
  const explicit = await NewQualityJourneyPage({
    searchParams: Promise.resolve({ project: 'review-project', assistant: 'CODEX' }),
  })
  expect(explicit.props.preferredProvider).toBe('CODEX')
  expect(explicit.props.defaultSelection).toBeUndefined()
  expect(mocks.defaults).toHaveBeenCalledWith('review-project')
})
