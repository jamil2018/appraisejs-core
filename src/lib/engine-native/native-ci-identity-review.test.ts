import { nativeSessionFlowTestPlan } from './native-session-test-plans'
import { readSessionManifest, sessionIdentityApproval } from './native-session-artifact-support'
import { expect, it } from 'vitest'
import { parse } from 'yaml'
import { preparePlaywrightArtifact } from './playwright'
import { prepareSeleniumArtifact } from './selenium'
import { sealNativeArtifact, type EngineNativePlan } from './artifact'
import { nativeCiPackageFiles } from './ci-package'
import { makeIndependentNativeTargetReview, independentNativeTargetScope } from './independent-target'
import { readNativeApiClientManifest, apiClientIdentityApproval } from './native-api-client-contract'
import { nativeCiIdentityCandidate, nativeCiIdentityReview } from './native-ci-identity-review'
import { nativeCiExecutionChoice } from './ci-eligibility'
const step = (operationId: string, inputs: Record<string, unknown>) => ({
  stepId: operationId,
  operationId,
  inputs,
  version: '1' as const,
  action: { id: operationId, version: '1', definitionHash: 'sha256:' + 'a'.repeat(64) },
})
const plan = {
  changesData: true,
  cases: [
    {
      caseId: 'owned-api',
      scenarioRevisionId: 'reviewed',
      title: 'Owned API',
      apiClients: [
        {
          name: 'owned',
          identity: { ref: 'OWNED', kind: 'bearer' },
          requests: [{ method: 'GET', path: '/api/safe', queryJson: '{}' }],
        },
      ],
      steps: [
        step('api.request.get', { path: '/api/safe', responseName: 'response', clientRef: 'owned' }),
        step('api.response.assert.status', { responseName: 'response', expected: 200 }),
      ],
    },
  ],
} as EngineNativePlan
it.each(['playwright', 'selenium'] as const)(
  'requires separate exact %s CI identity-reference review and never exposes refs to install steps',
  engine => {
    const retained = sealNativeArtifact({
      projectId: 'project',
      engine,
      plan,
      generated: engine === 'playwright' ? preparePlaywrightArtifact(plan) : prepareSeleniumArtifact(plan),
    })
    const target = makeIndependentNativeTargetReview({
      version: 1,
      projectId: 'project',
      environmentId: 'owned-env',
      scopeVersion: 1,
      baseUrl: 'http://127.0.0.1:43123/',
      engine,
      artifactHash: retained.artifactHash,
      allowDataChanges: true,
    })
    const manifest = readNativeApiClientManifest(retained.artifact.files)!
    const approval = apiClientIdentityApproval(
      { projectId: 'project', artifactHash: retained.artifactHash, baseUrl: target.value.baseUrl },
      manifest,
    )
    const receipt = {
      policyScope: independentNativeTargetScope,
      targetReviewJson: target.json,
      targetReviewHash: target.hash,
      apiClientIdentityApprovalHash: approval.hash,
    }
    expect(nativeCiExecutionChoice(receipt)).toBeNull()
    expect(nativeCiIdentityCandidate(receipt)).not.toBeNull()
    expect(() => nativeCiPackageFiles(retained, { allowDataChanges: true })).toThrow()
    const review = nativeCiIdentityReview(retained, receipt)!
    expect(() =>
      nativeCiPackageFiles(retained, {
        allowDataChanges: true,
        identityApproval: { ...review.approval, hash: 'sha256:' + 'e'.repeat(64) },
      }),
    ).toThrow()
    expect(() =>
      nativeCiIdentityReview(retained, { ...receipt, apiClientIdentityApprovalHash: 'sha256:' + 'd'.repeat(64) }),
    ).toThrow()
    expect(() =>
      nativeCiPackageFiles(retained, { allowDataChanges: false, identityApproval: review.approval }),
    ).toThrow()
    const files = nativeCiPackageFiles(retained, { allowDataChanges: true, identityApproval: review.approval })
    for (const f of retained.artifact.files)
      expect(files.find(x => x.name.endsWith('/' + f.path))!.bytes).toEqual(Buffer.from(f.source))
    const workflow = parse(files.find(f => f.name.startsWith('.github/workflows/'))!.bytes.toString())
    const job = workflow.jobs['native-tests']
    expect(JSON.stringify(job.env)).not.toContain('secrets.')
    const run = job.steps.find((s: { name?: string }) => s.name === 'Execute reviewed native source')
    expect(run.env.APPRAISE_NATIVE_API_CLIENT_OWNED_TOKEN).toBe(
      '${{ secrets.' + review.references[0].githubSecret + ' }}',
    )
    for (const s of job.steps) if (s !== run) expect(JSON.stringify(s)).not.toContain('secrets.')
    expect(
      job.steps.find((s: { name?: string }) => s.name === 'Require exact reviewed protected target').env
        .APPRAISE_REVIEWED_BASE_URL,
    ).toBe(target.value.baseUrl)
    expect(files.find(f => f.name.endsWith('-identity-references.json'))!.bytes.toString()).toContain(
      review.approval.hash,
    )
  },
)

