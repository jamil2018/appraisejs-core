'use client'

import { useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Textarea } from '@/components/ui/textarea'
import { useHydrated } from '@/hooks/use-hydrated'
import {
  journeyStageFixtureInput,
  type JourneyStageDefinition,
  type JourneyStageFixture,
} from '@/lib/quality-journey/stage-definition'
import type {
  listJourneyStageVersions,
  previewJourneyStageForPublication,
} from '@/services/coordinator/journey-stage-registry'
import { pinStageAction, previewStageAction, proposeStageAction, publishStageAction } from './stage-actions'
import { StageFinding } from './stage-finding'
import { StageAgentReview } from './stage-agent-review'

type Versions = Awaited<ReturnType<typeof listJourneyStageVersions>>
const initial: JourneyStageDefinition = {
  title: '',
  insertionPoint: 'AFTER_RESULTS',
  behavior: { kind: 'EVIDENCE_REVIEW', input: 'RUN_EVIDENCE', output: 'FINDING' },
  presentation: { layout: 'SUMMARY' },
}
const pointLabel = { BEFORE_EXECUTION: 'Before execution', AFTER_RESULTS: 'After results' }
const fixtureLabel: Record<JourneyStageFixture, string> = {
  RESULT_FAILED: 'Failed test',
  RESULT_PASSED: 'Passing test',
  EVIDENCE_UNAVAILABLE: 'Missing evidence',
  READINESS_READY: 'Prepared checks',
  READINESS_MISSING: 'Preparation pending',
}

