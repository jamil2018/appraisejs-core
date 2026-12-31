import type { PrismaClient } from '@prisma/client'

import {
  stoppedChatText,
  withStep,
  type ActionChatEntry,
  type ActionChatEvent,
  type ActionChatRequest,
} from '@/lib/step-definition/action-chat'
import {
  createHumanStepDraft,
  draftExamples,
  draftHandlerBoilerplate,
  type DraftDefinition,
} from '@/lib/step-definition/action-draft-definition'
import { projectDataForProvider } from '@/services/conversation/shared-project-data'
import { ServiceError } from '@/services/shared/errors'
import type { ActionTry } from '@/types/action-try'
import { actionAgentPrompt, describeDraft, type ActionFinding } from './action-agent-prompt'
import {
  actionAgentMoveSchema,
  applyActionProposal,
  readActionAgentMove,
  type ActionAgentMove,
  type ActionProposal,
} from './action-agent-proposal'
import type { AskActionAgent } from './action-agent-provider'
import { StepDefinitionExtensionService } from './step-definition-extension-service'
import { StepDefinitionRegistryError, StepDefinitionRegistryService } from './step-definition-registry-service'

const MAX_REQUESTS = 12
const MAX_TRIES = 5
const changedElsewhere =
  'The action was changed somewhere else while I was working, so I stopped. Send your message again.'

type Draft = { id: string; revision: number; definition: DraftDefinition; source: string }
type Site = { environment: string; address: string }
type ActionAgentRun = {
  request: ActionChatRequest
  ask: AskActionAgent
  signal: AbortSignal
  emit: (event: ActionChatEvent) => void
}

function firstReason(error = '') {
  const read = (name: string) => new RegExp(`^${name}[^:\\n]*:\\s*(.+)$`, 'm').exec(error)?.[1]?.trim().slice(0, 120)
  const [expected, received] = [read('Expected'), read('Received')]
  if (expected && received) return `it expected ${expected}, but found ${received}`
  return (error.split('\n').find(line => line.trim()) ?? 'it didn’t finish').trim().slice(0, 200)
}

function tryText(tries: readonly ActionTry[], diagnostics: readonly string[], again: boolean) {
  const tried = again ? 'Tried it again.' : 'Tried it.'
  if (diagnostics.length) return `The code has a problem. ${diagnostics[0]!.split('\n')[0]!.slice(0, 200)}`
  const failed = tries.find(item => !item.passed)
  if (failed) return `${tried} ${failed.name} failed: ${firstReason(failed.error)}`
  if (tries.length === 1) return `${tried} The example passed`
  return `${tried} ${tries.length === 2 ? 'Both' : `All ${tries.length}`} examples passed`
}

/** Why the reply ended early, in words for the person. */
function interruption(error: unknown) {
  if (error instanceof StepDefinitionRegistryError)
    return error.code === 'stale_revision' ? changedElsewhere : error.message
  if (error instanceof ServiceError)
    return /revision is stale|changed while/.test(error.message) ? changedElsewhere : error.message
  console.error('[action agent]', error)
  return 'Something went wrong in AppraiseJS, so I stopped. Send your message again.'
}

/**
 * One reply of the agent that makes actions. The provider only answers with what it wants next; everything that
 * happens, such as opening a page, saving the draft or trying it, happens here. It can't publish.
 */
class ActionAgentReply {
  private readonly extensions: StepDefinitionExtensionService
  private readonly registry: StepDefinitionRegistryService
  private readonly findings: ActionFinding[] = []
  private entries: ActionChatEntry[]
  private draft: Draft | null = null
  private site: Site = { environment: '', address: '' }
  private path: string
  private tries = 0

  constructor(
    private readonly database: PrismaClient,
    private readonly run: ActionAgentRun,
    stagingRoot?: string,
  ) {
    this.extensions = new StepDefinitionExtensionService(database, stagingRoot)
    this.registry = new StepDefinitionRegistryService(database)
    this.entries = [...run.request.entries]
    this.path = run.request.path
  }

  private async record(entries: ActionChatEntry[]) {
    this.entries = entries
    if (this.draft) await this.extensions.saveDraftChat(this.draft.id, entries)
  }

  private async step(text: string, ok = true) {
    const step = { text, ok }
    this.run.emit({ kind: 'step', step })
    await this.record(withStep(this.entries, step))
  }

  /** Says something to the person, which ends the reply. */
  private async say(text: string, extra: { choices?: string[]; asksToChange?: true } = {}) {
    const entry = { who: 'agent' as const, text, ...extra }
    this.run.emit({ kind: 'entry', entry })
    await this.record([...this.entries, entry])
    return true
  }

