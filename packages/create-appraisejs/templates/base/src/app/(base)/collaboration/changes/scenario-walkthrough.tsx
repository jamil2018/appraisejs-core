import Link from 'next/link'

import { firstReferenceKey, type ScenarioReference } from '@/lib/repository-collaboration/scenario-thread'
import { reviewFeedbackKey } from '@/lib/repository-collaboration/review-lines'
import { scenarioReferences, scenarioRunner, type ScenarioReview } from '@/services/github-setup/scenario-review'

import { ScenarioCarousel } from './scenario-carousel'
import { ScenarioCode, ScenarioDetails } from './scenario-code'
import type { HelperReview } from '@/services/github-setup/scenario-helper-review'

import { ScenarioHelpers } from './scenario-helpers'
import { ScenarioConversation, ScenarioFeedbackButton } from './scenario-conversation'

type Scenario = ScenarioReview['scenarios'][number]
type Runner = NonNullable<ScenarioReview['runner']>
const link = 'app-focus rounded text-primary underline underline-offset-4 [overflow-wrap:anywhere]'

function Registration({ runner }: { runner: Runner }) {
  if (!runner.registration.length) return null
  return (
    <ScenarioDetails
      title={
        runner.registration.some(line => line.side === 'new')
          ? 'Create the Playwright test'
          : 'Remove the test registration'
      }
    >
      <p>The shared runner declares the Playwright test for each exported scenario.</p>
      <ScenarioCode path={runner.path} lines={runner.registration} />
    </ScenarioDetails>
  )
}

function ScenarioSteps({ scenario, initial }: { scenario: Scenario; initial?: ScenarioReference }) {
  const target = initial ? firstReferenceKey(initial) : undefined
  const requested = scenario.steps.findIndex(step =>
    step.code.some(({ file, hunk, line, side }) => reviewFeedbackKey(file, hunk, { line, side }) === target),
  )
  const first = requested >= 0 ? requested : scenario.steps.findIndex(step => step.code.length)
  return (
    <section aria-label="Test steps" className="min-w-0 space-y-2">
      <h4 className="font-medium">Test steps</h4>
      <ol className="space-y-1.5">
        {scenario.steps.map(({ id, title, explanation, code }, index) => (
          <li key={id}>
            <ScenarioDetails
              name={'steps-' + scenario.id}
              title={
                <>
                  <span className="text-muted-foreground">{index + 1}.</span> {title}
                </>
              }
              open={index === Math.max(first, 0)}
            >
              <p>{explanation}</p>
              <ScenarioCode path={scenario.path} lines={code} />
            </ScenarioDetails>
          </li>
        ))}
      </ol>
    </section>
  )
}

function SharedDependent({ item, href }: { item: Runner['dependents'][number]; href?: string }) {
  if (!item.verified) return <li>{item.title} · Source unverified</li>
  return (
    <li>
      {href ? (
        <Link href={href} prefetch={false} scroll={false} className={link}>
          {item.title}
        </Link>
      ) : (
        item.title
      )}
    </li>
  )
}

function SharedImpact({
  runner,
  choices,
  selected,
  readOnly = false,
}: {
  readOnly?: boolean
  runner: Runner
  choices: { id: string; title: string; href: string }[]
  selected: string
}) {
  return (
    <ScenarioDetails title={'Shared Playwright runner · ' + runner.dependents.length + ' declared in this export'}>
      <p>Scenarios declared by the exact export manifest. Other exports may have additional consumers.</p>
      <ul className="list-disc pl-5 [overflow-wrap:anywhere]">
        {runner.dependents.map(item => (
          <SharedDependent
            key={item.id}
            item={item}
            href={item.id === selected ? undefined : choices.find(choice => choice.id === item.id)?.href}
          />
        ))}
      </ul>
      <ScenarioDetails title="Runner code and source">
        {readOnly ? (
          <>
            <p className="font-mono text-xs">{runner.path}</p>
            <PullLines lines={runner.code} />
          </>
        ) : (
          <ScenarioCode path={runner.path} lines={runner.code.filter(line => !runner.registration.includes(line))} />
        )}
      </ScenarioDetails>
    </ScenarioDetails>
  )
}

function OtherChanges({ review, rawHref }: { review: ScenarioReview; rawHref: string }) {
  const number = review.other.length + review.omitted
  if (!number) return null
  return (
    <ScenarioDetails title={'Other changes (' + number + ')'}>
      <Link className={link} href={rawHref} prefetch={false}>
        Open exact file diff
      </Link>
      <ul className="space-y-1 [overflow-wrap:anywhere]">
        {review.other.map(item => (
          <li key={item.path}>
            {item.path} · {item.count} changed {item.count === 1 ? 'line' : 'lines'}
          </li>
        ))}
      </ul>
      {review.omitted > 0 && (
        <p className="text-muted-foreground">{review.omitted} paths omitted from the bounded diff preview.</p>
      )}
    </ScenarioDetails>
  )
}

function scenarioChoices(review: ScenarioReview, rawHref: string) {
  return review.scenarios.map(({ id, title }) => {
    const [path, search] = rawHref.split('?')
    const query = new URLSearchParams(search)
    query.set('group', 'scenario')
    query.set('scenario', id)
    return { id, title, href: path + '?' + query }
  })
}

