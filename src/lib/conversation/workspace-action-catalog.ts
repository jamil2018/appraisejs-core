import { z } from 'zod'
import {
  parseEntityCommand,
  sectionParameters,
  editorParameters,
  lookupParameters,
  editableKinds,
} from './entity-command'
import {
  parseExactSuiteCreate,
  parseSuiteEditorRequest,
  parseWorkspaceRequest,
  suiteRequestClarification,
} from './workspace-request'
import { parseSavedTestRun, parseTestExport, savedTestRunParameters } from './saved-test-request'
import { workspaceRecordKinds, workspaceRecordPlural } from './workspace-records'

// These commands are recognized locally. The conversation action supplies the active project;
// the command payload never chooses its own project or conveys execution permission.
const runReference = z
  .object({
    query: z.string().max(160),
    queryKind: z.enum(['TEST_RUN', 'REPORT', 'REPORT_STEP']).optional(),
  })
  .strict()
export const workspaceActionCatalog = {
  OPEN_COLLECTION: {
    example: 'Open locator groups',
    scope: 'active-project',
    permission: 'read',
    parameters: sectionParameters,
  },
  OPEN_CREATE_EDITOR: {
    example: 'Create an environment',
    scope: 'active-project',
    permission: 'native-editor',
    parameters: editorParameters,
  },
  LOOK_UP_ENTITY: {
    example: 'Edit locator named “Checkout button”',
    scope: 'active-project',
    permission: 'native-editor',
    parameters: lookupParameters,
  },
  RECENT_FAILURES: {
    example: 'Show recent failed runs',
    scope: 'active-project',
    permission: 'read',
    parameters: z.object({}).strict(),
  },
  EXPLAIN_FAILURE: {
    example: 'Why did it fail?',
    scope: 'active-project',
    permission: 'read',
    parameters: runReference,
  },
  REVIEW_CHECK_RERUN: {
    example: 'Rerun that check',
    scope: 'active-project',
    permission: 'native-scope-and-consent',
    parameters: runReference,
  },
  RERUN_OUTCOME: {
    example: 'What happened to the rerun?',
    scope: 'active-project',
    permission: 'read',
    parameters: runReference,
  },
  RUN_STATUS: {
    example: 'What happened to this run?',
    scope: 'active-project',
    permission: 'read',
    parameters: z.object({ query: z.string().max(160) }).strict(),
  },
  SAVED_SUITE_RUN: {
    example: 'Run it on staging',
    scope: 'active-project',
    permission: 'read',
    parameters: z.object({ environmentName: z.string().min(1).max(160), status: z.boolean() }).strict(),
  },
  RUN_SAVED_TESTS: {
    example: 'Run the “Checkout smoke” suite on “Staging”',
    scope: 'active-project',
    permission: 'native-scope-and-consent',
    parameters: savedTestRunParameters,
  },
  EXPORT_TESTS: {
    example: 'Export my tests',
    scope: 'active-project',
    permission: 'read',
    parameters: z.object({ partial: z.boolean() }).strict(),
  },
  COUNT_SCENARIOS: {
    example: 'How many test scenarios do we have?',
    scope: 'active-project',
    permission: 'read',
    parameters: z.object({}).strict(),
  },
  RUN_OUTCOMES: {
    example: 'Show run stats for the last 7 days',
    scope: 'active-project',
    permission: 'read',
    parameters: z.object({ days: z.literal(7) }).strict(),
  },
  SUITE_EDITOR: {
    example: 'Create a test suite named “Checkout smoke”',
    scope: 'active-project',
    permission: 'native-editor',
    parameters: z.object({ title: z.string().min(3).max(160).optional() }).strict(),
  },
  CREATE_EXACT_SUITE: {
    example: 'Create a suite named “Checkout smoke” in module “Checkout”',
    scope: 'active-project',
    permission: 'explicit-scoped-mutation',
    parameters: z.object({ name: z.string().min(3).max(160), moduleName: z.string().min(1).max(160) }).strict(),
  },
  HISTORICAL_RERUN: {
    example: 'Rerun approved check named “Checkout run”',
    scope: 'active-project',
    permission: 'native-scope-and-consent',
    parameters: z.object({ query: z.string().max(160) }).strict(),
  },
  FIND_RECORDS: {
    example: 'Find test cases named checkout',
    scope: 'active-project',
    permission: 'read',
    parameters: z.object({ kind: z.enum(workspaceRecordKinds), query: z.string().max(160) }).strict(),
  },
} as const

