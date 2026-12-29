import { Badge } from '@/components/ui/badge'
import { readTestPreview } from '@/services/conversation/drafted-tests'

/** The steps of a test Chat saved. The record above it opens the editor. */
export async function ChatTestPreview({ projectId, testCaseId }: { projectId: string; testCaseId: string }) {
  const test = await readTestPreview(projectId, testCaseId)
  if (!test) return <p className="mt-2 text-sm text-muted-foreground">This test was deleted.</p>
  return (
    <section
      aria-label="Test preview"
      className="mt-2 min-w-0 space-y-2 rounded-xl border border-border bg-card p-4 text-sm [overflow-wrap:anywhere]"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-muted-foreground">
          {test.suites.length ? `Saved in ${test.suites.join(', ')}` : 'Not in a suite'}
        </p>
        {!test.reviewed && <Badge variant="outline">Not reviewed</Badge>}
      </div>
      <ol aria-label="Steps" className="list-decimal space-y-1 pl-5 marker:text-muted-foreground">
        {test.steps.map(step => (
          <li key={step.id}>{step.words}</li>
        ))}
      </ol>
    </section>
  )
}
