'use client'

import { useState } from 'react'
import Image from 'next/image'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Badge } from '@/components/ui/badge'
import { StatusBadge } from '@/components/ui/status-badge'
import { Separator } from '@/components/ui/separator'
import { StepStatus, ReportScenario } from '@prisma/client'
import { CheckCircle, XCircle, Clock, AlertCircle } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { reportStepScreenshotHref } from '@/lib/report-step-evidence'

/** Minimal shape so both full Prisma and report-table select types are accepted */
type ReportScenarioWithDetails = ReportScenario & {
  tags: Array<{ tagName: string }>
  steps: Array<{
    id: string
    keyword: string
    name: string
    status: StepStatus
    duration: string
    errorMessage: string | null
    errorTrace: string | null
    screenshotPath?: string | null
    order: number
    matchLocation?: string | null
  }>
  hooks: Array<{
    id: string
    keyword: string
    status: StepStatus
    duration: string
    errorMessage: string | null
    errorTrace: string | null
  }>
}

interface TestCaseLogsModalProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  reportScenario: ReportScenarioWithDetails | null
  targetProjectId: string
}

const stepStatusToBadge = (status: StepStatus) => {
  switch (status) {
    case StepStatus.PASSED:
      return <StatusBadge label="Passed" tone="success" icon={<CheckCircle />} />
    case StepStatus.FAILED:
      return <StatusBadge label="Failed" tone="danger" icon={<XCircle />} />
    case StepStatus.SKIPPED:
      return <StatusBadge label="Skipped" tone="neutral" icon={<Clock />} />
    default:
      return <StatusBadge label={status} tone="neutral" />
  }
}

const formatDuration = (duration: string) => {
  const durationNs = Number(duration)
  if (isNaN(durationNs)) return '-'
  const durationMs = Math.round(durationNs / 1000000)
  if (durationMs < 1000) {
    return `${durationMs}ms`
  }
  const seconds = Math.floor(durationMs / 1000)
  const milliseconds = durationMs % 1000
  return `${seconds}.${String(milliseconds).padStart(3, '0')}s`
}

const formatKeyword = (keyword: string) => {
  return keyword.charAt(0) + keyword.slice(1).toLowerCase()
}

