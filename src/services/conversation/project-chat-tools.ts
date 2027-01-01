import {
  chatReplyCancellation,
  markChat,
  reportChatActivity,
  completeChatActivity,
  type CompletedChatActivity,
} from '@/services/conversation/chat-reply-progress'
import { CollaborationOperationState, TestRunEvidenceHealth, TestRunStatus, TestRunResult } from '@prisma/client'
import { z } from 'zod'

import { coverageIntro, historyIntro, normalized } from '@/services/reconciliation/feature-knowledge'
import { formatDateTime } from '@/lib/utils'
import { answerFeatureResults } from './feature-results'
import prisma from '@/config/db-config'
import { workspaceRecordKinds, type ConversationRecord } from '@/lib/conversation/workspace-records'
import { qualityJourneyIdentifierSchema } from '@/lib/quality-journey/contracts'
import { journeyStageFixtureSchema } from '@/lib/quality-journey/stage-definition'
import { listScenarioDrafts } from '@/services/authoring/scenario-draft-service'
import {
  listJourneyStageVersions,
  previewJourneyStageForPublication,
} from '@/services/coordinator/journey-stage-registry'
import { journeyStudioEnabled } from '@/lib/journey-studio'
import { listJourneyTemplates } from '@/services/coordinator/journey-template-service'
import { previewPlaywrightProject } from '@/services/coordinator/playwright-project-export'
import { getQualityJourneyStatusSnapshot } from '@/services/coordinator/quality-journey-query-service'
import { readReportAssertionObservation } from '@/services/report/journey-assertion-lineage'
import { findLinkedReportSteps } from '@/services/report/report-step-review'
import { readCollaborationChanges, readCollaborationOperation } from '@/services/repository-collaboration/query-service'
import { readGithubSetupPreference } from '@/services/github-setup/preferences'
import { resolveActiveProject } from '@/services/target-project/target-project-service'
import { reportByteVerificationMessage } from '@/services/test-run/journey-report-seal'
import { summarizeRunEvidence } from '@/services/test-run/run-evidence-summary-service'
import {
  readyStepDefinitionRowsForSearch,
  searchReadyStepDefinitions,
} from '@/services/step-definition/ready-step-definition-search-index'
import { ServiceError } from '@/services/shared/errors'
import { countSavedScenarios, getTestCaseByIdOrThrow } from '@/services/test-case/test-case-service'
import { answerEntityLookup, answerWorkspaceRequest } from '@/services/workspace-search/workspace-record-search'

import { locatorEditorPrefill, moduleEditorPrefill, scenarioEditorPrefill, stepEditorPrefill } from './editor-handoff'
import { insightTools, maxToolArguments } from './chat-catalogue'
import { draftedTestsParameters, draftedTestsSchema, saveDraftedTests } from './drafted-tests'
import { answerConversationReportRequest } from './conversation-report-requests'
import { answerProjectRunStats } from './project-run-stats'
import {
  listTestRuns,
  listTestScenarios,
  readProjectOverview,
  readRunLog,
  readTestRun,
  readTestScenario,
} from './project-insight'
import { projectDataForProvider } from './shared-project-data'
import { answerHistoricalRerun } from './historical-rerun-request'
import { answerRunStatus } from './run-status-request'
import { answerSavedTestRun } from './saved-test-run'
import { answerTestExport } from './test-export-request'
import { answerSuiteCreation } from './suite-creation'
import { suitePrefillSchema } from './suite-prefill'

const toolActivity = new Map<string, CompletedChatActivity>([
  ['read_project_overview', 'searching'],
  ['list_test_runs', 'outcomes'],
  ['read_test_run', 'run'],
  ['read_run_log', 'run'],
  ['list_test_scenarios', 'searching'],
  ['read_test_scenario', 'scenario'],
  ['saved_scenario_inventory', 'counting'],
  ['review_feature_history', 'searching'],
  ['investigate_feature_results', 'searching'],
  ['latest_saved_report', 'reports'],
  ['recent_run_outcomes', 'outcomes'],
  ['read_studio_inventory', 'studio'],
  ['find_saved_workspace_records', 'searching'],
  ['find_editable_workspace_records', 'searching'],
  ['read_saved_scenario_outline', 'scenario'],
  ['read_saved_report_summary', 'reports'],
  ['find_saved_report_steps', 'reports'],
  ['read_saved_report_assertion', 'reports'],
  ['read_saved_run_status', 'run'],
  ['read_saved_run_evidence', 'run'],
  ['read_saved_journey_progress', 'journey'],
  ['find_saved_changes_reviews', 'review'],
])

type AppResult = {
  text: string
  records: readonly ConversationRecord[]
  evidence?: unknown
  requiresReview?: boolean
}
type CapabilityKind = 'read' | 'navigation' | 'editable draft' | 'saved draft' | 'human handoff'
type MinimalTool =
  | 'latest_saved_report'
  | 'recent_run_outcomes'
  | 'read_studio_inventory'
  | 'saved_scenario_inventory'
  | 'open_workspace_collection'
  | 'find_saved_workspace_records'
  | 'read_saved_scenario_outline'
  | 'read_saved_report_summary'
  | 'find_published_stage_versions'
  | 'find_saved_changes_reviews'
  | 'find_editable_workspace_records'
  | 'find_current_journey_templates'
  | 'read_saved_run_evidence'
  | 'find_saved_report_steps'
  | 'read_saved_report_assertion'

const count = z.number().int().nonnegative()
const latestOutput = z.union([
  z.object({ available: z.literal(false) }).strict(),
  z
    .object({
      available: z.literal(true),
      status: z.nativeEnum(TestRunStatus),
      result: z.nativeEnum(TestRunResult),
      health: z.nativeEnum(TestRunEvidenceHealth),
    })
    .strict(),
])
const outcomesOutput = z
  .object({
    days: count,
    total: count,
    counts: z.object({ PASSED: count, FAILED: count, BLOCKED: count, CANCELLED: count, PENDING: count }).strict(),
  })
  .strict()
const studioOutput = z.object({ stages: count, templates: count }).strict()
const scopeUnavailable = { status: 'scope_unavailable' } as const
const invalid = { status: 'invalid' } as const
const unavailable = { status: 'unavailable' } as const