  /** Remembers a result for the next request, without passwords or tokens. */
  private async learn(about: string, result: unknown) {
    this.findings.push({
      about,
      result: await projectDataForProvider(this.run.request.projectId, result, this.database),
    })
  }

  private target() {
    const { environmentId, projectId } = this.run.request
    return { projectId, environmentId, path: this.path }
  }

  private async findSite() {
    const { environmentId, projectId } = this.run.request
    const environment = await this.database.environment.findFirst({
      where: { id: environmentId, targetProjectId: projectId, archivedAt: null },
      select: { name: true, baseUrl: true },
    })
    if (!environment) throw new ServiceError('Choose an environment to try the action on.', 'NOT_FOUND')
    this.site = { environment: environment.name, address: new URL(environment.baseUrl).origin }
  }

  private async open() {
    await this.findSite()
    const { draftId } = this.run.request
    if (!draftId) return
    const [draft, artifact] = await Promise.all([
      this.registry.readDraft(draftId),
      this.extensions.readDraftArtifact(draftId),
    ])
    const definition = draft.definition as DraftDefinition
    if (definition.execution.kind !== 'reviewed-extension')
      throw new ServiceError('This action has no code of its own, so I can’t change it here.', 'VALIDATION')
    this.draft = { id: draft.id, revision: draft.revision, definition, source: artifact?.handlerSource ?? '' }
    await this.record(this.entries)
    if (artifact?.conformance || artifact?.diagnostics.length)
      await this.learn('The last try before this message', {
        problems: artifact.diagnostics,
        checks: artifact.conformance?.checks,
      })
  }

  private current() {
    if (this.draft) return describeDraft(this.draft.definition, this.draft.source)
    return this.run.request.unsaved
  }

  private async nextMove(mustFinish: boolean): Promise<ActionAgentMove | null> {
    const prompt = actionAgentPrompt({
      entries: this.entries,
      current: this.current(),
      place: { ...this.site, path: this.path },
      findings: this.findings,
      mustFinish,
    })
    this.run.emit({ kind: 'doing', text: this.findings.length ? 'Deciding what to do next…' : 'Reading your message…' })
    const move = readActionAgentMove(await this.run.ask(prompt, actionAgentMoveSchema, this.run.signal))
    this.run.signal.throwIfAborted()
    if (!('problem' in move)) return move
    await this.learn('Your last reply couldn’t be used', move.problem)
    return null
  }

  private async look(path: string) {
    this.path = path || this.path
    const place = `${this.path || '/'} on ${this.site.environment}`
    this.run.emit({ kind: 'doing', text: `Opening ${place}…` })
    try {
      const page = await this.extensions.readPage(this.target(), this.run.signal)
      await this.learn(`The page ${this.path}`, page)
      await this.step(`Opened ${place} in a separate browser`)
    } catch (error) {
      this.run.signal.throwIfAborted()
      if (!(error instanceof ServiceError)) throw error
      await this.learn(`The page ${this.path} didn’t open`, error.message)
      await this.step(`Couldn’t open ${place}. ${error.message}`, false)
    }
    return false
  }

  /** Nobody's work may disappear: neither a save made in VS Code, nor one made in another window. */
  private async assertUntouched({ id, source }: Draft) {
    const { editor, handlerSource } = await this.extensions.readEditorChanges(id)
    const saved = await this.extensions.readDraftArtifact(id)
    if (handlerSource !== null || (saved?.handlerSource ?? '') !== source)
      throw new ServiceError(changedElsewhere, 'CONFLICT')
    if (!editor) return
    await this.extensions.closeDraftEditor(id)
    await this.step(`Closed the link to ${editor.name}. Saving there no longer changes this action`)
  }

  private async save(definition: DraftDefinition, source: string) {
    if (this.draft) await this.assertUntouched(this.draft)
    const { id, revision } = this.draft
      ? await this.registry.updateDraft(this.draft.id, this.draft.revision, definition)
      : await this.registry.createDraft(definition)
    this.draft = { id, revision, definition, source: this.draft?.source ?? '' }
    await this.extensions.saveDraftArtifact(id, revision, {
      handlerSource: source,
      examples: draftExamples(definition),
    })
    this.draft.source = source
    this.show({ diagnostics: [], passed: false, tries: [] })
  }

  private show(checks: Extract<ActionChatEvent, { kind: 'draft' }>['checks']) {
    const { definition, id, revision, source } = this.draft!
    this.run.emit({
      kind: 'draft',
      draft: { id, revision, definition },
      handlerSource: source,
      path: this.path,
      checks,
    })
  }

