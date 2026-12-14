'use client'

import { useEffect, useRef, useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { z } from 'zod'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Sheet, SheetContent, SheetTitle } from '@/components/ui/sheet'
import { Textarea } from '@/components/ui/textarea'
import {
  journeyStageDecision,
  previewJourneyStage,
  type JourneyStageFixture,
} from '@/lib/quality-journey/stage-definition'
import type { listJourneyTemplates } from '@/services/coordinator/journey-template-service'
import type { listJourneyStageVersions } from '@/services/coordinator/journey-stage-registry'
import { StageFinding } from '../quality-journeys/[journeyId]/stages/stage-finding'
import { saveJourneyTemplateAction } from './template-actions'

type Template = Awaited<ReturnType<typeof listJourneyTemplates>>[number]
type Stage = Awaited<ReturnType<typeof listJourneyStageVersions>>[number]
const draftSchema = z
  .object({
    templateKey: z.string().optional(),
    expectedVersion: z.number().int().nonnegative(),
    name: z.string().max(80),
    description: z.string().max(240),
    beforeStageVersionId: z.string().nullable(),
    afterStageVersionId: z.string().nullable(),
  })
  .strict()
type Draft = z.infer<typeof draftSchema>
type Slot = 'beforeStageVersionId' | 'afterStageVersionId'
const empty: Draft = {
  expectedVersion: 0,
  name: '',
  description: '',
  beforeStageVersionId: null,
  afterStageVersionId: null,
}
const slots = {
  beforeStageVersionId: {
    label: 'Before execution',
    point: 'BEFORE_EXECUTION',
    fixtures: [
      ['READINESS_READY', 'Prepared checks'],
      ['READINESS_MISSING', 'Preparation pending'],
    ],
  },
  afterStageVersionId: {
    label: 'After results',
    point: 'AFTER_RESULTS',
    fixtures: [
      ['RESULT_PASSED', 'Passing result'],
      ['RESULT_FAILED', 'Failed result'],
      ['EVIDENCE_UNAVAILABLE', 'Evidence unavailable'],
    ],
  },
} as const
const steps = [
  'Requirements',
  'Inspection',
  'Design',
  'Test preparation',
  'beforeStageVersionId',
  'Run',
  'Results',
  'afterStageVersionId',
] as const

function fromTemplate(template: Template, duplicate = false): Draft {
  const { templateKey, version, name, description, beforeStageVersionId, afterStageVersionId } = template
  return {
    ...(duplicate ? {} : { templateKey }),
    expectedVersion: duplicate ? 0 : version,
    name: duplicate ? `Copy of ${name}`.slice(0, 80) : name,
    description,
    beforeStageVersionId,
    afterStageVersionId,
  }
}