const workspaceAreas = {
  scenarios: ['TEST_CASE', 'Test scenarios'],
  suites: ['TEST_SUITE', 'Test suites'],
  modules: ['MODULE', 'Modules'],
  journeys: ['QUALITY_JOURNEY', 'Journeys'],
  runs: ['TEST_RUN', 'Test runs'],
  reports: ['REPORT', 'Reports'],
  case_templates: ['CASE_TEMPLATE', 'Scenario templates'],
  environments: ['ENVIRONMENT', 'Environments'],
  locators: ['LOCATOR', 'Locators'],
  locator_groups: ['LOCATOR_GROUP', 'Locator groups'],
  step_definitions: ['STEP_DEFINITION', 'Actions'],
  tags: ['TAG', 'Tags'],
  studio: ['STUDIO', 'Studio'],
  changes: ['CHANGES', 'Changes'],
  export_ci: ['EXPORT_CI', 'Export & CI'],
  ai_providers: ['SETTINGS', 'AI providers'],
  knowledge: ['KNOWLEDGE', 'Knowledge'],
  help: ['HELP', 'Help'],
  workspace_settings: ['WORKSPACE_SETTINGS', 'Workspace settings'],
  agent_setup: ['AGENT_SETUP', 'Agent setup'],
  ci_status: ['CI_STATUS', 'GitHub Actions status'],
} as const satisfies Record<string, readonly [ConversationRecord['kind'], string]>

const area = z.enum([
  'scenarios',
  'suites',
  'modules',
  'journeys',
  'runs',
  'reports',
  'case_templates',
  'environments',
  'locators',
  'locator_groups',
  'step_definitions',
  'tags',
  'studio',
  'changes',
  'export_ci',
  'ai_providers',
  'knowledge',
  'help',
  'workspace_settings',
  'agent_setup',
  'ci_status',
])
const offeredAreas = area.options.filter(option => journeyStudioEnabled || option !== 'studio')
const studioTools: ReadonlySet<string> = new Set([
  'read_studio_inventory',
  'find_published_stage_versions',
  'find_current_journey_templates',
  'review_current_journey_template',
  'review_published_stage_version',
  'preview_published_stage',
])
const createArea = z.enum([
  'scenarios',
  'modules',
  'journeys',
  'case_templates',
  'environments',
  'locators',
  'locator_groups',
  'step_definitions',
  'tags',
])
const exactKind = z.enum([
  'TEST_CASE',
  'TEST_SUITE',
  'CASE_TEMPLATE',
  'MODULE',
  'TAG',
  'ENVIRONMENT',
  'LOCATOR',
  'LOCATOR_GROUP',
])
const hash = z.string().regex(/^sha256:[0-9a-f]{64}$/)
const countOutput = z.object({ savedScenarioCount: z.number().int().nonnegative() }).strict()
const areaOutput = z.object({ area }).strict()
const recordRefs = z
  .object({
    refs: z.array(z.object({ kind: z.enum(workspaceRecordKinds), id: qualityJourneyIdentifierSchema }).strict()).max(8),
  })
  .strict()
const outlineOutput = z.object({ authoredStepCount: z.number().int().nonnegative() }).strict()
const reportOutput = z
  .object({
    savedFeatureCount: z.number().int().nonnegative(),
    linkedTestCaseCount: z.number().int().nonnegative(),
  })
  .strict()
const stageRefs = z
  .object({
    refs: z.array(z.object({ stageVersionId: qualityJourneyIdentifierSchema, definitionHash: hash }).strict()).max(6),
  })
  .strict()
const changeRefs = z
  .object({
    refs: z
      .array(
        z
          .object({
            operationId: qualityJourneyIdentifierSchema,
            state: z.nativeEnum(CollaborationOperationState),
          })
          .strict(),
      )
      .max(6),
  })
  .strict()
const editableRefs = z
  .object({
    refs: z.array(z.object({ kind: exactKind, id: qualityJourneyIdentifierSchema }).strict()).max(8),
  })
  .strict()
const templateRefs = z
  .object({
    refs: z.array(z.object({ versionId: qualityJourneyIdentifierSchema }).strict()).max(6),
  })
  .strict()
const evidenceState = z.enum(['available', 'missing', 'not_verified', 'pending'])
const runEvidenceOutput = z
  .object({
    status: z.nativeEnum(TestRunStatus),
    result: z.nativeEnum(TestRunResult),
    report: evidenceState,
    seal: z.enum(['verified', 'unsealed', 'mismatch']).nullable(),
    matchedScenarios: z.number().int().nonnegative().nullable(),
    expectedScenarios: z.number().int().nonnegative().nullable(),
  })
  .strict()
const evidenceExplanation: Record<z.infer<typeof evidenceState>, string> = {
  available: 'The run report is currently readable and its recorded evidence passes validation.',
  missing: 'The run report is currently missing or unreadable. The saved status alone does not verify an observation.',
  not_verified: 'The available run evidence could not be verified. Open the run for its recorded status and evidence.',
  pending: 'The run has no completed evidence to review yet.',
}
const reportStepProjection = z.object({ reportStepId: qualityJourneyIdentifierSchema }).strict()
const assertionProjection = z
  .object({
    state: z.enum(['observed_failed', 'observed_passed', 'missing', 'incomplete', 'stale']),
  })
  .strict()
const assertionText: Record<z.infer<typeof assertionProjection>['state'], string> = {
  observed_failed: 'The sealed report records the exact approved step as failed.',
  observed_passed: 'The sealed report records the exact approved step as passed.',
  missing: 'The retained report artifact is unavailable. There is no current evidence for this step.',
  incomplete: 'Appraise has no completed, sealed observation for this step.',
  stale: 'Appraise could not verify this step against the retained report bytes and exact approval.',
}
/** Chat opens a panel for these replies, which it recognizes by their opening words. */
const panelReplies = new Set(['review_superseded_tests', 'review_feature_history'])
const filterText = z.string().trim().max(160)
const runResults = z.enum(['ANY', 'PASSED', 'FAILED', 'BLOCKED', 'CANCELLED', 'PENDING'])
const runFilter = z
  .object({
    days: z.number().int().min(0).max(3650),
    result: runResults,
    environment: filterText,
    test: filterText,
    limit: z.number().int().min(1).max(25),
  })
  .strict()
const scenarioStatus = z.enum(['any', 'last_failed', 'never_run', 'sometimes_fails'])
const scenarioSort = z.enum(['name', 'most_failures', 'recently_run'])
const scenarioFilter = z
  .object({
    name: filterText,
    suite: filterText,
    status: scenarioStatus,
    sort: scenarioSort,
    limit: z.number().int().min(1).max(50),
  })
  .strict()
