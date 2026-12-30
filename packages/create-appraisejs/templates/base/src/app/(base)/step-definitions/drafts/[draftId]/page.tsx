import PageHeader from '@/components/typography/page-header'
import { notFound } from 'next/navigation'

import {
  listActionTryEnvironmentsAction,
  readStepDefinitionDraftAction,
  readStepDefinitionDraftArtifactAction,
} from '@/actions/step-definition/step-definition-actions'
import type { ActionTryEnvironment } from '../../action-try-panel'
import { StepDefinitionDraftEditor, type StepDefinitionEditorDraft } from '../../step-definition-draft-editor'

export const metadata = {
  title: 'Resume Reusable Step',
  description: 'Resume a shared Step Definition draft',
}

function initialStageFrom(value?: string) {
  const stage = Number(value)
  return Number.isInteger(stage) && stage >= 0 && stage <= 3 ? stage : 0
}

export default async function ResumeStepDefinitionDraftPage({
  params,
  searchParams,
}: {
  params: Promise<{ draftId: string }>
  searchParams: Promise<{ stage?: string }>
}) {
  const { draftId } = await params
  const initialStage = initialStageFrom((await searchParams).stage)
  const [draftResponse, artifactResponse, environments] = await Promise.all([
    readStepDefinitionDraftAction(draftId),
    readStepDefinitionDraftArtifactAction(draftId),
    listActionTryEnvironmentsAction(),
  ])
  if (!draftResponse.success) notFound()
  const draft = draftResponse.data as StepDefinitionEditorDraft
  return (
    <div className="space-y-4">
      <PageHeader>Resume reusable step</PageHeader>
      <StepDefinitionDraftEditor
        environments={(environments.data as ActionTryEnvironment[] | undefined) ?? []}
        initialStage={initialStage}
        initialDraft={{
          ...draft,
          artifact: artifactResponse.success ? (artifactResponse.data as StepDefinitionEditorDraft['artifact']) : null,
        }}
      />
    </div>
  )
}
