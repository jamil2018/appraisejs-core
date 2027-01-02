'use client'

import { ArrowRight, CircleCheck, CircleHelp, CircleX, Folder, Pencil } from 'lucide-react'
import Link from 'next/link'
import { useState } from 'react'
import { useRouter } from 'next/navigation'

import DeleteProjectDialog from '@/components/projects/delete-project-dialog'
import { Button } from '@/components/ui/button'
import { ChooseNativeEngine } from '@/components/projects/choose-native-engine'
import EditProjectDialog from '@/components/projects/edit-project-dialog'
import RegisterProjectDialog from '@/components/projects/register-project-dialog'
import { Badge } from '@/components/ui/badge'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import type { AgentPreflightReceiptSummary } from '@/lib/agent-preflight/contracts'
import { withProjectScope } from '@/lib/project-scope'

import { FirstJourneyStart, type FirstJourneyProviders } from './first-journey-start'

type Project = {
  id: string
  kind: 'LOCAL_WORKSPACE' | 'REMOTE_BLACK_BOX'
  displayName: string
  description: string | null
  automationFramework?: 'PLAYWRIGHT' | 'SELENIUM' | null
  canonicalIdentity: string
  canonicalPath: string | null
  normalizedRemoteOrigin: string | null
  lastDetectedAt: Date
  preflight?: AgentPreflightReceiptSummary
}

function projectIdentityLabel(
  project: Pick<Project, 'canonicalPath' | 'normalizedRemoteOrigin' | 'canonicalIdentity'>,
) {
  return project.canonicalPath ?? project.normalizedRemoteOrigin ?? project.canonicalIdentity
}

const projectDateFormatter = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' })

export default function ProjectManagement({
  project,
  highlightedPreflightId,
  nativeReview,
  registrationReturnTo = '/quality-journeys/new',
  providers = { connected: [], checking: false },
}: {
  project?: Project
  providers?: FirstJourneyProviders
  registrationReturnTo?: string
  nativeReview?: boolean
  highlightedPreflightId?: string
}) {
  const { replace } = useRouter()

  if (!project) {
    return (
      <FirstJourneyStart
        nativeReview={nativeReview}
        providers={providers}
        registration={
          <RegisterProjectDialog
            nativeReview={nativeReview}
            triggerVariant={providers.connected.length ? 'default' : 'outline'}
            onRegistered={projectId => replace(withProjectScope(registrationReturnTo, projectId))}
          />
        }
      />
    )
  }

  return (
    <Card className="min-w-0">
      <CardHeader className="gap-3 p-5 sm:p-6">
        <div className="flex items-start gap-3">
          <div className="grid size-10 shrink-0 place-items-center rounded-xl bg-primary/10 text-primary">
            <Folder className="size-5" aria-hidden="true" />
          </div>
          <div className="min-w-0 space-y-1">
            <CardTitle className="break-words">{project.displayName}</CardTitle>
            <CardDescription>{project.description || 'Project details and settings'}</CardDescription>
          </div>
        </div>
      </CardHeader>
      <CardContent className="space-y-6 p-5 pt-0 sm:p-6 sm:pt-0">
        <dl className="grid gap-4 rounded-xl border border-border/70 bg-muted/30 p-4 text-sm sm:grid-cols-2">
          <div className="min-w-0 space-y-1">
            <dt className="text-xs text-muted-foreground">Target</dt>
            <dd className="break-all font-mono text-xs">{projectIdentityLabel(project)}</dd>
          </div>
          <div className="space-y-1">
            <dt className="text-xs text-muted-foreground">Last detected</dt>
            <dd>{projectDateFormatter.format(new Date(project.lastDetectedAt))}</dd>
          </div>
        </dl>
        {project.preflight && (
          <div className="flex items-center justify-between gap-3 rounded-xl border border-border/70 p-4 text-sm">
            <span>Agent readiness</span>
            <AgentPreflightDialog
              receipt={project.preflight}
              initiallyOpen={project.preflight.id === highlightedPreflightId}
            />
          </div>
        )}
        <div className="flex flex-wrap items-center gap-2">
          {nativeReview &&
            (project.automationFramework ? (
              <span className="text-sm">
                {project.automationFramework === 'PLAYWRIGHT' ? 'Native Playwright' : 'Native Selenium WebDriver'}
              </span>
            ) : (
              <ChooseNativeEngine project={project} />
            ))}
          <EditProjectDialog
            project={project}
            title="Project settings"
            popover
            trigger={
              <Button variant="outline" size="sm">
                <Pencil aria-hidden="true" /> Edit project
              </Button>
            }
          />
          <Button
            nativeButton={false}
            size="sm"
            render={<Link href={withProjectScope('/quality-journeys/new', project.id)} />}
          >
            Open project <ArrowRight aria-hidden="true" />
          </Button>
          <div className="ml-auto">
            <DeleteProjectDialog project={project} />
          </div>
        </div>
      </CardContent>
    </Card>
  )
}

