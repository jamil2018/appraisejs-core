import { expect, it, vi } from 'vitest'
import { JourneyBriefOffer } from './journey-brief-offer'

vi.mock('@/services/workspace-defaults/workspace-defaults-service', () => ({
  readEffectiveDefaults: async () => ({
    autonomy: 'BALANCED',
    journeyExplorationEnvironmentId: 'site',
    journey: { provider: 'CODEX', model: 'gpt-6.1-sol', effort: 'high' },
  }),
}))
vi.mock('@/services/environment/environment-service', () => ({
  listJourneyEnvironments: async () => [{ id: 'site', name: 'Site', browserScope: { environmentId: 'site' } }],
}))
vi.mock('@/services/coordinator/journey-template-service', () => ({ listJourneyTemplates: async () => [] }))
vi.mock('@/services/coordinator/app-managed-journey-provider-cache', () => ({
  readManagedJourneyProviderChoices: () => ({}),
}))
vi.mock('@/services/coordinator/quality-journey-draft-service', () => ({ getQualityJourneyDraft: vi.fn() }))
vi.mock('@/actions/conversation/conversation-actions', () => ({ prepareChatJourney: vi.fn() }))
vi.mock('../quality-journeys/quality-journey-create-form', () => ({ QualityJourneyCreateForm: () => null }))

it.each([undefined, 'ASK', 'BALANCED'] as const)(
  'preserves saved Chat autonomy %s after switching the default to Balanced',
  async autonomy => {
    const brief = await JourneyBriefOffer({
      autonomy,
      projectId: 'project',
      conversationId: 'chat',
      offer: {
        messageId: 'message',
        objective: 'Review',
        question: 'Start?',
        selection: { provider: 'CLAUDE_CODE', model: 'sonnet' },
      },
    })
    expect(brief.props).toMatchObject({
      defaultAutonomy: autonomy ?? 'ASK',
      preferredEnvironmentId: 'site',
      defaultSelection: { provider: 'CLAUDE_CODE', model: 'sonnet' },
    })
  },
)

it('uses the separate Journey preferences for an untouched Chat offer without resetting explicit autonomy', async () => {
  const brief = await JourneyBriefOffer({
    projectId: 'project',
    conversationId: 'chat',
    autonomy: 'FULL',
    offer: {
      objective: 'Test Explore route',
      question: 'Start?',
      messageId: 'message',
      selection: { provider: 'CHATGPT', model: 'gpt-6.2-sol', effort: 'low', useJourneyDefaults: true },
    },
  })
  expect(brief.props).toMatchObject({
    defaultSelection: { provider: 'CODEX', model: 'gpt-6.1-sol', effort: 'high' },
    savedModelDefault: true,
    defaultAutonomy: 'FULL',
    preferredEnvironmentId: 'site',
  })
})
