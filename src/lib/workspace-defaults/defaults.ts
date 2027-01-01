import { z } from 'zod'
import { chatReplySelectionSchema, type ChatReplySelection } from '@/lib/conversation/reply-selection'
import {
  managedWorkerProviderSchema,
  managedWorkerEffortSchema,
  managedWorkerModelSchema,
  parseManagedWorkerPreferences,
} from '@/lib/quality-journey/managed-worker-preferences'
import type { JourneyProviderChoices } from '@/lib/quality-journey/journey-provider-choices'

const chatDefault = chatReplySelectionSchema.refine(choice => !choice.autonomy && !choice.routing?.primaryOnly)
const journeyDefault = z
  .object({
    provider: managedWorkerProviderSchema,
    model: managedWorkerModelSchema.optional(),
    effort: managedWorkerEffortSchema.optional(),
  })
  .strict()
  .superRefine((choice, ctx) => {
    try {
      parseManagedWorkerPreferences(choice.provider, {
        managedWorkerModel: choice.model,
        managedWorkerEffort: choice.effort,
      })
    } catch {
      ctx.addIssue({ code: 'custom', message: 'Choose a supported model and reasoning effort for this provider.' })
    }
  })
export type JourneyDefaultSelection = z.infer<typeof journeyDefault>

const namePattern = z
  .string()
  .trim()
  .min(1)
  .max(100)
  .refine(
    pattern => !/[\x00-\x1f\x7f]/.test(pattern) && !pattern.replace(/\{(?:project|date|time)\}/g, '').match(/[{}]/),
    'Use literal text and the tokens {project}, {date}, {time}.',
  )
const shared = {
  chat: chatDefault.optional(),
  journey: journeyDefault.optional(),
  autonomy: z.enum(['ASK', 'BALANCED']).optional(),
  browser: z.enum(['CHROMIUM', 'FIREFOX', 'WEBKIT']).optional(),
  workers: z.number().int().min(1).max(32).optional(),
  selection: z.enum(['tags', 'testSuites']).optional(),
  runNamePattern: namePattern.optional(),
}
export const personalDefaultsSchema = z
  .object({
    ...shared,
    newProjectEngine: z.literal('PLAYWRIGHT').optional(),
    landing: z.enum(['chat', 'journey']).optional(),
    scenarioEditor: z.enum(['graph', 'linear']).optional(),
    reviewGrouping: z.enum(['scenario', 'file']).optional(),
    reviewView: z.enum(['working', 'staged']).optional(),
    reportView: z.enum(['overview', 'detail']).optional(),
  })
  .strict()
export type PersonalDefaults = z.infer<typeof personalDefaultsSchema>

const environmentId = z.string().uuid().optional()
export const projectDefaultsSchema = z
  .object({
    ...shared,
    environmentId,
    journeyExplorationEnvironmentId: environmentId,
    journeyExecutionEnvironmentId: environmentId,
    actionTrialEnvironmentId: environmentId,
    locatorPickerEnvironmentId: environmentId,
  })
  .strict()
export type ProjectDefaults = z.infer<typeof projectDefaultsSchema>

export const environmentFields = [
  'environmentId',
  'journeyExplorationEnvironmentId',
  'journeyExecutionEnvironmentId',
  'actionTrialEnvironmentId',
  'locatorPickerEnvironmentId',
] as const

/** Effective defaults seed new operation controls only; explicit selections remain authoritative. */
export function effectiveDefaults(personal: PersonalDefaults, project: ProjectDefaults = {}) {
  return { ...personal, ...project }
}

export function preferredEnvironment<T extends { id: string }>(
  rows: readonly T[],
  defaults: ProjectDefaults,
  kind: (typeof environmentFields)[number] = 'environmentId',
) {
  // A removed/archived/non-owned choice cannot authorize a different resource.
  const selected = defaults[kind] ?? defaults.environmentId
  return rows.some(row => row.id === selected) ? selected : undefined
}

export function environmentFirst<T extends { id: string }>(rows: readonly T[], id?: string): T[] {
  if (!id) return [...rows]
  return [...rows].sort((a, b) => Number(b.id === id) - Number(a.id === id))
}

/** Do not silently substitute another model or provider when a definite saved option disappears. */
export function chatDefaultForNewTask(
  defaults: PersonalDefaults,
  choices: JourneyProviderChoices,
  fallback?: ChatReplySelection,
): ChatReplySelection | undefined {
  const selected = defaults.chat
  if (!selected) return fallback
  // The composer already shows missing provider/model and refuses sending unavailable model.
  // Remove an unavailable secondary route; never route to an alternative model silently.
  const available = choices.availableModels[selected.provider]
  if (selected.routing && available && !available.some(model => model.value === selected.routing?.secondaryModel)) {
    const { routing, ...primary } = selected
    void routing
    return primary
  }
  return selected
}

export function formatRunName(pattern: string | undefined, project: string, now = new Date()) {
  if (!pattern) return ''
  const timestamp = now.toISOString()
  return pattern
    .replace(/\{project\}/g, project)
    .replace(/\{date\}/g, timestamp.slice(0, 10))
    .replace(/\{time\}/g, timestamp.slice(11, 19).replaceAll(':', '-'))
    .slice(0, 150)
}
