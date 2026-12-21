import PageHeader from '@/components/typography/page-header'
import { notFound } from 'next/navigation'

import {
  readStepDefinitionDraftAction,
  readStepDefinitionDraftArtifactAction,
} from '@/actions/step-definition/step-definition-actions'
import { StepDefinitionDraftEditor, type StepDefinitionEditorDraft } from '../../step-definition-draft-editor'
import { resumeStepDefinitionDraft } from '../../step-definition-draft-helpers'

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
  const [draftResponse, artifactResponse] = await Promise.all([
    readStepDefinitionDraftAction(draftId),
    readStepDefinitionDraftArtifactAction(draftId),
  ])
  if (!draftResponse.success) notFound()
  const draft = draftResponse.data as StepDefinitionEditorDraft
  const resumed = resumeStepDefinitionDraft(draft.definition)
  return (
    <div className="space-y-4">
      <PageHeader>Resume reusable step</PageHeader>
      {resumed ? (
        <>
          {resumed.recovered && (
            <p role="status" className="rounded-md border border-border p-3 text-sm text-muted-foreground">
              This saved draft is incomplete. Fill in the missing fields to continue. Its saved revision stays unchanged
              until you save.
            </p>
          )}
          <StepDefinitionDraftEditor
            initialStage={initialStage}
            initialDraft={{
              ...draft,
              definition: resumed.definition,
              artifact: artifactResponse.success
                ? (artifactResponse.data as StepDefinitionEditorDraft['artifact'])
                : null,
            }}
          />
        </>
      ) : (
        <div role="alert" className="space-y-3 rounded-md border border-border p-4 text-sm">
          <p>This saved draft has fields the editor cannot safely open. Its saved revision is unchanged.</p>
          <details>
            <summary>View saved definition</summary>
            <pre className="mt-3 overflow-auto whitespace-pre-wrap break-words">
              {JSON.stringify(draft.definition, null, 2)}
            </pre>
          </details>
        </div>
      )}
    </div>
  )
}
