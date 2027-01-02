import { z } from 'zod'

/** How far a Journey goes before it asks a person. Every Journey starts at ASK unless a person chooses otherwise. */
export const journeyAutonomySchema = z.enum(['ASK', 'BALANCED', 'FULL'])
export type JourneyAutonomy = z.infer<typeof journeyAutonomySchema>

export const journeyAutonomyOptions: Record<JourneyAutonomy, { label: string; description: string }> = {
  ASK: {
    label: 'Ask at each step',
    description: 'Review criteria, scenarios, runs and data changes.',
  },
  BALANCED: {
    label: 'Ask before changes',
    description: 'Run tests automatically. Ask before changing data.',
  },
  FULL: {
    label: 'Full autonomy',
    description: 'Allow orders, payments and deletions without asking.',
  },
}

export function readJourneyAutonomy(value: unknown): JourneyAutonomy {
  // Applies equally to a newly requested step and an already queued one after upgrade.
  if (process.env.APPRAISE_ENGINE_NATIVE_REVIEW === '1') return 'ASK'
  return journeyAutonomySchema.safeParse(value).data ?? 'ASK'
}
