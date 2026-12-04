import Link from 'next/link'

import { Badge } from '@/components/ui/badge'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { withProjectScope } from '@/lib/project-scope'
import { journeyArtifactViewerHref } from '@/lib/quality-journey/artifact-viewer'
import type { QualityJourneyArtifactLibraryEntry } from '@/services/coordinator/quality-journey-artifact-library-service'

type Value = Record<string, unknown>

function record(value: unknown): Value {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Value) : {}
}

function string(value: unknown) {
  return typeof value === 'string' && value.trim() ? value : null
}

function strings(value: unknown) {
  return Array.isArray(value) ? value.filter((item): item is string => Boolean(string(item))) : []
}

function records(value: unknown) {
  return Array.isArray(value) ? value.map(record) : []
}

export function artifactDisplayTitle(entry: QualityJourneyArtifactLibraryEntry) {
  if (entry.kind === 'SCENARIO_REVISION')
    return string(record(record(entry.data).behavioralIntent).title) ?? entry.title
  if (entry.kind === 'REQUIREMENT_REVISION')
    return entry.revisionId === '1' ? 'Original brief' : `Brief revision ${entry.revisionId ?? ''}`.trim()
  if (entry.kind === 'TRIAGE_REPORT') return 'Triage report'
  return entry.title
}

function TextList({ heading, items }: { heading: string; items: string[] }) {
  if (!items.length) return null
  return (
    <section className="space-y-2">
      <h2 className="text-sm font-semibold">{heading}</h2>
      <ul className="list-disc space-y-1 pl-5 text-sm text-muted-foreground">
        {items.map((item, index) => (
          <li key={`${index}:${item}`}>{item}</li>
        ))}
      </ul>
    </section>
  )
}

function DetailCard({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <Card>
      <CardHeader className="p-4 pb-2">
        <CardTitle className="text-sm">{title}</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4 p-4 pt-0">{children}</CardContent>
    </Card>
  )
}

function BriefDetail({ entry }: { entry: QualityJourneyArtifactLibraryEntry }) {
  const data = record(entry.data)
  const objective = string(data.objective)
  const context = string(data.context)
  const fields = [
    ['Included scope', strings(data.includedScope)],
    ['Excluded scope', strings(data.excludedScope)],
    ['Actors', strings(data.actors)],
    ['Test data', strings(data.testDataNeeds)],
    ['Constraints', strings(data.constraints)],
    ['Risks', strings(data.risks)],
    ['Evidence to collect', strings(data.desiredEvidenceSignals)],
  ] as const
  return (
    <DetailCard title="Brief">
      {objective && <p className="whitespace-pre-wrap text-sm leading-relaxed">{objective}</p>}
      {context && <p className="whitespace-pre-wrap text-sm leading-relaxed text-muted-foreground">{context}</p>}
      {fields.map(([heading, items]) => (
        <TextList key={heading} heading={heading} items={items} />
      ))}
      {!objective && !context && !fields.some(([, items]) => items.length) && (
        <p className="text-sm text-muted-foreground">This brief has no readable details.</p>
      )}
    </DetailCard>
  )
}

function ScenarioDetail({ entry }: { entry: QualityJourneyArtifactLibraryEntry }) {
  const intent = record(record(entry.data).behavioralIntent)
  const steps = records(intent.steps)
  return (
    <div className="space-y-4">
      <DetailCard title="Scenario">
        {string(intent.narrative) && (
          <p className="whitespace-pre-wrap text-sm leading-relaxed">{string(intent.narrative)}</p>
        )}
        {string(intent.exploratoryRationale) && (
          <p className="text-sm text-muted-foreground">{string(intent.exploratoryRationale)}</p>
        )}
        <TextList heading="Expected signals" items={strings(intent.expectedSignals)} />
        <TextList heading="Preconditions" items={strings(intent.preconditions)} />
        <TextList heading="Expected outcomes" items={strings(intent.expectedOutcomes)} />
      </DetailCard>
      {steps.length > 0 && (
        <DetailCard title="Test steps">
          <ol className="space-y-3">
            {steps.map((step, index) => (
              <li key={string(step.stepId) ?? index} className="rounded-lg border border-border p-3">
                <p className="text-sm font-medium">
                  {index + 1}. {string(step.action) ?? 'Action'}
                </p>
                {string(step.expected) && (
                  <p className="mt-1 text-sm text-muted-foreground">Expected: {string(step.expected)}</p>
                )}
              </li>
            ))}
          </ol>
        </DetailCard>
      )}
      <TextList heading="Requirement IDs" items={strings(intent.requirementIds)} />
    </div>
  )
}

