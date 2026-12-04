import { withProjectScope } from '@/lib/project-scope'
import { reportStepEvidenceHref } from '@/lib/report-step-evidence'

export const workspaceRecordKinds = ['TEST_CASE', 'TEST_SUITE', 'CASE_TEMPLATE', 'TEST_RUN', 'REPORT'] as const
export type WorkspaceRecordKind = (typeof workspaceRecordKinds)[number]

export type WorkspaceRecord = {
  kind: WorkspaceRecordKind
  id: string
  title: string
  reportStepId?: string
}

export const conversationRecordKinds = [
  ...workspaceRecordKinds,
  'MODULE',
  'TAG',
  'PROJECT',
  'ENVIRONMENT',
  'LOCATOR',
  'LOCATOR_GROUP',
  'SETTINGS',
  'DASHBOARD',
  'KNOWLEDGE',
  'HELP',
  'COLLABORATION',
  'STEP_DEFINITION',
  'QUALITY_JOURNEY',
] as const
type ConversationRecordKind = (typeof conversationRecordKinds)[number]
export type ConversationRecord = Omit<WorkspaceRecord, 'kind'> & {
  kind: ConversationRecordKind
  destination?: 'create' | 'list'
  rerunRole?: 'source' | 'successor'
  historicalRerun?: { reviewHash: string; reportId?: string; reportStepId?: string }
  suitePrefill?: { name?: string }
  /** Saved editable brief for a Journey offered inside this chat. */
  journeyDraftId?: string
  /** Exact published definition link; absent on older saved list links. */
  stepReference?: { version: string; definitionHash: string }
}

const creationRoutes = {
  QUALITY_JOURNEY: '/quality-journeys/new',
  TEST_CASE: '/test-cases/create',
  TEST_SUITE: '/test-suites/create',
  CASE_TEMPLATE: '/template-test-cases/create',
  MODULE: '/modules/create',
  TAG: '/tags/create',
  STEP_DEFINITION: '/step-definitions/create',
  ENVIRONMENT: '/environments/create',
  LOCATOR: '/locators/create',
  LOCATOR_GROUP: '/locator-groups/create',
} as const

export function isCreatableRecordKind(kind: ConversationRecordKind): kind is keyof typeof creationRoutes {
  return Object.hasOwn(creationRoutes, kind)
}

const records: Record<ConversationRecordKind, { label: string; plural: string; route: string }> = {
  TEST_CASE: { label: 'Test case', plural: 'test cases', route: '/test-cases/modify' },
  TEST_SUITE: { label: 'Test suite', plural: 'test suites', route: '/test-suites/modify' },
  CASE_TEMPLATE: { label: 'Case template', plural: 'case templates', route: '/template-test-cases/modify' },
  TEST_RUN: { label: 'Test run', plural: 'test runs', route: '/test-runs' },
  REPORT: { label: 'Report', plural: 'reports', route: '/reports' },
  MODULE: { label: 'Module', plural: 'modules', route: '/modules/modify' },
  TAG: { label: 'Tag', plural: 'tags', route: '/tags/modify' },
  PROJECT: { label: 'Project', plural: 'projects', route: '/projects' },
  ENVIRONMENT: { label: 'Environment', plural: 'environments', route: '/environments/modify' },
  LOCATOR: { label: 'Locator', plural: 'locators', route: '/locators/modify' },
  LOCATOR_GROUP: { label: 'Locator group', plural: 'locator groups', route: '/locator-groups/modify' },
  DASHBOARD: { label: 'Dashboard', plural: 'dashboard', route: '/dashboard' },
  KNOWLEDGE: { label: 'Knowledge', plural: 'knowledge', route: '/knowledge' },
  HELP: { label: 'Help', plural: 'help', route: '/help' },
  SETTINGS: { label: 'Settings', plural: 'settings', route: '/settings' },
  COLLABORATION: { label: 'Collaboration', plural: 'collaboration operations', route: '/collaboration' },
  STEP_DEFINITION: { label: 'Step definition', plural: 'step definitions', route: '/step-definitions' },
  QUALITY_JOURNEY: { label: 'Quality Journey', plural: 'Quality Journeys', route: '/quality-journeys' },
}

export function workspaceRecordLabel(kind: ConversationRecordKind) {
  return records[kind].label
}

export function workspaceRecordPlural(kind: ConversationRecordKind) {
  return records[kind].plural
}

export function workspaceRecordHref(
  projectId: string,
  record: ConversationRecord,
  source?: { conversationId: string; messageId: string },
) {
  if (record.destination === 'list')
    return withProjectScope(records[record.kind].route.replace(/\/modify$/, ''), projectId)
  if (record.kind === 'TEST_SUITE' && record.destination === 'create' && record.suitePrefill && source) {
    const query = new URLSearchParams({ fromChat: source.conversationId, offer: source.messageId })
    return withProjectScope(`${creationRoutes.TEST_SUITE}?${query}`, projectId)
  }
  if (record.kind === 'REPORT' && record.reportStepId)
    return reportStepEvidenceHref(projectId, record.id, record.reportStepId)
  if (record.destination === 'create' && isCreatableRecordKind(record.kind))
    return withProjectScope(creationRoutes[record.kind], projectId)
  if (record.kind === 'PROJECT') return withProjectScope(records.PROJECT.route, record.id)
  if (
    record.kind === 'SETTINGS' ||
    record.kind === 'DASHBOARD' ||
    record.kind === 'HELP' ||
    record.kind === 'KNOWLEDGE'
  )
    return withProjectScope(records[record.kind].route, projectId)
  if (record.kind === 'STEP_DEFINITION') {
    if (record.stepReference) {
      const search = new URLSearchParams({
        id: record.id,
        version: record.stepReference.version,
        definitionHash: record.stepReference.definitionHash,
      })
      return withProjectScope(`/step-definitions/published?${search}`, projectId)
    }
    return withProjectScope(records.STEP_DEFINITION.route, projectId)
  }
  if (record.kind === 'COLLABORATION')
    return `${withProjectScope(`${records.COLLABORATION.route}?${new URLSearchParams({ operation: record.id })}`, projectId)}#operation-history`
  return withProjectScope(`${records[record.kind].route}/${encodeURIComponent(record.id)}`, projectId)
}
