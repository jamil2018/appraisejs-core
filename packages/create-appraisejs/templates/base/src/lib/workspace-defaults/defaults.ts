import { z } from 'zod'
import { chatReplySelectionSchema, type ChatReplySelection } from '@/lib/conversation/reply-selection'
import {
  managedWorkerProviderSchema,
  managedWorkerEffortSchema,
  managedWorkerModelSchema,
  parseManagedWorkerPreferences,
} from '@/lib/quality-journey/managed-worker-preferences'

const chatDefault = chatReplySelectionSchema.refine(
  choice =>
    choice.autonomy === undefined &&
    choice.routing?.primaryOnly === undefined &&
    choice.useJourneyDefaults === undefined,
)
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

/** A deliberate Chat override travels with a new brief. Never copy routing into a Journey. */
export function journeyModelForChat(selection?: ChatReplySelection, configured?: JourneyDefaultSelection) {
  if (!selection || (selection.useJourneyDefaults && configured)) return configured
  const { provider, model, effort } = selection
  return { provider, model, effort }
}

const namePattern = z
  .string()
  .trim()
  .min(1)
  .max(100)
  .refine(
    pattern => !/\p{Cc}/u.test(pattern) && !pattern.replace(/\{(?:project|date|time)\}/g, '').match(/[{}]/),
    'Use literal text and the tokens {project}, {date}, {time}.',
  )
const shared = {
  chat: chatDefault.optional(),
  journey: journeyDefault.optional(),
  autonomy: z.enum(['ASK', 'BALANCED']).optional(),
  browser: z.enum(['CHROMIUM', 'FIREFOX', 'WEBKIT']).optional(),
  // Read legacy preview payloads without dropping the other defaults. The runner only supports one worker.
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
export const nativePersonalDefaultsSchema = personalDefaultsSchema.extend({
  newProjectEngine: z.enum(['PLAYWRIGHT', 'SELENIUM']).optional(),
})
export type PersonalDefaults = z.infer<typeof nativePersonalDefaultsSchema>

const environmentId = z
  .string()
  .trim()
  .min(1)
  .max(256)
  .regex(/^[^\p{Cc}]+$/u)
  .optional()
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
  const selected = Object.hasOwn(defaults, kind) ? defaults[kind] : defaults.environmentId
  return rows.some(row => row.id === selected) ? selected : undefined
}

export function environmentFirst<T extends { id: string }>(rows: readonly T[], id?: string): T[] {
  if (!id) return [...rows]
  return [...rows].sort((a, b) => Number(b.id === id) - Number(a.id === id))
}

/** Undefined means we have not observed a catalog yet. An empty catalog is a definite miss. */
export function resolveChatModels(
  selection: ChatReplySelection,
  models?: readonly { value: string }[],
  unavailable = false,
): { missing?: 'primary' | 'secondary'; selection?: ChatReplySelection } {
  if (unavailable || (models && !models.some(model => model.value === selection.model))) {
    return { missing: 'primary', selection: undefined }
  }
  const { routing, ...primary } = selection
  if (routing && models && !models.some(model => model.value === routing.secondaryModel)) {
    return { missing: 'secondary', selection: primary }
  }
  return { missing: undefined, selection }
}

export function formatRunName(pattern: string | undefined, project: string, now = new Date()) {
  if (!pattern) return ''
  const timestamp = now.toISOString()
  const tokens: Record<string, string> = {
    project,
    date: timestamp.slice(0, 10),
    time: timestamp.slice(11, 19).replaceAll(':', '-'),
  }
  return pattern.replace(/\{(project|date|time)\}/g, (_, key: string) => tokens[key]).slice(0, 150)
}
