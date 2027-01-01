import { nativeCiIdentityReview } from '@/lib/engine-native/native-ci-identity-review'
import { NativeCiIdentityReviewPanel } from './native-ci-identity-review'
import { requiresReviewedDownloadScope } from '@/lib/engine-native/native-reviewed-download'
import { nativeCiExecutionChoice } from '@/lib/engine-native/ci-eligibility'
import prisma from '@/config/db-config'
import { isNativeCredentialLoginScope } from '@/lib/engine-native/credential-login-scope'
import { EvidenceDisclosure } from '@/components/data-state/evidence-disclosure'
import { EngineNativeArtifactRepository } from '@/lib/engine-native/repository'
import {
  verifyNativeQualificationArtifactLedger,
  verifyNativeQualificationPermissionLedger,
  verifyNativeQualificationCredentialLedger,
  verifyNativeQualificationReceipt,
} from '@/services/engine-native/qualification-history'

export async function RetainedNativeSourcePanel({
  projectId,
  testRunId,
  runId,
}: {
  projectId: string
  testRunId: string
  runId: string
}) {
  const run = await prisma.testRun.findFirst({
    where: { id: testRunId, runId, targetProjectId: projectId },
    include: { engineNativeQualification: true },
  })
  const receipt = run?.engineNativeQualification
  if (!receipt || (receipt.engine !== 'playwright' && receipt.engine !== 'selenium')) return null
  const repository = new EngineNativeArtifactRepository(prisma)
  const scope = { projectId, engine: receipt.engine as 'playwright' | 'selenium', artifactHash: receipt.artifactHash }
  try {
    const retained = await repository.readHistorical(scope)
    let active = false
    try {
      await repository.read(scope)
      active = true
    } catch {
      /* historical source remains readable, never executable export */
    }
    const query = new URLSearchParams({ targetProjectId: projectId, artifact: 'native-source' })
    let artifacts: Awaited<ReturnType<typeof verifyNativeQualificationArtifactLedger>> = []
    let custodyUnavailable = false
    let credentialEvidence: 'verified' | 'unavailable' | undefined
    if (receipt.status === 'COMPLETED' && receipt.credentialMode) {
      try {
        verifyNativeQualificationReceipt(receipt, retained)
        await verifyNativeQualificationPermissionLedger(prisma, receipt, retained)
        await verifyNativeQualificationCredentialLedger(prisma, receipt, retained)
        credentialEvidence = 'verified'
      } catch {
        credentialEvidence = 'unavailable'
      }
    }
    if (
      receipt.status === 'COMPLETED' &&
      (receipt.artifactManifestHash ||
        retained.artifact.files.some(
          f => f.path === 'actions.cjs' && f.source.includes('// appraise-native-artifact-custody: v1'),
        ))
    ) {
      try {
        const result = verifyNativeQualificationReceipt(receipt, retained)
        await verifyNativeQualificationPermissionLedger(prisma, receipt, retained)
        await verifyNativeQualificationCredentialLedger(prisma, receipt, retained)
        artifacts = await verifyNativeQualificationArtifactLedger(prisma, receipt, retained, result)
      } catch {
        custodyUnavailable = true
      }
    }

    let apiClientEvidence: 'verified' | 'unavailable' | undefined
    if (receipt.status === 'COMPLETED' && receipt.apiClientIdentityApprovalHash) {
      try {
        verifyNativeQualificationReceipt(receipt, retained)
        apiClientEvidence = 'verified'
      } catch {
        apiClientEvidence = 'unavailable'
      }
    }
    let identityReview: ReturnType<typeof nativeCiIdentityReview> = null
    if (
      active &&
      run.intent === 'INDEPENDENT' &&
      run.status === 'COMPLETED' &&
      run.result === 'PASSED' &&
      receipt.status === 'COMPLETED'
    ) {
      try {
        const result = verifyNativeQualificationReceipt(receipt, retained)
        if (result.cases.every(c => c.status === 'passed')) identityReview = nativeCiIdentityReview(retained, receipt)
      } catch {
        /* unresolved protected evidence is not exportable */
      }
    }
    return (
      <section id="native-source" aria-label="Native source" className="space-y-3 rounded-lg border p-4">
        <h2 className="font-semibold">Native source</h2>
        <p className="text-sm">
          {receipt.engine === 'playwright' ? 'Native Playwright' : 'Native Selenium WebDriver'} · retained, not
          regenerated
        </p>
        <p className="text-xs text-muted-foreground">
          {receipt.policyScope === 'portable-independent-reviewed-target-v1'
            ? requiresReviewedDownloadScope(retained.artifact.stepMappings.map(s => s.action.id))
              ? 'Independent reviewed owned download · same-origin read-only policy'
              : 'Standard independent native engine · reviewed environment (not managed network guard)'
            : isNativeCredentialLoginScope(receipt.policyScope)
              ? 'Managed credential login · one explicitly approved fixture request'
              : receipt.credentialMode
                ? 'Managed DOM-only credential policy'
                : receipt.policyScope === 'https-direct-session-authorized-per-request-v1'
                  ? 'Managed direct HTTPS · isolated session, one explicitly reviewed request'
                  : receipt.policyScope === 'https-direct-session-authorized-read-v1'
                    ? 'Managed direct HTTPS · isolated session, GET/HEAD'
                    : receipt.policyScope === 'https-direct-authorized-per-request-v1'
                      ? 'Managed direct HTTPS · one explicitly reviewed request (independent TLS)'
                      : receipt.policyScope === 'https-direct-authorized-read-v1'
                        ? 'Managed direct HTTPS · anonymous GET/HEAD (independent TLS)'
                        : ['http-loopback-per-request-v1', 'https-loopback-per-request-v1'].includes(
                              receipt.policyScope ?? '',
                            )
                          ? 'Managed per-request permission policy'
                          : receipt.policyScope
                            ? 'Managed read-only policy'
                            : 'Owned fixture preview without managed policy qualification'}
        </p>
        <p className="break-all font-mono text-xs">Source {retained.artifact.executableHash}</p>
        {apiClientEvidence && (
          <p className="text-xs text-muted-foreground">
            Private API client identity approval: {apiClientEvidence}. Credential values are not retained.
          </p>
        )}
        {active && run.intent === 'INDEPENDENT' && (
          <a
            className="text-sm underline"
            download
            href={'/api/test-runs/' + encodeURIComponent(runId) + '/download?' + query}
          >
            Download exact native source
          </a>
        )}
        {active &&
          run.intent === 'INDEPENDENT' &&
          run.status === 'COMPLETED' &&
          run.result === 'PASSED' &&
          receipt.status === 'COMPLETED' &&
          !!nativeCiExecutionChoice(receipt) && (
            <p>
              <a
                className="text-sm underline"
                download
                href={
                  '/api/test-runs/' +
                  encodeURIComponent(runId) +
                  '/download?' +
                  new URLSearchParams({ targetProjectId: projectId, artifact: 'native-ci' })
                }
              >
                Download exact native CI package
              </a>
            </p>
          )}
        {identityReview && (
          <NativeCiIdentityReviewPanel
            key={identityReview.approval.hash}
            baseUrl={identityReview.baseUrl}
            references={identityReview.references}
            downloadHref={
              '/api/test-runs/' +
              encodeURIComponent(runId) +
              '/download?' +
              new URLSearchParams({
                targetProjectId: projectId,
                artifact: 'native-ci',
                ciIdentityReviewHash: identityReview.approval.hash,
              })
            }
          />
        )}
        {run.intent === 'QUALITY_JOURNEY' && (
          <p className="text-xs text-muted-foreground">
            Download executable Journey source from its current approved Preparation.
          </p>
        )}
        {!active && (
          <p className="text-xs text-muted-foreground">
            Historical source only. This revision is no longer eligible for executable download.
          </p>
        )}
        {credentialEvidence === 'verified' && (
          <p className="text-xs text-muted-foreground">Verified credential issue and native execution evidence.</p>
        )}
        {credentialEvidence === 'unavailable' && (
          <p role="alert">Native credential execution evidence could not be verified.</p>
        )}
        {custodyUnavailable && <p role="alert">Native staged artifact evidence could not be verified.</p>}
        {artifacts.length > 0 && (
          <section aria-label="Verified native artifacts" className="space-y-1">
            <h3 className="text-sm font-medium">Verified native artifacts</h3>
            <ul className="space-y-1 text-sm">
              {artifacts.map(artifact => (
                <li key={artifact.artifactId}>
                  <a
                    className="underline"
                    href={
                      '/api/test-runs/' +
                      encodeURIComponent(runId) +
                      '/native-artifacts/' +
                      artifact.artifactId +
                      '?targetProjectId=' +
                      encodeURIComponent(projectId)
                    }
                    download={artifact.kind === 'download'}
                  >
                    {artifact.kind === 'screenshot' ? 'View' : 'Download'} {artifact.fileName}
                  </a>
                  <span className="text-xs text-muted-foreground">
                    {' '}
                    · {artifact.size.toLocaleString()} bytes · {artifact.stepId}
                  </span>
                </li>
              ))}
            </ul>
          </section>
        )}
        <EvidenceDisclosure title="Approved Action mapping">
          <ul className="list-disc pl-5 text-sm">
            {retained.artifact.stepMappings.map(step => (
              <li key={step.caseId + ':' + step.stepId}>
                <code>{step.action.id}</code> · {step.stepId}
              </li>
            ))}
          </ul>
        </EvidenceDisclosure>
        <EvidenceDisclosure title="Preview native code">
          {retained.artifact.files
            .filter(
              f => f.path.startsWith('tests/') || f.path.startsWith('actions.') || f.path.startsWith('extensions/'),
            )
            .map(f => (
              <div key={f.path} className="mt-3 space-y-1">
                <p className="font-mono text-xs">{f.path}</p>
                <pre className="max-h-96 overflow-auto rounded bg-muted p-2 text-xs">
                  <code>{f.source}</code>
                </pre>
              </div>
            ))}
        </EvidenceDisclosure>
      </section>
    )
  } catch {
    return (
      <section aria-label="Native source" className="rounded border p-4">
        The exact retained source could not be verified.
      </section>
    )
  }
}
