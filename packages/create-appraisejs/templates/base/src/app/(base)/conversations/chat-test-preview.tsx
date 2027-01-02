import Link from 'next/link'
import { ActionInvocationSummary } from '@/components/diagram/action-invocation-summary'
import { authoringHref, withAuthoringReturn } from '@/lib/authoring-location'
import { withProjectScope } from '@/lib/project-scope'
import { Badge } from '@/components/ui/badge'
import { readTestPreview } from '@/services/conversation/drafted-tests'

/** Exact current saved scenario, without requiring editing authority to inspect it. */
export async function ChatTestPreview({ projectId, testCaseId }: { projectId: string; testCaseId: string }) {
  const test = await readTestPreview(projectId, testCaseId)
  if (!test) return <p className="mt-2 text-sm text-muted-foreground">This test was deleted.</p>
  const first = test.placements[0]
  const workspace = authoringHref(projectId, {
    module: first?.moduleId,
    suite: first?.suiteId,
    q: test.title,
    preview: testCaseId,
  })
  const detail = withAuthoringReturn(
    withProjectScope('/test-cases/' + encodeURIComponent(testCaseId), projectId),
    workspace,
  )
  return (
    <section
      aria-label="Test preview"
      className="mt-2 min-w-0 space-y-2 rounded-xl border border-border bg-card p-4 text-sm [overflow-wrap:anywhere]"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-muted-foreground">
          {test.placements.length
            ? `Saved in ${test.placements.map(item => item.moduleName + ' / ' + item.suiteName).join(', ')}`
            : 'Not in a suite'}
        </p>
        {!test.reviewed && <Badge variant="outline">Not reviewed</Badge>}
      </div>
      <nav aria-label="Saved scenario actions" className="flex flex-wrap gap-3 text-info">
        <Link className="app-focus underline" href={detail}>
          Open scenario
        </Link>
        <Link className="app-focus underline" href={detail + '&view=flow'}>
          View flow
        </Link>
        <Link className="app-focus underline" href={workspace}>
          Open in workspace
        </Link>
      </nav>
      <ol aria-label="Steps" className="list-decimal space-y-1 pl-5 marker:text-muted-foreground">
        {test.steps.map(step => (
          <li className="space-y-1" key={step.id}>
            <p>{step.words}</p>
            <ActionInvocationSummary action={step.action} projectId={projectId} />
          </li>
        ))}
      </ol>
    </section>
  )
}
