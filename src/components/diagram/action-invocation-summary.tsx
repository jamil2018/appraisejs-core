import Link from 'next/link'
import type { DisplayedInvocation } from '@/lib/action-invocation-display'
import { withProjectScope } from '@/lib/project-scope'

export function ActionInvocationSummary({ action, projectId }: { action: DisplayedInvocation | null; projectId?: string }) {
  if (!action) return <p className="text-xs text-muted-foreground">Exact saved Action binding is unavailable.</p>
  return (
    <section aria-label="Action function" className="min-w-0 space-y-1 rounded-md border border-border/50 bg-muted/20 p-2 text-xs">
      <p className="font-medium">{action.title}</p>
      <code className="block break-all font-mono">{action.signature}</code>
      <p className="text-muted-foreground">Saved Action · version {action.version}</p>
      {action.parameters.length ? (
        <dl aria-label="Action parameters" className="grid gap-1 sm:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
          {action.parameters.map(parameter => (
            <div className="contents" key={parameter.name}>
              <dt className="break-all text-muted-foreground">{parameter.name}</dt>
              <dd className="break-all font-mono">{parameter.value}</dd>
            </div>
          ))}
        </dl>
      ) : <p className="text-muted-foreground">No arguments configured</p>}
      {projectId && <Link className="app-focus underline" href={withProjectScope('/actions/published?' + new URLSearchParams({
        id: action.id, version: action.version, definitionHash: action.definitionHash,
      }), projectId)}>View exact Action definition</Link>}
    </section>
  )
}