const logPart = z.enum(['end', 'errors'])
const requiredText = z.string().trim().min(1).max(512)
const optionalFilter = (what: string) => ({ type: 'string', description: what + ' Empty string for all.' })
const whichRun = { type: 'string', description: 'A run ID, its exact name, or latest for the newest run.' }
const reviewId = z.object({ runId: qualityJourneyIdentifierSchema }).strict()

function strictObject(properties: object = {}) {
  return { type: 'object', properties, required: Object.keys(properties), additionalProperties: false }
}

function defineTool<T extends z.ZodTypeAny>(tool: {
  name: string
  kind: CapabilityKind
  description: string
  schema: T
  parameters: object
  projection?: z.ZodTypeAny
  run: (args: z.output<T>) => Promise<AppResult | undefined>
}) {
  return {
    ...tool,
    async dispatch(raw: unknown) {
      const args = tool.schema.safeParse(raw)
      return args.success ? tool.run(args.data) : undefined
    },
  }
}

/**
 * App-side registry. The caller supplies the current server-resolved project. With shareResults, the
 * provider receives what each lookup read, without sign-in secrets, and writes the answer from it.
 * Otherwise the result stays local unless the policy enables a named minimal schema.
 * This module has no transport and does not approve, launch, publish, or edit records.
 * Its only write saves the tests Chat drafted as new tests.
 */
