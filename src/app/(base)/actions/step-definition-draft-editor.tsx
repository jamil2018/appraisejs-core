'use client'

import { useState } from 'react'
import { ArrowLeft, Save } from 'lucide-react'
import Link from 'next/link'

import { UnsavedChangesGuard } from '@/components/form/unsaved-changes-guard'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { toast } from '@/hooks/use-toast'
import type { ActionEditor } from '@/types/action-editor'
import { ActionCodePanel, OpenInEditorButtons } from './action-code-panel'
import { ActionDetailsPanel } from './action-details-panel'
import { ActionPublishDialog } from './action-publish-dialog'
import { PublishedStepSuccess } from './action-published'
import { ActionSentence } from './action-sentence'
import { ActionTryPanel } from './action-try-panel'
import { useActionDraft, type ActionDraft, type ActionDraftOptions } from './use-action-draft'

export type { StepDefinitionEditorDraft } from './use-action-draft'

function savedLabel({ dirty, isNew, savedDraft }: ActionDraft) {
  if (savedDraft && !dirty) return 'Draft, saved'
  return isNew ? 'New' : 'Not saved'
}

function Header({ draft, focusName, onReview }: { draft: ActionDraft; focusName: boolean; onReview: () => void }) {
  const busy = Boolean(draft.work)
  return (
    <header className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b border-border pb-3">
      <div className="flex min-w-0 flex-1 basis-80 items-center gap-2">
        <Button size="sm" variant="ghost" nativeButton={false} render={<Link href="/actions" />}>
          <ArrowLeft aria-hidden="true" /> Actions
        </Button>
        <Input
          aria-label="Action name"
          autoFocus={focusName}
          className="min-w-0 max-w-xs font-semibold"
          disabled={busy}
          maxLength={200}
          placeholder="Name this action"
          value={draft.definition.intent.title}
          onChange={event => {
            const title = event.target.value
            draft.change(current => ({ ...current, intent: { ...current.intent, title } }))
          }}
        />
        <span className="shrink-0 rounded-md bg-secondary px-2 py-1 text-xs text-muted-foreground">
          {savedLabel(draft)}
        </span>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <span role="status" className="mr-1 text-sm text-muted-foreground">
          {draft.status}
        </span>
        <Button
          type="button"
          variant="secondary"
          disabled={busy || !draft.canSave || !draft.dirty}
          onClick={() => void draft.save()}
        >
          <Save aria-hidden="true" /> Save draft
        </Button>
        <Button type="button" disabled={!draft.canPublish} onClick={onReview}>
          Review and publish
        </Button>
      </div>
    </header>
  )
}

/** Makes an action from its sentence and code, tries it and publishes it. A way to do it in Chat can sit beside this. */
export function StepDefinitionDraftEditor({
  editors = [],
  ...options
}: ActionDraftOptions & {
  /** The code editors found on this computer. */
  editors?: ActionEditor[]
}) {
  const draft = useActionDraft(options)
  const fromChat = Boolean(options.proposal)
  const [tab, setTab] = useState(fromChat ? 'details' : 'code')
  const [reviewing, setReviewing] = useState(false)
  const { definition } = draft

  if (draft.published) return <PublishedStepSuccess published={draft.published} />

  const review = async () => {
    if (await draft.readyToReview()) setReviewing(true)
    else toast({ title: 'The code just changed', description: 'Read the new code and try it again first.' })
  }
  return (
    <div className="space-y-4">
      <UnsavedChangesGuard unsaved={draft.dirty} subject="action" />
      <Header draft={draft} focusName={fromChat && !draft.savedDraft} onReview={() => void review()} />
      {definition.human.signature.trim() ? (
        <ActionSentence
          className="text-base leading-8"
          signature={definition.human.signature}
          inputNames={definition.inputs.map(input => input.name)}
          keyword={definition.human.keywordCompatibility[0]}
        />
      ) : (
        <Button type="button" size="sm" variant="outline" onClick={() => setTab('details')}>
          Add the sentence tests will use
        </Button>
      )}
      <Tabs value={tab} onValueChange={setTab}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <TabsList aria-label="Parts of the action">
            <TabsTrigger value="code">Code</TabsTrigger>
            <TabsTrigger value="details">Sentence and inputs</TabsTrigger>
          </TabsList>
          {tab === 'code' && (
            <div className="flex flex-wrap gap-2">
              <OpenInEditorButtons draft={draft} editors={editors} />
            </div>
          )}
        </div>
        <TabsContent value="code" keepMounted>
          <ActionCodePanel draft={draft} />
        </TabsContent>
        <TabsContent value="details">
          <ActionDetailsPanel draft={draft} />
        </TabsContent>
      </Tabs>
      <ActionTryPanel draft={draft} environments={options.environments ?? []} />
      <ActionPublishDialog draft={draft} open={reviewing} onClose={() => setReviewing(false)} />
    </div>
  )
}
