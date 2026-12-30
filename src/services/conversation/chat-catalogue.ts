import { journeyStudioEnabled } from '@/lib/journey-studio'
import { markChat, reportChatActivity, completeChatActivity } from './chat-reply-progress'
import { independentProjectReads } from './independent-project-reads'
import type { ProjectChatTools } from './project-chat-tools'

/** Long enough for five drafted tests. Every other tool has its own smaller limits. */
export const maxToolArguments = 8_192

/** Offered on every message, because most questions about a project need one of them. */
export const insightTools: ReadonlySet<string> = new Set([
  'read_project_overview',
  'list_test_runs',
  'read_test_run',
  'read_run_log',
  'list_test_scenarios',
  'read_test_scenario',
])

// Deliberately closed. Adding a registry handler cannot silently grant it to a provider.
const categories = {
  scenarios: [
    'review_superseded_tests',
    'saved_scenario_inventory',
    'save_drafted_tests',
    'draft_guided_scenario',
    'review_saved_scenario_drafts',
    'read_saved_scenario_outline',
  ],
  authoring: [
    'draft_test_suite',
    'draft_workspace_module',
    'draft_workspace_locator',
    'draft_reusable_step_definition',
    'review_reusable_step_definitions',
  ],
  workspace: [
    'open_workspace_collection',
    'open_new_record_editor',
    'find_saved_workspace_records',
    'find_editable_workspace_records',
    'review_saved_workspace_record',
  ],
  execution: [
    'review_feature_history',
    'investigate_feature_results',
    'recent_run_outcomes',
    'read_saved_run_status',
    'read_saved_run_evidence',
    'review_approved_rerun',
    'offer_saved_test_run',
  ],
  reports: [
    'review_feature_history',
    'investigate_feature_results',
    'latest_saved_report',
    'read_saved_report_summary',
    'find_saved_report_steps',
    'read_saved_report_assertion',
  ],
  journeys: [
    'read_saved_journey_progress',
    'read_studio_inventory',
    'find_published_stage_versions',
    'find_current_journey_templates',
    'review_current_journey_template',
    'review_published_stage_version',
    'preview_published_stage',
  ],
  changes: [
    'find_saved_changes_reviews',
    'review_saved_change',
    'review_standalone_export',
    'review_github_actions_readiness',
  ],
}
const descriptions = {
  scenarios: 'write and save new tests, saved test scenarios, obsolete test review, outlines and drafts',
  authoring: 'suites, modules, locators and reusable steps',
  workspace:
    'list or find saved test scenarios, suites, runs and reports by name, navigate, open editors, environments, settings',
  execution: 'run saved tests or suites, results, evidence and rerun review',
  reports: 'feature results, saved reports, steps and assertions',
  journeys: journeyStudioEnabled ? 'Journey progress, Studio, stages and templates' : 'Journey progress',
  changes: 'collaboration, test export and CI review',
}
type Category = keyof typeof categories
const keys = Object.keys(categories) as Category[]
const summary = keys.map(key => key + ' = ' + descriptions[key]).join('; ')
const discovery = {
  type: 'function' as const,
  name: 'discover_tools',
  strict: true,
  description: 'Request one or two groups of Appraise tools. ' + summary,
  parameters: {
    type: 'object',
    properties: { categories: { type: 'array', items: { type: 'string', enum: keys } } },
    required: ['categories'],
    additionalProperties: false,
  },
}

// Only category names survive the turn. No arguments, records, prompts or grants.
// Rebuild from the current registry on every use. A process restart drops all hints.
const recent = new Map<string, { keys: Category[]; expires: number }>()
// Grant only definitions, never execution authority. The scoped registry validates
// every call again. Discovery state belongs to a single send, including retries.
export function createChatCatalogue(tools: ProjectChatTools, scope?: string) {
  const insight = tools.definitions.filter(tool => insightTools.has(tool.name))
  const names = new Set([...independentProjectReads(tools), ...insight].map(item => item.name))
  const allowed = (name: string) => names.has(name)
  function discover(request: string[], restoring = false) {
    if (
      !Array.isArray(request) ||
      !request.length ||
      request.length > 2 ||
      new Set(request).size !== request.length ||
      !request.every(
        // A group may already be open, often from an earlier message. Asking again is harmless.
        (key): key is Category => typeof key === 'string' && Object.hasOwn(categories, key),
      )
    )
      return undefined
    const requested = new Set(request.flatMap(key => categories[key]))
    const selected = tools.definitions.filter(
      tool =>
        requested.has(tool.name) &&
        tools.capabilities.some(
          cap =>
            cap.name === tool.name &&
            ['read', 'navigation', 'editable draft', 'saved draft', 'human handoff'].includes(cap.kind),
        ),
    )
    if (!selected.length) return undefined
    if (!restoring) {
      markChat('discovery')
      reportChatActivity('discovering')
      if (scope) {
        recent.delete(scope)
        if (recent.size >= 128) recent.delete(recent.keys().next().value!)
        recent.set(scope, { keys: [...request], expires: Date.now() + 5 * 60_000 })
      }
    }
    selected.forEach(tool => names.add(tool.name))
    if (!restoring) completeChatActivity('discovering')
    return selected
  }
  const cached = scope ? recent.get(scope) : undefined
  const remembered = cached && cached.expires > Date.now() ? discover(cached.keys, true) : undefined
  if (scope && cached && !remembered) recent.delete(scope)
  return {
    insight,
    remembered,
    summary,
    discover,
    allowed,
    definitions: () => [discovery, ...tools.definitions.filter(tool => allowed(tool.name))],
  }
}
