'use client'

import { ProjectExportControl } from './project-export-control'
import { NativeProjectExportControl } from './native-project-export-control'
import { Network } from 'lucide-react'
import { useState } from 'react'

import { Button } from '@/components/ui/button'
import { NativeSelect } from '@/components/ui/native-select'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'

import type { JourneyExportCompatibility } from '@/lib/runtime-capsule/journey-export-plan'
import type { assessNativeJourneyCompatibility } from '@/lib/runtime-capsule/journey-native-plan'
import { ScenarioFlow, type ScenarioFlowStep, type ScenarioOperation } from './scenario-flow'

export type PreparedScenario = {
  workspace?: { href: string; path: string; revisionId: string }
  directApproval?: boolean
  capsuleHash?: string
  capsuleId: string
  title: string
  steps: ScenarioFlowStep[]
  operations: ScenarioOperation[]
  compatibility?: ReturnType<typeof assessNativeJourneyCompatibility>
  sourceExport?: JourneyExportCompatibility
}

type ExportScope = {
  projectId: string
  journeyId: string
  nativeReview?: boolean
  nativeEngine?: 'playwright' | 'selenium'
  localProject?: boolean
  environments: Array<{ id: string; name: string; baseUrl: string; hash: string }>
}

function PreparedSourcePreview({ href }: { href: string }) {
  const [preview, setPreview] = useState<
    { status: 'idle' | 'loading' | 'error' } | { status: 'ready'; source: string; planHash: string }
  >({ status: 'idle' })

  async function loadPreview() {
    setPreview({ status: 'loading' })
    try {
      const response = await fetch(href, { cache: 'no-store' })
      const planHash = response.headers.get('X-Appraise-Plan-Hash')
      if (!response.ok || !planHash) throw new Error('Prepared source unavailable.')
      setPreview({ status: 'ready', source: await response.text(), planHash })
    } catch {
      setPreview({ status: 'error' })
    }
  }

  return (
    <div className="space-y-2">
      <Button size="sm" variant="outline" disabled={preview.status === 'loading'} onClick={loadPreview}>
        Preview prepared source
      </Button>
      {preview.status === 'loading' && <p role="status">Loading prepared source…</p>}
      {preview.status === 'error' && (
        <p role="alert">The prepared source could not be verified. Reopen Preparation to review the approved check.</p>
      )}
      {preview.status === 'ready' && (
        <>
          <p className="break-all font-mono text-xs text-muted-foreground">Plan {preview.planHash}</p>
          <pre
            aria-label="Prepared native source code"
            className="max-h-96 overflow-auto rounded-md bg-muted p-3 text-xs"
            tabIndex={0}
          >
            <code>{preview.source}</code>
          </pre>
        </>
      )}
    </div>
  )
}

function exportSelection(scope: ExportScope, scenario: PreparedScenario, environmentId: string, target: string) {
  const env = scope.environments.find(row => row.id === environmentId)
  return env && scenario.capsuleHash && (target === 'playwright' || target === 'selenium')
    ? {
        project: scope.projectId,
        capsuleId: scenario.capsuleId,
        capsuleHash: scenario.capsuleHash,
        environmentId: env.id,
        environmentHash: env.hash,
        target,
      }
    : null
}
function NativePreparedSourcePreview({
  href,
  selection,
  localProject,
}: {
  href: string
  localProject?: boolean
  selection: {
    targetProjectId: string
    journeyId: string
    capsuleId: string
    capsuleHash: string
    environmentId: string
    environmentHash: string
    target: string
  }
}) {
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const [prepared, setPrepared] = useState<{
    artifactHash: string
    engine: string
    executableHash: string
    files: Array<{ path: string; source: string }>
  } | null>(null)
  const [file, setFile] = useState('')
  async function prepare() {
    setPending(true)
    setError('')
    setPrepared(null)
    try {
      const response = await fetch(href.split('?')[0], {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(selection),
      })
      if (!response.ok) throw Error(await response.text())
      const result = await response.json()
      setPrepared(result)
      setFile(
        result.files.find((f: { path: string }) => f.path.startsWith('tests/'))?.path ?? result.files[0]?.path ?? '',
      )
    } catch (error) {
      setError(error instanceof Error ? error.message : 'Native source preparation failed.')
    } finally {
      setPending(false)
    }
  }
  return (
    <div className="space-y-2">
      <Button size="sm" variant="outline" disabled={pending} onClick={prepare}>
        {pending ? 'Preparing…' : 'Prepare and review native source'}
      </Button>
      {error && <p role="alert">{error}</p>}
      {prepared && (
        <>
          <p className="break-all font-mono text-xs text-muted-foreground">
            {prepared.engine} · Source {prepared.executableHash}
          </p>
          <label className="grid gap-1.5">
            Prepared source file
            <NativeSelect value={file} onChange={event => setFile(event.target.value)}>
              {prepared.files.map(f => (
                <option key={f.path} value={f.path}>
                  {f.path}
                </option>
              ))}
            </NativeSelect>
          </label>
          <pre
            aria-label="Prepared native source code"
            className="max-h-96 overflow-auto rounded-md bg-muted p-3 text-xs"
            tabIndex={0}
          >
            <code>{prepared.files.find(f => f.path === file)?.source}</code>
          </pre>
          <a className="app-focus rounded underline" download href={href}>
            Download exact retained source
          </a>
          {localProject && (
            <NativeProjectExportControl
              key={prepared.artifactHash}
              selection={{ ...selection, artifactHash: prepared.artifactHash }}
            />
          )}
        </>
      )}
    </div>
  )
}
function FrameworkSelect({
  selenium,
  target,
  onChange,
}: {
  selenium: boolean
  target: string
  onChange: (target: string) => void
}) {
  return (
    <label className="grid gap-1.5">
      Export framework
      <NativeSelect value={target} onChange={event => onChange(event.target.value)}>
        <option value="">Choose framework</option>
        <option value="playwright">Playwright</option>
        <option value="selenium" disabled={!selenium}>
          Selenium{!selenium && ' (not available for this test’s elements)'}
        </option>
      </NativeSelect>
    </label>
  )
}