function TriageReportDetail({
  entry,
  projectId,
  embedded,
}: {
  entry: QualityJourneyArtifactLibraryEntry
  projectId: string
  embedded: boolean
}) {
  const data = record(entry.data)
  const findings = records(data.findings)
  const coverage = records(data.coverage)
  return (
    <div className="space-y-4">
      <DetailCard title="Report summary">
        <p className="whitespace-pre-wrap text-sm leading-relaxed">{string(data.summary) ?? 'No summary recorded.'}</p>
      </DetailCard>
      {findings.length > 0 && (
        <DetailCard title="Findings">
          <ol className="space-y-3">
            {findings.map((finding, index) => {
              const postmortem = record(finding.postmortem)
              const badges = [string(finding.kind)?.replaceAll('_', ' '), string(finding.targetOutcome)].filter(
                (value): value is string => Boolean(value),
              )
              const details = [
                ['Observed', postmortem.observation],
                ['Expected', postmortem.expectedBehavior],
                ['Analysis', postmortem.causalAnalysis],
                ['Next action', postmortem.nextAction],
              ].flatMap(([label, value]) => (string(value) ? [`${label}: ${string(value)}`] : []))
              const runId = string(finding.testRunId)
              return (
                <li key={string(finding.findingId) ?? index} className="space-y-2 rounded-lg border border-border p-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <strong className="text-sm">Finding {index + 1}</strong>
                    {badges.map(badge => (
                      <Badge key={badge} variant="outline">
                        {badge}
                      </Badge>
                    ))}
                  </div>
                  {string(finding.rationale) && <p className="text-sm">{string(finding.rationale)}</p>}
                  {details.map(detail => (
                    <p key={detail} className="text-sm text-muted-foreground">
                      {detail}
                    </p>
                  ))}
                  {runId && (
                    <Link
                      className="app-focus text-sm text-selection hover:underline"
                      href={journeyArtifactViewerHref(
                        withProjectScope(`/test-runs/${encodeURIComponent(runId)}`, projectId),
                        embedded,
                      )}
                    >
                      View test run
                    </Link>
                  )}
                </li>
              )
            })}
          </ol>
        </DetailCard>
      )}
      {coverage.length > 0 && (
        <DetailCard title="Requirement outcomes">
          <ul className="space-y-2">
            {coverage.map((item, index) => (
              <li key={string(item.requirementId) ?? index} className="rounded-lg border border-border p-3 text-sm">
                <div className="flex flex-wrap gap-2">
                  <span className="font-medium">{string(item.requirementId) ?? 'Requirement'}</span>
                  {string(item.outcome) && <Badge variant="outline">{string(item.outcome)}</Badge>}
                </div>
                {string(item.rationale) && <p className="mt-1 text-muted-foreground">{string(item.rationale)}</p>}
              </li>
            ))}
          </ul>
        </DetailCard>
      )}
      <DetailCard title="Follow-up">
        <TextList heading="Residual risks" items={strings(data.residualRisks)} />
        <TextList heading="Recommendations" items={strings(data.recommendations)} />
      </DetailCard>
    </div>
  )
}

export function ArtifactDetailContent({
  entry,
  projectId,
  embedded = false,
}: {
  entry: QualityJourneyArtifactLibraryEntry
  projectId: string
  embedded?: boolean
}) {
  if (entry.kind === 'REQUIREMENT_REVISION') return <BriefDetail entry={entry} />
  if (entry.kind === 'SCENARIO_REVISION') return <ScenarioDetail entry={entry} />
  if (entry.kind === 'TRIAGE_REPORT')
    return <TriageReportDetail entry={entry} projectId={projectId} embedded={embedded} />
  return (
    <DetailCard title="Artifact details">
      <pre className="max-h-[70vh] overflow-auto rounded-lg bg-muted p-4 text-xs leading-5">
        {JSON.stringify(entry.data, null, 2)}
      </pre>
    </DetailCard>
  )
}
