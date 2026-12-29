import Link from 'next/link'
import type { ReactNode } from 'react'

import type { readConversationExecution } from '@/services/conversation/conversation-execution-service'

type Permission = NonNullable<Awaited<ReturnType<typeof readConversationExecution>>['permission']>

function label(value: string) {
  return value.charAt(0).toUpperCase() + value.slice(1).toLowerCase().replaceAll('_', ' ')
}

/** An effect names its kind, then the exact operation when it has one. */
function RunEffect({ action }: { action: string }) {
  const [kind, ...operation] = action.split(':')
  return (
    <>
      {label(kind)}
      {operation.length > 0 && (
        <code className="block font-mono text-xs text-muted-foreground [overflow-wrap:anywhere]">
          {operation.join(':')}
        </code>
      )}
    </>
  )
}

export function ChatRunPermissionCard({
  permission,
  projectId,
  journeyId,
  action,
  replacement,
}: {
  permission: Permission
  projectId: string
  journeyId: string
  action?: ReactNode
  replacement?: ReactNode
}) {
  const checkpoint = /^START_EXECUTION:(.+):(CHROMIUM|FIREFOX|WEBKIT)$/.exec(permission.scope.checkpoint)
  const journeyHref = `/quality-journeys/${encodeURIComponent(journeyId)}?project=${encodeURIComponent(projectId)}#execution`

  const stale = permission.stale || permission.expired
  const reviewedScope = (
    <section
      aria-label="Reviewed run scope"
      className="space-y-3 rounded-xl border border-border/35 bg-muted/30 p-3 sm:p-4"
    >
      <h3 className="text-xs font-semibold text-muted-foreground">Reviewed scope</h3>
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-2 text-sm">
        <dt className="text-muted-foreground">Target</dt>
        <dd className="break-words">{permission.target ?? 'Selected project'}</dd>
        <dt className="text-muted-foreground">Environment</dt>
        <dd className="break-all">{permission.environment?.name ?? checkpoint?.[1] ?? permission.scope.checkpoint}</dd>
        {permission.environment?.baseUrl && (
          <>
            <dt className="text-muted-foreground">Site</dt>
            <dd className="break-all">{permission.environment.baseUrl}</dd>
          </>
        )}
        <dt className="text-muted-foreground">Browser</dt>
        <dd>{label(permission.environment?.browserEngine ?? checkpoint?.[2] ?? '')}</dd>
        <dt className="text-muted-foreground">Runner</dt>
        <dd>{permission.scope.nativeTarget ? `Native ${label(permission.scope.nativeTarget)}` : 'Cucumber'}</dd>
        {permission.scope.nativePreflight && (
          <>
            <dt className="text-muted-foreground">Preflight</dt>
            <dd>Typed v1</dd>
          </>
        )}
        <dt className="text-muted-foreground">Prepared tests</dt>
        <dd>{permission.scope.preparedRuntimeCapsuleIds.length}</dd>
        <dt className="text-muted-foreground">Effects</dt>
        <dd className="min-w-0">
          <ul className="space-y-1">
            {permission.scope.actions.map(action => (
              <li key={action}>
                <RunEffect action={action} />
              </li>
            ))}
          </ul>
        </dd>
      </dl>
      <p className="pt-1 text-xs font-medium text-muted-foreground">Prepared tests</p>
      <ul aria-label="Approved tests" className="list-disc space-y-1 ps-5 text-sm [overflow-wrap:anywhere]">
        {permission.scenarios.map(scenario => (
          <li key={scenario.preparedRuntimeCapsuleId}>
            {scenario.title ?? scenario.scenarioRevisionId ?? scenario.preparedRuntimeCapsuleId}
          </li>
        ))}
      </ul>
      <details className="border-t border-border/35 pt-3 text-xs text-muted-foreground">
        <summary className="app-focus w-fit cursor-pointer rounded-md transition-colors hover:text-foreground">
          Exact reviewed scope
        </summary>
        <dl className="mt-2 space-y-1">
          <dt>Prepared test IDs</dt>
          <dd className="break-all">{permission.scope.preparedRuntimeCapsuleIds.join(', ')}</dd>
          <dt>Scope hash</dt>
          <dd className="break-all font-mono">{permission.scopeHash}</dd>
          <dt>Execution inputs hash</dt>
          <dd className="break-all font-mono">{permission.scope.executionInputsHash}</dd>
        </dl>
      </details>
    </section>
  )

  return (
    <article
      aria-label="Run permission"
      data-journey-focus="run-permission"
      className="journey-chat-surface space-y-4 px-4 py-4 sm:px-5"
    >
      <div className="space-y-1">
        <h2 className="text-sm font-semibold">Run permission</h2>
        <p className="text-sm text-muted-foreground">{permission.reason}</p>
      </div>
      {permission.status === 'GRANTED' && !stale && (
        <p role="status" className="text-sm text-info">
          Permission is recorded for the original attempt. Appraise is checking its run state.
        </p>
      )}
      {stale && (
        <p role="alert" className="text-sm text-warning">
          {permission.expired ? 'This permission expired.' : 'The reviewed run scope changed.'}{' '}
          {replacement
            ? 'Review the current scope before running the tests.'
            : 'Refresh the Journey before requesting permission again.'}
        </p>
      )}
      {replacement ? (
        <>
          {replacement}
          <details className="space-y-3">
            <summary className="app-focus w-fit cursor-pointer rounded-md text-sm text-muted-foreground">
              Previous reviewed scope
            </summary>
            {reviewedScope}
          </details>
        </>
      ) : (
        reviewedScope
      )}
      <div className="flex flex-wrap items-center gap-3">
        {action}
        <Link
          href={journeyHref}
          className="app-focus rounded-sm text-sm text-info underline underline-offset-4 hover:text-foreground"
        >
          Review run details
        </Link>
      </div>
    </article>
  )
}
