'use client'

import { useRef, useState, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react'

import { ChevronRight } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { reviewLineLabel } from '@/lib/repository-collaboration/review-lines'
import {
  referenceLabel,
  safeFeedback,
  selectedReference,
  type ScenarioReference,
} from '@/lib/repository-collaboration/scenario-thread'
import type { ScenarioChangedLine } from '@/services/github-setup/scenario-review'

import { DiffCode, DiffScroll, diffGutterButton, diffRow } from './diff-line'
import { useScenarioControls } from './scenario-conversation'

export function ScenarioDetails({
  title,
  children,
  open,
  name,
}: {
  title: ReactNode
  children: ReactNode
  open?: boolean
  name?: string
}) {
  return (
    <details name={name} open={open} className="group/disclosure min-w-0 rounded-lg border">
      <summary className="app-focus flex min-h-11 cursor-pointer list-none items-center gap-1.5 rounded-lg px-2.5 py-2 font-medium [&::-webkit-details-marker]:hidden">
        <ChevronRight
          aria-hidden="true"
          className="size-4 shrink-0 text-muted-foreground transition-transform group-open/disclosure:rotate-90"
        />
        <span className="min-w-0 [overflow-wrap:anywhere]">{title}</span>
      </summary>
      <div className="min-w-0 space-y-2 border-t p-3">{children}</div>
    </details>
  )
}

type CodeSelection = { source: ScenarioReference; top: number; keyboard?: boolean }

function codeAt(node: Node | null) {
  const element = node instanceof Element ? node : node?.parentElement
  return element?.closest<HTMLElement>('[data-code-index]')
}

function selectedCodeIndex(code: Element | null | undefined, box: HTMLElement) {
  return Array.from(box.querySelectorAll('[data-code-index]')).findIndex(element => element === code)
}

function selectionTop(box: HTMLElement, last: number) {
  const bounds = box.getBoundingClientRect()
  const row = box.querySelectorAll('[data-code-index]')[last]
  const bottom = row?.getBoundingClientRect().bottom ?? bounds.bottom
  return Math.max(0, Math.min(bounds.height, bottom - bounds.top))
}

function selectionAt(box: HTMLElement, refs: ScenarioReference[], start: number, end: number) {
  const first = Math.min(start, end)
  const last = Math.max(start, end)
  if (first < 0 || last >= refs.length) return
  const source = selectedReference(refs.slice(first, last + 1))
  if (!source) return
  return { source, top: selectionTop(box, last) }
}

function readTextSelection(box: HTMLElement, refs: ScenarioReference[]) {
  const selection = window.getSelection()
  if (!selection?.toString().trim()) return
  const start = selectedCodeIndex(codeAt(selection.anchorNode), box)
  const end = selectedCodeIndex(codeAt(selection.focusNode), box)
  return selectionAt(box, refs, start, end)
}

function pressedCode(target: EventTarget | null) {
  return target instanceof HTMLButtonElement ? target.parentElement?.querySelector('[data-code-index]') : null
}

const keyboardOffsets = new Map([
  ['ArrowUp', -1],
  ['ArrowDown', 1],
])

function SelectionPopover({
  picked,
  close,
  add,
  open,
}: {
  picked: CodeSelection
  close: (restore?: boolean) => void
  add: (value: string) => string
  open: () => void
}) {
  const [text, setText] = useState('')
  const [failure, setFailure] = useState('')
  return (
    <form
      aria-label="Note on selected code"
      className="absolute inset-x-1 z-20 ml-auto max-w-72 space-y-2 rounded-lg border bg-popover p-2.5 text-sm shadow-md"
      style={{ top: picked.top }}
      onSubmit={event => {
        event.preventDefault()
        const error = add(text.trim())
        if (error) setFailure(error)
        else close()
      }}
    >
      <p className="text-xs text-muted-foreground [overflow-wrap:anywhere]">{referenceLabel(picked.source)}</p>
      <label className="block space-y-1">
        <span className="font-medium">Note on selected code</span>
        <Textarea
          autoFocus={picked.keyboard}
          rows={2}
          maxLength={1000}
          value={text}
          onChange={event => setText(event.target.value)}
        />
      </label>
      {failure && <p role="alert">{failure}</p>}
      <div className="flex flex-wrap gap-1">
        <Button
          size="sm"
          variant="outline"
          type="submit"
          className="min-h-11 sm:min-h-8"
          disabled={!text.trim() || !safeFeedback(text)}
        >
          Add note
        </Button>
        <Button size="sm" variant="ghost" type="button" className="min-h-11 sm:min-h-8" onClick={() => close(true)}>
          Cancel
        </Button>
        <Button
          size="sm"
          variant="ghost"
          type="button"
          className="min-h-11 sm:min-h-8"
          disabled={Boolean(text.trim())}
          onClick={() => {
            open()
            close()
          }}
        >
          Open in Conversation
        </Button>
      </div>
    </form>
  )
}

function lineGroup(source: ScenarioReference) {
  return [source.file, source.hunk, source.anchor.side].join(':')
}

function within(active: ScenarioReference | undefined, item: ScenarioReference) {
  if (!active || lineGroup(active) !== lineGroup(item)) return false
  const end = active.end ?? active.anchor.line
  return item.anchor.line >= active.anchor.line && item.anchor.line <= end
}

export function ScenarioCode({ path, lines }: { path: string; lines: ScenarioChangedLine[] }) {
  const box = useRef<HTMLDivElement>(null)
  const returnFocus = useRef<HTMLElement | null>(null)
  const [picked, setPicked] = useState<CodeSelection>()
  const controls = useScenarioControls()
  const refs = lines.map(({ file, hunk, side, line }) => ({ path, file, hunk, anchor: { side, line } }))
  function dismiss(restore = false) {
    window.getSelection()?.removeAllRanges()
    if (restore) returnFocus.current?.focus({ preventScroll: true })
    setPicked(undefined)
  }
  function adjacentRange(event: KeyboardEvent<HTMLDivElement>, parent: HTMLElement) {
    const increment = keyboardOffsets.get(event.key)
    if (!event.shiftKey || increment === undefined) return
    const index = selectedCodeIndex(pressedCode(event.target), parent)
    return index < 0 ? undefined : selectionAt(parent, refs, index, index + increment)
  }
  function keyboard(event: KeyboardEvent<HTMLDivElement>) {
    if (picked && event.key === 'Escape') {
      event.preventDefault()
      dismiss(true)
      return
    }
    if (!box.current) return
    const chosen = adjacentRange(event, box.current)
    if (!chosen) return
    event.preventDefault()
    returnFocus.current = event.target as HTMLElement
    setPicked({ ...chosen, keyboard: true })
  }
  function pointer() {
    const parent = box.current
    if (!parent) return
    const chosen = readTextSelection(parent, refs)
    if (!chosen) return
    const start = codeAt(window.getSelection()?.anchorNode ?? null)
    returnFocus.current = start?.parentElement?.querySelector('button') ?? null
    setPicked(chosen)
  }
  function selectGutter(event: MouseEvent<HTMLButtonElement>, index: number) {
    const adjacent = event.shiftKey && box.current ? selectionAt(box.current, refs, index, index + 1) : undefined
    if (!adjacent) {
      controls.open(refs[index])
      return
    }
    returnFocus.current = event.currentTarget
    setPicked({ ...adjacent, keyboard: true })
  }
  if (!lines.length) return <p className="text-muted-foreground">No verified changed lines for this step.</p>
  return (
    <div ref={box} className="relative min-w-0 rounded-md border" onKeyDown={keyboard} onPointerUp={pointer}>
      <p className="border-b bg-muted/30 px-2 py-1 font-mono text-xs text-muted-foreground [overflow-wrap:anywhere]">
        {path}
      </p>
      <DiffScroll label="Step diff" compact>
        <ol aria-label="Changed lines" className="grid w-max min-w-full">
          {lines.map((line, index) => {
            const active = within(controls.active, refs[index])
            const mark = line.side === 'new' ? '+' : '-'
            return (
              <li
                key={line.side + ':' + line.line}
                data-active={active}
                className={
                  diffRow(mark) +
                  ' data-[active=true]:font-semibold data-[active=true]:ring-1 data-[active=true]:ring-inset data-[active=true]:ring-selection-border'
                }
              >
                <button
                  type="button"
                  aria-label={'Comment on ' + reviewLineLabel(refs[index].anchor)}
                  aria-keyshortcuts="Shift+ArrowUp Shift+ArrowDown"
                  title="Shift-click to comment on adjacent changed lines"
                  aria-pressed={active}
                  className={diffGutterButton}
                  onClick={event => selectGutter(event, index)}
                >
                  {line.line}
                </button>
                <DiffCode path={path} mark={mark} text={line.text} index={index} />
              </li>
            )
          })}
        </ol>
      </DiffScroll>
      {picked && (
        <SelectionPopover
          key={JSON.stringify(picked.source)}
          picked={picked}
          close={dismiss}
          add={text => controls.addFromCode(picked.source, text)}
          open={() => controls.open(picked.source)}
        />
      )}
    </div>
  )
}
