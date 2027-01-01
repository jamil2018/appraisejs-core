'use client'

import { ArrowRight, CircleCheck, CircleHelp, CircleX, Pencil, Search, Trash2 } from 'lucide-react'
import { useMemo, useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'

import {
  deleteTargetProjectAction,
  selectTargetProjectAction,
  selectNativeProjectEngineAction,
} from '@/actions/target-project/target-project-actions'
import { Button } from '@/components/ui/button'
import { CollectionEmpty } from '@/components/data-state/collection-layout'
import EditProjectDialog from '@/components/projects/edit-project-dialog'
import RegisterProjectDialog from '@/components/projects/register-project-dialog'
import { Badge } from '@/components/ui/badge'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { toast } from '@/hooks/use-toast'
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
  settingsProjectId,
  projects,
  highlightedPreflightId,
  returnTo,
  registrationReturnTo,
  activeProjectId,
  nativeReview,
  providers = { connected: [], checking: false },
}: {
  /** Used only while there are no projects. */
  providers?: FirstJourneyProviders
  registrationReturnTo?: string
  activeProjectId?: string
  nativeReview?: boolean
  settingsProjectId?: string
  projects: Project[]
  highlightedPreflightId?: string
  returnTo?: string
}) {
  const { replace } = useRouter()
  const [query, setQuery] = useState('')
  const filteredProjects = useMemo(() => {
    const normalized = query.trim().toLocaleLowerCase()
    if (!normalized) return projects
    return projects.filter(project =>
      [project.displayName, project.description ?? '', projectIdentityLabel(project)].some(value =>
        value.toLocaleLowerCase().includes(normalized),
      ),
    )
  }, [projects, query])

  const registration = (
    <RegisterProjectDialog
      nativeReview={nativeReview}
      triggerVariant={projects.length || providers.connected.length ? 'default' : 'outline'}
      onRegistered={
        registrationReturnTo === undefined
          ? undefined
          : projectId => replace(withProjectScope(registrationReturnTo, projectId))
      }
    />
  )
  if (!projects.length) {
    return <FirstJourneyStart providers={providers} registration={registration} nativeReview={nativeReview} />
  }

  return (
    <Card className="min-w-0">
      <CardHeader className="flex-row flex-wrap items-start justify-between gap-3 p-4 pb-3">
        <div className="flex min-w-0 flex-col gap-1.5">
          <CardTitle>Registered projects</CardTitle>
          <CardDescription>
            Search, select, rename, or permanently remove registered local and remote targets.
          </CardDescription>
        </div>
        {registration}
      </CardHeader>
      <CardContent className="flex min-w-0 flex-col gap-3 p-4 pt-0">
        <div className="relative max-w-md">
          <Search
            aria-hidden="true"
            className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
          />
          <Input
            aria-label="Search registered projects"
            className="pl-9"
            value={query}
            onChange={event => setQuery(event.target.value)}
            placeholder="Search projects..."
            type="search"
          />
        </div>

        {filteredProjects.length === 0 ? (
          <CollectionEmpty title={`No projects match “${query}”.`} icon={<Search />} role="status">
            <Button type="button" variant="outline" onClick={() => setQuery('')}>
              Clear filters
            </Button>
          </CollectionEmpty>
        ) : (
          <Table scrollLabel="Projects" role="table" className="block min-w-0 xl:table">
            <TableHeader role="rowgroup" className="sr-only xl:not-sr-only">
              <TableRow role="row">
                <TableHead role="columnheader" scope="col">
                  Project
                </TableHead>
                <TableHead role="columnheader" scope="col">
                  Target identity
                </TableHead>
                <TableHead role="columnheader" scope="col">
                  Last detected
                </TableHead>
                {highlightedPreflightId ? (
                  <TableHead role="columnheader" scope="col">
                    Agent readiness
                  </TableHead>
                ) : null}
                <TableHead role="columnheader" scope="col" className="text-right">
                  Actions
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody role="rowgroup" className="block xl:table-row-group">
              {filteredProjects.map(project => (
                <ProjectRow
                  key={project.id + (settingsProjectId === project.id ? '-settings' : '')}
                  project={project}
                  active={project.id === activeProjectId}
                  nativeReview={nativeReview}
                  returnTo={returnTo}
                  openSettings={settingsProjectId === project.id}
                  showPreflight={Boolean(highlightedPreflightId)}
                  highlightPreflight={project.preflight?.id === highlightedPreflightId}
                />
              ))}
            </TableBody>
          </Table>
        )}
      </CardContent>
    </Card>
  )
}

