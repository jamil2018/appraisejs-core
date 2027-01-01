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
  definitionOnly,
  restoreExpectations,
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
  actionAgentRepairSchema,
  applyActionProposal,
  readActionAgentMove,
  type ActionAgentMove,
  type ActionProposal,
} from './action-agent-proposal'
import type { AskActionAgent } from './action-agent-provider'
import { actionAttempt, actionResult, describeRepair, firstReason } from './action-agent-results'
import { StepDefinitionExtensionService } from './step-definition-extension-service'
import { StepDefinitionRegistryError, StepDefinitionRegistryService } from './step-definition-registry-service'

const MAX_REQUESTS = 12
const MAX_TRIES = 5
const changedElsewhere =
  'The action was changed somewhere else while I was working, so I stopped. Send your message again.'

type Draft = {
  id: string
  revision: number
  definition: DraftDefinition
  source: string
  artifact: { sourceHash: string; examplesJson: string } | null
}
type Site = { environment: string; address: string }
type ActionAgentRun = {
  request: ActionChatRequest
  ask: AskActionAgent
  signal: AbortSignal
  emit: (event: ActionChatEvent) => void
}

function tryText(tries: readonly ActionTry[], diagnostics: readonly string[], again: boolean) {
  const tried = again ? 'Tried it again.' : 'Tried it.'
  if (diagnostics.length) return `The code has a problem. ${diagnostics[0]!.split('\n')[0]!.slice(0, 200)}`
  const failed = tries.find(item => !item.passed)
  if (failed) return `${tried} ${failed.name} failed: ${firstReason(failed.error)}`
  if (tries.some(item => item.comparisons?.length))
    return tried + ' ' + tries.length + (tries.length === 1 ? ' unit test passed' : ' unit tests passed')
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
  private repairing = false
  private readonly attempts: ReturnType<typeof actionAttempt>[] = []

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

  private async safeReport(text: string) {
    const safe = await projectDataForProvider(this.run.request.projectId, text, this.database)
    return typeof safe === 'string' ? safe.slice(0, 8000) : 'See Test run for details.'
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
    if (this.run.request.environmentId) await this.findSite()
    const { draftId } = this.run.request
    if (!draftId) return
    const [draft, artifact] = await Promise.all([
      this.registry.readDraft(draftId),
      this.extensions.readDraftArtifact(draftId),
    ])
    const definition = restoreExpectations(draft.definition as DraftDefinition, artifact?.examples)
    if (definition.execution.kind !== 'reviewed-extension')
      throw new ServiceError('This action has no code of its own, so I can’t change it here.', 'VALIDATION')
    this.draft = {
      id: draft.id,
      revision: draft.revision,
      definition,
      source: artifact?.handlerSource ?? '',
      artifact: artifact ? { sourceHash: artifact.sourceHash, examplesJson: artifact.examplesJson } : null,
    }
    await this.record(this.entries)
    await this.loadPreviousChecks(artifact)
  }

  private async loadPreviousChecks(artifact: Awaited<ReturnType<StepDefinitionExtensionService['readDraftArtifact']>>) {
    if (!artifact) return
    this.repairing = artifact.conformance?.passed === false || Boolean(artifact.diagnostics.length)
    if (artifact.conformance || artifact.diagnostics.length)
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
    const current = this.current()
    const prompt = actionAgentPrompt({
      entries: this.entries,
      current: current ? await projectDataForProvider(this.run.request.projectId, current, this.database) : null,
      place: { ...this.site, path: this.path },
      findings: this.findings,
      repairing: this.repairing,
      mustFinish,
    })
    this.run.emit({ kind: 'doing', text: this.findings.length ? 'Deciding what to do next…' : 'Reading your message…' })
    const schema = this.repairing ? actionAgentRepairSchema : actionAgentMoveSchema
    const move = readActionAgentMove(await this.run.ask(prompt, schema, this.run.signal))
    this.run.signal.throwIfAborted()
    if (!('problem' in move)) return move
    await this.learn('Your last reply couldn’t be used', move.problem)
    return null
  }

  private async look(path: string) {
    if (
      !this.site.environment ||
      (this.draft &&
        this.draft.definition.execution.kind === 'reviewed-extension' &&
        this.draft.definition.execution.runtime !== 'browser')
    ) {
      await this.learn(
        'Page unavailable',
        'No browser target for this function. Use node for calculations or ask for a browser environment.',
      )
      return false
    }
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
      ? await this.registry.updateDraft(
          this.draft.id,
          this.draft.revision,
          definitionOnly(definition),
          this.draft.artifact,
        )
      : await this.registry.createDraft(definitionOnly(definition))
    const { sourceHash, examplesJson, handlerSource } = await this.extensions.saveDraftArtifact(
      id,
      revision,
      {
        handlerSource: source,
        examples: draftExamples(definition),
      },
      { expectedArtifact: this.draft?.artifact ?? null },
    )
    this.draft = { id, revision, definition, source: handlerSource, artifact: { sourceHash, examplesJson } }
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
  private async tryIt(repair?: ReturnType<typeof describeRepair>) {
    const draft = this.draft!
    const again = this.attempts.length > 0
    const browser =
      draft.definition.execution.kind === 'reviewed-extension' && draft.definition.execution.runtime === 'browser'
    this.run.emit({
      kind: 'doing',
      text: browser ? 'Trying it on ' + this.site.environment + '…' : 'Running unit tests…',
    })
    const result = await this.extensions.tryDraftArtifact(
      draft.id,
      draft.revision,
      browser ? this.target() : null,
      this.run.signal,
      {
        holdChanges: !this.run.request.allowChanges,
        outline: true,
      },
    )
    const checked = await this.registry.readDraft(draft.id)
    this.draft = {
      ...draft,
      revision: result.revision,
      definition: restoreExpectations(checked.definition as DraftDefinition, draft.definition.agent.examples),
    }
    const { conformance, diagnostics } = result
    const held = result.tries.flatMap(item => item.held ?? [])
    const tries = result.tries.map(
      ({ durationMs, error, line, logs, name, passed, screenshot, url, comparisons }): ActionTry => ({
        comparisons,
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
    await this.step(await this.safeReport(tryText(tries, diagnostics, again)), conformance.passed)
    this.attempts.push(
      actionAttempt(
        { diagnostics, passed: conformance.passed, tries },
        draft.definition.agent.examples.length,
        draft.definition.outputs.length > 0,
        repair,
      ),
    )
    if (conformance.passed) return this.say(await this.result())
    this.repairing = true
    await this.learn('The last try', {
      problems: diagnostics,
      examples: result.tries.map(({ error, line, logs, name, outline, passed, url, comparisons }) => ({
        comparisons,
        ...{ name, passed, error, line, logs, url },
        page: outline,
      })),
    })
    if (this.attempts.length < MAX_TRIES) return false
    return this.say(
      (await this.result()) +
        `\n\nI stopped after ${MAX_TRIES} attempts. You can edit the implementation or tell me what to change.`,
    )
  }

  private result() {
    return this.safeReport(actionResult(this.draft!.definition.intent.title, this.attempts))
  }

  private changesRuntime(proposal: ActionProposal) {
    const draft = this.draft
    const existing = draft?.definition.execution
    return draft?.source && existing?.kind === 'reviewed-extension' && existing.runtime !== proposal.runtime
  }

  private proposal(proposal: ActionProposal) {
    if (this.changesRuntime(proposal))
      return { problem: 'Keep the existing runtime. A repair cannot change where a saved function runs.' }
    const applied = applyActionProposal(this.draft?.definition ?? createHumanStepDraft(), proposal)
    if ('problem' in applied) return applied
    if (proposal.code.trim() === draftHandlerBoilerplate(applied.definition).trim())
      return { problem: 'Write the code.' }
    return applied
  }

  private async write(proposal: ActionProposal, { message, path, repair }: ActionAgentMove) {
    if (proposal.runtime === 'browser' && !this.site.environment) {
      return this.say('This function needs a browser. Add or select an environment, then send your request again.')
    }
    const applied = this.proposal(proposal)
    if ('problem' in applied) {
      await this.learn('The action couldn’t be saved', applied.problem)
      return false
    }
    this.path = path || this.path
    this.run.emit({ kind: 'doing', text: 'Saving the draft…' })
    const previous = this.repairing ? this.draft?.source : undefined
    await this.save(applied.definition, proposal.code)
    await this.step(message.replace(/\.$/, ''))
    return this.tryIt(previous ? describeRepair(previous, this.draft!.source, repair) : undefined)
  }

  /** Does what the agent asked for. True when the reply is over. */
  private async follow(move: ActionAgentMove) {
    if (move.next === 'look') return this.look(move.path)
    if (move.next === 'write') return this.write(move.action!, move)
    if (move.next === 'answer') return this.say(this.attempts.length ? await this.result() : move.message)
    const question = this.attempts.length ? (await this.result()) + '\n\n' + move.message : move.message
    return this.say(question.slice(0, 8000), move.choices.length ? { choices: move.choices } : {})
  }

  /** The person just allowed the change that a try was held back for, so try the same code again. */
  private async tryAllowed() {
    return this.run.request.allowChanges && this.draft?.source ? this.tryIt() : false
  }

  private async work() {
    const project = await this.database.targetProject.findUnique({
      where: { id: this.run.request.projectId },
      select: { automationFramework: true },
    })
    if (project?.automationFramework === 'SELENIUM')
      return this.say(
        'AI assistance is unavailable for Selenium. Open Implementation to write your code, then choose Try it.',
      )
    await this.open()
    if (await this.tryAllowed()) return
    for (let request = 1; request <= MAX_REQUESTS; request++) {
      const last = request === MAX_REQUESTS
      const move = await this.nextMove(last)
      // Work that nobody could look at afterwards isn't started.
      const useful = move && (!last || move.next === 'ask' || move.next === 'answer')
      if (useful && (await this.follow(move))) return
    }
    if (this.attempts.length) return this.say(await this.result())
    await this.say('I couldn’t finish this. Tell me a little more about what the action should do, then try again.')
  }

  async reply() {
    try {
      await this.work()
    } catch (error) {
      const reason = this.run.signal.aborted ? stoppedChatText : interruption(error)
      const report = !this.run.signal.aborted && this.attempts.length ? await this.result().catch(() => '') : ''
      await this.say(report ? (report + '\n\n' + reason).slice(0, 8000) : reason)
    } finally {
      this.run.emit({ kind: 'done' })
    }
  }
}

export function replyInActionChat(database: PrismaClient, run: ActionAgentRun, stagingRoot?: string) {
  return new ActionAgentReply(database, run, stagingRoot).reply()
}