function PreparedSourceExport({ scope, scenario }: { scope: ExportScope; scenario: PreparedScenario }) {
  const [environmentId, setEnvironment] = useState('')
  const [target, setTarget] = useState(scope.nativeReview ? (scope.nativeEngine ?? '') : '')
  if (scope.nativeReview && !scope.nativeEngine)
    return <p>Choose the project automation engine before preparing native source.</p>
  if (!scope.environments.length)
    return <p>Add an environment without credentials to this project to export this test.</p>
  const selenium = Boolean(scenario.sourceExport?.eligible && scenario.sourceExport.selenium)
  const selectedTarget = scope.nativeReview ? (scope.nativeEngine ?? '') : target
  const source = exportSelection(scope, scenario, environmentId, selectedTarget)
  const query = source && new URLSearchParams(source)
  const href = query && '/api/quality-journeys/' + encodeURIComponent(scope.journeyId) + '/prepared-source?' + query
  return (
    <section aria-label="Prepared source export" className="mt-3 space-y-2">
      <h4 className="font-medium">Export prepared source</h4>
      <div className="flex flex-wrap items-end gap-3">
        <label className="grid gap-1.5">
          Export environment
          <NativeSelect value={environmentId} onChange={event => setEnvironment(event.target.value)}>
            <option value="">Choose environment</option>
            {scope.environments.map(e => (
              <option key={e.id} value={e.id}>
                {e.name} · {e.baseUrl}
              </option>
            ))}
          </NativeSelect>
        </label>
        {scope.nativeReview ? (
          <p>Project engine: {scope.nativeEngine}</p>
        ) : (
          <FrameworkSelect selenium={selenium} target={target} onChange={setTarget} />
        )}
        {href && !scope.nativeReview && (
          <a className="app-focus rounded underline" download href={href}>
            Download prepared source
          </a>
        )}
      </div>
      {href && !scope.nativeReview && <PreparedSourcePreview key={href} href={href} />}
      {href && source && scope.nativeReview && (
        <NativePreparedSourcePreview
          key={href}
          href={href}
          localProject={scope.localProject}
          selection={{
            targetProjectId: source.project,
            journeyId: scope.journeyId,
            capsuleId: source.capsuleId,
            capsuleHash: source.capsuleHash,
            environmentId: source.environmentId,
            environmentHash: source.environmentHash,
            target: selectedTarget,
          }}
        />
      )}
      {source && !scope.nativeReview && (
        <ProjectExportControl
          key={href + '-project'}
          selection={{
            targetProjectId: source.project,
            journeyId: scope.journeyId,
            capsuleId: source.capsuleId,
            capsuleHash: source.capsuleHash,
            environmentId: source.environmentId,
            environmentHash: source.environmentHash,
            target,
          }}
        />
      )}
    </section>
  )
}

