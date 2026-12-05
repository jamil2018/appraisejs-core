import Link from 'next/link'

import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { moduleExecutionHref } from '@/lib/module-execution-location'
import { compareProjectReports } from '@/services/report/report-comparison-service'
import { ServiceError } from '@/services/shared/errors'
import type { ReportWithRelations } from '@/types/report'

type Props = {
  projectId: string
  moduleId?: string
  q?: string
  reports: ReportWithRelations[]
  baselineReportId?: string
  candidateReportId?: string
}

const reportHref = (projectId: string, reportId: string, moduleId?: string, q?: string) =>
  moduleExecutionHref(`/reports/${encodeURIComponent(reportId)}`, projectId, moduleId, { q })

export async function ReportComparison({
  projectId,
  moduleId,
  q,
  reports,
  baselineReportId,
  candidateReportId,
}: Props) {
  let comparison: Awaited<ReturnType<typeof compareProjectReports>> | null = null
  let error: string | null = null
  if (baselineReportId && candidateReportId) {
    try {
      if (moduleId && ![baselineReportId, candidateReportId].every(id => reports.some(report => report.id === id)))
        throw new ServiceError('Choose two reports from this module.', 'VALIDATION', 400)
      comparison = await compareProjectReports({ targetProjectId: projectId, baselineReportId, candidateReportId })
    } catch (cause) {
      if (!(cause instanceof ServiceError)) throw cause
      error = cause.message
    }
  }
  const reportOptions = reports.map(report => ({ value: report.id, label: report.testRun.name }))

  return (
    <section aria-labelledby="compare-reports-heading" className="app-subtle-surface space-y-4 rounded-xl border p-4">
      <div>
        <h2 className="text-sm font-semibold" id="compare-reports-heading">
          Compare two reports
        </h2>
        <p className="mt-1 text-sm text-muted-foreground">
          Compare recorded run and case outcomes within this project.
        </p>
      </div>
      <form
        action="/reports"
        className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] sm:items-end"
        method="get"
      >
        <input name="project" type="hidden" value={projectId} />
        {q && <input name="q" type="hidden" value={q} />}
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
                <p className="mt-1 text-xs text-muted-foreground">
                  {item.status} · {item.result} · evidence {item.evidenceHealth}
                </p>
              </div>
            ))}
          </div>
          <Table scrollLabel="Compared report case outcomes">
            <TableHeader>
              <TableRow>
                <TableHead>Test case</TableHead>
                <TableHead>Baseline</TableHead>
                <TableHead>Candidate</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {comparison.cases.map(item => (
                <TableRow key={item.testCaseId}>
                  <TableCell>{item.title}</TableCell>
                  <TableCell>{item.baseline ?? 'Not run'}</TableCell>
                  <TableCell>{item.candidate ?? 'Not run'}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
    </section>
  )
}
