export const journeyAgentStages = [
  { id: 'ANALYSIS', label: 'Requirements' },
  { id: 'DISCOVERY', label: 'Inspection' },
  { id: 'SCENARIO_DESIGN', label: 'Design' },
  { id: 'AUTOMATION', label: 'Test preparation' },
  { id: 'EXECUTION', label: 'Run tests' },
  { id: 'TRIAGE', label: 'Results' },
] as const

export type JourneyAgentStage = (typeof journeyAgentStages)[number]['id']

const roleStages = new Map<string, JourneyAgentStage>([
  ['REQUIREMENT_ANALYZER', 'ANALYSIS'],
  ['TRIAGER', 'TRIAGE'],
  ['SCOUT', 'DISCOVERY'],
  ['RESOURCE_EXPLORER', 'DISCOVERY'],
  ['TEST_SCENARIO_DESIGNER', 'SCENARIO_DESIGN'],
  ['AUTOMATOR', 'AUTOMATION'],
])

export function agentStageForRole(role: string): JourneyAgentStage | undefined {
  return roleStages.get(role)
}

export function agentStageForLifecycle(stage: string): JourneyAgentStage | undefined {
  if (stage === 'ANALYSIS_REVIEW') return 'ANALYSIS'
  if (stage === 'REPORT_REVIEW' || stage === 'CLOSED') return 'TRIAGE'
  if (stage === 'SCENARIO_REVIEW') return 'SCENARIO_DESIGN'
  return journeyAgentStages.find(item => item.id === stage)?.id
}

export type JourneyAgentMessage = {
  id: string
  attemptId?: string
  ordinal: number
  content: string
  stage?: JourneyAgentStage
}

export type JourneyStageActivity = {
  id: string
  stage: JourneyAgentStage
  kind: 'entered' | 'started' | 'paused' | 'resumed' | 'failed' | 'completed'
  role?: string
  at: number
}