export function TemplateEditor({
  projectId,
  templates,
  stages,
  selectedVersionId,
}: {
  projectId: string
  templates: Template[]
  stages: Stage[]
  selectedVersionId?: string
}) {
  const { refresh } = useRouter()
  const selectedTemplate = templates.find(template => template.id === selectedVersionId)
  const orderedTemplates = selectedTemplate
    ? [selectedTemplate, ...templates.filter(template => template.id !== selectedVersionId)]
    : templates
  const [draft, setDraft] = useState<Draft>()
  const [hydrated, setHydrated] = useState(false)
  const [slot, setSlot] = useState<Slot>()
  const [fixture, setFixture] = useState<JourneyStageFixture>('READINESS_READY')
  const [previewed, setPreviewed] = useState(false)
  const [notice, setNotice] = useState('')
  const [pending, transition] = useTransition()
  const opener = useRef<HTMLButtonElement | null>(null)
  const nameInput = useRef<HTMLInputElement>(null)
  const startButton = useRef<HTMLButtonElement>(null)
  const preview = useRef<HTMLDivElement>(null)
  const moveFocus = useRef(false)
  const editing = Boolean(draft)
  const key = 'appraise:journey-template-draft:v1:' + projectId

  useEffect(() => {
    // Keep editing controls disabled until this project's browser draft has been read.
    const frame = requestAnimationFrame(() => {
      try {
        setDraft(draftSchema.parse(JSON.parse(localStorage.getItem(key) ?? 'null')))
      } catch {}
      setHydrated(true)
    })
    return () => cancelAnimationFrame(frame)
  }, [key])

  useEffect(() => {
    if (!moveFocus.current) return
    moveFocus.current = false
    const target = editing ? nameInput.current : startButton.current
    target?.focus()
  }, [editing])

  useEffect(() => {
    if (!previewed) return
    preview.current?.focus({ preventScroll: true })
    preview.current?.scrollIntoView({ block: 'nearest' })
  }, [previewed])

  function update(value?: Draft) {
    if (Boolean(value) !== editing) {
      moveFocus.current = true
      setNotice('')
    }
    setDraft(value)
    setPreviewed(false)
    try {
      if (value) localStorage.setItem(key, JSON.stringify(value))
      else localStorage.removeItem(key)
    } catch {
      setNotice('This browser could not store the draft. It is available until you leave this page.')
    }
  }

  const latest = draft?.templateKey ? templates.find(template => template.templateKey === draft.templateKey) : undefined
  const stale = draft?.templateKey && latest?.version !== draft.expectedVersion
  const stageFor = (id: string | null) => stages.find(stage => stage.id === id)
  const label = (id: string | null) => {
    const stage = stageFor(id)
    return stage ? `${stage.definition.title} v${stage.version}` : id ? 'Unavailable version' : 'None'
  }
  const activeSlot = slot && slots[slot]
  const availableStages = stages.filter(stage => stage.definition.insertionPoint === activeSlot?.point)
  const selected = slot && draft && stageFor(draft[slot])
  const finding = selected && activeSlot && previewJourneyStage(selected.definition, fixture)
  const decision = finding && selected && journeyStageDecision(selected.definition, finding)

  function save(value: Draft, archived = false) {
    transition(async () => {
      const result = await saveJourneyTemplateAction(projectId, { ...value, archived })
      if (result.ok) {
        if (!archived) update()
        refresh()
      }
      setNotice(result.ok ? (archived ? 'Template archived.' : 'Template version saved.') : result.error)
    })
  }

  return (
    <section className="min-w-0 space-y-4" aria-labelledby="journey-templates">
      <h2 id="journey-templates" className="text-lg font-semibold">
        Journey Templates
      </h2>
      {!draft && (
        <Button ref={startButton} type="button" disabled={!hydrated} onClick={() => update(empty)}>
          Start from Standard
        </Button>
      )}
      {draft && (
        <div className="space-y-4 rounded-xl border p-4">
          <h3 className="font-medium">{draft.templateKey ? 'Template draft' : 'New template draft'}</h3>
          <label className="block space-y-1 text-sm">
            Template name
            <Input
              ref={nameInput}
              value={draft.name}
              required
              maxLength={80}
              onChange={event => update({ ...draft, name: event.target.value })}
            />
          </label>
          <label className="block space-y-1 text-sm">
            Description
            <Textarea
              value={draft.description}
              maxLength={240}
              onChange={event => update({ ...draft, description: event.target.value })}
            />
          </label>
          <ol aria-label="Template flow" className="space-y-1 border-l pl-3 text-sm">
            {steps.map(step =>
              step === 'beforeStageVersionId' || step === 'afterStageVersionId' ? (
                <li key={step} className="flex flex-wrap items-center gap-2 py-1">
                  <span className="min-w-0 break-words font-medium">
                    {slots[step].label} · {label(draft[step])}
                  </span>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={event => {
                      opener.current = event.currentTarget
                      setFixture(slots[step].fixtures[0][0])
                      setSlot(step)
                    }}
                  >
                    {draft[step] ? 'Inspect stage' : 'Add stage'}
                  </Button>
                </li>
              ) : (
                <li key={step} className="py-1 text-muted-foreground">
                  {step} <span className="sr-only">Built-in stage</span>
                </li>
              ),
            )}
          </ol>
          <Sheet
            open={Boolean(slot)}
            onOpenChange={open => {
              if (!open) setSlot(undefined)
            }}
          >
            <SheetContent
              side="bottom"
              finalFocus={() => opener.current}
              className="max-h-[82dvh] overflow-y-auto px-4 sm:left-auto sm:top-0 sm:h-dvh sm:max-h-none sm:w-full sm:max-w-md sm:border-l sm:px-6"
            >
              <SheetTitle>{activeSlot?.label}</SheetTitle>
              {slot && activeSlot && (
                <div className="space-y-3">
                  <label className="block text-sm">
                    Published stage version
                    <select
                      disabled={!availableStages.length && !draft[slot]}
                      value={draft[slot] ?? ''}
                      onChange={event => update({ ...draft, [slot]: event.target.value || null })}
                      className="app-focus mt-1 block w-full rounded-md border bg-background p-2"
                    >
                      <option value="">None</option>
                      {draft[slot] && !selected && <option value={draft[slot] ?? ''}>Unavailable version</option>}
                      {availableStages.map(stage => (
                        <option key={stage.id} value={stage.id}>
                          {label(stage.id)}
                        </option>
                      ))}
                    </select>
                  </label>
                  {!availableStages.length && (
                    <p className="text-sm leading-relaxed text-muted-foreground">
                      No stages published for this step yet. Close this panel and open the Stage library below the
                      templates to publish one. You can also leave this step empty.
                    </p>
                  )}
                  {selected && finding && (
                    <div className="space-y-3">
                      <label className="block text-sm">
                        Preview fixture
                        <select
                          value={fixture}
                          onChange={event => setFixture(event.target.value as JourneyStageFixture)}
                          className="app-focus mt-1 block w-full rounded-md border bg-background p-2"
                        >
                          {activeSlot.fixtures.map(([value, title]) => (
                            <option key={value} value={value}>
                              {title}
                            </option>
                          ))}
                        </select>
                      </label>
                      <p role="status" className="text-sm font-medium">
                        Decision · {decision === 'ALLOW' ? 'Allow' : decision === 'HOLD' ? 'Hold' : 'Advisory'}
                      </p>
                      <StageFinding definition={selected.definition} finding={finding} />
                    </div>
                  )}
                </div>
              )}
            </SheetContent>
          </Sheet>
          {stale && (
            <div className="space-y-2" role="status">
              <p>This template changed after you opened the draft. Your edits are saved in this browser.</p>
              <Button
                size="sm"
                variant="outline"
                onClick={() =>
                  update(
                    latest
                      ? { ...draft, expectedVersion: latest.version }
                      : { ...draft, templateKey: undefined, expectedVersion: 0 },
                  )
                }
              >
                {latest ? 'Review changes against latest version' : 'Continue as a new template'}
              </Button>
            </div>
          )}
          <div className="flex flex-wrap gap-2">
            <Button
              variant="outline"
              disabled={!!stale || !draft.name.trim() || pending}
              onClick={() => setPreviewed(true)}
            >
              Preview flow
            </Button>
            <Button variant="ghost" onClick={() => update()}>
              Discard draft
            </Button>
          </div>
          {previewed && (
            <div
              ref={preview}
              role="region"
              aria-labelledby="template-preview"
              tabIndex={-1}
              className="app-focus scroll-my-4 space-y-3 rounded-lg border bg-muted/40 p-3"
            >
              <h4 id="template-preview" className="font-medium">
                {latest ? `Changes from v${latest.version}` : 'Changes from Standard'}
              </h4>
              <ul className="space-y-1 break-words text-sm">
                {draft.name !== (latest?.name ?? 'Standard Journey') && (
                  <li>
                    Name · {latest?.name ?? 'Standard Journey'} → {draft.name}
                  </li>
                )}
                {draft.description !== (latest?.description ?? '') && <li>Description updated</li>}
                {(Object.keys(slots) as Slot[]).flatMap(field =>
                  draft[field] !== (latest?.[field] ?? null)
                    ? [
                        <li key={field}>
                          {slots[field].label} · {label(latest?.[field] ?? null)} → {label(draft[field])}
                        </li>,
                      ]
                    : [],
                )}
              </ul>
              <Button disabled={pending || !!stale} onClick={() => save(draft)}>
                {pending ? 'Saving…' : 'Save template'}
              </Button>
            </div>
          )}
        </div>
      )}
      {!draft && !templates.length && (
        <p className="text-sm text-muted-foreground">No saved templates in this project.</p>
      )}
      <p role="status" className={notice ? 'text-sm' : 'sr-only'}>
        {notice}
      </p>
      {orderedTemplates.map(template => (
        <article key={template.id} className="space-y-2 rounded-xl border p-3">
          {template.id === selectedVersionId && (
            <p className="text-sm font-medium text-info">
              Selected from Chat{draft ? ' · Finish or discard the existing draft before editing.' : ''}
            </p>
          )}
          <h3 className="break-words font-medium">
            {template.name} v{template.version}
          </h3>
          {template.description && <p className="break-words text-sm text-muted-foreground">{template.description}</p>}
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              variant="outline"
              disabled={!!draft || !hydrated || pending}
              onClick={() => update(fromTemplate(template))}
            >
              Edit template
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={!!draft || !hydrated || pending}
              onClick={() => update(fromTemplate(template, true))}
            >
              Duplicate template
            </Button>
            <Button size="sm" variant="ghost" disabled={pending} onClick={() => save(fromTemplate(template), true)}>
              Archive template
            </Button>
          </div>
        </article>
      ))}
    </section>
  )
}
