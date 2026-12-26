import { createHash } from 'node:crypto'
import { z } from 'zod'

import {
  playwrightExportDirectory,
  playwrightManifestPath,
  playwrightRegistrationLine,
  playwrightRunnerPath,
} from '@/lib/project-export/playwright-project'
import { nativeOperation } from '@/lib/native-compiler/compiler'
import { journeyOperation } from '@/lib/native-compiler/journey-steps'
import { readReviewHunk, type ReviewLineAnchor } from '@/lib/repository-collaboration/review-lines'
import { reviewableText, type ReviewSnapshot } from '@/lib/repository-collaboration/review-text'
import { previewPlaywrightProject } from '@/services/coordinator/playwright-project-export'

import type { LocalExportObservation } from './local-code-review'

type PortableExport = Pick<Awaited<ReturnType<typeof previewPlaywrightProject>>, 'files' | 'scenarios' | 'review'>
type ReviewScenario = PortableExport['scenarios'][number]
type ExportStep = NonNullable<ReturnType<PortableExport['review']['get']>>[number]
export type ScenarioChangedLine = ReviewLineAnchor & { file: number; hunk: number; text: string }

const manifestShape = z.object({
  scenarios: z
    .array(
      z.object({
        scenarioRevisionId: z.string().min(1).max(200),
        source: z.string().regex(/^scenarios\/[0-9]{3}\.cjs$/),
      }),
    )
    .min(1)
    .max(50),
})

const descriptions = new Map<string, [string, string]>([
  [nativeOperation.navigate, ['Open the target page', 'Navigate to the configured test URL.']],
  [nativeOperation.urlContains, ['Verify the route', 'Check that the current URL contains the approved path.']],
  [nativeOperation.title, ['Verify the page title', 'Read the page title and compare it with the approved value.']],
  [journeyOperation.goto, ['Open the page', 'Open the approved path on the configured test site.']],
  [journeyOperation.route, ['Verify the page address', 'Check that the page has the approved path.']],
  [journeyOperation.fill, ['Fill the field', 'Enter the approved value.']],
  [journeyOperation.clear, ['Clear the field', 'Remove any existing value.']],
  [journeyOperation.click, ['Click the control', 'Click the approved element.']],
  [journeyOperation.press, ['Press a key', 'Send the approved key to the element.']],
  [journeyOperation.wait, ['Wait for the element', 'Wait until the element reaches the approved state.']],
  [journeyOperation.visible, ['Verify visibility', 'Check that the approved element is visible.']],
  [journeyOperation.equals, ['Verify the text', 'Compare the element text with the approved value.']],
  [journeyOperation.value, ['Verify the field value', 'Compare the field value with the approved value.']],
  [journeyOperation.enabled, ['Verify the control state', 'Check whether the control is enabled.']],
  [journeyOperation.count, ['Count the elements', 'Compare the number of matching elements with the approved number.']],
  [journeyOperation.orderedTexts, ['Verify the list', 'Compare the list text and order with the approved values.']],
])

function showText(text: string) {
  return reviewableText(text, 2000) ? text : 'Restricted text'
}

function gitBlob(text: string) {
  const bytes = Buffer.from(text)
  return createHash('sha1')
    .update('blob ' + bytes.length + '\0')
    .update(bytes)
    .digest('hex')
}

function readCanonicalManifest(exported: PortableExport) {
  const canonical = exported.files.get(playwrightManifestPath)
  if (!canonical) return null
  const manifest = manifestShape.safeParse(JSON.parse(canonical))
  return manifest.success ? { entries: manifest.data.scenarios, blob: gitBlob(canonical) } : null
}

function exactChangedLines(
  snapshot: ReviewSnapshot,
  observation: LocalExportObservation,
  path: string,
  expected: string | undefined,
  manifest: string,
): ScenarioChangedLine[] {
  if (!expected || !reviewableText(expected, 48_000)) return []
  const file = snapshot.files.findIndex(item => item.path === path)
  if (file < 0) return []
  const blob = gitBlob(expected)
  const source = expected.split('\n')
  const verified = (anchor: ReviewLineAnchor, text: string) => {
    const side = anchor.side === 'old' ? 0 : 1
    return (
      observation.manifest[side] === manifest &&
      observation.sources[file]?.[side] === blob &&
      source[anchor.line - 1] === text
    )
  }
  return snapshot.files[file].hunks.flatMap((patch, hunk) =>
    readReviewHunk(patch).lines.flatMap(({ anchor, text }) =>
      anchor && verified(anchor, text.slice(1)) ? [{ ...anchor, file, hunk, text: text.slice(1) }] : [],
    ),
  )
}

function stepReview(step: ExportStep, code: ScenarioChangedLine[]) {
  const [title, explanation] = descriptions.get(step.operationId) ?? ['Test step', 'Review the generated check.']
  return {
    id: step.stepId,
    operationId: step.operationId,
    title,
    explanation,
    code: code.filter(line => line.line >= step.firstLine && line.line <= step.lastLine),
  }
}

