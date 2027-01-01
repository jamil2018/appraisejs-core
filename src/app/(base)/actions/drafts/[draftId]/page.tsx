import { notFound } from 'next/navigation'

import { readActionEditorDraft, readActionEditorOptions } from '../../action-editor-data'
import { StepDefinitionDraftEditor } from '../../step-definition-draft-editor'

export const metadata = {
  title: 'Continue action',
  description: 'Continue a draft action',
}

export default async function ResumeStepDefinitionDraftPage({ params }: { params: Promise<{ draftId: string }> }) {
  const { draftId } = await params
  const [draft, options] = await Promise.all([readActionEditorDraft(draftId), readActionEditorOptions()])
  if (!draft) notFound()
  return (
    <StepDefinitionDraftEditor
      key={draftId + options.editorKey}
      {...options}
      {...draft}
      heading={{ title: 'Continue action', children: null }}
    />
  )
}