// A pull request is a read-only view of remote commits. Never attach a local proposal or thread to it.
function PullLines({ lines }: { lines: Runner['code'] }) {
  return (
    <ol className="overflow-x-auto rounded bg-muted/40 p-2 font-mono text-xs">
      {lines.map(item => (
        <li className="whitespace-pre" key={[item.file, item.hunk, item.side, item.line].join(':')}>
          <span className="mr-3 inline-block w-16 text-muted-foreground">
            {item.side} {item.line}
          </span>
          {item.text}
        </li>
      ))}
    </ol>
  )
}

export function PullWalkthrough({
  review,
  selected,
  rawHref,
}: {
  review: ScenarioReview
  selected: Scenario
  rawHref: string
}) {
  const choices = scenarioChoices(review, rawHref)
  const runner = scenarioRunner(review, selected.id)
  const changed = selected.steps.filter(step => step.code.length)
  return (
    <section aria-label="Pull request scenario" className="min-w-0 space-y-3 text-sm">
      <ScenarioCarousel items={choices} selected={selected.id} />
      <h3 className="font-semibold [overflow-wrap:anywhere]">{selected.title}</h3>
      <p className="text-muted-foreground">Only lines matching this project’s exact exported test are grouped here.</p>
      {changed.length > 0 && <p className="font-mono text-xs [overflow-wrap:anywhere]">{selected.path}</p>}
      {changed.map((step, index) => (
        <ScenarioDetails key={step.id} title={step.title} open={index === 0}>
          <p>{step.explanation}</p>
          <PullLines lines={step.code} />
        </ScenarioDetails>
      ))}
      {runner && <SharedImpact runner={runner} choices={choices} selected={selected.id} readOnly />}
      <OtherChanges review={review} rawHref={rawHref} />
    </section>
  )
}

export function ScenarioWalkthrough({
  review,
  selected,
  rawHref,
  projectId,
  view,
  initial,
  helper,
}: {
  review: ScenarioReview
  selected: Scenario
  rawHref: string
  projectId: string
  view: 'staged' | 'working'
  initial?: ScenarioReference
  helper?: HelperReview | null
}) {
  const choices = scenarioChoices(review, rawHref)
  const runner = scenarioRunner(review, selected.id)
  return (
    <div className="min-w-0 space-y-3">
      <ScenarioCarousel items={choices} selected={selected.id} />
      <ScenarioConversation
        key={review.revision + ':' + selected.id}
        scope={{ projectId, view, revision: review.revision, scenarioId: selected.id }}
        references={scenarioReferences(review, selected)}
        rawHref={rawHref}
        initial={initial}
        impact={
          runner
            ? {
                path: runner.path,
                titles: runner.dependents.map(item => item.title + (item.verified ? '' : ' · Source unverified')),
              }
            : undefined
        }
      >
        <section aria-label="Scenario walkthrough" className="min-w-0 space-y-3 rounded-lg border p-3">
          <h3 className="text-base font-semibold [overflow-wrap:anywhere]">{selected.title}</h3>
          <div>
            <h4 className="font-medium">Approved test intent</h4>
            <ul className="list-disc pl-5 [overflow-wrap:anywhere]">
              {selected.intent.map((point, index) => (
                <li key={index}>{point}</li>
              ))}
            </ul>
          </div>
          {runner && <Registration runner={runner} />}
          <h4 className="font-medium">Intent → code</h4>
          {helper?.consumers.some(item => item.id === selected.id) ? (
            <ScenarioHelpers key={helper.revision} helper={helper} projectId={projectId} view={view} />
          ) : (
            <ScenarioDetails title="Helpers (0 unresolved)">
              <p>
                A shared route and title helper requires a complete verified export and at least two affected scenarios.
              </p>
            </ScenarioDetails>
          )}
          <ScenarioDetails
            title={
              'Files changed (' +
              (Number(selected.steps.some(step => step.code.length > 0)) + Number(Boolean(runner))) +
              ')'
            }
          >
            <ul className="space-y-1 [overflow-wrap:anywhere]">
              {selected.steps.some(step => step.code.length > 0) && <li>{selected.path}</li>}
              {runner && <li>{runner.path}</li>}
            </ul>
          </ScenarioDetails>
          <ScenarioDetails title="Scenario-local helper · Open and verify this scenario" open>
            <ScenarioSteps scenario={selected} initial={initial} />
          </ScenarioDetails>
          <p className="text-muted-foreground">No observed test results linked to this diff.</p>
          <ScenarioDetails title="Scenario evidence">
            <p className="text-muted-foreground [overflow-wrap:anywhere]">{selected.id}</p>
            <p className="text-muted-foreground [overflow-wrap:anywhere]">{selected.path}</p>
          </ScenarioDetails>
          {runner && <SharedImpact runner={runner} choices={choices} selected={selected.id} />}
          <ScenarioFeedbackButton />
        </section>
        <div className="pt-2">
          <OtherChanges review={review} rawHref={rawHref} />
        </div>
      </ScenarioConversation>
    </div>
  )
}