type ActionId = keyof typeof workspaceActionCatalog
type WorkspaceAction<K extends ActionId = ActionId> = {
  [A in K]: { id: A; parameters: z.infer<(typeof workspaceActionCatalog)[A]['parameters']> }
}[K]
function action<K extends ActionId>(id: K, parameters: WorkspaceAction<K>['parameters']) {
  return { id, parameters: workspaceActionCatalog[id].parameters.parse(parameters) } as WorkspaceAction<K>
}

type Recognition = WorkspaceAction | { id: 'GUIDANCE'; content: string }
const help = () => ({
  id: 'GUIDANCE' as const,
  content:
    'Try a project chat command:\n' +
    Object.values(workspaceActionCatalog)
      .map(item => '• ' + item.example)
      .join('\n') +
    '\nOpen, find, create, or edit ' +
    editableKinds.map(workspaceRecordPlural).join(', ') +
    '. Use “Edit locator id” followed by an exact ID to select one result. To compare two saved reports, send “Compare reports <id> and <id>”.',
})
const scopePrompt = {
  id: 'GUIDANCE' as const,
  content: 'Which project do you mean? Open its project chat and repeat the request there.',
}
const statsPrompt = {
  id: 'GUIDANCE' as const,
  content: 'For a rolling seven-day summary in this project, ask “Show run stats for the last 7 days”.',
}
const runPrompt = {
  id: 'GUIDANCE' as const,
  content:
    'Which historical run should I open? Attach a run or send “Rerun approved check named” followed by one exact run name or ID.',
}

function referencedAction(
  id: 'RUN_STATUS' | 'EXPLAIN_FAILURE' | 'REVIEW_CHECK_RERUN' | 'RERUN_OUTCOME',
  subject: string,
  queryKind?: z.infer<typeof runReference>['queryKind'],
): Recognition {
  const reference = /^(?:(?:named|called|id)\s+)?(?:"([^"\r\n]+)"|“([^”\r\n]+)”|([^"“”\s]+))$/i.exec(subject.trim())
  const query = (reference?.[1] ?? reference?.[2] ?? reference?.[3])?.trim()
  if (query && query.length <= 160 && !(reference?.[3] && /^(?:named|called|id)$/i.test(query)))
    return action(id, { query, ...(queryKind && { queryKind }) })
  return {
    id: 'GUIDANCE',
    content: 'Which record do you mean? Attach one choice, give its ID, or put its exact run name in quotes.',
  }
}

