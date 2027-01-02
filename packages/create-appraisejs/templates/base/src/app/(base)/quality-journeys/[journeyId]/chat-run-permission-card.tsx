import Link from 'next/link'
import type { ReactNode } from 'react'

import type { JourneyAutonomy } from '@/lib/quality-journey/autonomy'
import type { readConversationExecution } from '@/services/conversation/conversation-execution-service'

import { AsksDuringRun } from './designer-evidence'
import { RunEffects } from './run-effects'

type Permission = NonNullable<Awaited<ReturnType<typeof readConversationExecution>>['permission']>

function label(value: string) {
  return value.charAt(0).toUpperCase() + value.slice(1).toLowerCase().replaceAll('_', ' ')
}

export function ChatRunPermissionCard({
  permission,
  projectId,
  journeyId,
  autonomy,
  action,
  replacement,
}: {
  permission: Permission
  projectId: string
  journeyId: string
  autonomy?: JourneyAutonomy
  action?: ReactNode
  replacement?: ReactNode
}) {
  const checkpoint = /^START_EXECUTION:(.+):(CHROMIUM|FIREFOX|WEBKIT)$/.exec(permission.scope.checkpoint)
  const journeyHref = `/quality-journeys/${encodeURIComponent(journeyId)}?project=${encodeURIComponent(projectId)}#execution`

  const stale = permission.stale || permission.expired
  const reviewedScope = (
    <section aria-label="Reviewed run scope" className="space-y-3">
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-2 text-sm">
        <dt className="text-muted-foreground">Environment</dt>
        <dd className="break-all">
          {permission.environment?.name ?? checkpoint?.[1] ?? permission.scope.checkpoint}
          {permission.environment?.baseUrl && (
            <span className="block text-muted-foreground">{permission.environment.baseUrl}</span>
          )}
        </dd>
      </dl>
      <RunEffects actions={permission.scope.actions} />
      {permission.scope.nativePolicyScopes && (
        <p className="text-sm">
          This native run will ask you before each qualified POST request. Starting the run does not allow the request.
        </p>
      )}
      <ul aria-label="Approved tests" className="list-disc space-y-2 ps-5 text-sm [overflow-wrap:anywhere]">
        {permission.scenarios.map(scenario => (
          <li key={scenario.preparedRuntimeCapsuleId}>
            {scenario.title ?? scenario.scenarioRevisionId ?? scenario.preparedRuntimeCapsuleId}
            <AsksDuringRun request={scenario.change} control={scenario.title ?? ''} autonomy={autonomy} />
          </li>
        ))}
      </ul>
      <details className="text-xs text-muted-foreground">
        <summary className="app-focus w-fit cursor-pointer rounded-md transition-colors hover:text-foreground">
          Details
        </summary>
        <dl className="mt-2 space-y-1">
          <dt>Project</dt>
          <dd className="break-words">{permission.target ?? 'Selected project'}</dd>
          <dt>Browser</dt>
          <dd>{label(permission.environment?.browserEngine ?? checkpoint?.[2] ?? '')}</dd>
          <dt>Runner</dt>
          <dd>
            {permission.scope.nativeTarget ? `Native ${label(permission.scope.nativeTarget)}` : 'Cucumber'}
            {permission.scope.nativePreflight && ' · Typed preflight v1'}
          </dd>
          {permission.scope.nativePolicyScopes && (
            <>
              <dt>Native request permission</dt>
              <dd className="break-all">
                {Object.entries(permission.scope.nativePolicyScopes).map(([id, policy]) => (
                  <div key={id}>
                    {id}: {policy}
                  </div>
                ))}
              </dd>
            </>
          )}
          <dt>Permitted operations</dt>
          <dd className="break-all">{permission.scope.actions.join(', ')}</dd>
          <dt>Prepared test IDs</dt>
          <dd className="break-all">{permission.scope.preparedRuntimeCapsuleIds.join(', ')}</dd>
          {permission.scope.nativeSourceHashes && (
            <>
              <dt>Retained native source</dt>
              <dd className="break-all font-mono">
                {Object.entries(permission.scope.nativeSourceHashes).map(([id, hash]) => (
                  <div key={id}>
                    {id}: {hash}
                  </div>
                ))}
              </dd>
            </>
          )}
          <dt>Scope hash</dt>
          <dd className="break-all font-mono">{permission.scopeHash}</dd>
          <dt>Execution inputs hash</dt>
          <dd className="break-all font-mono">{permission.scope.executionInputsHash}</dd>
        </dl>
        <Link
          href={journeyHref}
          className="app-focus mt-2 inline-block rounded-sm text-info underline underline-offset-4 hover:text-foreground"
        >
          Review run details
        </Link>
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
      {action}
    </article>
  )
}