export function bindProjectChatTools(
  targetProjectId: string,
  policy: { approvedMinimalTools?: readonly MinimalTool[]; shareResults?: boolean } = {},
) {
  const approved = new Set(policy.approvedMinimalTools)
  const registry = [
    defineTool({
      name: 'read_project_overview',
      kind: 'read',
      description:
        'Read this project’s suites, environments, newest Journeys, and how many saved scenarios and runs it has.',
      schema: z.object({}).strict(),
      parameters: strictObject(),
      run: () => readProjectOverview(targetProjectId),
    }),
    defineTool({
      name: 'list_test_runs',
      kind: 'read',
      description:
        'List test runs, newest first, with result, environment, start, duration and how many scenarios passed or failed. Also totals every matching run. Use for pass rates, comparisons and history.',
      schema: runFilter,
      parameters: strictObject({
        days: { type: 'integer', description: 'Only runs started in this many past days. 0 for all time.' },
        result: { type: 'string', enum: runResults.options },
        environment: optionalFilter('Part of an environment name.'),
        test: optionalFilter('Part of a run, scenario or suite name.'),
        limit: { type: 'integer', description: 'How many runs to list, 1 to 25.' },
      }),
      run: filter => listTestRuns(targetProjectId, filter),
    }),
    defineTool({
      name: 'read_test_run',
      kind: 'read',
      description:
        'Read one run: every scenario’s result, and for failures the failed step, error text and likely cause. Use for which scenarios passed or failed and why.',
      schema: z.object({ run: requiredText }).strict(),
      parameters: strictObject({ run: whichRun }),
      run: ({ run }) => readTestRun(targetProjectId, run),
    }),
    defineTool({
      name: 'read_run_log',
      kind: 'read',
      description:
        'Read the raw runner log of one run. Use when the results of read_test_run do not explain what happened.',
      schema: z.object({ run: requiredText, part: logPart }).strict(),
      parameters: strictObject({
        run: whichRun,
        part: { type: 'string', enum: logPart.options, description: 'The end of the log, or only error output.' },
      }),
      run: ({ run, part }) => readRunLog(targetProjectId, run, part),
    }),
    defineTool({
      name: 'list_test_scenarios',
      kind: 'read',
      description:
        'List saved test scenarios with their suites, last result, and how often each passed or failed. Use for tests in a suite, never-run tests, and tests that fail most.',
      schema: scenarioFilter,
      parameters: strictObject({
        name: optionalFilter('Part of a scenario title.'),
        suite: optionalFilter('Part of a suite name.'),
        status: { type: 'string', enum: scenarioStatus.options },
        sort: { type: 'string', enum: scenarioSort.options },
        limit: { type: 'integer', description: 'How many scenarios to list, 1 to 50.' },
      }),
      run: filter => listTestScenarios(targetProjectId, filter),
    }),
    defineTool({
      name: 'read_test_scenario',
      kind: 'read',
      description: 'Read what one saved test scenario does: its steps, suites, tags and latest results.',
      schema: z.object({ scenario: requiredText }).strict(),
      parameters: strictObject({ scenario: { type: 'string', description: 'The scenario’s title or ID.' } }),
      run: ({ scenario }) => readTestScenario(targetProjectId, scenario),
    }),
    defineTool({
      name: 'saved_scenario_inventory',
      kind: 'read',
      description: 'Count saved test scenarios in this project. Excludes archived scenarios and run outcomes.',
      schema: z.object({}).strict(),
      parameters: strictObject(),
      projection: countOutput,
      async run() {
        const count = await countSavedScenarios(targetProjectId)
        return {
          evidence: { savedScenarioCount: count },
          text: `This project has ${count} saved test scenario${count === 1 ? '' : 's'}.`,
          records: [{ kind: 'TEST_CASE', id: targetProjectId, destination: 'list', title: 'Open Test scenarios' }],
        }
      },
    }),
    defineTool({
      name: 'review_superseded_tests',
      kind: 'human handoff',
      description:
        'Open a local comparison of older tests and potential replacements across Journeys and repository changes. Each archive requires separate human review.',
      schema: z.object({}).strict(),
      parameters: strictObject(),
      async run() {
        return {
          text: coverageIntro + ' Review candidates below. No tests have been changed.',
          records: [{ kind: 'TEST_CASE', id: targetProjectId, destination: 'list', title: 'Open active tests' }],
        }
      },
    }),
    defineTool({
      name: 'review_feature_history',
      kind: 'read',
      description:
        'Trace local code diffs and reverse dependencies since each test ran. Open the local impact panel for affected features and suggested retests. Use * for all features.',
      schema: z.object({ feature: z.string().trim().min(1).max(120), project: z.string().trim().max(160) }).strict(),
      parameters: strictObject({
        feature: { type: 'string', description: 'Feature or functionality name only.' },
        project: {
          type: 'string',
          description: 'Exact project name if explicitly named by the user, otherwise empty string.',
        },
      }),
      async run({ feature, project }) {
        const target = await prisma.targetProject.findUniqueOrThrow({
          where: { id: targetProjectId },
          select: { displayName: true },
        })
        if (project && normalized(project) !== normalized(target.displayName))
          return { text: 'Select the requested project before reviewing its history.', records: [] }
        return { text: feature === '*' ? historyIntro : historyIntro + ' Feature — ' + feature, records: [] }
      },
    }),
    defineTool({
      name: 'investigate_feature_results',
      kind: 'read',
      description:
        'Find the newest test results for a named feature across modules, suites, scenarios, Journey runs and reports. Checks the matching tests and evidence locally. Use a concise feature name without project or request wording.',
      schema: z.object({ feature: z.string().trim().min(1).max(120), project: z.string().trim().max(160) }).strict(),
      parameters: strictObject({
        feature: { type: 'string', description: 'Feature or functionality name only.' },
        project: {
          type: 'string',
          description: 'Exact project name if explicitly named by the user, otherwise empty string.',
        },
      }),
      async run({ feature, project }) {
        const { content, records } = await answerFeatureResults(targetProjectId, feature, project)
        return { text: content, records }
      },
    }),
    defineTool({
      name: 'latest_saved_report',
      projection: latestOutput,
      kind: 'read',
      description: 'Read the newest saved report in this project, including its run result and evidence health.',
      schema: z.object({}).strict(),
      parameters: strictObject(),
      async run() {
        const { items } = await answerConversationReportRequest(targetProjectId, { kind: 'RECENT' })
        const latest = items[0]
        if (!latest)
          return { evidence: { available: false }, text: 'This project has no saved reports yet.', records: [] }
        return {
          evidence: { available: true, status: latest.status, result: latest.result, health: latest.evidenceHealth },
          text: `Latest saved report for “${latest.name.slice(0, 200)}” (${formatDateTime(latest.createdAt)}). Run status: ${latest.status}. Result: ${latest.result}. Evidence: ${latest.evidenceHealth}.`,
          records: [{ kind: 'REPORT', id: latest.id, title: 'Open latest report' }],
        }
      },
    }),
    defineTool({
      name: 'recent_run_outcomes',
      projection: outcomesOutput,
      kind: 'read',
      description: 'Summarize recent completed test runs and outcomes for this project.',
      schema: z.object({}).strict(),
      parameters: strictObject(),
      async run() {
        const { content, records, outcomes } = await answerProjectRunStats(targetProjectId)
        return { text: content, records, evidence: outcomes }
      },
    }),
    defineTool({
      name: 'open_workspace_collection',
      kind: 'navigation',
      description:
        'Offer a native collection link in this project. Links leave all actions and permissions to the user.',
      schema: z.object({ area: area.refine(option => offeredAreas.includes(option)) }).strict(),
      parameters: strictObject({ area: { type: 'string', enum: offeredAreas } }),
      projection: areaOutput,
      async run({ area: selected }) {
        const [kind, title] = workspaceAreas[selected]
        return {
          evidence: { area: selected },
          text: `Open ${title} for the current project.`,
          records: [{ kind, id: targetProjectId, destination: 'list', title: `Open ${title}` }],
        }
      },
    }),
    defineTool({
      name: 'draft_test_suite',
      kind: 'editable draft',
      description: 'Offer the editable new-suite form with the requested name. The user chooses its module and saves.',
      schema: suitePrefillSchema.required(),
      parameters: strictObject({ name: { type: 'string', description: 'Exact requested suite name.' } }),
      async run({ name }) {
        const proposal = answerSuiteCreation(targetProjectId, name)
        if (proposal.records.length) return { text: proposal.content, records: proposal.records }
      },
    }),
    defineTool({
      name: 'save_drafted_tests',
      kind: 'saved draft',
      description:
        'Save the tests you write for the user as new tests and show a preview. Organize them by actual feature module and coherent suite, matching existing project taxonomy; use separate calls for different module/suite groups. Use it whenever the user asks you to write a test. Nothing runs. Use the page paths, labels and results the user gave. If you would have to guess a page or its result, ask instead.',
      schema: draftedTestsSchema,
      parameters: draftedTestsParameters,
      async run(draft) {
        const { content, records } = await saveDraftedTests(targetProjectId, draft, chatReplyCancellation.getStore())
        return { text: content, records }
      },
    }),
    defineTool({
      name: 'draft_guided_scenario',
      kind: 'editable draft',
      description:
        'Only when the user wants to write the steps themselves: suggest a title and short description for a new guided scenario. The human chooses its suite, authors steps, and saves through the native guided editor.',
      schema: scenarioEditorPrefill.omit({ kind: true }),
      parameters: strictObject({ title: { type: 'string' }, description: { type: 'string' } }),
      async run({ title, description }) {
        return {
          text: 'Review the suggestion in the guided scenario editor. Choose a suite and add steps before saving the draft.',
          records: [
            {
              kind: 'TEST_CASE',
              id: targetProjectId,
              destination: 'create',
              title: 'Review guided scenario draft',
              editorPrefill: { kind: 'scenario', title, description },
            },
          ],
        }
      },
    }),
    defineTool({
      name: 'review_saved_scenario_drafts',
      kind: 'human handoff',
      description:
        'Find saved, unpublished guided scenario drafts by name in this project. The native editor keeps the current draft revision and handles edits and Save.',
      schema: z.object({ query: z.string().trim().min(1).max(120) }).strict(),
      parameters: strictObject({ query: { type: 'string' } }),
      async run({ query }) {
        const term = query.toLowerCase()
        const drafts = (await listScenarioDrafts(targetProjectId))
          .filter(draft => !draft.publication && draft.title.toLowerCase().includes(term))
          .slice(0, 6)
        return {
          text: drafts.length
            ? 'Open the saved scenario draft in Authoring to review its current revision.'
            : 'No matching unpublished scenario draft in this project.',
          records: drafts.map(draft => ({ kind: 'SCENARIO_DRAFT', id: draft.id, title: draft.title })),
        }
      },
    }),
    defineTool({
      name: 'draft_workspace_module',
      kind: 'editable draft',
      description:
        'Suggest a name for a new workspace module. The human can edit the name, select the parent, and save the native form.',
      schema: moduleEditorPrefill.omit({ kind: true }),
      parameters: strictObject({ name: { type: 'string' } }),
      async run({ name }) {
        return {
          text: 'Review the suggested module name and parent in the native editor. Save there to create the module.',
          records: [
            {
              kind: 'MODULE',
              id: targetProjectId,
              destination: 'create',
              title: 'Review module draft',
              editorPrefill: { kind: 'module', name },
            },
          ],
        }
      },
    }),
    defineTool({
      name: 'draft_workspace_locator',
      kind: 'editable draft',
      description:
        'Suggest a name for a locator. The human provides or picks the selector in the native editor, chooses the group and saves. No browser action is started.',
      schema: locatorEditorPrefill.omit({ kind: true }),
      parameters: strictObject({ name: { type: 'string' } }),
      async run({ name }) {
        return {
          text: 'Review the locator name. Choose its module and group, then enter or pick a selector in the native editor before saving.',
          records: [
            {
              kind: 'LOCATOR',
              id: targetProjectId,
              destination: 'create',
              title: 'Review locator draft',
              editorPrefill: { kind: 'locator', name },
            },
          ],
        }
      },
    }),
    defineTool({
      name: 'draft_reusable_step_definition',
      kind: 'editable draft',
      description:
        'Propose an editable title, purpose and readable Gherkin sentence in the Actions editor (Actions were called Step Definitions). The human saves, connects, verifies and reviews later.',
      schema: stepEditorPrefill.omit({ kind: true }),
      parameters: strictObject({
        title: { type: 'string' },
        description: { type: 'string' },
        signature: { type: 'string' },
      }),
      async run(values) {
        return {
          text: 'Review the proposed text in the action editor. Save after editing. The action still has to be checked and published by a person.',
          records: [
            {
              kind: 'STEP_DEFINITION',
              id: targetProjectId,
              destination: 'create',
              title: 'Review action draft',
              editorPrefill: { kind: 'step-definition', ...values },
            },
          ],
        }
      },
    }),
    defineTool({
      name: 'review_reusable_step_definitions',
      kind: 'human handoff',
      description:
        'Find ready versions in the shared Actions library (Actions were called Step Definitions) and offer exact references for the user to review. This cannot create a version, change an existing definition or publish.',
      schema: z.object({ query: z.string().trim().min(1).max(120) }).strict(),
      parameters: strictObject({ query: { type: 'string' } }),
      async run({ query }) {
        const matches = searchReadyStepDefinitions(await readyStepDefinitionRowsForSearch(prisma), {
          intent: query,
        }).slice(0, 5)
        return {
          text: matches.length
            ? 'Choose the exact version. Built-in actions can’t be changed. You can make new versions of your own.'
            : 'No matching action was found.',
          records: matches.map(({ value }) => ({
            kind: 'STEP_DEFINITION_REVIEW',
            id: value.step.id,
            title: `${value.title.slice(0, 100)} v${value.step.version}`,
            stepReference: { version: value.step.version, definitionHash: value.step.definitionHash },
          })),
        }
      },
    }),
    defineTool({
      name: 'open_new_record_editor',
      kind: 'human handoff',
      description:
        'Open the first-party editor for creating a record. The user fills in the form and chooses whether to save.',
      schema: z.object({ area: createArea }).strict(),
      parameters: strictObject({ area: { type: 'string', enum: createArea.options } }),
      async run({ area: selected }) {
        const [kind, title] = workspaceAreas[selected]
        return {
          text: `Open the ${title} editor. Review and save the new record there.`,
          records: [{ kind, id: targetProjectId, destination: 'create', title: `New record · ${title}` }],
        }
      },
    }),
    defineTool({
      name: 'find_saved_workspace_records',
      kind: 'read',
      description:
        'Find up to eight saved scenarios, suites, scenario templates, runs, or reports by literal name text, or list the most recent with an empty query. Returns names with scoped links for the user.',
      schema: z.object({ kind: z.enum(workspaceRecordKinds), query: z.string().trim().max(160) }).strict(),
      parameters: strictObject({ kind: { type: 'string', enum: workspaceRecordKinds }, query: { type: 'string' } }),
      projection: recordRefs,
      async run(args) {
        const answer = await answerWorkspaceRequest(targetProjectId, args)
        const refs = answer.records.map(({ kind, id }) => ({ kind, id }))
        return { text: answer.content, records: answer.records, evidence: { refs } }
      },
    }),
    defineTool({
      name: 'find_editable_workspace_records',
      kind: 'read',
      description:
        'Find up to eight exact references to editable entities in the selected project by literal name. Use this before opening an exact native editor.',
      schema: z.object({ kind: exactKind, query: z.string().trim().min(1).max(120) }).strict(),
      parameters: strictObject({ kind: { type: 'string', enum: exactKind.options }, query: { type: 'string' } }),
      projection: editableRefs,
      async run({ kind, query }) {
        const answer = await answerEntityLookup(targetProjectId, { kind, query, match: 'contains' })
        const refs = answer.records.map(({ kind, id }) => ({ kind, id }))
        return {
          evidence: { refs },
          text: refs.length ? `Found ${refs.length} matching records in this project.` : answer.content,
          records: answer.records,
        }
      },
    }),
    defineTool({
      name: 'review_saved_workspace_record',
      kind: 'human handoff',
      description:
        'Resolve an exact saved record ID within this project and open its existing editor. No edit is applied.',
      schema: z.object({ kind: exactKind, recordId: qualityJourneyIdentifierSchema }).strict(),
      parameters: strictObject({ kind: { type: 'string', enum: exactKind.options }, recordId: { type: 'string' } }),
      async run({ kind, recordId }) {
        const answer = await answerEntityLookup(targetProjectId, { kind, match: 'id', query: recordId })
        return { text: answer.content, records: answer.records }
      },
    }),
    defineTool({
      name: 'read_saved_run_status',
      kind: 'read',
      description: 'Read status and evidence links for one exact saved run in this project.',
      schema: reviewId,
      parameters: strictObject({ runId: { type: 'string' } }),
      async run({ runId }) {
        const answer = await answerRunStatus(targetProjectId, '', { kind: 'TEST_RUN', id: runId })
        return { text: answer.content, records: answer.records }
      },
    }),
    defineTool({
      name: 'read_saved_run_evidence',
      kind: 'read',
      description:
        'Check current report availability and verified scenario counts for an exact saved run. No logs, artifact contents, or paths leave Appraise.',
      schema: reviewId,
      parameters: strictObject({ runId: { type: 'string' } }),
      projection: runEvidenceOutput,
      async run({ runId }) {
        const run = await prisma.testRun.findFirst({
          where: { id: runId, targetProjectId },
          select: { id: true, runId: true },
        })
        if (!run) return
        const summary = await summarizeRunEvidence(run.runId, undefined, undefined, { id: run.id, targetProjectId })
        const report = !summary.completed
          ? 'pending'
          : summary.missingArtifacts.length
            ? 'missing'
            : summary.grade === 'valid'
              ? 'available'
              : 'not_verified'
        const seal = summary.reportByteVerification ?? null
        const matchedScenarios = report === 'available' ? summary.counts.matchedScenarios : null
        const expectedScenarios = report === 'available' ? summary.counts.expectedTestCases : null
        const explanation =
          seal && (report === 'available' || seal === 'mismatch')
            ? reportByteVerificationMessage[seal]
            : evidenceExplanation[report]
        const counts =
          matchedScenarios === null ? '' : ` ${matchedScenarios} of ${expectedScenarios} expected scenarios matched.`
        return {
          evidence: {
            status: summary.status,
            result: summary.result,
            report,
            seal,
            matchedScenarios,
            expectedScenarios,
          },
          text: `${explanation}${counts} Open the run for full evidence and current artifact availability.`,
          records: [{ kind: 'TEST_RUN', id: run.id, title: 'Open run evidence' }],
        }
      },
    }),
    defineTool({
      name: 'read_saved_scenario_outline',
      kind: 'read',
      description:
        'Read the authored step count for one exact saved scenario in this project. A record link opens the full scenario in Appraise.',
      schema: z.object({ scenarioId: qualityJourneyIdentifierSchema }).strict(),
      parameters: strictObject({ scenarioId: { type: 'string' } }),
      projection: outlineOutput,
      async run({ scenarioId }) {
        const scenario = await getTestCaseByIdOrThrow(scenarioId, targetProjectId)
        const authoredStepCount = scenario.steps.length
        return {
          evidence: { authoredStepCount },
          text: `“${scenario.title.slice(0, 180)}” has ${authoredStepCount} saved steps.`,
          records: [{ kind: 'TEST_CASE', id: scenario.id, title: 'Open saved scenario' }],
        }
      },
    }),
    defineTool({
      name: 'read_saved_report_summary',
      kind: 'read',
      description:
        'Read a saved report summary for one exact scoped report. Reports are observed evidence. Raw files and logs remain in Appraise.',
      schema: z.object({ reportId: qualityJourneyIdentifierSchema }).strict(),
      parameters: strictObject({ reportId: { type: 'string' } }),
      projection: reportOutput,
      async run({ reportId }) {
        const report = await prisma.report.findFirst({
          where: { id: reportId, targetProjectId, testRun: { targetProjectId } },
          select: { id: true, testRunId: true, _count: { select: { features: true, testCases: true } } },
        })
        if (!report) return
        const status = await answerRunStatus(targetProjectId, report.testRunId, { kind: 'REPORT', id: report.id })
        if (!status.records.some(record => record.kind === 'TEST_RUN')) return
        const { features: savedFeatureCount, testCases: linkedTestCaseCount } = report._count
        return {
          evidence: { savedFeatureCount, linkedTestCaseCount },
          text: `The saved report has ${savedFeatureCount} feature groups and ${linkedTestCaseCount} linked test scenarios. ${status.content}`,
          records: [{ kind: 'REPORT', id: report.id, title: 'Open exact report' }],
        }
      },
    }),
    defineTool({
      name: 'find_saved_report_steps',
      kind: 'read',
      description:
        'Find the exact saved step in one selected-project report by literal name. A saved row is only a reference, not proof of execution.',
      schema: z.object({ reportId: qualityJourneyIdentifierSchema, query: z.string().trim().min(1).max(120) }).strict(),
      parameters: strictObject({ reportId: { type: 'string' }, query: { type: 'string' } }),
      projection: reportStepProjection,
      async run({ reportId, query }) {
        const steps = await findLinkedReportSteps(targetProjectId, reportId, query)
        if (!steps) return
        return {
          evidence: steps.length === 1 ? { reportStepId: steps[0].id } : undefined,
          text:
            steps.length === 1
              ? 'Found a matching saved report step.'
              : steps.length
                ? 'Several report steps match. Choose the exact step to review.'
                : 'No saved report step matches in this project.',
          records: steps.map(step => ({
            kind: 'REPORT',
            id: reportId,
            reportStepId: step.id,
            title: step.name.slice(0, 120),
          })),
          requiresReview: steps.length > 1,
        }
      },
    }),
    defineTool({
      name: 'read_saved_report_assertion',
      kind: 'read',
      description:
        'Verify the selected report step against its archived approval and currently readable sealed evidence. Returns only the observed outcome or evidence availability.',
      schema: z
        .object({ reportId: qualityJourneyIdentifierSchema, reportStepId: qualityJourneyIdentifierSchema })
        .strict(),
      parameters: strictObject({ reportId: { type: 'string' }, reportStepId: { type: 'string' } }),
      projection: assertionProjection,
      async run({ reportId, reportStepId }) {
        const result = await readReportAssertionObservation({ reportId, reportStepId, targetProjectId })
        if (!result) return
        return {
          evidence: result,
          text: assertionText[result.state],
          records: [{ kind: 'REPORT', id: reportId, reportStepId, title: 'Review exact report step' }],
        }
      },
    }),
    defineTool({
      name: 'read_saved_journey_progress',
      kind: 'read',
      description:
        'Read the current stage, lifecycle status, and review attention for one exact Journey in the current project.',
      schema: z.object({ journeyId: qualityJourneyIdentifierSchema }).strict(),
      parameters: strictObject({ journeyId: { type: 'string' } }),
      async run({ journeyId }) {
        const current = await getQualityJourneyStatusSnapshot({ journeyId, targetProjectId })
        return {
          text: `Journey stage: ${current.lifecycle.stage}. Status: ${current.lifecycle.status}. ${current.attention.awaitingExecutionConsent ? 'Open the Journey to review its pending run permission.' : ''}`.trim(),
          records: [{ kind: 'QUALITY_JOURNEY', id: journeyId, title: 'Open saved Journey' }],
          requiresReview: current.attention.awaitingExecutionConsent,
        }
      },
    }),
    defineTool({
      name: 'find_saved_changes_reviews',
      kind: 'read',
      description:
        'Find up to six recent saved Changes reviews and states for this project. Reads local records, with no remote check.',
      schema: z.object({}).strict(),
      parameters: strictObject(),
      projection: changeRefs,
      async run() {
        const changes = await readCollaborationChanges(targetProjectId)
        const recent = changes?.history.slice(0, 6) ?? []
        const refs = recent.map(({ id, state }) => ({ operationId: id, state }))
        return {
          evidence: { refs },
          text: recent.length
            ? `Found ${recent.length} recent saved Changes reviews.`
            : 'No saved Changes reviews in this project.',
          records: [{ kind: 'CHANGES', id: targetProjectId, destination: 'list', title: 'Open Changes' }],
        }
      },
    }),
    defineTool({
      name: 'review_saved_change',
      kind: 'human handoff',
      description:
        'Open one saved Changes review from this project. Reads saved state only and does not check the remote or apply anything.',
      schema: z.object({ operationId: qualityJourneyIdentifierSchema }).strict(),
      parameters: strictObject({ operationId: { type: 'string' } }),
      async run({ operationId }) {
        const review = await readCollaborationOperation(targetProjectId, operationId)
        if (!review) return
        return {
          text: `Saved change status: ${review.state}. Open Changes to review the current scope and available actions.`,
          records: [{ kind: 'CHANGES_REVIEW', id: operationId, title: 'Open saved Changes review' }],
        }
      },
    }),
    defineTool({
      name: 'review_approved_rerun',
      kind: 'human handoff',
      description:
        'Review whether one exact historical run can use the existing rerun permission card. This performs no preflight launch or approval.',
      schema: reviewId,
      parameters: strictObject({ runId: { type: 'string' } }),
      async run({ runId }) {
        const answer = await answerHistoricalRerun(targetProjectId, '', { kind: 'TEST_RUN', id: runId })
        return { text: answer.content, records: answer.records }
      },
    }),
    defineTool({
      name: 'read_studio_inventory',
      projection: studioOutput,
      kind: 'read',
      description:
        'Read the number of published stage versions and current saved Journey templates for this project. Opens Studio for authoring.',
      schema: z.object({}).strict(),
      parameters: strictObject(),
      async run() {
        const [stages, templates] = await Promise.all([
          listJourneyStageVersions(targetProjectId),
          listJourneyTemplates(targetProjectId),
        ])
        return {
          evidence: { stages: stages.length, templates: templates.length },
          text: `Studio has ${stages.length} published stage versions and ${templates.length} current saved templates.`,
          records: [{ kind: 'STUDIO', id: targetProjectId, destination: 'list', title: 'Open Studio' }],
        }
      },
    }),
    defineTool({
      name: 'find_published_stage_versions',
      kind: 'read',
      description:
        'Find exact published stage versions in this project by a literal title or stage key search. Returns version references suitable for synthetic preview.',
      schema: z.object({ query: z.string().trim().min(1).max(120) }).strict(),
      parameters: strictObject({ query: { type: 'string', description: 'A stage title or key to find.' } }),
      projection: stageRefs,
      async run({ query }) {
        const term = query.toLowerCase()
        const matches = (await listJourneyStageVersions(targetProjectId))
          .filter(stage => stage.stageKey.includes(term) || stage.definition.title.toLowerCase().includes(term))
          .slice(0, 6)
        const refs = matches.map(({ id, definitionHash }) => ({ stageVersionId: id, definitionHash }))
        const seen = matches.map(stage => `“${stage.definition.title.slice(0, 100)}” v${stage.version}`).join(', ')
        return {
          evidence: { refs },
          text: matches.length
            ? `Published stage versions found: ${seen}.`
            : 'No matching published stage version in this project.',
          records: [
            { kind: 'STUDIO', id: targetProjectId, destination: 'list', title: 'Review published versions in Studio' },
          ],
        }
      },
    }),
    defineTool({
      name: 'find_current_journey_templates',
      kind: 'read',
      description:
        'Find up to six matching current Journey template versions by literal name. Excludes archived and superseded versions.',
      schema: z.object({ query: z.string().trim().min(1).max(80) }).strict(),
      parameters: strictObject({ query: { type: 'string' } }),
      projection: templateRefs,
      async run({ query }) {
        const term = query.toLowerCase()
        const matches = (await listJourneyTemplates(targetProjectId))
          .filter(template => template.name.toLowerCase().includes(term))
          .slice(0, 6)
        return {
          evidence: { refs: matches.map(template => ({ versionId: template.id })) },
          text: matches.length
            ? `Found ${matches.length} current Journey template versions.`
            : 'No current templates matched in this project.',
          records: [{ kind: 'STUDIO', id: targetProjectId, destination: 'list', title: 'Open Journey Templates' }],
        }
      },
    }),
    defineTool({
      name: 'review_current_journey_template',
      kind: 'human handoff',
      description:
        'Open the exact current Journey template in its native Studio editor. The human chooses to edit, preview or save a new version.',
      schema: z.object({ versionId: qualityJourneyIdentifierSchema }).strict(),
      parameters: strictObject({ versionId: { type: 'string' } }),
      async run({ versionId }) {
        const current = (await listJourneyTemplates(targetProjectId)).find(template => template.id === versionId)
        if (!current) return
        return {
          text: `Review template version ${current.version} in Studio. Finish or discard an existing draft before editing this template.`,
          records: [{ kind: 'STUDIO_TEMPLATE', id: current.id, title: 'Review exact Journey template' }],
        }
      },
    }),
    defineTool({
      name: 'review_published_stage_version',
      kind: 'human handoff',
      description:
        'Open the exact published Studio stage by version ID and definition hash. Use the native editor to preview or decide whether to publish a new version.',
      schema: z.object({ stageVersionId: qualityJourneyIdentifierSchema, definitionHash: hash }).strict(),
      parameters: strictObject({ stageVersionId: { type: 'string' }, definitionHash: { type: 'string' } }),
      async run({ stageVersionId, definitionHash }) {
        const version = (await listJourneyStageVersions(targetProjectId)).find(
          item => item.id === stageVersionId && item.definitionHash === definitionHash,
        )
        if (!version) return
        return {
          text: `Open published stage version ${version.version} in Studio. Any new version still requires preview and publication in the editor.`,
          records: [
            {
              kind: 'STUDIO_STAGE',
              id: version.id,
              stageDefinitionHash: definitionHash,
              title: 'Review exact Studio stage',
            },
          ],
        }
      },
    }),
    defineTool({
      name: 'preview_published_stage',
      kind: 'read',
      description:
        'Preview an exact published stage version on a synthetic Studio fixture. Does not pin, publish, approve or run a stage.',
      schema: z
        .object({
          stageVersionId: qualityJourneyIdentifierSchema,
          definitionHash: hash,
          fixture: journeyStageFixtureSchema,
        })
        .strict(),
      parameters: strictObject({
        stageVersionId: { type: 'string' },
        definitionHash: { type: 'string' },
        fixture: { type: 'string', enum: journeyStageFixtureSchema.options },
      }),
      async run({ stageVersionId, definitionHash, fixture }) {
        const versions = await listJourneyStageVersions(targetProjectId)
        const version = versions.find(item => item.id === stageVersionId && item.definitionHash === definitionHash)
        if (!version) return
        const preview = previewJourneyStageForPublication(version.definition, fixture)
        return {
          text: `Synthetic preview of “${preview.definition.title}” v${version.version} · ${preview.decision}. ${preview.output.summary}`,
          records: [{ kind: 'STUDIO', id: targetProjectId, destination: 'list', title: 'Review in Studio' }],
        }
      },
    }),
    defineTool({
      name: 'offer_saved_test_run',
      kind: 'human handoff',
      description:
        'Offer to run tests that are already saved: one test, one suite or all of them. The user reviews the list and starts it. Never starts a run itself. For Journey reruns use review_approved_rerun.',
      schema: z
        .object({
          scope: z.enum(['all', 'suite', 'test', 'any']),
          name: z.string().trim().max(160),
          environment: z.string().trim().max(160),
        })
        .strict()
        .refine(({ scope, name }) => (scope === 'all') === !name),
      parameters: strictObject({
        scope: { type: 'string', enum: ['all', 'suite', 'test', 'any'], description: 'Use any if unsure.' },
        name: { type: 'string', description: 'Suite or test name as the user gave it. Empty string for all.' },
        environment: { type: 'string', description: 'Environment name if the user gave one, otherwise empty string.' },
      }),
      async run({ scope, name, environment }) {
        const { content, records } = await answerSavedTestRun(targetProjectId, {
          scope,
          name,
          ...(environment && { environmentName: environment }),
        })
        return { text: content, records }
      },
    }),
    defineTool({
      name: 'review_standalone_export',
      kind: 'human handoff',
      description:
        'Check which saved tests can be exported as a standalone Playwright project and offer the download to the user. Covers the whole project. Does not set up CI or write to a remote.',
      schema: z.object({}).strict(),
      parameters: strictObject(),
      async run() {
        const { content, records } = await answerTestExport(targetProjectId, false)
        return { text: content, records }
      },
    }),
    defineTool({
      name: 'review_github_actions_readiness',
      kind: 'human handoff',
      description:
        'Check local export and setup prerequisites, then offer the native GitHub Actions status page. Contacts no remote and does not create a workflow or change a repository.',
      schema: z.object({}).strict(),
      parameters: strictObject(),
      async run() {
        const project = await resolveActiveProject({ urlProjectId: targetProjectId })
        if (project?.id !== targetProjectId) return
        const review = await previewPlaywrightProject(targetProjectId).then(
          () => 'ready' as const,
          (error: unknown) => {
            if (!(error instanceof ServiceError) || error.code !== 'CONFLICT') throw error
            return 'blocked' as const
          },
        )
        const preference = await readGithubSetupPreference(project)
        const setup =
          review === 'blocked'
            ? 'Approve and prepare tests before setting up this workflow.'
            : !project.canonicalPath
              ? 'Workflow setup requires a registered local checkout.'
              : !preference && !project.normalizedRemoteOrigin
                ? 'Choose a repository in the native Repository page before setup.'
                : 'Local export and checkout prerequisites are present. Review the setup in Export & CI.'
        return {
          text: `${setup} GitHub status has not been checked here.`,
          records: [
            { kind: 'EXPORT_CI', id: targetProjectId, destination: 'list', title: 'Review Export & CI' },
            { kind: 'CI_STATUS', id: targetProjectId, destination: 'list', title: 'Open GitHub Actions status' },
          ],
        }
      },
    }),
  ]
  const tools = registry.filter(tool => journeyStudioEnabled || !studioTools.has(tool.name))

  return {
    capabilities: tools.map(({ name, kind, projection }) => ({
      name,
      kind,
      output: projection ? 'minimal eligible' : 'local only',
    })),
    definitions: tools.map(({ name, description, parameters }) => ({
      type: 'function' as const,
      name,
      description,
      parameters,
      strict: true,
    })),
    async execute(name: string, input: string) {
      const tool = tools.find(candidate => candidate.name === name)
      if (!tool || input.length > maxToolArguments) return invalid
      let args: unknown
      try {
        args = JSON.parse(input)
      } catch {
        return invalid
      }
      if (!tool.schema.safeParse(args).success) return invalid
      try {
        const activity =
          toolActivity.get(tool.name) ??
          (['editable draft', 'saved draft', 'human handoff', 'navigation'].includes(tool.kind)
            ? 'interface'
            : undefined)
        if (activity && activity !== 'interface') reportChatActivity('query')
        const project = await prisma.targetProject.findUnique({
          where: { id: targetProjectId },
          select: { id: true },
        })
        if (!project) return scopeUnavailable

        if (activity && activity !== 'interface') completeChatActivity('query')
        if (activity) reportChatActivity(activity)
        const result = await tool.dispatch(args)
        if (!result) return invalid
        markChat('observation')
        const { text, records } = result
        const requiresReview =
          records.length > 0 &&
          (result.requiresReview === true || tool.kind === 'editable draft' || tool.kind === 'human handoff')
        const shared =
          policy.shareResults === true && !requiresReview && tool.kind !== 'saved draft' && !panelReplies.has(tool.name)
        // Without sharing, build a separate egress-shaped receipt. Never spread app records, text, or arguments into it.
        const projected = approved.has(tool.name as MinimalTool)
          ? tool.projection?.safeParse(result.evidence)
          : undefined
        const projection = shared
          ? {
              status: 'ok' as const,
              data: await projectDataForProvider(targetProjectId, {
                ...(insightTools.has(tool.name) ? {} : { text, records }),
                ...(result.evidence !== undefined && { facts: result.evidence }),
              }),
            }
          : projected?.success
            ? { status: 'ok' as const, data: projected.data }
            : { status: 'local_only' as const }
        if (activity && (activity !== 'interface' || records.length)) completeChatActivity(activity)
        return {
          status: 'ok' as const,
          result: { text, records },
          projection,
          requiresReview,
          ...(shared && { shared: true }),
          ...(tool.kind === 'saved draft' && { saved: true }),
        }
      } catch (error) {
        if (error instanceof ServiceError && error.code === 'NOT_FOUND') return invalid
        return unavailable
      }
    },
  }
}
export type ProjectChatTools = ReturnType<typeof bindProjectChatTools>