it.each(['playwright', 'selenium'] as const)(
  'requires separate exact %s session CI secret review and target custody',
  engine => {
    const sessionPlan = nativeSessionFlowTestPlan()
    const retained = sealNativeArtifact({
      projectId: 'project',
      engine,
      plan: sessionPlan,
      generated:
        engine === 'playwright' ? preparePlaywrightArtifact(sessionPlan) : prepareSeleniumArtifact(sessionPlan),
    })
    const target = makeIndependentNativeTargetReview({
      version: 1,
      projectId: 'project',
      environmentId: 'owned-session',
      scopeVersion: 1,
      baseUrl: 'http://127.0.0.1:43124/',
      engine,
      artifactHash: retained.artifactHash,
      allowDataChanges: true,
    })
    const session = readSessionManifest(retained.artifact.files)!
    const approved = sessionIdentityApproval(
      { projectId: 'project', artifactHash: retained.artifactHash, baseUrl: target.value.baseUrl },
      session,
    )
    const receipt = {
      policyScope: independentNativeTargetScope,
      targetReviewJson: target.json,
      targetReviewHash: target.hash,
      sessionIdentityApprovalHash: approved.hash,
    }
    expect(nativeCiExecutionChoice(receipt)).toBeNull()
    expect(nativeCiIdentityCandidate(receipt)?.kind).toBe('session')
    expect(
      nativeCiIdentityCandidate({ ...receipt, apiClientIdentityApprovalHash: 'sha256:' + 'c'.repeat(64) }),
    ).toBeNull()
    const review = nativeCiIdentityReview(retained, receipt)!
    expect(() => nativeCiPackageFiles(retained, { allowDataChanges: true })).toThrow()
    expect(() =>
      nativeCiPackageFiles(retained, {
        allowDataChanges: true,
        identityApproval: { ...review.approval, hash: 'sha256:' + 'd'.repeat(64) },
      }),
    ).toThrow()
    const files = nativeCiPackageFiles(retained, { allowDataChanges: true, identityApproval: review.approval })
    for (const f of retained.artifact.files)
      expect(files.find(x => x.name.endsWith('/' + f.path))!.bytes).toEqual(Buffer.from(f.source))
    const workflow = parse(files.find(f => f.name.startsWith('.github/workflows/'))!.bytes.toString())
    const job = workflow.jobs['native-tests']
    expect(JSON.stringify(job.env)).not.toContain('secrets.')
    const run = job.steps.find((s: { name?: string }) => s.name === 'Execute reviewed native source')
    expect(run.env.APPRAISE_NATIVE_SESSION_APPROVED_TARGET).toBe(target.value.baseUrl)
    expect(run.env.APPRAISE_NATIVE_SESSION_APPROVED_ORIGIN).toBe(new URL(target.value.baseUrl).origin)
    expect(run.env[review.references[0].envName]).toBe('${{ secrets.' + review.references[0].githubSecret + ' }}')
    for (const s of job.steps) if (s !== run) expect(JSON.stringify(s)).not.toContain('secrets.')
  },
)