function SourceExport({
  scope,
  scenario,
  result,
}: {
  scope: ExportScope
  scenario: PreparedScenario
  result: JourneyExportCompatibility
}) {
  if (!scope.nativeReview && !result.eligible)
    return (
      <p>
        This test can’t be exported as code. {result.reason}
        {result.operationId && (
          <>
            {' '}
            Operation <code>{result.operationId}</code>.
          </>
        )}
      </p>
    )
  if (!scenario.directApproval)
    return <p>Source export requires a direct human approval of this exact scenario revision.</p>
  return scenario.capsuleHash ? <PreparedSourceExport scope={scope} scenario={scenario} /> : null
}

export function PreparedScenarioLinks({ scenarios }: { scenarios: PreparedScenario[] }) {
  const linked = scenarios.filter(item => item.workspace)
  if (!linked.length) return null
  return (
    <nav aria-label="Saved scenarios" className="space-y-2 text-sm">
      {linked.map(
        ({ workspace, title, capsuleId }) =>
          workspace && (
            <div key={capsuleId} className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border p-3">
              <div className="min-w-0 flex-1 break-words">
                <p className="text-xs text-muted-foreground">{workspace.path}</p>
                {title}
                <p className="break-all text-xs text-muted-foreground">Revision {workspace.revisionId}</p>
              </div>
              <a className="app-focus underline" href={workspace.href}>
                Open scenario
              </a>
              <a className="app-focus underline" href={workspace.href + '&view=flow'}>
                View flow
              </a>
            </div>
          ),
      )}
    </nav>
  )
}

export function PreparedScenarioFlow({
  scenarios,
  exportScope,
}: {
  scenarios: PreparedScenario[]
  exportScope?: ExportScope
}) {
  const [selectedCapsuleId, setSelectedCapsuleId] = useState<string | null>(null)
  const scenario = scenarios.find(item => item.capsuleId === selectedCapsuleId) ?? scenarios[0]
  if (!scenario) return null

  return (
    <Card className="journey-chat-surface gap-4">
      <CardHeader className="pb-0">
        <CardTitle className="flex items-center gap-2 text-base">
          <Network aria-hidden="true" className="size-4 text-primary" />
          Prepared actions
        </CardTitle>
        {scenarios.length === 1 && <CardDescription className="break-words">{scenario.title}</CardDescription>}
      </CardHeader>
      <CardContent className="min-w-0 space-y-5">
        {scenarios.length > 1 && (
          <div aria-label="Choose prepared scenario" className="flex flex-wrap gap-2" role="group">
            {scenarios.map(item => (
              <Button
                aria-pressed={scenario.capsuleId === item.capsuleId}
                className="h-auto min-h-8 max-w-full whitespace-normal py-1.5 text-left"
                key={item.capsuleId}
                onClick={() => setSelectedCapsuleId(item.capsuleId)}
                size="sm"
                variant={scenario.capsuleId === item.capsuleId ? 'default' : 'outline'}
              >
                <span className="min-w-0 break-words">{item.title}</span>
              </Button>
            ))}
          </div>
        )}
        {!exportScope?.nativeReview && scenario.compatibility && (
          <section aria-label="Native runner compatibility" className="space-y-1 text-sm">
            <h3 className="font-medium">Native runner compatibility</h3>
            {scenario.compatibility.eligible ? (
              <p>
                All {scenario.compatibility.operations} prepared operations support the native runners. The run
                permission shows the selected target and framework.
              </p>
            ) : (
              <p>
                Requires the legacy runner. {scenario.compatibility.reason}
                {scenario.compatibility.stepId && (
                  <>
                    {' '}
                    Step <code>{scenario.compatibility.stepId}</code>.
                  </>
                )}
                {scenario.compatibility.operationId && (
                  <>
                    {' '}
                    Operation <code>{scenario.compatibility.operationId}</code>.
                  </>
                )}
              </p>
            )}
          </section>
        )}
        {exportScope && (scenario.sourceExport || exportScope.nativeReview) && (
          <div className="text-sm">
            <SourceExport
              key={scenario.capsuleId}
              scope={exportScope}
              scenario={scenario}
              result={scenario.sourceExport ?? { eligible: false, reason: 'Selected native source requires review.' }}
            />
          </div>
        )}
        <ScenarioFlow key={scenario.capsuleId} operations={scenario.operations} steps={scenario.steps} />
      </CardContent>
    </Card>
  )
}
