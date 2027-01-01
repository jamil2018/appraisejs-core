import { expect, it } from 'vitest'

import { effectiveDefaults, personalDefaultsSchema, projectDefaultsSchema, resolveChatModels } from './defaults'

it.each([
  { provider: 'CLAUDE_CODE', model: 'opus', secondary: 'sonnet', effort: 'high' },
  { provider: 'CURSOR', model: 'default[]', secondary: 'variant:test', effort: undefined },
  { provider: 'CHATGPT', model: 'gpt-6.2-sol', secondary: 'gpt-6.1-sol', effort: 'medium' },
])(
  'keeps a supported $provider pair and effort separate from a Journey-only choice',
  ({ provider, model, secondary, effort }) => {
    const input = {
      provider,
      model,
      effort,
      routing: { secondaryModel: secondary, autoRoute: false, delegate: false, maxWorkers: 1 },
    }
    const personal = personalDefaultsSchema.parse({ chat: input, journey: { provider: 'CODEX', effort: 'medium' } })
    const project = projectDefaultsSchema.parse({ journey: { provider: 'CLAUDE_CODE', model: 'sonnet' } })
    const { chat, journey } = effectiveDefaults(personal, project)
    expect(journey).toEqual(project.journey)
    expect(chat).toEqual(input)
    const catalog = [{ value: model }, { value: secondary }]
    expect(resolveChatModels(chat!, catalog).selection).toEqual(input)
    expect(resolveChatModels(chat!, catalog, true).selection).toBeUndefined()
    expect(resolveChatModels(chat!, catalog.slice(0, 1)).selection).toEqual({ provider, model, effort })
    expect(personal.chat).toEqual(input)
  },
)

it('rejects Chat handoff metadata in both Settings scopes', () => {
  const chat = { provider: 'CHATGPT', model: 'gpt-6.2-sol', useJourneyDefaults: true }
  expect(personalDefaultsSchema.safeParse({ chat }).success).toBe(false)
  expect(projectDefaultsSchema.safeParse({ chat }).success).toBe(false)
})
