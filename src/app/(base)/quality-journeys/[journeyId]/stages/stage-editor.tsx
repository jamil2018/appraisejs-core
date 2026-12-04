'use client'

import { useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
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
import { pinStageAction, previewStageAction, publishStageAction } from './stage-actions'
import { StageFinding } from './stage-finding'
import { StageAgentReview } from './stage-agent-review'

type Versions = Awaited<ReturnType<typeof listJourneyStageVersions>>
const initial: JourneyStageDefinition = {
  title: 'Release review',
  insertionPoint: 'AFTER_RESULTS',
  behavior: { kind: 'EVIDENCE_REVIEW', input: 'RUN_EVIDENCE', output: 'FINDING' },
  presentation: { layout: 'SUMMARY' },
}
const inputClass = 'app-field app-focus w-full rounded-lg border px-3 py-2 text-sm'
const pointLabel = { BEFORE_EXECUTION: 'Before execution', AFTER_RESULTS: 'After results' }
const fixtureLabel: Record<JourneyStageFixture, string> = {
  RESULT_FAILED: 'Failed test',
  RESULT_PASSED: 'Passing test',
  EVIDENCE_UNAVAILABLE: 'Missing evidence',
  READINESS_READY: 'Prepared checks',
  READINESS_MISSING: 'Preparation pending',
}

export function StageEditor({
  projectId,
  journeyId,
  mutable,
  canPinBefore,
  versions,
  pins,
}: {
  projectId: string
  journeyId: string
  mutable: boolean
  canPinBefore: boolean
  versions: Versions
  pins: Versions
}) {
  const router = useRouter()
  const hydrated = useHydrated()
  const [pending, start] = useTransition()
  const [key, setKey] = useState('release-review')
  const [base, setBase] = useState(0)
  const [definition, setDefinition] = useState(initial)
  const [fixture, setFixture] = useState<JourneyStageFixture>('RESULT_FAILED')
  const [preview, setPreview] = useState<ReturnType<typeof previewJourneyStageForPublication> | null>(null)
  const [notice, setNotice] = useState('')
  const locked = !hydrated || pending
  function edit(next: JourneyStageDefinition) {
    setDefinition(next)
    setPreview(null)
    setNotice('')
  }
  function work(job: () => Promise<void>) {
    start(async () => {
      try {
        setNotice('')
        await job()
      } catch {
        setNotice('Could not reach Appraise. Reopen this page to check the saved versions.')
      }
    })
  }
  function load(version?: Versions[number]) {
    const next = version?.definition ?? initial
    edit(next)
    setKey(version?.stageKey ?? 'release-review')
    setBase(version?.version ?? 0)
    setFixture(next.insertionPoint === 'AFTER_RESULTS' ? 'RESULT_FAILED' : 'READINESS_MISSING')
  }
  return (
    <div className="space-y-6">
      <fieldset disabled={locked} className="space-y-5">
        <section className="space-y-3">
          <h2 className="font-semibold">Behavior</h2>
          <label className="block space-y-1 text-sm">
            Stage key
            <Input
              value={key}
              maxLength={80}
              readOnly={base > 0}
              onChange={e => {
                setKey(e.target.value)
                setPreview(null)
              }}
            />
          </label>
          <label className="block space-y-1 text-sm">
            Stage name
            <Input
              value={definition.title}
              maxLength={100}
              onChange={e => edit({ ...definition, title: e.target.value })}
            />
          </label>
          <label className="block space-y-1 text-sm">
            Insertion point
            <select
              className={inputClass}
              value={definition.insertionPoint}
              onChange={e => {
                const before = e.target.value === 'BEFORE_EXECUTION'
                edit({
                  ...definition,
                  insertionPoint: before ? 'BEFORE_EXECUTION' : 'AFTER_RESULTS',
                  behavior: { ...definition.behavior, input: before ? 'READINESS' : 'RUN_EVIDENCE' },
                })
                setFixture(before ? 'READINESS_MISSING' : 'RESULT_FAILED')
              }}
            >
              <option value="BEFORE_EXECUTION">Before execution</option>
              <option value="AFTER_RESULTS">After results</option>
            </select>
          </label>
          <label className="block space-y-1 text-sm">
            Stage requirement
            <select
              className={inputClass}
              value={definition.behavior.mode ?? 'ADVISORY'}
              onChange={e => {
                const behavior = { ...definition.behavior }
                if (e.target.value === 'REQUIRE_READY') behavior.mode = 'REQUIRE_READY'
                else delete behavior.mode
                edit({ ...definition, behavior })
              }}
            >
              <option value="ADVISORY">Advisory</option>
              <option value="REQUIRE_READY">
                {definition.insertionPoint === 'BEFORE_EXECUTION'
                  ? 'Require approved preparation before execution'
                  : 'Require passing results before closure'}
              </option>
            </select>
          </label>
          <p className="text-sm text-muted-foreground">
            {definition.behavior.input === 'READINESS'
              ? 'The finding uses the approved test preparation.'
              : 'The finding uses the verified run result.'}
          </p>
          <label className="block space-y-1 text-sm">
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
        <section className="space-y-2">
          <h2 className="font-semibold">Presentation</h2>
          <label className="block space-y-1 text-sm">
            Layout
            <select
              className={inputClass}
              value={definition.presentation.layout}
              onChange={e =>
                edit({
                  ...definition,
                  presentation: { layout: e.target.value === 'SUMMARY' ? 'SUMMARY' : 'CHECKLIST' },
                })
              }
            >
              <option value="SUMMARY">Summary</option>
              <option value="CHECKLIST">Checklist</option>
            </select>
          </label>
        </section>
        <section className="space-y-2">
          <h2 className="font-semibold">Preview</h2>
          <label className="block space-y-1 text-sm">
            Preview fixture
            <select
              className={inputClass}
              value={fixture}
              onChange={e => {
                setFixture(e.target.value as JourneyStageFixture)
                setPreview(null)
              }}
            >
              {(Object.keys(fixtureLabel) as JourneyStageFixture[])
                .filter(i => i.startsWith('READINESS') === (definition.insertionPoint === 'BEFORE_EXECUTION'))
                .map(i => (
                  <option key={i} value={i}>
                    {fixtureLabel[i]}
                  </option>
                ))}
            </select>
          </label>
          <Button
            variant="outline"
            onClick={() =>
              work(async () => {
                const r = await previewStageAction({ projectId, definition, fixture })
                if (r.ok) setPreview(r.preview)
                else setNotice(r.error)
              })
            }
          >
            Preview stage
          </Button>
        </section>
        {preview && (
          <div className="space-y-3">
            <StageFinding definition={preview.definition} finding={preview.output} />
            <StageAgentReview
              key={preview.previewHash}
              definition={preview.definition}
              input={journeyStageFixtureInput(preview.fixture)}
            />
            <Button
              onClick={() =>
                work(async () => {
                  const r = await publishStageAction({
                    projectId,
                    stageKey: key,
                    expectedVersion: base,
                    definition,
                    fixture,
                    previewHash: preview.previewHash,
                  })
                  if (r.ok) {
                    setNotice(`Published ${r.version.definition.title} v${r.version.version}.`)
                    setBase(r.version.version)
                    setPreview(null)
                    router.refresh()
                  } else setNotice(r.error)
                })
              }
            >
              Publish version
            </Button>
          </div>
        )}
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
