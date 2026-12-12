import type {
  ScenarioProposalPreview,
  ScenarioProposalTarget,
  ScenarioPreviewRequest,
} from '@/lib/repository-collaboration/scenario-proposal'
import type { SavedPortableRevisions } from '@/lib/repository-collaboration/saved-scenario-proposal'
import { previewPlaywrightProject } from '@/services/coordinator/playwright-project-export'
import type { ActiveProjectContext } from '@/services/target-project/target-project-service'

import { readLocalReviewWithExport } from './local-code-review'
import { compileScenarioProposal, verifiedScenarioAssertions } from './scenario-proposal-plan'
import { bindScenarioReview, type ScenarioReview } from './scenario-review'

type ProposalObservation = {
  preview: ScenarioProposalPreview
  facts?: {
    review: ScenarioReview
    head: string
    gitSnapshot: string
    field: ScenarioProposalTarget['operation']
    portableRevisions: SavedPortableRevisions
  }
}

export async function previewLocalScenarioProposal(
  project: ActiveProjectContext,
  input: ScenarioPreviewRequest,
): Promise<ScenarioProposalPreview> {
  return (await observeScenarioProposal(project, input)).preview
}

export async function observeScenarioProposal(
  project: ActiveProjectContext,
  input: ScenarioPreviewRequest,
  readApprovedExport: (projectId: string) => ReturnType<typeof previewPlaywrightProject> = previewPlaywrightProject,
): Promise<ProposalObservation> {
  const stale = { preview: { status: 'stale' } as const }
  if (project.id !== input.scope.projectId) return { preview: { status: 'invalid' } as const }
  const local = await readLocalReviewWithExport(project, input.scope.view)
  if (!local) return stale
  const exported = await readApprovedExport(project.id).catch(() => null)
  if (!exported) return stale
  const review = bindScenarioReview(local.snapshot, local.observation, exported)
  if (!review) return stale
  const { preview, field, portableRevisions } = previewVerifiedScope(review, exported, input)
  if (preview.status !== 'compiled' || !field || !portableRevisions) return { preview }
  const latest = await readLocalReviewWithExport(project, input.scope.view)
  const current = latest && bindScenarioReview(latest.snapshot, latest.observation, exported)
  if (current?.revision !== input.scope.revision) return stale
  return {
    preview,
    facts: { review, head: local.snapshot.head, gitSnapshot: local.snapshot.revision, field, portableRevisions },
  }
}

function previewVerifiedScope(
  review: NonNullable<ReturnType<typeof bindScenarioReview>>,
  exported: Awaited<ReturnType<typeof previewPlaywrightProject>>,
  input: ScenarioPreviewRequest,
): {
  preview: ScenarioProposalPreview
  field?: ScenarioProposalTarget['operation']
  portableRevisions?: SavedPortableRevisions
} {
  const scenario = review.scenarios.find(item => item.id === input.scope.scenarioId)
  const plan = exported.plans.get(input.scope.scenarioId)
  if (!scenario || !plan) return { preview: { status: 'stale' } }
  const selected = verifiedScenarioAssertions({ ...input, review, scenario, plan })
  if (selected.status !== 'verified') return { preview: selected }
  const edit = input.edit
  if (edit) {
    const target = selected.targets.find(item => item.step === edit.step)
    const approvedContentHash = exported.approvedContentHashes.get(input.scope.scenarioId)
    if (!target || !approvedContentHash) return { preview: { status: 'stale' } }
    const compiled = compileScenarioProposal(plan, exported.files.get(scenario.path), selected.targets, [edit])
    if (compiled.status !== 'compiled') return { preview: compiled }
    return {
      preview: { status: 'compiled', proposal: compiled.proposal },
      field: target.operation,
      portableRevisions: {
        profile: 'appraise-portable-playwright/v1',
        approvedContentHash,
        editedStepId: target.id,
        ...compiled.scripts,
      },
    }
  }
  return {
    preview: {
      status: 'verified',
      targets: selected.targets.map(({ step, operation, path, line, expected }) => ({
        step,
        operation,
        path,
        line,
        expected,
      })),
    },
  }
}
