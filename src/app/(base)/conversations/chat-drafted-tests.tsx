import { ActionInvocationSummary } from '@/components/diagram/action-invocation-summary'
import { safeActionText } from '@/lib/action-invocation-display'
import { chatDraftSchema, type ChatDraft } from '@/services/conversation/drafted-tests'
import { readSavedActionDisplays } from '@/services/test-case/saved-action-display'
import { ChatSaveTestsButton } from './chat-save-tests-button'

type Props = {
  draft: ChatDraft
  projectId: string
  conversationId: string
  messageId: string
}

export async function ChatDraftedTests({ draft, ...scope }: Props) {
  const reviewed = chatDraftSchema.safeParse(draft)
  if (!reviewed.success) return <p role="alert">Draft unavailable. Ask for a fresh draft.</p>
  const { preview, reviewHash } = reviewed.data
  const steps = preview.flatMap(group => group.tests.flatMap(test => test.steps))
  const ids = new Map(steps.map((step, index) => [step, String(index)]))
  const actions = await readSavedActionDisplays(
    steps.map((step, index) => ({
      id: String(index),
      protectedTarget: step.protectedTarget,
      invocationJson: JSON.stringify(step.invocation),
    })),
    scope.projectId,
    'proposed-names',
  )
  return (
    <section
      aria-label="Review drafted tests"
      className="min-w-0 space-y-4 rounded-xl border border-border bg-card p-4 text-sm [overflow-wrap:anywhere]"
    >
      <h3 className="font-medium">Draft · Not saved</h3>
      {preview.map(group => (
        <div key={JSON.stringify([group.modulePath, group.suiteName])} className="space-y-3">
          <div className="space-y-1">
            <p className="font-medium">
              {group.modulePath} / {group.suiteName}
            </p>
            <p className="text-muted-foreground">
              {group.newModule ? 'New module' : 'Existing module'} · {group.newSuite ? 'New suite' : 'Existing suite'}
            </p>
            {group.controls && (
              <p className="text-muted-foreground">
                {group.controls.create ? 'New locator group' : 'Existing locator group'} · {group.controls.name}
              </p>
            )}
            {group.locked && <p>The requested suite is locked. These tests will go in a separate editable suite.</p>}
          </div>
          {group.tests.map(test => (
            <div key={test.title} className="space-y-1">
              <h4 className="font-medium">{test.title}</h4>
              <ol aria-label="Proposed steps" className="list-decimal space-y-2 pl-5">
                {test.steps.map(step => {
                  const id = ids.get(step)!
                  const action = actions[id] ?? null
                  return (
                    <li key={id} className="space-y-1">
                      <p>{safeActionText(step.words, action)}</p>
                      <ActionInvocationSummary action={action} projectId={scope.projectId} proposed />
                    </li>
                  )
                })}
              </ol>
            </div>
          ))}
        </div>
      ))}
      <p className="text-muted-foreground">
        Saving creates editable scenarios and any new groups shown above. It does not run tests or approve them for a
        Journey.
      </p>
      <ChatSaveTestsButton {...scope} reviewHash={reviewHash} />
    </section>
  )
}
