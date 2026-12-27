import Link from 'next/link'

import { allowChangesVariable } from '@/lib/native-compiler/compiler'

type Issue = { scenarioId: string; reason: string; title?: string; href?: string }
type ExportedTest = {
  scenarioRevisionId: string
  title: string
  intent: string[]
  changesData: boolean
  href: string
}
type Changes =
  | { status: 'ready'; scenarios: ExportedTest[]; leftOut: Issue[] }
  | { status: 'empty' }
  | { status: 'blocked'; issues: Issue[] }

function TestIssues({ issues }: { issues: Issue[] }) {
  return (
    <ul className="list-disc space-y-2 break-words pl-5 text-sm">
      {issues.map(({ scenarioId, title, reason, href }) => (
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
  )
}

function ReadyTests({ scenarios, leftOut }: { scenarios: ExportedTest[]; leftOut: Issue[] }) {
  return (
    <div className="space-y-4">
      <details className="text-sm">
        <summary className="app-focus cursor-pointer rounded">
          {`${scenarios.length} ${scenarios.length === 1 ? 'test' : 'tests'} in this export`}
        </summary>
        <ul className="divide-y">
          {scenarios.map(({ scenarioRevisionId, title, intent, changesData, href }) => (
            <li key={scenarioRevisionId} className="space-y-1 py-2">
              <Link className="app-focus block break-words text-sm text-info underline" href={href}>
                {title}
              </Link>
              <ol className="list-decimal space-y-1 break-words pl-5 text-sm text-muted-foreground">
                {intent.map((step, index) => (
                  <li key={index}>{step}</li>
                ))}
              </ol>
              {changesData && (
                <p className="text-sm text-muted-foreground">
                  This test can change data on the site. Exported runs skip it until you set{' '}
                  <code>{allowChangesVariable}</code> to <code>true</code>.
                </p>
              )}
            </li>
          ))}
        </ul>
      </details>
      {leftOut.length > 0 && (
        <section className="space-y-2" aria-labelledby="left-out-tests">
          <h3 id="left-out-tests" className="text-sm font-medium">
            {`${leftOut.length} saved ${leftOut.length === 1 ? 'test is' : 'tests are'} not in this export`}
          </h3>
          <TestIssues issues={leftOut} />
        </section>
      )}
    </div>
  )
}

export function ExportContents({ changes }: { changes: Changes }) {
  return changes.status === 'ready' ? (
    <ReadyTests scenarios={changes.scenarios} leftOut={changes.leftOut} />
  ) : changes.status === 'empty' ? (
    <p role="status">No tests are ready to export.</p>
  ) : (
    <div className="space-y-2">
      <p role="status">Export blocked. Review the current scenarios and preparation.</p>
      <TestIssues issues={changes.issues} />
    </div>
  )
}
