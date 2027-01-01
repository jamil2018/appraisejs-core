import { expect, it } from 'vitest'
import { resolveChatSelection } from '@/lib/conversation/reply-selection'
import {
  effectiveDefaults,
  environmentFirst,
  formatRunName,
  personalDefaultsSchema,
  preferredEnvironment,
  projectDefaultsSchema,
  resolveChatModels,
  type PersonalDefaults,
  type ProjectDefaults,
} from './defaults'

const primary = { provider: 'CHATGPT', model: 'gpt-6.2-sol', effort: 'high' } as const
const routing = { secondaryModel: 'gpt-6.1-sol', autoRoute: true, delegate: true, maxWorkers: 2 } as const
const personal = {
  chat: { ...primary, routing },
  journey: { provider: 'CODEX', model: 'gpt-6.1-sol', effort: 'medium' },
  browser: 'CHROMIUM',
  autonomy: 'ASK',
  workers: 3,
  selection: 'testSuites',
  runNamePattern: '{project} {date} {time}',
  newProjectEngine: 'PLAYWRIGHT',
  landing: 'journey',
  scenarioEditor: 'linear',
  reviewGrouping: 'file',
  reviewView: 'staged',
  reportView: 'detail',
} satisfies PersonalDefaults

it('keeps unset settings empty and replaces a provider choice as a unit, without leaking routing or effort', () => {
  expect(effectiveDefaults(personalDefaultsSchema.parse({}))).toEqual({})
  const project = {
    chat: { provider: 'CLAUDE_CODE', model: 'sonnet' },
    workers: 2,
    selection: 'tags',
    autonomy: 'BALANCED',
  } satisfies ProjectDefaults
  const resolved = effectiveDefaults(personalDefaultsSchema.parse(personal), projectDefaultsSchema.parse(project))
  expect(resolved).toEqual({ ...personal, ...project })
  expect(resolved.chat?.routing).toBeUndefined()
  expect(resolved.chat?.effort).toBeUndefined()
  expect(resolved.journey).toEqual(personal.journey)
})

it('honors primary-only for one Chat operation without mutating the saved route', () => {
  const query = '/report summarize'
  const once = { ...personal.chat, routing: { ...routing, primaryOnly: true } }
  expect(resolveChatSelection(once, query)).toEqual(primary)
  expect(resolveChatSelection(personal.chat, query)).toEqual({
    provider: primary.provider,
    model: routing.secondaryModel,
  })
  expect(
    resolveChatSelection({ ...primary, routing: { ...routing, autoRoute: false, delegate: false } }, query).model,
  ).toBe(primary.model)
})

it('distinguishes an unknown catalog from a missing provider, primary model or secondary route', () => {
  const primaryOnly = [{ value: primary.model }]
  const both = [...primaryOnly, { value: routing.secondaryModel }]
  expect(resolveChatModels(personal.chat).selection).toEqual(personal.chat)
  expect(resolveChatModels(personal.chat, both, true)).toEqual({ missing: 'primary', selection: undefined })
  expect(resolveChatModels(personal.chat, [])).toEqual({ missing: 'primary', selection: undefined })
  expect(resolveChatModels(personal.chat, [{ value: routing.secondaryModel }])).toEqual({
    missing: 'primary',
    selection: undefined,
  })
  expect(resolveChatModels(personal.chat, primaryOnly)).toEqual({ missing: 'secondary', selection: primary })
  expect(resolveChatModels(personal.chat, both).selection).toEqual(personal.chat)
})

it.each([
  { chat: { provider: 'CODEX', model: primary.model } },
  { chat: { provider: 'CHATGPT', model: 'gpt-4o-audio' } },
  { chat: { provider: 'CURSOR', model: 'custom', effort: 'low' } },
  { chat: { ...primary, autonomy: 'FULL' } },
  { chat: { ...primary, routing: { ...routing, secondaryModel: primary.model } } },
  { chat: { ...primary, routing: { ...routing, secondaryModel: 'sonnet' } } },
  { chat: { ...primary, routing: { ...routing, maxWorkers: 3 } } },
  { chat: { ...primary, routing: { ...routing, primaryOnly: false } } },
  { chat: { ...primary, routing: { autoRoute: true } } },
  { journey: { provider: 'CODEX', model: 'sonnet' } },
  { journey: { provider: 'CURSOR', effort: 'medium' } },
  { journey: { provider: 'CLAUDE_CODE', effort: 'extreme' } },
  { journey: { provider: 'CHATGPT', accountKey: 'saved' } },
  { autonomy: 'FULL' },
  { approval: true },
  { credentials: true },
  { lookupMode: 'provider' },
  { workers: 0 },
  { workers: 1.5 },
  { workers: 33 },
  { browser: 'OTHER' },
  { runNamePattern: '{secret}' },
  { runNamePattern: 'a\nb' },
  { runNamePattern: 'a'.repeat(101) },
])('rejects invalid or unsupported preferences in both scopes: %j', value => {
  expect(personalDefaultsSchema.safeParse(value).success).toBe(false)
  expect(projectDefaultsSchema.safeParse(value).success).toBe(false)
})

it('restricts the new-project engine and presentation options to personal settings, and environments to projects', () => {
  expect(personalDefaultsSchema.safeParse({ newProjectEngine: 'SELENIUM' }).success).toBe(false)
  expect(projectDefaultsSchema.safeParse({ newProjectEngine: 'PLAYWRIGHT' }).success).toBe(false)
  expect(projectDefaultsSchema.safeParse({ reviewGrouping: 'file' }).success).toBe(false)
  expect(personalDefaultsSchema.safeParse({ environmentId: 'preserved-env' }).success).toBe(false)
  expect(projectDefaultsSchema.safeParse({ environmentId: ' ' }).success).toBe(false)
})

it('prefers only eligible operation-specific environments without changing the approved list', () => {
  const rows = [{ id: 'preserved-env' }, { id: 'second' }, { id: 'third' }]
  const defaults = projectDefaultsSchema.parse({
    environmentId: 'preserved-env',
    journeyExecutionEnvironmentId: 'third',
  })
  expect(preferredEnvironment(rows, defaults, 'locatorPickerEnvironmentId')).toBe('preserved-env')
  const execution = preferredEnvironment(rows, defaults, 'journeyExecutionEnvironmentId')
  expect(execution).toBe('third')
  expect(environmentFirst(rows, execution)).toEqual([rows[2], rows[0], rows[1]])
  expect(preferredEnvironment(rows.slice(0, 2), defaults, 'journeyExecutionEnvironmentId')).toBeUndefined()
})

it('expands the three UTC naming tokens once and treats replacement text literally', () => {
  const now = new Date('2026-07-15T23:42:13.000Z')
  expect(formatRunName(undefined, 'Shop', now)).toBe('')
  expect(formatRunName(personal.runNamePattern, 'Shop $& {time}', now)).toBe('Shop $& {time} 2026-07-15 23-42-13')
  expect(formatRunName('{project}', 'a'.repeat(180), now)).toHaveLength(150)
})
