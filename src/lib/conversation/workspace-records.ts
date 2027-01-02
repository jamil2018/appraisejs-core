import type { SavedRun } from './saved-test-request'
import { workspaceHistoryHref } from './workspace-history'
import { AI_PROVIDERS_PATH, withProjectScope } from '@/lib/project-scope'
import type { EditorPrefill } from '@/services/conversation/editor-handoff'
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
  'SCENARIO_DRAFT',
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
  'STEP_DEFINITION_REVIEW',
  'QUALITY_JOURNEY',
  'STUDIO',
  'CHANGES',
  'CHANGES_REVIEW',
  'EXPORT_CI',
  'CI_STATUS',
  'WORKSPACE_SETTINGS',
  'AGENT_SETUP',
  'STUDIO_STAGE',
  'STUDIO_TEMPLATE',
] as const
type ConversationRecordKind = (typeof conversationRecordKinds)[number]
export type ConversationRecord = Omit<WorkspaceRecord, 'kind'> & {
  kind: ConversationRecordKind
  destination?: 'create' | 'list'
  rerunRole?: 'source' | 'successor'
  historicalRerun?: { reviewHash: string; scenarioRevisionId?: string; reportId?: string; reportStepId?: string }
  suitePrefill?: { name?: string }
  /** A test this reply saved. The chat shows its steps. */
  testPreview?: true
  testDraft?: import('@/services/conversation/drafted-tests').ChatDraft
  /** Saved tests offered or started from this reply. */
  savedRun?: SavedRun
  /** The project export this reply described. Another export needs a new reply. */
  exportReview?: string
  editorPrefill?: EditorPrefill
  stageDefinitionHash?: string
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
  STEP_DEFINITION: '/actions/create',
  ENVIRONMENT: '/environments/create',
  LOCATOR: '/locators/create',
  LOCATOR_GROUP: '/locator-groups/create',
} as const

export function isCreatableRecordKind(kind: ConversationRecordKind): kind is keyof typeof creationRoutes {
  return Object.hasOwn(creationRoutes, kind)
}

const records: Record<ConversationRecordKind, { label: string; plural: string; route: string }> = {
  TEST_CASE: { label: 'Test scenario', plural: 'test scenarios', route: '/test-cases/modify' },
  TEST_SUITE: { label: 'Test suite', plural: 'test suites', route: '/test-suites/modify' },
  CASE_TEMPLATE: { label: 'Scenario template', plural: 'scenario templates', route: '/template-test-cases/modify' },
  TEST_RUN: { label: 'Test run', plural: 'test runs', route: '/test-runs' },
  REPORT: { label: 'Report', plural: 'reports', route: '/reports' },
  MODULE: { label: 'Module', plural: 'modules', route: '/modules/modify' },
  SCENARIO_DRAFT: { label: 'Scenario draft', plural: 'scenario drafts', route: '/authoring/drafts' },
  TAG: { label: 'Tag', plural: 'tags', route: '/tags/modify' },
  PROJECT: { label: 'Project', plural: 'projects', route: '/projects?configure=1' },
  ENVIRONMENT: { label: 'Environment', plural: 'environments', route: '/environments/modify' },
  LOCATOR: { label: 'Locator', plural: 'locators', route: '/locators/modify' },
  LOCATOR_GROUP: { label: 'Locator group', plural: 'locator groups', route: '/locator-groups/modify' },
  DASHBOARD: { label: 'Dashboard', plural: 'dashboard', route: '/dashboard' },
  KNOWLEDGE: { label: 'Knowledge', plural: 'knowledge', route: '/knowledge' },
  HELP: { label: 'Help', plural: 'help', route: '/help' },
  SETTINGS: { label: 'AI providers', plural: 'provider settings', route: AI_PROVIDERS_PATH },
  STUDIO: { label: 'Studio', plural: 'Studio', route: '/studio' },
  CHANGES: { label: 'Changes', plural: 'changes', route: '/collaboration/changes' },
  // A link to the native review. Unlike COLLABORATION it never binds an approval to this Chat.
  CHANGES_REVIEW: { label: 'Changes review', plural: 'Changes reviews', route: '/collaboration/changes' },
  EXPORT_CI: { label: 'Export & CI', plural: 'Export & CI', route: '/collaboration/export-ci' },
  CI_STATUS: { label: 'GitHub Actions', plural: 'GitHub Actions', route: '/test-runs/ci' },
  WORKSPACE_SETTINGS: { label: 'Workspace settings', plural: 'Workspace settings', route: '/settings' },
  AGENT_SETUP: { label: 'Agent setup', plural: 'Agent setup', route: '/settings/agent-setup' },
  STUDIO_STAGE: { label: 'Studio stage', plural: 'Studio stages', route: '/studio' },
  STUDIO_TEMPLATE: { label: 'Journey template', plural: 'Journey templates', route: '/studio' },
  COLLABORATION: { label: 'Collaboration', plural: 'collaboration operations', route: '/collaboration' },
  STEP_DEFINITION: { label: 'Action', plural: 'actions', route: '/actions' },
  STEP_DEFINITION_REVIEW: { label: 'Action version', plural: 'action versions', route: '/actions' },
  QUALITY_JOURNEY: { label: 'Quality Journey', plural: 'Quality Journeys', route: '/quality-journeys' },
}

