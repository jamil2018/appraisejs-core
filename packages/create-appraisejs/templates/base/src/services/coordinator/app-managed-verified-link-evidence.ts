import { z } from 'zod'
import { parseCucumberReportText } from '@/lib/test-run/report-parser'
import type { TriageInput } from './quality-journey-triage-input'
import type { readAppManagedTriageEvidence } from './app-managed-triage-evidence'

const markerMime = 'application/vnd.appraisejs.verified-link+json'
const marker = z
  .object({
    version: z.literal(1),
    caseId: z.string().min(1),
    scenarioRevisionId: z.string().min(1),
    stepIndex: z.literal(4),
    role: z.literal('link'),
    region: z.literal('main'),
    approvedTextMatched: z.literal(true),
    activated: z.literal(false),
  })
  .strict()

type Evidence = Awaited<ReturnType<typeof readAppManagedTriageEvidence>>
type RawStep = { keyword?: unknown; name?: unknown; result?: { status?: unknown }; embeddings?: unknown }
type RawScenario = { tags?: Array<{ name?: unknown }>; steps?: RawStep[] }

/** Only a frozen, healthy root inspection with one exact runtime marker earns this bounded fact. */
export function verifiedLinkFact(input: TriageInput, evidence: Evidence, run: TriageInput['runs'][number]) {
  if (!run.verifiedLinkCaseId || (run.testCaseId && run.testCaseId !== run.verifiedLinkCaseId)) return
  if (
    run.evidence.result !== 'PASSED' ||
    run.evidence.status !== 'COMPLETED' ||
    run.evidence.evidenceHealth !== 'valid' ||
    !Array.isArray(run.evidence.missingArtifacts) ||
    run.evidence.missingArtifacts.length
  )
    return
  const approved = input.scenarios.find(s => s.revisionId === run.scenarioRevisionId)
  const expected = /^Find the “(.+)” link in the main area$/.exec(
    (approved?.intent.steps as { action: string }[] | undefined)?.[1]?.action ?? '',
  )?.[1]
  if (!expected || !approved?.assertionSteps?.some(positions => positions.includes(4))) return
  const receiptRuns = input.runs.filter(r => r.evidenceReceiptId === run.evidenceReceiptId)
  if (receiptRuns.some(r => r.testRunId !== run.testRunId)) return
  const reportDescriptors = Array.isArray(run.evidence.artifacts)
    ? run.evidence.artifacts.filter((a: unknown) => !!a && typeof a === 'object' && 'kind' in a && a.kind === 'report')
    : []
  const reports = evidence.filter(a => a.receiptId === run.evidenceReceiptId && a.artifactKind === 'report')
  if (reportDescriptors.length !== 1 || reports.length !== 1) return
  const report = reports[0]!
  const descriptor = reportDescriptors[0] as { contentHash?: unknown; size?: unknown }
  if (descriptor.contentHash !== report.contentHash || descriptor.size !== report.size) return
  try {
    const normalized = parseCucumberReportText(report.text).features.flatMap(f => f.scenarios)
    const raw = JSON.parse(report.text) as unknown
    if (!Array.isArray(raw) || !raw.every(f => f && typeof f === 'object' && Array.isArray(f.elements))) return
    const rawScenarios = raw.flatMap(f => (f as { elements: RawScenario[] }).elements)
    if (normalized.length !== rawScenarios.length) return
    const caseTag = '@tc_' + run.verifiedLinkCaseId
    const matches = rawScenarios.flatMap((s, i) => {
      const tags = s.tags?.filter(t => typeof t.name === 'string' && t.name.startsWith('@tc_')) ?? []
      return tags.length === 1 && tags[0]?.name === caseTag ? [i] : []
    })
    if (matches.length !== 1) return
    const index = matches[0]!
    const scenario = normalized[index]!
    const rawSteps = rawScenarios[index]?.steps
    if (
      !Array.isArray(rawSteps) ||
      scenario.steps.length !== 5 ||
      scenario.hooks.some(h => h.status.toLowerCase() !== 'passed')
    )
      return
    const visible = rawSteps.filter(s => s.keyword !== 'Before' && s.keyword !== 'After')
    if (
      visible.length !== 5 ||
      visible.some(
        (s, i) => s.name !== scenario.steps[i]?.name || s.result?.status?.toString().toLowerCase() !== 'passed',
      )
    )
      return
    if (scenario.steps.some(s => s.hidden || s.status.toLowerCase() !== 'passed')) return
    const markers = rawSteps.flatMap((s, stepIndex) =>
      Array.isArray(s.embeddings)
        ? s.embeddings
            .filter(e => e && typeof e === 'object' && e.mime_type === markerMime)
            .map(e => ({ stepIndex, data: e.data }))
        : [],
    )
    if (markers.length !== 1 || markers[0]?.stepIndex !== rawSteps.indexOf(visible[4]!)) return
    const data = markers[0]?.data
    if (
      typeof data !== 'string' ||
      data.length > 4096 ||
      !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(data)
    )
      return
    const decoded = Buffer.from(data, 'base64')
    if (decoded.toString('base64') !== data) return
    const parsed = marker.safeParse(JSON.parse(decoded.toString('utf8')))
    if (
      !parsed.success ||
      parsed.data.caseId !== run.verifiedLinkCaseId ||
      parsed.data.scenarioRevisionId !== run.scenarioRevisionId
    )
      return
    return {
      reportStepIndex: 4,
      observation:
        'The actual visible named link inside the main area matched the approved expected text on the root page without activation.',
    }
  } catch {
    return
  }
}
