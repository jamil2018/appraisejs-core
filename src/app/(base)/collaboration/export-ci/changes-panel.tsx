import Link from 'next/link'

type ApprovedScenario = {
  scenarioRevisionId: string
  title: string
  intent: string[]
  href: string
}
type Changes =
  | { status: 'ready'; scenarios: ApprovedScenario[] }
  | { status: 'empty' }
  | { status: 'blocked'; issues: { scenarioId: string; reason: string; title?: string; href?: string }[] }

export function ExportContents({ changes }: { changes: Changes }) {
  return changes.status === 'ready' ? (
    <details className="text-sm">
      <summary className="app-focus cursor-pointer rounded">
        {`${changes.scenarios.length} approved ${changes.scenarios.length === 1 ? 'test' : 'tests'} in this export`}
      </summary>
      <ul className="divide-y">
        {changes.scenarios.map(({ scenarioRevisionId, title, intent, href }) => (
          <li key={scenarioRevisionId} className="space-y-1 py-2">
            <Link className="app-focus block break-words text-sm text-info underline" href={href}>
              {title}
            </Link>
            <ol className="list-decimal space-y-1 break-words pl-5 text-sm text-muted-foreground">
              {intent.map((step, index) => (
                <li key={index}>{step}</li>
              ))}
            </ol>
          </li>
        ))}
      </ul>
    </details>
  ) : changes.status === 'empty' ? (
    <p role="status">No approved test changes are ready to export.</p>
  ) : (
    <div className="space-y-2">
      <p role="status">Export blocked. Review the current scenarios and preparation.</p>
      <ul className="list-disc space-y-2 break-words pl-5 text-sm">
        {changes.issues.map(({ scenarioId, title, reason, href }) => (
          <li key={`${scenarioId}:${reason}`}>
            {title && href ? (
              <Link className="app-focus rounded font-medium text-info underline" href={href} prefetch={false}>
                {title}
              </Link>
            ) : title ? (
              <p className="font-medium">{title}</p>
            ) : null}
            <p>{reason}</p>
            <details>
              <summary className="app-focus cursor-pointer text-xs text-muted-foreground">Technical details</summary>
              <code className="break-all text-xs">{scenarioId}</code>
            </details>
          </li>
        ))}
      </ul>
    </div>
  )
}