export function isStudioRecord(kind: ConversationRecordKind) {
  return records[kind].route === '/studio'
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
  if (record.destination === 'list' && record.kind === 'QUALITY_JOURNEY')
    return workspaceHistoryHref(projectId, { filter: 'journeys', query: '', page: 1 })
  if (record.destination === 'list')
    return withProjectScope(records[record.kind].route.replace(/\/modify$/, ''), projectId)
  if (record.editorPrefill && record.destination === 'create' && source) {
    const query = new URLSearchParams({ fromChat: source.conversationId, offer: source.messageId })
    if (record.kind === 'TEST_CASE' && record.editorPrefill.kind === 'scenario')
      return withProjectScope(`/authoring/drafts/new?${query}`, projectId)
    if (record.kind === 'MODULE' && record.editorPrefill.kind === 'module')
      return withProjectScope(`/modules/create?${query}`, projectId)
    if (record.kind === 'LOCATOR' && record.editorPrefill.kind === 'locator')
      return withProjectScope(`/locators/create?${query}`, projectId)
    if (record.kind === 'STEP_DEFINITION' && record.editorPrefill.kind === 'step-definition')
      return withProjectScope(`/actions/create?${query}`, projectId)
  }
  if (record.kind === 'STUDIO_STAGE' && record.stageDefinitionHash) {
    const query = new URLSearchParams({ stage: record.id, hash: record.stageDefinitionHash })
    return withProjectScope(`/studio?${query}`, projectId)
  }
  if (record.kind === 'STUDIO_TEMPLATE')
    return withProjectScope(`/studio?${new URLSearchParams({ template: record.id })}`, projectId)
  if (record.kind === 'TEST_SUITE' && record.destination === 'create' && record.suitePrefill && source) {
    const query = new URLSearchParams({ fromChat: source.conversationId, offer: source.messageId })
    return withProjectScope(`${creationRoutes.TEST_SUITE}?${query}`, projectId)
  }
  if (record.kind === 'TEST_CASE' && record.testPreview && !record.destination)
    return withProjectScope('/test-cases/' + encodeURIComponent(record.id), projectId)
  if (record.kind === 'REPORT' && record.reportStepId)
    return reportStepEvidenceHref(projectId, record.id, record.reportStepId)
  if (record.destination === 'create' && isCreatableRecordKind(record.kind))
    return withProjectScope(creationRoutes[record.kind], projectId)
  if (record.kind === 'PROJECT') return withProjectScope(records.PROJECT.route, record.id)
  if (
    record.kind === 'SETTINGS' ||
    record.kind === 'DASHBOARD' ||
    record.kind === 'HELP' ||
    record.kind === 'KNOWLEDGE' ||
    record.kind === 'STUDIO' ||
    record.kind === 'CHANGES' ||
    record.kind === 'EXPORT_CI'
  )
    return withProjectScope(records[record.kind].route, projectId)
  if (record.kind === 'STEP_DEFINITION_REVIEW' && record.stepReference) {
    const query = new URLSearchParams({
      step: record.id,
      version: record.stepReference.version,
      reference: record.stepReference.definitionHash,
    })
    return withProjectScope(`/actions?${query}`, projectId)
  }
  if (record.kind === 'STEP_DEFINITION') {
    if (record.stepReference) {
      const search = new URLSearchParams({
        id: record.id,
        version: record.stepReference.version,
        definitionHash: record.stepReference.definitionHash,
      })
      return withProjectScope(`/actions/published?${search}`, projectId)
    }
    return withProjectScope(records.STEP_DEFINITION.route, projectId)
  }
  if (record.kind === 'CHANGES_REVIEW')
    return withProjectScope(
      `${records.CHANGES_REVIEW.route}?${new URLSearchParams({ operation: record.id })}`,
      projectId,
    )
  if (record.kind === 'COLLABORATION')
    return `${withProjectScope(`${records.COLLABORATION.route}/changes?${new URLSearchParams({ operation: record.id })}`, projectId)}`
  return withProjectScope(`${records[record.kind].route}/${encodeURIComponent(record.id)}`, projectId)
}
