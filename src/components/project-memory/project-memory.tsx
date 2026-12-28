'use client'

import { useHydrated } from '@/hooks/use-hydrated'
import { useRef, useState } from 'react'
import { BookOpen, RefreshCw } from 'lucide-react'
import { CorrectionReview } from '@/components/project-memory/correction-review'
import { reviewCorrection, decideMemory, forgetMemory, loadMemory, olderMemory } from '@/actions/project-memory'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog'
import type { Context, Proposal, View } from '@/services/project-memory/types'
import { MemoryBrowser } from './memory-browser'
import { MemoryEditor } from './memory-editor'
import { MemoryRequest } from './memory-request'

type Props = { context: Context; compact?: boolean; localOnly?: boolean }
type Mode = 'Browse' | 'Record' | 'Ask'

export function ProjectMemory(props: Props) {
  const { projectId, conversationId, journeyId } = props.context
  return <MemoryDialog key={JSON.stringify([projectId, conversationId, journeyId])} {...props} />
}

type ToolbarProps = {
  mode: Mode
  localOnly?: boolean
  busy: boolean
  view?: View
  changeMode: (mode: Mode) => void
  refresh: () => void
}
function MemoryToolbar({ mode, localOnly, busy, view, changeMode, refresh }: ToolbarProps) {
  const modes: Mode[] = localOnly ? ['Browse', 'Record'] : ['Browse', 'Record', 'Ask']
  return (
    <div className="flex flex-wrap items-center gap-1" role="group" aria-label="Memory tools">
      {modes.map(item => (
        <Button
          type="button"
          size="sm"
          variant={item === mode ? 'secondary' : 'ghost'}
          aria-pressed={item === mode}
          disabled={!view || Boolean(view.before) || busy}
          key={item}
          onClick={() => {
            if (item !== mode) changeMode(item)
          }}
        >
          {item}
        </Button>
      ))}
      {mode === 'Browse' && (
        <Button
          className="ml-auto px-2"
          type="button"
          variant="ghost"
          size="sm"
          aria-label="Refresh"
          disabled={busy}
          onClick={refresh}
        >
          <RefreshCw aria-hidden="true" />
        </Button>
      )}
    </div>
  )
}

function MemoryStatus({ error, busy, view }: { error: string; busy: boolean; view?: View }) {
  return (
    <>
      {error && (
        <p className="text-sm text-danger" role="alert">
          {error}
        </p>
      )}
      {busy && (
        <p className="text-sm text-muted-foreground" role="status">
          Updating project memory…
        </p>
      )}
      {view?.atCapacity && (
        <p className="text-xs text-warning">
          Memory is full at 400 claims, including stale ones. Confirmations and replacements still work. Only superseded
          revisions are outside this limit.
        </p>
      )}
      {(view?.limited || view?.partial) && (
        <p className="text-xs text-warning">Showing a limited selection of project sources.</p>
      )}
    </>
  )
}

function browse(context: Context, cursor?: string) {
  return cursor ? olderMemory(context, cursor) : loadMemory(context)
}

function MemoryDialog({ context, compact, localOnly }: Props) {
  const hydrated = useHydrated()
  const [open, setOpen] = useState(false)
  const [view, setView] = useState<View>()
  const [mode, setMode] = useState<Mode>('Browse')
  const [proposal, setProposal] = useState<Proposal>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const processId = useRef(0)

  function changeMode(next: Mode, draft?: Proposal) {
    setMode(next)
    setProposal(draft)
    setError('')
  }

  async function update(action: () => Promise<View | { error: string }>) {
    const current = ++processId.current
    setBusy(true)
    setError('')
    try {
      const result = await action()
      if (current !== processId.current) return
      if ('error' in result) setError(result.error)
      else {
        setView(result)
        changeMode('Browse')
      }
    } catch {
      if (current === processId.current)
        setError('Could not update project memory. Refresh to check the current state.')
    } finally {
      if (current === processId.current) setBusy(false)
    }
  }

  function toggle(next: boolean) {
    setOpen(next)
    if (next) void update(() => loadMemory(context))
    else {
      processId.current++
      setView(undefined)
      changeMode('Browse')
    }
  }

  return (
    <Dialog open={open} onOpenChange={toggle}>
      <DialogTrigger
        disabled={!hydrated}
        render={
          <Button
            type="button"
            variant={compact ? 'ghost' : 'outline'}
            size="sm"
            className={compact ? 'shrink-0 px-2' : undefined}
          />
        }
        aria-label="Project memory"
        title="Project memory"
      >
        <BookOpen aria-hidden="true" />
        <span className={compact ? 'hidden sm:inline' : undefined}>Project memory</span>
      </DialogTrigger>
      <DialogContent className="flex max-h-[90dvh] max-w-2xl flex-col gap-3 overflow-y-auto">
        <DialogHeader className="pr-8">
          <DialogTitle>Project memory</DialogTitle>
          <DialogDescription>
            Review local knowledge. Only approved criteria define success in a Journey. Always check the target before a
            verdict.
          </DialogDescription>
        </DialogHeader>
        <MemoryToolbar
          mode={mode}
          localOnly={localOnly}
          busy={busy}
          view={view}
          changeMode={changeMode}
          refresh={() => void update(() => loadMemory(context))}
        />
        <MemoryStatus error={error} busy={busy} view={view} />
        {view && (
          <div key={mode} className="min-h-24 overflow-y-auto pr-1 text-sm [overflow-wrap:anywhere]">
            {mode === 'Browse' && (
              <>
                <CorrectionReview
                  view={view}
                  busy={busy}
                  decide={input => void update(() => reviewCorrection(context, input))}
                />
                <MemoryBrowser
                  view={view}
                  busy={busy}
                  onForget={id => void update(() => forgetMemory(context, id, view.binding, view.before))}
                  onPage={cursor => void update(() => browse(context, cursor))}
                />
              </>
            )}
            {mode === 'Record' && (
              <MemoryEditor
                view={view}
                proposal={proposal}
                busy={busy}
                onSave={decision => void update(() => decideMemory(context, decision))}
              />
            )}
            {mode === 'Ask' && (
              <MemoryRequest context={context} view={view} onReview={draft => changeMode('Record', draft)} />
            )}
          </div>
        )}
      </DialogContent>
    </Dialog>
  )
}