function linkedScenario(scenario: ReviewScenario, exported: PortableExport, path: string, code: ScenarioChangedLine[]) {
  const steps = exported.review.get(scenario.scenarioRevisionId) ?? []
  return {
    id: scenario.scenarioRevisionId,
    title: showText(scenario.title),
    intent: scenario.intent.map(showText),
    path,
    steps: steps.map(step => stepReview(step, code)),
  }
}

function scenarioLink(
  entry: NonNullable<ReturnType<typeof readCanonicalManifest>>['entries'][number],
  snapshot: ReviewSnapshot,
  observation: LocalExportObservation,
  exported: PortableExport,
  manifest: string,
) {
  const scenario = exported.scenarios.find(item => item.scenarioRevisionId === entry.scenarioRevisionId)
  if (!scenario) return []
  const path = playwrightExportDirectory + '/' + entry.source
  return [
    linkedScenario(
      scenario,
      exported,
      path,
      exactChangedLines(snapshot, observation, path, exported.files.get(path), manifest),
    ),
  ]
}

function verifiedConsumer(
  path: string,
  evidence: LocalExportObservation,
  exported: PortableExport,
  blob: string,
  runnerCode: ScenarioChangedLine[],
) {
  const canonical = exported.files.get(path)
  if (!canonical) return false
  const sources = evidence.objects.get(path)
  const expected = gitBlob(canonical)
  return ['old', 'new'].some(
    (side, index) =>
      sources?.[index] === expected && evidence.manifest[index] === blob && runnerCode.some(line => line.side === side),
  )
}

function linkedRunner(
  snapshot: ReviewSnapshot,
  evidence: LocalExportObservation,
  exported: PortableExport,
  blob: string,
) {
  const path = playwrightRunnerPath
  const code = exactChangedLines(snapshot, evidence, path, exported.files.get(path), blob)
  return code.length
    ? { path, registration: code.filter(line => line.text === playwrightRegistrationLine), code }
    : null
}

export function bindScenarioReview(
  snapshot: ReviewSnapshot,
  observation: LocalExportObservation,
  exported: PortableExport,
) {
  const manifest = readCanonicalManifest(exported)
  if (!manifest || !observation.manifest.includes(manifest.blob)) return null
  const runner = linkedRunner(snapshot, observation, exported, manifest.blob)
  const declared = manifest.entries.flatMap(entry =>
    scenarioLink(entry, snapshot, observation, exported, manifest.blob),
  )
  const dependents = runner
    ? declared.map(({ id, title, path }) => ({
        id,
        title,
        verified: verifiedConsumer(path, observation, exported, manifest.blob, runner.code),
      }))
    : []
  const verified = new Set(dependents.filter(item => item.verified).map(item => item.id))
  const scenarios = declared.filter(
    scenario => verified.has(scenario.id) || scenario.steps.some(step => step.code.length),
  )
  if (!scenarios.length) return null
  const linked = runner && verified.size ? { ...runner, dependents } : null
  const covered = new Set(
    scenarios
      .flatMap(item => item.steps.flatMap(step => step.code))
      .concat(linked?.code ?? [])
      .map(line => JSON.stringify([line.file, line.hunk, line.side, line.line])),
  )
  const other = snapshot.files.flatMap((file, index) => {
    const count = file.hunks.flatMap((patch, hunk) =>
      readReviewHunk(patch).lines.filter(
        ({ anchor }) => anchor && !covered.has(JSON.stringify([index, hunk, anchor.side, anchor.line])),
      ),
    ).length
    return count ? [{ path: file.path, count }] : []
  })
  const artifacts = [...observation.objects.entries()].sort(([left], [right]) => left.localeCompare(right))
  const revision = createHash('sha256')
    .update(JSON.stringify([snapshot.revision, manifest.blob, artifacts]))
    .digest('hex')
  return { revision, scenarios, runner: linked, other, omitted: snapshot.omitted }
}

export type ScenarioReview = NonNullable<ReturnType<typeof bindScenarioReview>>

export async function readScenarioReview(
  projectId: string,
  snapshot: ReviewSnapshot,
  observation: LocalExportObservation,
) {
  if (!observation.manifest.some(Boolean)) return null
  const exported = await previewPlaywrightProject(projectId).catch(() => null)
  return exported ? bindScenarioReview(snapshot, observation, exported) : null
}

export function scenarioReferences(review: ScenarioReview, scenario: ScenarioReview['scenarios'][number]) {
  const sources = [{ path: scenario.path, code: scenario.steps.flatMap(step => step.code) }]
  const runner = scenarioRunner(review, scenario.id)
  if (runner) sources.push(runner)
  return sources.flatMap(({ path, code }) =>
    code.map(({ file, hunk, side, line }) => ({ path, file, hunk, anchor: { side, line } })),
  )
}

export function scenarioRunner(review: ScenarioReview, scenario: string) {
  return review.runner?.dependents.some(item => item.verified && item.id === scenario) ? review.runner : null
}