  /** True when the reply is over: it passed, or the person has to allow a change first. */
  private async tryIt(summary: string) {
    const draft = this.draft!
    const again = this.tries++ > 0
    this.run.emit({ kind: 'doing', text: `Trying it on ${this.site.environment}…` })
    const result = await this.extensions.tryDraftArtifact(draft.id, draft.revision, this.target(), this.run.signal, {
      holdChanges: !this.run.request.allowChanges,
      outline: true,
    })
    const checked = await this.registry.readDraft(draft.id)
    this.draft = { ...draft, revision: result.revision, definition: checked.definition as DraftDefinition }
    const { conformance, diagnostics } = result
    const held = result.tries.flatMap(item => item.held ?? [])
    const tries = result.tries.map(
      ({ durationMs, error, line, logs, name, passed, screenshot, url }): ActionTry => ({
        durationMs,
        error,
        line,
        logs,
        name,
        passed,
        screenshot,
        url,
      }), // Not what only the agent needs.
    )
    // A try that was held back says nothing about the action, so it isn't shown as a failure.
    this.show({ diagnostics, passed: conformance.passed, tries: held.length ? [] : tries })
    if (held.length) {
      await this.step(`Held back a change to ${this.site.environment}: ${held.join(', ')}`)
      return this.say(
        `To try this, the action has to change something on ${this.site.environment}. It acts on the real site, so what it changes stays changed. I may try it up to ${MAX_TRIES} times, once for each example, while I fix the code. Can it go ahead?`,
        { asksToChange: true },
      )
    }
    await this.step(tryText(tries, diagnostics, again), conformance.passed)
    if (conformance.passed)
      return this.say(summary || 'It passed. Read the code, then publish it when you’re happy with it.')
    await this.learn('The last try', {
      problems: diagnostics,
      examples: result.tries.map(({ error, line, logs, name, outline, passed, url }) => ({
        ...{ name, passed, error, line, logs, url },
        page: outline,
      })),
    })
    if (this.tries < MAX_TRIES) return false
    return this.say(
      `It still doesn’t pass after ${MAX_TRIES} tries, so I stopped. Tell me what to do differently, or open Code to change it yourself.`,
    )
  }

  private async write(proposal: ActionProposal, { message, path, summary }: ActionAgentMove) {
    this.path = path || this.path
    const applied = applyActionProposal(this.draft?.definition ?? createHumanStepDraft(), proposal)
    const untouched =
      'definition' in applied && proposal.code.trim() === draftHandlerBoilerplate(applied.definition).trim()
    if ('problem' in applied || untouched) {
      await this.learn('The action couldn’t be saved', 'problem' in applied ? applied.problem : 'Write the code.')
      return false
    }
    this.run.emit({ kind: 'doing', text: 'Saving the draft…' })
    await this.save(applied.definition, proposal.code)
    await this.step(message.replace(/\.$/, ''))
    return this.tryIt(summary)
  }

  /** Does what the agent asked for. True when the reply is over. */
  private async follow(move: ActionAgentMove) {
    if (move.next === 'look') return this.look(move.path)
    if (move.next === 'write') return this.write(move.action!, move)
    return this.say(move.message, move.next === 'ask' && move.choices.length ? { choices: move.choices } : {})
  }

  /** The person just allowed the change that a try was held back for, so try the same code again. */
  private async tryAllowed() {
    return this.run.request.allowChanges && this.draft?.source ? this.tryIt('') : false
  }

  private async work() {
    const project = await this.database.targetProject.findUnique({
      where: { id: this.run.request.projectId },
      select: { automationFramework: true },
    })
    if (project?.automationFramework === 'SELENIUM')
      return this.say('Selenium Action Chat is not yet supported. Write and try native Selenium Actions in Code mode.')
    await this.open()
    if (await this.tryAllowed()) return
    for (let request = 1; request <= MAX_REQUESTS; request++) {
      const last = request === MAX_REQUESTS
      const move = await this.nextMove(last)
      // Work that nobody could look at afterwards isn't started.
      const useful = move && (!last || move.next === 'ask' || move.next === 'answer')
      if (useful && (await this.follow(move))) return
    }
    await this.say('I couldn’t finish this. Tell me a little more about what the action should do, then try again.')
  }

  async reply() {
    try {
      await this.work()
    } catch (error) {
      await this.say(this.run.signal.aborted ? stoppedChatText : interruption(error))
    } finally {
      this.run.emit({ kind: 'done' })
    }
  }
}

export function replyInActionChat(database: PrismaClient, run: ActionAgentRun, stagingRoot?: string) {
  return new ActionAgentReply(database, run, stagingRoot).reply()
}