function StageSelect<T extends string>({
  label,
  value,
  options,
  disabled,
  onValueChange,
}: {
  label: string
  value: T
  options: Partial<Record<T, string>>
  disabled: boolean
  onValueChange: (value: T) => void
}) {
  const items = (Object.keys(options) as T[]).flatMap(key => {
    const label = options[key]
    return label ? [{ value: key, label }] : []
  })
  return (
    <div className="space-y-1.5 text-sm">
      <span>{label}</span>
      <Select
        items={items}
        value={value}
        disabled={disabled}
        onValueChange={next => {
          const selected = items.find(item => item.value === next)
          if (selected) onValueChange(selected.value)
        }}
      >
        <SelectTrigger
          aria-label={label}
          className="h-auto min-h-9 w-full whitespace-normal text-left [&>span:first-child]:whitespace-normal"
        >
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {items.map(item => (
            <SelectItem key={item.value} value={item.value}>
              {item.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  )
}

export function StageEditor({
  projectId,
  journeyId,
  mutable = false,
  canPinBefore = false,
  versions,
  pins = [],
  initialVersion,
}: {
  projectId: string
  journeyId?: string
  mutable?: boolean
  canPinBefore?: boolean
  versions: Versions
  pins?: Versions
  initialVersion?: Versions[number]
}) {
  const router = useRouter()
  const hydrated = useHydrated()
  const [pending, start] = useTransition()
  const [key, setKey] = useState(initialVersion?.stageKey ?? '')
  const [base, setBase] = useState(initialVersion?.version ?? 0)
  const [definition, setDefinition] = useState(initialVersion?.definition ?? initial)
  const [fixture, setFixture] = useState<JourneyStageFixture>(
    initialVersion?.definition.insertionPoint === 'BEFORE_EXECUTION' ? 'READINESS_MISSING' : 'RESULT_FAILED',
  )
  const [preview, setPreview] = useState<ReturnType<typeof previewJourneyStageForPublication> | null>(null)
  const [notice, setNotice] = useState('')
  const [purpose, setPurpose] = useState('')
  const [variants, setVariants] = useState<JourneyStageDefinition[]>([])
  const latestVersion = versions.find(version => version.stageKey === key)
  const stale = base > 0 && latestVersion != null && latestVersion.version > base
  const locked = !hydrated || pending
  const previewFixtures =
    definition.insertionPoint === 'BEFORE_EXECUTION'
      ? { READINESS_READY: fixtureLabel.READINESS_READY, READINESS_MISSING: fixtureLabel.READINESS_MISSING }
      : {
          RESULT_FAILED: fixtureLabel.RESULT_FAILED,
          RESULT_PASSED: fixtureLabel.RESULT_PASSED,
          EVIDENCE_UNAVAILABLE: fixtureLabel.EVIDENCE_UNAVAILABLE,
        }
  function edit(next: JourneyStageDefinition) {
    setVariants([])
    setDefinition(next)
    setPreview(null)
    setNotice('')
  }
  function work(job: () => Promise<void>, startingNotice = '') {
    start(async () => {
      try {
        setNotice(startingNotice)
        await job()
      } catch {
        setNotice('Could not reach Appraise. Reopen this page to check the saved versions.')
      }
    })
  }
  function load(version?: Versions[number]) {
    const next = version?.definition ?? initial
    edit(next)
    setKey(version?.stageKey ?? '')
    setBase(version?.version ?? 0)
    setFixture(next.insertionPoint === 'AFTER_RESULTS' ? 'RESULT_FAILED' : 'READINESS_MISSING')
  }
  return (
    <div className="space-y-6">
      <fieldset disabled={locked} className="min-w-0 space-y-5">
        <section className="space-y-3">
          <h2 className="font-semibold">Behavior</h2>
          {base > 0 && <p className="text-sm text-muted-foreground">Editing from published version {base}.</p>}
          <label className="grid gap-1.5 text-sm">
            Stage key
            <Input
              value={key}
              placeholder="release-review"
              maxLength={80}
              readOnly={base > 0}
              onChange={e => {
                setKey(e.target.value)
                setPreview(null)
              }}
            />
          </label>
          <label className="grid gap-1.5 text-sm">
            Stage name
            <Input
              value={definition.title}
              placeholder="Release review"
              maxLength={100}
              onChange={e => edit({ ...definition, title: e.target.value })}
            />
          </label>
          <StageSelect
            label="Insertion point"
            value={definition.insertionPoint}
            options={pointLabel}
            disabled={locked}
            onValueChange={insertionPoint => {
              const before = insertionPoint === 'BEFORE_EXECUTION'
              edit({
                ...definition,
                insertionPoint,
                behavior: { ...definition.behavior, input: before ? 'READINESS' : 'RUN_EVIDENCE' },
              })
              setFixture(before ? 'READINESS_MISSING' : 'RESULT_FAILED')
            }}
          />
          <StageSelect
            label="Stage requirement"
            value={definition.behavior.mode ?? 'ADVISORY'}
            options={{
              ADVISORY: 'Advisory',
              REQUIRE_READY:
                definition.insertionPoint === 'BEFORE_EXECUTION'
                  ? 'Require approved preparation before execution'
                  : 'Require passing results before closure',
            }}
            disabled={locked}
            onValueChange={mode => {
              const behavior = { ...definition.behavior }
              if (mode === 'REQUIRE_READY') behavior.mode = mode
              else delete behavior.mode
              edit({ ...definition, behavior })
            }}
          />
          <p className="text-sm text-muted-foreground">
            {definition.behavior.input === 'READINESS'
              ? 'The finding uses the approved test preparation.'
              : 'The finding uses the verified run result.'}
          </p>
          <label className="grid gap-1.5 text-sm">
            Agent instructions (optional)
            <Textarea
              maxLength={1500}
              value={definition.behavior.agentPrompt ?? ''}
              onChange={e =>
                edit({ ...definition, behavior: { ...definition.behavior, agentPrompt: e.target.value || undefined } })
              }
            />
          </label>
        </section>
        {!journeyId && base === 0 && (
          <details className="space-y-3 rounded-lg border p-3">
            <summary className="cursor-pointer font-medium">Suggest an advisory stage</summary>
            <p className="text-sm text-muted-foreground">
              Share only the purpose below and the selected insertion point with connected ChatGPT.
            </p>
            <label className="grid gap-1.5 text-sm">
              Stage purpose
              <Textarea
                maxLength={400}
                value={purpose}
                onChange={event => {
                  setPurpose(event.target.value)
                  setVariants([])
                }}
              />
            </label>
            <Button
              variant="outline"
              disabled={locked || !purpose.trim()}
              onClick={() => {
                setVariants([])
                work(async () => {
                  const result = await proposeStageAction({
                    projectId,
                    insertionPoint: definition.insertionPoint,
                    purpose,
                  })
                  if (result.ok) {
                    setVariants(result.variants)
                    setNotice('Choose a layout to use as your draft.')
                  } else setNotice(result.error)
                }, 'Asking ChatGPT for draft options…')
              }}
            >
              Suggest draft options
            </Button>
            {variants.length > 0 && (
              <ul className="grid gap-2 sm:grid-cols-2">
                {variants.map(variant => (
                  <li key={variant.presentation.layout} className="space-y-2 rounded-lg border p-3">
                    <p className="break-words text-sm font-medium">{variant.title}</p>
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => {
                        edit(variant)
                        setNotice('Draft updated. Preview it before publishing.')
                      }}
                    >
                      Use {variant.presentation.layout === 'SUMMARY' ? 'Summary' : 'Checklist'} draft
                    </Button>
                  </li>
                ))}
              </ul>
            )}
          </details>
        )}
        <section className="space-y-2">
          <h2 className="font-semibold">Presentation</h2>
          <StageSelect
            label="Layout"
            value={definition.presentation.layout}
            options={{ SUMMARY: 'Summary', CHECKLIST: 'Checklist' }}
            disabled={locked}
            onValueChange={layout => edit({ ...definition, presentation: { layout } })}
          />
        </section>
        <section className="space-y-2">
          <h2 className="font-semibold">Preview</h2>
          <StageSelect
            label="Preview fixture"
            value={fixture}
            options={previewFixtures}
            disabled={locked}
            onValueChange={value => {
              setFixture(value)
              setPreview(null)
              setNotice('')
            }}
          />
          <Button
            variant="outline"
            disabled={locked || !definition.title.trim()}
            onClick={() =>
              work(async () => {
                const result = await previewStageAction({ projectId, definition, fixture })
                if (result.ok) {
                  setPreview(result.preview)
                  setNotice('Preview ready.')
                } else setNotice(result.error)
              }, 'Previewing stage…')
            }
          >
            {pending && notice === 'Previewing stage…' ? 'Previewing…' : 'Preview stage'}
          </Button>
        </section>
        {preview && (
          <div className="space-y-3">
            <p className="text-sm font-medium">
              Decision · {preview.decision === 'HOLD' ? 'Hold' : preview.decision === 'ALLOW' ? 'Allow' : 'Advisory'}
            </p>
            <StageFinding definition={preview.definition} finding={preview.output} />
            <StageAgentReview
              key={preview.previewHash}
              definition={preview.definition}
              input={journeyStageFixtureInput(preview.fixture)}
            />
          </div>
        )}
        <div className="space-y-2">
          <p id="stage-publish-help" className="text-sm text-muted-foreground">
            {stale
              ? 'A newer version exists. Open its editor below before publishing.'
              : preview && key.trim()
                ? 'Publishing records this preview as an immutable version.'
                : 'Enter a stage key and name, then preview this version before publishing.'}
          </p>
          <Button
            aria-describedby="stage-publish-help"
            disabled={locked || stale || !preview || !key.trim()}
            onClick={() => {
              if (stale || !preview || !key.trim()) return
              work(async () => {
                const result = await publishStageAction({
                  projectId,
                  stageKey: key,
                  expectedVersion: base,
                  definition,
                  fixture,
                  previewHash: preview.previewHash,
                })
                if (result.ok) {
                  setNotice(`Published ${result.version.definition.title} v${result.version.version}.`)
                  setBase(result.version.version)
                  setPreview(null)
                  router.refresh()
                } else setNotice(result.error)
              }, 'Publishing version…')
            }}
          >
            Publish version
          </Button>
        </div>
      </fieldset>
      <p role="status" aria-live="polite" className="text-sm">
        {notice}
      </p>
      <section className="space-y-3">
        <div className="flex items-center justify-between">
          <h2 className="font-semibold">Published versions</h2>
          {base > 0 && (
            <Button variant="outline" disabled={locked} onClick={() => load()}>
              New stage
            </Button>
          )}
        </div>
        {!versions.length && <p className="text-sm text-muted-foreground">No published stages in this project.</p>}
        {versions.map(version => {
          const point = version.definition.insertionPoint
          const pinned = pins.find(pin => pin.definition.insertionPoint === point)
          const closed = !mutable
          const tooLate = point === 'BEFORE_EXECUTION' && !canPinBefore
          return (
            <article key={version.id} className="space-y-2 rounded-xl border p-3">
              <h3 className="font-medium">
                {version.definition.title} v{version.version}
              </h3>
              <p className="text-sm text-muted-foreground">
                {pointLabel[point]} · {version.stageKey} ·{' '}
                {version.definition.behavior.mode === 'REQUIRE_READY' ? 'Required' : 'Advisory'}
              </p>
              <div className="flex flex-wrap gap-2">
                {versions.find(v => v.stageKey === version.stageKey)?.id === version.id && (
                  <Button size="sm" variant="outline" disabled={locked} onClick={() => load(version)}>
                    Edit next version
                  </Button>
                )}
                {pinned?.id === version.id ? (
                  <p className="text-sm">Used by this Journey</p>
                ) : (
                  journeyId &&
                  !pinned &&
                  !closed &&
                  !tooLate && (
                    <Button
                      size="sm"
                      disabled={locked}
                      onClick={() =>
                        work(async () => {
                          const r = await pinStageAction({
                            projectId,
                            journeyId,
                            stageVersionId: version.id,
                            definitionHash: version.definitionHash,
                          })
                          if (r.ok) {
                            setNotice(`This Journey uses ${version.definition.title} v${version.version}.`)
                            router.refresh()
                          } else setNotice(r.error)
                        })
                      }
                    >
                      Use this version
                    </Button>
                  )
                )}
              </div>
            </article>
          )
        })}
      </section>
    </div>
  )
}
