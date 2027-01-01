import { useState, type ReactNode } from 'react'
import {
  Accessibility,
  ArrowDownToLine,
  ArrowUpFromLine,
  Braces,
  CircleCheck,
  Clock3,
  CodeXml,
  Copy,
  FileSearch,
  Globe,
  Info,
  Keyboard,
  MousePointerClick,
  PencilLine,
  RefreshCw,
  ShieldCheck,
  Trash2,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { toast } from '@/hooks/use-toast'
import { cn } from '@/lib/utils'
import type { StepDefinitionOption } from '@/types/step-definition-option'
import { ActionSnippet } from './action-snippet'
import { exampleUsage, functionSignature } from './action-function-display'

const nativeNote =
  'Available in reviewed independent native runs; managed Journey admission requires separate qualification.'

export function categoryLabel(group: string) {
  const label = group.replaceAll('.', ' ').replace(/^api\b/, 'API')
  return label.charAt(0).toUpperCase() + label.slice(1)
}

const tones = {
  red: 'bg-danger/10 text-danger ring-danger/20',
  green: 'bg-success/10 text-success ring-success/20',
  blue: 'bg-info/10 text-info ring-info/20',
  amber: 'bg-warning/10 text-warning ring-warning/20',
  violet: 'bg-violet-400/10 text-violet-300 ring-violet-400/20 [.light_&]:text-violet-700',
}
const methods = new Map([
  ['api.request.get', { Icon: ArrowDownToLine, tone: tones.green }],
  ['api.request.post', { Icon: ArrowUpFromLine, tone: tones.amber }],
  ['api.request.delete', { Icon: Trash2, tone: tones.red }],
  ['api.request.head', { Icon: FileSearch, tone: tones.blue }],
  ['api.request.patch', { Icon: PencilLine, tone: tones.violet }],
  ['api.request.put', { Icon: RefreshCw, tone: tones.blue }],
])

function appearance({ reference, groupId, sourceOwned }: StepDefinitionOption) {
  if (!sourceOwned) return { Icon: CodeXml, tone: tones.violet }
  return methods.get(reference.id) ?? groupAppearance(groupId)
}

function groupAppearance(groupId: string) {
  if (groupId === 'browser.accessibility') return { Icon: Accessibility, tone: tones.violet }
  if (groupId === 'artifact.file') return { Icon: FileSearch, tone: tones.amber }
  if (groupId.includes('assertion') || groupId === 'api.response') return { Icon: CircleCheck, tone: tones.green }
  if (['wait', 'synchronization'].includes(groupId)) return { Icon: Clock3, tone: tones.amber }
  if (['keyboard', 'forms', 'input'].includes(groupId)) return { Icon: Keyboard, tone: tones.violet }
  if (['navigation', 'browser.network'].includes(groupId)) return { Icon: Globe, tone: tones.blue }
  if (['random data', 'store', 'data diagnostics'].includes(groupId)) return { Icon: Braces, tone: tones.amber }
  return { Icon: MousePointerClick, tone: tones.blue }
}

function ActionHeading({
  definition,
  compact,
  children,
}: {
  definition: StepDefinitionOption
  compact: boolean
  children: ReactNode
}) {
  const { Icon, tone } = appearance(definition)
  const limited = Boolean(definition.sourceOwned) && definition.description.endsWith(nativeNote)
  const text = limited ? definition.description.slice(0, -nativeNote.length).trim() : definition.description
  return (
    <div className={cn('space-y-3', compact ? 'px-4 pt-3' : 'px-5 pt-5')}>
      <div className="flex items-start gap-3">
        <span
          className={cn(
            'grid shrink-0 place-items-center rounded-xl ring-1 ring-inset',
            tone,
            compact ? 'size-9' : 'size-11',
          )}
        >
          <Icon className={compact ? 'size-[18px]' : 'size-[22px]'} strokeWidth={1.8} aria-hidden="true" />
        </span>
        <div className="min-w-0 flex-1">
          <h3
            className={cn(
              'font-semibold tracking-tight [overflow-wrap:anywhere]',
              compact ? 'text-sm' : 'text-[17px] leading-6',
            )}
          >
            {definition.title}
          </h3>
          <ActionOrigin definition={definition} limited={limited} />
        </div>
        {children}
      </div>
      {text && (
        <p className="text-sm leading-[1.45rem] text-muted-foreground [overflow-wrap:anywhere]">
          {text.replace(/^Template step for /, '')}
        </p>
      )}
    </div>
  )
}

function Fields({ definition }: { definition: StepDefinitionOption }) {
  return (
    <dl className="flex flex-col justify-between gap-4 px-5 py-4 text-[13px]">
      <div>
        <dt className="mb-2 flex items-baseline gap-2 font-medium">
          Parameters
          {definition.inputs.some(input => !input.required) && (
            <span className="text-xs font-normal text-muted-foreground">? optional</span>
          )}
        </dt>
        <dd className="flex flex-wrap gap-1.5">
          {definition.inputs.length ? (
            definition.inputs.map(input => (
              <code
                key={input.name}
                className="min-w-0 rounded-md bg-secondary/70 px-2 py-1 text-xs leading-[1.125rem] [overflow-wrap:anywhere]"
              >
                {input.name}
                {!input.required && <span className="text-warning">?</span>}
                <span className="text-muted-foreground">: </span>
                <span className="text-selection">{input.type}</span>
              </code>
            ))
          ) : (
            <span className="text-muted-foreground">No parameters</span>
          )}
        </dd>
      </div>
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <dt className="font-medium">Returns</dt>
        <dd className="min-w-0 font-mono text-xs [overflow-wrap:anywhere]">
          {definition.outputs?.length ? (
            definition.outputs.map((output, i) => (
              <span key={output.name}>
                {i > 0 && ', '}
                {output.name}: <span className="text-success">{output.type}</span>
              </span>
            ))
          ) : (
            <span className="text-muted-foreground">void</span>
          )}
        </dd>
      </div>
    </dl>
  )
}

function CodePanel({ definition }: { definition: StepDefinitionOption }) {
  const [mode, setMode] = useState('Example')
  const signature = mode === 'Signature'
  const code = signature ? functionSignature(definition) : exampleUsage(definition, true)
  const label = signature ? 'signature' : 'example'
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(code)
      toast({ title: signature ? 'Signature copied' : 'Example copied' })
    } catch {
      toast({
        title: 'Couldn’t copy to the clipboard',
        description: 'Select the code to copy it manually.',
        variant: 'destructive',
      })
    }
  }
  return (
    <div className="border-t border-border/80 bg-background/60 px-5 pb-4 pt-2.5">
      <div className="mb-1.5 flex items-center justify-between gap-2">
        <div className="flex gap-4" role="group" aria-label={'Code for ' + definition.title}>
          {['Example', 'Signature'].map(name => (
            <button
              key={name}
              type="button"
              aria-pressed={mode === name}
              onClick={() => setMode(name)}
              className="app-focus min-h-8 border-b-2 border-transparent text-xs font-medium text-muted-foreground hover:text-foreground aria-pressed:border-primary aria-pressed:text-foreground"
            >
              {name}
            </button>
          ))}
        </div>
        <Button
          size="icon"
          variant="ghost"
          className="-mr-1.5 size-8"
          aria-label={'Copy ' + label + ' for ' + definition.title}
          title={'Copy ' + label}
          onClick={() => void copy()}
        >
          <Copy aria-hidden="true" />
        </Button>
      </div>
      <pre className="whitespace-pre-wrap text-[13px] leading-[1.35rem] [overflow-wrap:anywhere]">
        <ActionSnippet code={code} />
      </pre>
    </div>
  )
}