export function TestCaseLogsModal({ open, onOpenChange, reportScenario, targetProjectId }: TestCaseLogsModalProps) {
  const [expandedScreenshot, setExpandedScreenshot] = useState<{ stepId: string; stepName: string } | null>(null)

  if (!reportScenario) {
    return null
  }

  // Sort steps by order
  const sortedSteps = reportScenario.steps.toSorted((a, b) => a.order - b.order)

  return (
    <>
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent className="flex max-h-[90vh] max-w-4xl flex-col p-0">
          <DialogHeader className="max-h-[35vh] shrink-0 overflow-y-auto pl-6 pr-14 pt-6 [overflow-wrap:anywhere]">
            <DialogTitle className="text-xl font-semibold">{reportScenario.name}</DialogTitle>
            {reportScenario.description && (
              <DialogDescription className="text-sm text-muted-foreground">
                {reportScenario.description}
              </DialogDescription>
            )}
          </DialogHeader>

          <div
            role="region"
            aria-label="Scenario logs"
            tabIndex={0}
            className="app-focus min-h-0 overflow-y-auto overscroll-contain [overflow-wrap:anywhere] focus-visible:outline-offset-[-2px]"
          >
            <div className="px-4 pb-6 sm:px-6">
              <div className="space-y-6">
                {/* Tags */}
                {reportScenario.tags.length > 0 && (
                  <div>
                    <h4 className="mb-2 text-sm font-medium">Tags</h4>
                    <div className="flex flex-wrap gap-1">
                      {reportScenario.tags.map(tag => (
                        <Badge className="max-w-full" key={tag.tagName} variant="outline">
                          {tag.tagName}
                        </Badge>
                      ))}
                    </div>
                  </div>
                )}

                {/* Steps */}
                <div>
                  <h4 className="mb-3 text-sm font-medium">Steps</h4>
                  <div className="space-y-3">
                    {sortedSteps.length > 0 ? (
                      sortedSteps.map(step => (
                        <div key={step.id} className="space-y-2 rounded-lg border p-3">
                          <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-start">
                            <div className="flex-1">
                              <div className="flex items-baseline gap-2">
                                <span className="shrink-0 text-sm font-medium text-muted-foreground">
                                  {formatKeyword(step.keyword)}
                                </span>
                                <span className="text-sm">{step.name}</span>
                              </div>
                              {step.matchLocation && (
                                <details className="mt-1 text-xs text-muted-foreground">
                                  <summary className="app-focus w-fit cursor-pointer">Step definition</summary>
                                  <code>{step.matchLocation}</code>
                                </details>
                              )}
                            </div>
                            <div className="flex items-center gap-2">
                              {stepStatusToBadge(step.status)}
                              <span className="text-xs text-muted-foreground">{formatDuration(step.duration)}</span>
                            </div>
                          </div>
                          {step.status === StepStatus.FAILED && (
                            <div className="mt-2 space-y-2">
                              {step.errorMessage && (
                                <div className="rounded border border-danger-border bg-danger-surface p-2">
                                  <div className="mb-1 flex items-center gap-2">
                                    <AlertCircle className="size-4 text-danger" />
                                    <span className="text-sm font-medium text-danger">Error Message</span>
                                  </div>
                                  <pre className="whitespace-pre-wrap break-words text-xs text-danger">
                                    {step.errorMessage}
                                  </pre>
                                </div>
                              )}
                              {step.errorTrace && (
                                <div className="rounded border border-danger-border bg-danger-surface p-2">
                                  <div className="mb-1 flex items-center gap-2">
                                    <AlertCircle className="size-4 text-danger" />
                                    <span className="text-sm font-medium text-danger">Error Trace</span>
                                  </div>
                                  <pre className="whitespace-pre-wrap break-words font-mono text-xs text-danger">
                                    {step.errorTrace}
                                  </pre>
                                </div>
                              )}
                              {step.screenshotPath && (
                                <div className="rounded border border-danger-border bg-danger-surface p-2">
                                  <div className="mb-2 flex items-center justify-between gap-2">
                                    <span className="text-sm font-medium text-danger">Failure Screenshot</span>
                                    <Button
                                      type="button"
                                      size="sm"
                                      variant="secondary"
                                      onClick={() => setExpandedScreenshot({ stepId: step.id, stepName: step.name })}
                                    >
                                      Expand
                                    </Button>
                                  </div>
                                  <button
                                    type="button"
                                    className="block w-full overflow-hidden rounded-md border border-danger-border"
                                    onClick={() => setExpandedScreenshot({ stepId: step.id, stepName: step.name })}
                                  >
                                    <Image
                                      src={reportStepScreenshotHref(targetProjectId, step.id)}
                                      alt={`Failure screenshot for step ${step.name}`}
                                      width={1280}
                                      height={720}
                                      unoptimized
                                      className="max-h-64 w-full object-cover"
                                      loading="lazy"
                                    />
                                  </button>
                                </div>
                              )}
                            </div>
                          )}
                        </div>
                      ))
                    ) : (
                      <div className="text-sm text-muted-foreground">No steps recorded</div>
                    )}
                  </div>
                </div>

                {/* Hooks */}
                {reportScenario.hooks.length > 0 && (
                  <div>
                    <Separator decorative={false} className="my-4" />
                    <h4 className="mb-3 text-sm font-medium">Hooks</h4>
                    <div className="space-y-3">
                      {reportScenario.hooks.map(hook => (
                        <div key={hook.id} className="space-y-2 rounded-lg border p-3">
                          <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-start">
                            <div className="flex-1">
                              <div className="mb-1 flex items-center gap-2">
                                <span className="text-sm font-medium text-muted-foreground">
                                  {formatKeyword(hook.keyword)} Hook
                                </span>
                              </div>
                            </div>
                            <div className="flex items-center gap-2">
                              {stepStatusToBadge(hook.status)}
                              <span className="text-xs text-muted-foreground">{formatDuration(hook.duration)}</span>
                            </div>
                          </div>
                          {hook.status === StepStatus.FAILED && (
                            <div className="mt-2 space-y-2">
                              {hook.errorMessage && (
                                <div className="rounded border border-danger-border bg-danger-surface p-2">
                                  <div className="mb-1 flex items-center gap-2">
                                    <AlertCircle className="size-4 text-danger" />
                                    <span className="text-sm font-medium text-danger">Error Message</span>
                                  </div>
                                  <pre className="whitespace-pre-wrap break-words text-xs text-danger">
                                    {hook.errorMessage}
                                  </pre>
                                </div>
                              )}
                              {hook.errorTrace && (
                                <div className="rounded border border-danger-border bg-danger-surface p-2">
                                  <div className="mb-1 flex items-center gap-2">
                                    <AlertCircle className="size-4 text-danger" />
                                    <span className="text-sm font-medium text-danger">Error Trace</span>
                                  </div>
                                  <pre className="whitespace-pre-wrap break-words font-mono text-xs text-danger">
                                    {hook.errorTrace}
                                  </pre>
                                </div>
                              )}
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={!!expandedScreenshot} onOpenChange={nextOpen => !nextOpen && setExpandedScreenshot(null)}>
        <DialogContent className="max-w-5xl p-4">
          <DialogHeader className="pr-10 [overflow-wrap:anywhere]">
            <DialogTitle>{expandedScreenshot?.stepName ?? 'Failure Screenshot'}</DialogTitle>
            <DialogDescription>Captured from the failed scenario step.</DialogDescription>
          </DialogHeader>
          {expandedScreenshot && (
            <Image
              src={reportStepScreenshotHref(targetProjectId, expandedScreenshot.stepId)}
              alt={`Failure screenshot for step ${expandedScreenshot.stepName}`}
              width={1600}
              height={900}
              unoptimized
              className="max-h-[75vh] w-full rounded-md border object-contain"
            />
          )}
        </DialogContent>
      </Dialog>
    </>
  )
}