function ProjectRow({
  project,
  active,
  showPreflight,
  highlightPreflight,
  openSettings,
  returnTo,
  nativeReview,
}: {
  project: Project
  active: boolean
  nativeReview?: boolean
  returnTo?: string
  showPreflight: boolean
  highlightPreflight: boolean
  openSettings: boolean
}) {
  const { push } = useRouter()
  const [isPending, startTransition] = useTransition()

  return (
    <TableRow role="row" className="grid gap-2 px-1 py-3 hover:bg-transparent xl:table-row xl:hover:bg-accent/40">
      <TableCell role="cell" className="min-w-0 p-0 xl:min-w-48 xl:px-3 xl:py-2">
        <div className="break-words font-medium">
          {project.displayName}
          {active && (
            <Badge variant="outline" className="ml-2 border-success-border bg-success-surface py-0.5 text-success">
              Active
            </Badge>
          )}
        </div>
        {nativeReview && (
          <p className="mt-1 text-xs text-muted-foreground">
            {project.automationFramework === 'PLAYWRIGHT'
              ? 'Native Playwright'
              : project.automationFramework === 'SELENIUM'
                ? 'Native Selenium WebDriver'
                : 'Native engine not selected'}
          </p>
        )}
        {project.description ? (
          <p className="mt-1 line-clamp-2 text-xs text-muted-foreground">{project.description}</p>
        ) : null}
      </TableCell>
      <TableCell role="cell" className="min-w-0 max-w-md p-0 xl:min-w-56 xl:px-3 xl:py-2">
        <span aria-hidden="true" className="mb-0.5 block text-xs text-muted-foreground xl:hidden">
          Target identity
        </span>
        <span className="font-mono text-xs [overflow-wrap:anywhere]">{projectIdentityLabel(project)}</span>
      </TableCell>
      <TableCell
        role="cell"
        className="p-0 text-xs text-muted-foreground xl:whitespace-nowrap xl:px-3 xl:py-2 xl:text-sm"
      >
        <span aria-hidden="true" className="mr-1 xl:hidden">
          Last detected
        </span>
        {projectDateFormatter.format(new Date(project.lastDetectedAt))}
      </TableCell>
      {showPreflight ? (
        <TableCell role="cell" className="p-0 xl:px-3 xl:py-2">
          <AgentPreflightDialog receipt={project.preflight} initiallyOpen={highlightPreflight} />
        </TableCell>
      ) : null}
      <TableCell role="cell" className="p-0 xl:px-3 xl:py-2">
        <div className="flex flex-wrap gap-2 xl:flex-nowrap xl:justify-end">
          {nativeReview && active && !project.automationFramework && <ChooseNativeEngine project={project} />}
          <EditProjectDialog
            project={project}
            initiallyOpen={openSettings}
            trigger={
              <Button
                aria-label={`Rename ${project.displayName}`}
                variant="outline"
                size="sm"
                title="Rename project"
                className="min-h-9 px-2.5"
              >
                <Pencil aria-hidden="true" /> <span className="whitespace-nowrap">Rename</span>
              </Button>
            }
          />
          <Button
            aria-label={`Select ${project.displayName}`}
            disabled={isPending}
            onClick={() =>
              startTransition(async () => {
                const response = await selectTargetProjectAction({ targetProjectId: project.id })
                if (response.success) push(withProjectScope(returnTo ?? '/', project.id))
                else toast({ title: 'Project selection failed', description: response.message, variant: 'destructive' })
              })
            }
            size="sm"
            variant="outline"
            className="min-h-9 px-2.5"
            title="Select project"
          >
            <ArrowRight aria-hidden="true" /> <span className="whitespace-nowrap">Select</span>
          </Button>
          <DeleteProjectDialog project={project} />
        </div>
      </TableCell>
    </TableRow>
  )
}