export function recognizeWorkspaceAction(
  body: string,
  { providerScenarioInventory = false }: { providerScenarioInventory?: boolean } = {},
): Recognition | undefined {
  const text = body
    .trim()
    .replace(/^please\s+/i, '')
    .replace(/[.!?]$/, '')
  if (
    /^(?:show (?:supported |chat )?(?:commands|actions)|what can (?:i|you) do(?: in (?:project )?chat| here)?|help with chat)$/i.test(
      text,
    )
  )
    return help()
  if (/^how (?:can|do|should) (?:i|we) (?:create|add) (?:a |new )*(?:test )?suite\b/i.test(text))
    return {
      id: 'GUIDANCE',
      content:
        'Open Test Suites, choose Create, enter a name and select its module. Save when you have reviewed the suite.',
    }
  if (/^how (?:can|do|should) (?:i|we) re-?run (?:an? |the |this )?approved check\b/i.test(text))
    return {
      id: 'GUIDANCE',
      content:
        'Ask “Rerun that check” after a failure, or open the original run and choose “Rerun this approved check”. Review what will run, then choose “Allow and rerun”.',
    }
  const outsideNames = text
    .replace(/"[^"\r\n]*"|“[^”\r\n]*”/gu, '')
    .replace(/\b(?:this|the (?:active|current)) project\b/gi, '')
  if (
    /^(?:show|list|find|open|edit|create|add|update|rename|remove|delete|re-?run|repeat|summarize|export|download|why did|explain|what happened to)\b/i.test(
      text,
    ) &&
    /\b(?:in|from|for|across|into|under) (?:(?:all|both|another|other|a different|the other|the) )?projects?\b/i.test(
      outsideNames,
    )
  )
    return scopePrompt
  if (
    /^(?:(?:show|find|list)(?: me)? (?:the )?)?(?:recent (?:project )?(?:failures|failed (?:test )?runs)|failed (?:test )?runs)(?: (?:in|for) this project)?$/i.test(
      text,
    )
  )
    return action('RECENT_FAILURES', {})
  if (
    /^(?:why did (?:it|this|that|(?:this|that|the) (?:run|check|test|journey)) fail|explain (?:this|that|the) failure|what failed)$/i.test(
      text,
    )
  )
    return action('EXPLAIN_FAILURE', { query: '' })
  if (
    /^(?:(?:re-?run|repeat|retry)(?: (?:it|that|this|(?:that|this|the)(?: failed)?(?: approved)? (?:check|test)))|re-?run|(?:run|try) (?:it|that|this|(?:that|this|the)(?: failed)? (?:check|test)) again)$/i.test(
      text,
    )
  )
    return action('REVIEW_CHECK_RERUN', { query: '' })
  if (
    /^(?:what happened to (?:the|that|this) re-?run|how did (?:the|that|this) re-?run (?:go|do)|show (?:the )?re-?run (?:outcome|result|status))$/i.test(
      text,
    )
  )
    return action('RERUN_OUTCOME', { query: '' })
  const successor = /^what happened to (?:the )?re-?run of (?:run )?(.+)$/i.exec(text)
  if (successor) return referencedAction('RERUN_OUTCOME', successor[1], 'TEST_RUN')
  const explanation =
    /^why did (?:the )?(run|check) (.+) fail$/i.exec(text) ??
    /^explain (?:the )?(?:failure (?:in|for) |failed )?(run|check|report|step) (.+)$/i.exec(text)
  if (explanation) {
    const kind = explanation[1].toLowerCase()
    const queryKind =
      kind === 'run' ? 'TEST_RUN' : kind === 'report' ? 'REPORT' : kind === 'step' ? 'REPORT_STEP' : undefined
    return referencedAction('EXPLAIN_FAILURE', explanation[2], queryKind)
  }
  const rerunCheck = /^re-?run (?:the )?(?:failed check|check) (.+)$/i.exec(text)
  if (rerunCheck) return referencedAction('REVIEW_CHECK_RERUN', rerunCheck[1])
  const runStatus = /^what happened to (?:(?:this|that|the) )?(?:test )?run\b(.*)$/i.exec(text)
  if (runStatus) {
    const subject = runStatus[1].trim()
    return subject ? referencedAction('RUN_STATUS', subject) : action('RUN_STATUS', { query: '' })
  }
  if (
    !providerScenarioInventory &&
    /^how many (?:test )?(?:scenarios|test cases)(?: (?:do we (?:currently )?have|we (?:currently )?have|are (?:currently )?(?:available|saved)))?(?: (?:available|in (?:this|the current) project))?$/i.test(
      text,
    )
  )
    return action('COUNT_SCENARIOS', {})
  const suiteRun = /^(run it|check its run status) on (.{1,160})$/i.exec(text)
  if (suiteRun)
    return action('SAVED_SUITE_RUN', { environmentName: suiteRun[2].trim(), status: !/^run/i.test(suiteRun[1]) })
  const exactSuite = parseExactSuiteCreate(body)
  if (exactSuite) return action('CREATE_EXACT_SUITE', exactSuite)
  const suite = parseSuiteEditorRequest(body)
  if (suite) return action('SUITE_EDITOR', suite)
  const namedSuite = /^create (?:a|an) ([^?!]{3,160}) suite$/i.exec(text)
  if (namedSuite) return action('SUITE_EDITOR', { title: namedSuite[1].trim() })
  if (/^(?:create|add)\s+(?:(?:a|new|the)\s+)*(?:test\s+)?suite\b/i.test(text))
    return { id: 'GUIDANCE', content: suiteRequestClarification(body) }
  if (
    /^how (?:did|have) (?:this project's |our |the )?(?:test )?runs (?:do|done|perform|performed) (?:in |over )?(?:the )?(?:past|last) (?:7|seven) days$/i.test(
      text,
    )
  )
    return action('RUN_OUTCOMES', { days: 7 })
  const stats =
    /^(?:(?:show|summarize|list)(?: me)? (?:the )?|what (?:are|were) (?:the )?)?(?:(?:this |current )?project )?(?:test )?run (?:stats|statistics|outcomes|summary)\b(.*)$/i.exec(
      text,
    )
  if (stats) {
    const qualifier = stats[1]
      .trim()
      .replace(/\s*(?:in|for) (?:the current|this) project\b/i, '')
      .trim()
    if (/\bprojects?\b/i.test(qualifier)) return scopePrompt
    if (qualifier && !/^(?:(?:for|over|during|in) )?(?:the )?(?:last|past) (?:7|seven) days$/i.test(qualifier))
      return statsPrompt
    return action('RUN_OUTCOMES', { days: 7 })
  }
  const run = /^(?:re-?run|repeat)\s+(?:(?:the|this|an) )?approved check\b(.*)$/i.exec(text)
  if (run) {
    const subject = run[1].trim()
    if (!subject) return action('HISTORICAL_RERUN', { query: '' })
    if (/\bprojects?\b/i.test(subject.replace(/"[^"\r\n]*"|“[^”\r\n]*”/gu, ''))) return scopePrompt
    const match = /^(?:named|called|for run)\s+(?:"([^"\r\n]+)"|“([^”\r\n]+)”|([^"“”\r\n]+))$/i.exec(subject)
    if (!match || (match[3] && /\b(?:or|and then|then|and run)\b/i.test(match[3]))) return runPrompt
    const query = (match[1] ?? match[2] ?? match[3]).trim()
    return query && query.length <= 160 ? action('HISTORICAL_RERUN', { query }) : runPrompt
  }
  const savedTests = parseSavedTestRun(body)
  if (savedTests) return action('RUN_SAVED_TESTS', savedTests)
  const testExport = parseTestExport(body)
  if (testExport) return action('EXPORT_TESTS', testExport)
  const entity = parseEntityCommand(text)
  if (entity && (entity.id !== 'LOOK_UP_ENTITY' || entity.parameters.match !== 'contains')) return entity
  const records = parseWorkspaceRequest(body)
  return records ? action('FIND_RECORDS', records) : entity
}

/** Only call this after established workspace and Journey intents have had a chance to handle the turn. */
export function unsupportedWorkspaceCommand(text: string) {
  if (
    /^(?:please\s+)?(?:delete|purge|remove|export|download|publish|deploy|disable|enable|archive|reset|create|rename|update|move|transfer)\s+/i.test(
      text.trim(),
    )
  ) {
    return {
      content:
        'This operation is unavailable from project chat. Open the corresponding workspace screen to review its available actions. To see chat examples, send “Show chat commands”.',
    }
  }
  return undefined
}