const preflightLayerLabels = {
  applicationAndIdentity: 'Application and identity',
  activeMcpTransport: 'Active MCP transport',
  contractCompatibility: 'MCP contract compatibility',
  currentTaskCapabilities: 'Current task capabilities',
  targetProjectBinding: 'Target project binding',
} as const

type PreflightLayerStatus<T> = T extends { status: infer Status } ? Status : never
type AgentPreflightLayerStatus = PreflightLayerStatus<
  Exclude<
    AgentPreflightReceiptSummary['preflight']['layers'][keyof AgentPreflightReceiptSummary['preflight']['layers']],
    undefined
  >
>

function PreflightStatus({ status }: { status: AgentPreflightLayerStatus }) {
  if (status === 'ready')
    return (
      <Badge className="gap-1 border-success-border bg-success-surface text-success" variant="outline">
        <CircleCheck aria-hidden="true" className="size-3.5" /> Ready
      </Badge>
    )
  if (status === 'blocked' || status === 'stale')
    return (
      <Badge className="gap-1 border-danger-border bg-danger-surface text-danger" variant="outline">
        <CircleX aria-hidden="true" className="size-3.5" /> {status === 'stale' ? 'Stale' : 'Blocked'}
      </Badge>
    )
  return (
    <Badge className="gap-1" variant="outline">
      <CircleHelp aria-hidden="true" className="size-3.5" />
      {status === 'unverified' ? 'Unverified' : 'Not applicable'}
    </Badge>
  )
}

function AgentPreflightDialog({
  receipt,
  initiallyOpen,
}: {
  receipt?: AgentPreflightReceiptSummary
  initiallyOpen: boolean
}) {
  const [open, setOpen] = useState(initiallyOpen)
  if (!receipt)
    return (
      <Badge className="gap-1" variant="outline">
        <CircleHelp aria-hidden="true" className="size-3.5" /> Not observed
      </Badge>
    )

  const capabilityLayer = receipt.preflight.layers.currentTaskCapabilities
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <Button className="h-auto p-0" variant="ghost" onClick={() => setOpen(true)}>
        <PreflightStatus
          status={receipt.preflight.status === 'needs_observation' ? 'unverified' : receipt.preflight.status}
        />
      </Button>
      <DialogContent className="max-h-[calc(100dvh-2rem)] max-w-2xl grid-cols-[minmax(0,1fr)] overflow-y-auto [overflow-wrap:anywhere]">
        <DialogHeader>
          <DialogTitle>Agent preflight receipt</DialogTitle>
          <DialogDescription>
            Durable evidence recorded by project_diagnostic at {new Date(receipt.observedAt).toLocaleString()}.
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-3">
          {Object.entries(receipt.preflight.layers).map(([key, layer]) => (
            <div
              className="flex min-w-0 flex-col items-start justify-between gap-2 rounded-lg border border-border bg-secondary/30 p-3 sm:flex-row sm:gap-4"
              key={key}
            >
              <div className="min-w-0">
                <p className="text-sm font-medium">{preflightLayerLabels[key as keyof typeof preflightLayerLabels]}</p>
                {'message' in layer ? (
                  <p className="mt-1 text-xs leading-5 text-muted-foreground">{layer.message}</p>
                ) : null}
              </div>
              <PreflightStatus status={layer.status} />
            </div>
          ))}
        </div>
        {capabilityLayer.tools.missing.length || capabilityLayer.resources.missing.length ? (
          <div className="rounded-lg border border-danger-border bg-danger-surface p-3 text-xs">
            <p className="font-medium text-danger">Missing from the current task snapshot</p>
            {capabilityLayer.tools.missing.length ? (
              <p className="mt-2 break-words text-muted-foreground">
                Tools: {capabilityLayer.tools.missing.join(', ')}
              </p>
            ) : null}
            {capabilityLayer.resources.missing.length ? (
              <p className="mt-1 break-words text-muted-foreground">
                Resources: {capabilityLayer.resources.missing.join(', ')}
              </p>
            ) : null}
          </div>
        ) : null}
        <div className="grid gap-1 font-mono text-[11px] text-muted-foreground">
          <p>Receipt: {receipt.snapshotHash}</p>
          <p>MCP surface: {receipt.mcpSurfaceVersion}</p>
          <p>Server started: {new Date(receipt.mcpServerStartedAt).toLocaleString()}</p>
        </div>
      </DialogContent>
    </Dialog>
  )
}