function ChooseNativeEngine({ project }: { project: Project }) {
  const [open, setOpen] = useState(false)
  const [engine, setEngine] = useState<'PLAYWRIGHT' | 'SELENIUM'>('PLAYWRIGHT')
  const [pending, startTransition] = useTransition()
  const [error, setError] = useState('')
  const { refresh } = useRouter()
  function choose() {
    setError('')
    startTransition(async () => {
      const result = await selectNativeProjectEngineAction({ targetProjectId: project.id, automationFramework: engine })
      if (!result.success) {
        setError(result.message ?? 'Could not choose the engine.')
        return
      }
      setOpen(false)
      refresh()
    })
  }
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger render={<Button variant="outline" size="sm" />}>Choose native engine</DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Choose a native engine for {project.displayName}</DialogTitle>
          <DialogDescription>
            This sets the engine for newly reviewed test source. Existing saved tests and historical reports stay
            intact. Switching later requires a separate reviewed migration.
          </DialogDescription>
        </DialogHeader>
        <Label htmlFor={'native-engine-' + project.id}>Automation engine</Label>
        <select
          id={'native-engine-' + project.id}
          className="rounded-md border bg-background p-2 text-sm"
          value={engine}
          onChange={e => setEngine(e.target.value as 'PLAYWRIGHT' | 'SELENIUM')}
        >
          <option value="PLAYWRIGHT">Playwright</option>
          <option value="SELENIUM">Selenium WebDriver</option>
        </select>
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        <DialogFooter>
          <Button disabled={pending} onClick={choose}>
            Set selected engine
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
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

function DeleteProjectDialog({ project }: { project: Project }) {
  const { refresh } = useRouter()
  const [open, setOpen] = useState(false)
  const [confirmation, setConfirmation] = useState('')
  const [isPending, startTransition] = useTransition()

  function removeProject() {
    startTransition(async () => {
      const response = await deleteTargetProjectAction({ targetProjectId: project.id })
      if (!response.success) {
        toast({ title: 'Project removal failed', description: response.message, variant: 'destructive' })
        return
      }
      setOpen(false)
      toast({ title: 'Project removed', description: `${project.displayName} and its associated data were deleted.` })
      refresh()
    })
  }

  return (
    <Dialog
      open={open}
      onOpenChange={nextOpen => {
        setOpen(nextOpen)
        setConfirmation('')
      }}
    >
      <DialogTrigger
        render={
          <Button
            aria-label={`Remove ${project.displayName}`}
            size="sm"
            className="min-h-9 px-2.5 hover:bg-danger-surface hover:text-danger"
            title="Remove project"
            variant="ghost"
          />
        }
      >
        <Trash2 aria-hidden="true" /> <span className="whitespace-nowrap">Remove</span>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Remove {project.displayName}?</DialogTitle>
          <DialogDescription>
            This permanently deletes the project and all associated authored data, plans, runs, reports, logs, metrics,
            evidence, and supporting records. This action cannot be undone.
          </DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-2">
          <Label htmlFor={`confirm-delete-${project.id}`}>
            Type <span className="font-semibold text-foreground">{project.displayName}</span> to confirm
          </Label>
          <Input
            id={`confirm-delete-${project.id}`}
            autoComplete="off"
            value={confirmation}
            onChange={event => setConfirmation(event.target.value)}
          />
        </div>
        <DialogFooter>
          <Button type="button" variant="outline" disabled={isPending} onClick={() => setOpen(false)}>
            Cancel
          </Button>
          <Button
            type="button"
            variant="destructive"
            disabled={isPending || confirmation !== project.displayName}
            onClick={removeProject}
          >
            {isPending ? 'Removing...' : 'Remove project'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
