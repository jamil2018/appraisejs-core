import type { DisplayedInvocation } from '@/lib/action-invocation-display'

type Props = { action: DisplayedInvocation | null; projectId?: string; proposed?: boolean; frozen?: boolean }

export function ActionInvocationSummary({ action, proposed = false, frozen = false }: Props) {
  const state = frozen ? 'Prepared snapshot · current test unavailable' : proposed ? 'Proposed' : 'Saved'
  if (!action) return <p className="text-xs text-muted-foreground">{state} Action binding is unavailable.</p>
  return (
    <section
      aria-label="Action function"
      className="min-w-0 space-y-1 rounded-md border border-border/50 bg-muted/20 p-2 text-xs"
    >
      <p className="break-words font-medium">{action.title}</p>
      <code className="block break-all font-mono">{action.signature}</code>
      <p className="text-muted-foreground">
        {state} Action · version {action.version}
      </p>
      {!action.resolved ? (
        <p>Exact Action definition unavailable. Arguments hidden.</p>
      ) : action.parameters.length ? (
        <>
          <p className="font-medium text-muted-foreground">Parameters</p>
          <dl aria-label="Action parameters" className="grid gap-1 sm:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
            {action.parameters.map(parameter => (
              <div className="contents" key={parameter.name}>
                <dt className="break-all text-muted-foreground">{parameter.name}</dt>
                <dd className="break-all font-mono" title={parameter.value}>
                  {parameter.value}
                </dd>
              </div>
            ))}
          </dl>
        </>
      ) : (
        <p className="text-muted-foreground">No arguments configured</p>
      )}
      <details className="nodrag">
        <summary className="app-focus cursor-pointer">Action binding</summary>
        <p className="break-all">
          Definition <code>{action.definitionHash}</code>
        </p>
        {action.handler && (
          <p className="break-all">
            Handler <code>{action.handler}</code>
          </p>
        )}
        {action.expansion && (
          <ol aria-label="Composed actions in order" className="list-decimal space-y-1 pl-4">
            {action.expansion.map((child, index) => (
              <li key={index} className="break-all">
                <code>
                  {child.id}@{child.version} · {child.definitionHash}
                </code>
              </li>
            ))}
          </ol>
        )}
      </details>
    </section>
  )
}
