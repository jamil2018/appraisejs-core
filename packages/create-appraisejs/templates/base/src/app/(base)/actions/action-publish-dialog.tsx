import { useState } from 'react'

import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { ActionSentence } from './action-sentence'
import type { ActionDraft } from './use-action-draft'

const changesThePage =
  /\.(click|dblclick|fill|press|pressSequentially|type|check|uncheck|setChecked|selectOption|setInputFiles|dragTo|tap|clear)\(/

function ReviewForm({ draft, onClose }: { draft: ActionDraft; onClose: () => void }) {
  const [read, setRead] = useState(false)
  const { definition, ownCode, source } = draft
  const publishing = draft.work === 'publishing'
  return (
    <>
      <DialogHeader>
        <DialogTitle>Publish “{definition.intent.title.trim()}”?</DialogTitle>
        <DialogDescription>
          {ownCode
            ? 'Once it’s published, this code runs in your real tests, with nothing held back. A published version never changes.'
            : 'Once it’s published, your tests can use it. A published version never changes.'}
        </DialogDescription>
      </DialogHeader>
      <ActionSentence
        signature={definition.human.signature}
        inputNames={definition.inputs.map(input => input.name)}
        keyword={definition.human.keywordCompatibility[0]}
      />
      {ownCode && changesThePage.test(source) && (
        <p className="text-sm">The code clicks or types on the page, so it can change things in your app.</p>
      )}
      {/* The box is the label's only control, so clicking the words ticks it. */}
      <label className="flex min-h-8 cursor-pointer items-center gap-2.5 text-sm">
        <Checkbox checked={read} disabled={publishing} onCheckedChange={checked => setRead(checked === true)} />
        {ownCode ? 'I’ve read the code' : 'I’ve checked what it runs'}
      </label>
      <DialogFooter>
        <Button type="button" variant="secondary" disabled={publishing} onClick={onClose}>
          Keep editing
        </Button>
        <Button
          type="button"
          disabled={!read || !draft.canPublish}
          onClick={() => {
            void draft.publish().then(onClose)
          }}
        >
          {publishing ? 'Publishing…' : 'Publish'}
        </Button>
      </DialogFooter>
    </>
  )
}

/** The person's own check before an action is published. Nothing else in AppraiseJS can publish one. */
export function ActionPublishDialog({
  draft,
  open,
  onClose,
}: {
  draft: ActionDraft
  open: boolean
  onClose: () => void
}) {
  return (
    <Dialog open={open} onOpenChange={next => !next && onClose()}>
      <DialogContent>{open && <ReviewForm draft={draft} onClose={onClose} />}</DialogContent>
    </Dialog>
  )
}