export function ActionFunctionCard({
  definition,
  compact,
  children,
}: {
  definition: StepDefinitionOption
  compact: boolean
  children: ReactNode
}) {
  return (
    <article
      className={cn(
        'min-w-0 overflow-hidden rounded-2xl border border-border bg-card transition-colors focus-within:border-selection-border hover:border-input/75',
        !compact && 'row-span-3 grid grid-rows-subgrid gap-y-0',
      )}
    >
      <ActionHeading definition={definition} compact={compact}>
        {children}
      </ActionHeading>
      {compact ? (
        <pre className="whitespace-pre-wrap px-4 pb-3 pt-2 text-xs leading-5 [overflow-wrap:anywhere]">
          <ActionSnippet code={functionSignature(definition)} />
        </pre>
      ) : (
        <>
          <Fields definition={definition} />
          <CodePanel definition={definition} />
        </>
      )}
    </article>
  )
}

function ActionOrigin({ definition, limited }: { definition: StepDefinitionOption; limited: boolean }) {
  return (
    <>
      <div className="mt-0.5 flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
        <span>{definition.sourceOwned ? categoryLabel(definition.groupId) : 'Made by you'}</span>
        <span aria-hidden="true">·</span>
        <span className="inline-flex items-center gap-1">
          {definition.sourceOwned && <ShieldCheck className="size-3.5" aria-hidden="true" />}
          {definition.sourceOwned ? 'Built in' : 'Version ' + definition.reference.version}
        </span>
        {limited && (
          <Popover>
            <PopoverTrigger
              className="app-focus inline-flex items-center gap-1 rounded text-xs hover:text-foreground"
              aria-label={'Run support for ' + definition.title}
            >
              <Info className="size-3.5" aria-hidden="true" /> Native runs
            </PopoverTrigger>
            <PopoverContent className="text-sm leading-5">{nativeNote}</PopoverContent>
          </Popover>
        )}
      </div>
    </>
  )
}
