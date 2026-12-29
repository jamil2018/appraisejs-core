import Link from 'next/link'
import { EvidenceWarning, TestRunResultBadge, TestRunStatusBadge } from '@/components/test-run/test-run-report-badges'
import { getEvidenceHealthMeta, getTestCaseResultMeta } from '@/components/test-run/test-run-details-status'
import type { TestRunTestCaseResult } from '@prisma/client'
import { cn } from '@/lib/utils'

import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { moduleExecutionHref } from '@/lib/module-execution-location'
import { compareProjectReports } from '@/services/report/report-comparison-service'
import { ServiceError } from '@/services/shared/errors'

type Props = {
  projectId: string
  moduleId?: string
  q?: string
  cursor?: string
  /** Reports in scope that can be compared: the current page plus any already-chosen report. */
  options: Array<{ id: string; name: string }>
  baselineReportId?: string
  candidateReportId?: string
}

const reportHref = (projectId: string, reportId: string, moduleId?: string, q?: string) =>
  moduleExecutionHref(`/reports/${encodeURIComponent(reportId)}`, projectId, moduleId, { q })

function CaseOutcome({ result }: { result: TestRunTestCaseResult | null }) {
  if (!result) return <span className="text-muted-foreground">Not run</span>
  const { label, icon: Icon, iconClassName } = getTestCaseResultMeta(result)
  return (
    <span className="inline-flex items-center gap-1.5">
      <Icon aria-hidden="true" className={cn('size-4', iconClassName)} />
      {label}
    </span>
  )
}

export async function ReportComparison({
  projectId,
  moduleId,
  q,
  cursor,
  options,
  baselineReportId,
  candidateReportId,
}: Props) {
  let comparison: Awaited<ReturnType<typeof compareProjectReports>> | null = null
  let error: string | null = null
  if (baselineReportId && candidateReportId) {
    try {
      if (moduleId && ![baselineReportId, candidateReportId].every(id => options.some(option => option.id === id)))
        throw new ServiceError('Choose two reports from this module.', 'VALIDATION', 400)
      comparison = await compareProjectReports({ targetProjectId: projectId, baselineReportId, candidateReportId })
    } catch (cause) {
      if (!(cause instanceof ServiceError)) throw cause
      error = cause.message
    }
  }
  const reportOptions = options.map(option => ({ value: option.id, label: option.name }))

  return (
    <section aria-labelledby="compare-reports-heading" className="app-subtle-surface space-y-4 rounded-xl border p-4">
      <div>
        <h2 className="text-sm font-semibold" id="compare-reports-heading">
          Compare two reports
        </h2>
        <p className="mt-1 text-sm text-muted-foreground">
          Compare recorded run and test scenario outcomes within this project.
        </p>
      </div>
      <form
        action="/reports"
        className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] sm:items-end"
        method="get"
      >
        <input name="project" type="hidden" value={projectId} />
        {q && <input name="q" type="hidden" value={q} />}
        {cursor && <input name="cursor" type="hidden" value={cursor} />}
        {moduleId && <input name="module" type="hidden" value={moduleId} />}
        {(
          [
            ['baseline', 'Baseline report', baselineReportId],
            ['candidate', 'Candidate report', candidateReportId],
          ] as const
        ).map(([name, label, selected]) => (
          <div className="grid min-w-0 gap-1 text-sm" key={name}>
            <label htmlFor={`compare-${name}`}>{label}</label>
            <Select
              defaultValue={reportOptions.find(option => option.value === selected)?.value}
              items={reportOptions}
              name={name}
              required
            >
              <SelectTrigger id={`compare-${name}`}>
                <SelectValue placeholder="Choose a report" />
              </SelectTrigger>
              <SelectContent isEmpty={!reportOptions.length} emptyMessage="No reports available">
                <SelectGroup>
                  {reportOptions.map(report => (
                    <SelectItem key={report.value} value={report.value}>
                      {report.label}
                    </SelectItem>
                  ))}
                </SelectGroup>
              </SelectContent>
            </Select>
          </div>
        ))}
        <Button type="submit" variant="secondary">
          Compare
        </Button>
      </form>
      {error && (
        <Alert variant="destructive">
          <AlertTitle>Comparison unavailable</AlertTitle>
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
      {comparison && (
        <div className="space-y-3">
          <div className="grid gap-2 text-sm sm:grid-cols-2">
            {(
              [
                ['Baseline', comparison.baseline],
                ['Candidate', comparison.candidate],
              ] as const
            ).map(([label, item]) => (
              <div className="rounded-lg border border-border bg-card p-3" key={item.reportId}>
                <p className="mb-1 text-xs font-medium text-muted-foreground">{label}</p>
                <Link
                  className="app-focus font-medium text-primary hover:underline"
                  href={reportHref(projectId, item.reportId, moduleId, q)}
                >
                  {item.name}
                </Link>
                <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                  <TestRunStatusBadge status={item.status} />
                  <TestRunResultBadge result={item.result} />
                  {item.evidenceHealth === 'valid' || (item.status !== 'COMPLETED' && item.status !== 'CANCELLED') ? (
                    <span>{getEvidenceHealthMeta(item.evidenceHealth, item.status).label}</span>
                  ) : (
                    <EvidenceWarning health={item.evidenceHealth} status={item.status} />
                  )}
                </div>
              </div>
            ))}
          </div>
          <Table scrollLabel="Compared report test scenario outcomes">
            <TableHeader>
              <TableRow>
                <TableHead>Test scenario</TableHead>
                <TableHead>Baseline</TableHead>
                <TableHead>Candidate</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {comparison.cases.map(item => (
                <TableRow key={item.testCaseId}>
                  <TableCell>{item.title}</TableCell>
                  <TableCell>
                    <CaseOutcome result={item.baseline} />
                  </TableCell>
                  <TableCell>
                    <CaseOutcome result={item.candidate} />
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
    </section>
  )
}
