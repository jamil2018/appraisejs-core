import { z } from 'zod'

/** How far a Journey goes before it asks a person. Every Journey starts at ASK unless a person chooses otherwise. */
export const journeyAutonomySchema = z.enum(['ASK', 'BALANCED', 'FULL'])
export type JourneyAutonomy = z.infer<typeof journeyAutonomySchema>

export const journeyAutonomyOptions: Record<JourneyAutonomy, { label: string; description: string }> = {
  ASK: {
    label: 'Ask at each step',
    description: 'You approve the criteria, the scenarios and the test run. A test asks before it changes data.',
  },
  BALANCED: {
    label: 'Ask before changes',
    description:
      'Appraise approves the criteria and scenarios and starts the test run. A test still asks before it changes data.',
  },
  FULL: {
    label: 'Full autonomy',
    description:
      'Appraise also lets tests change data without asking. That includes placing orders, making payments and deleting things, which may be impossible to undo.',
  },
}

export function readJourneyAutonomy(value: unknown): JourneyAutonomy {
  return journeyAutonomySchema.safeParse(value).data ?? 'ASK'
}
