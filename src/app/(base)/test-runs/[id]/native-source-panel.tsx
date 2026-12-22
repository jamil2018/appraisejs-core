import { EvidenceDisclosure } from '@/components/data-state/evidence-disclosure'
import { TestRunArtifactAccessService } from '@/services/test-run/test-run-artifact-access-service'
import { ServiceError } from '@/services/shared/errors'

export async function NativeSourcePanel({
  projectId,
  testRunId,
  runId,
}: {
  projectId: string
  testRunId: string
  runId: string
}) {
  let artifact
  try {
    artifact = await new TestRunArtifactAccessService().readNativeSource({
      runId,
      expectedTestRunId: testRunId,
      expectedTargetProjectId: projectId,
    })
  } catch (error) {
    if (!(error instanceof ServiceError)) throw error
    return (
      <section id="native-source" aria-label="Native source" className="rounded-lg border p-4">
        <h2 className="font-semibold">Native source</h2>
        <p className="mt-2 text-sm text-muted-foreground">The frozen source could not be verified for this run.</p>
      </section>
    )
  }
  if (!artifact) return null
  const query = new URLSearchParams({ targetProjectId: projectId, artifact: 'native-source' })
  return (
    <section id="native-source" aria-label="Native source" className="space-y-3 rounded-lg border p-4">
      <h2 className="font-semibold">Native source</h2>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <p className="text-sm">
          {artifact.target === 'playwright' ? 'Playwright' : 'Selenium WebDriver'} · Appraise native compiler v
          {artifact.compiler.version}
        </p>
        <a
          className="text-sm underline underline-offset-4"
          download={artifact.filename}
          href={`/api/test-runs/${encodeURIComponent(runId)}/download?${query}`}
        >
          Download native source
        </a>
      </div>
      <EvidenceDisclosure title="Approved step mapping">
        <p className="mt-2 break-words text-sm">
          {artifact.caseTitle} · Scenario revision <code>{artifact.scenarioRevisionId}</code>
        </p>
        <ol className="mt-2 list-decimal space-y-2 pl-6 text-sm">
          {artifact.steps.map(step => (
            <li key={step.id} className="break-words">
              <span>{step.gherkinStep}</span>
              <div className="text-xs text-muted-foreground">
                Approved step <code>{step.approvedStepId}</code> · Executable step <code>{step.id}</code>
              </div>
            </li>
          ))}
        </ol>
      </EvidenceDisclosure>
      <EvidenceDisclosure title="Preview native code">
        <p className="my-2 break-all font-mono text-xs text-muted-foreground">
          Plan {artifact.planHash}
          <br />
          Source {artifact.sourceHash}
        </p>
        <pre
          className="max-h-96 overflow-auto rounded-md bg-muted p-3 text-xs"
          tabIndex={0}
          aria-label="Verified native source code"
        >
          <code>{artifact.source}</code>
        </pre>
      </EvidenceDisclosure>
    </section>
  )
}
