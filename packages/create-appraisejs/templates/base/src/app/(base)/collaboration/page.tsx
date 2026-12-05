import type { Metadata } from 'next'
import Link from 'next/link'

import { Button } from '@/components/ui/button'
import { playwrightExportPath } from '@/lib/project-export/playwright-export-links'
import PageHeader from '@/components/typography/page-header'
import { Badge } from '@/components/ui/badge'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { withProjectScope } from '@/lib/project-scope'
import { requireActiveProject } from '@/lib/active-project'
import { getCollaborationStatus } from '@/services/repository-collaboration'

import { CollaborationControls } from './collaboration-controls'

export const metadata: Metadata = {
  title: 'Appraise | Collaboration',
  description: 'Review and synchronize Appraise authored content through a bounded repository workflow.',
}

function CollaborationHeader({ displayName, connectionState }: { displayName: string; connectionState?: string }) {
  return (
    <header className="flex flex-wrap items-start justify-between gap-3">
      <div className="min-w-0 space-y-1">
        <PageHeader>Integrations</PageHeader>
        <p className="text-sm text-muted-foreground">{displayName}</p>
      </div>
      <Badge variant="outline">{connectionState ?? 'NOT CONNECTED'}</Badge>
    </header>
  )
}

function ConnectionSummary({ status }: { status: NonNullable<Awaited<ReturnType<typeof getCollaborationStatus>>> }) {
  return (
    <section className="app-surface grid min-w-0 gap-3 rounded-xl p-4 text-sm sm:grid-cols-3" aria-label="Connection">
      <div>
        <span className="text-muted-foreground">Portable project</span>
        <p className="mt-1 break-all font-mono text-xs">{status.portableProjectId}</p>
      </div>
      <div>
        <span className="text-muted-foreground">Tracked ref</span>
        <p className="mt-1 break-words [overflow-wrap:anywhere]">
          {status.remoteName}/{status.trackedBranch}
        </p>
      </div>
      <div>
        <span className="text-muted-foreground">Operations</span>
        <p className="mt-1">{status.operations.length}</p>
      </div>
    </section>
  )
}

function OperationHistory({
  operations,
}: {
  operations: NonNullable<Awaited<ReturnType<typeof getCollaborationStatus>>>['operations']
}) {
  return (
    <section className="space-y-3" aria-labelledby="operation-history">
      <h2 className="text-lg font-semibold" id="operation-history">
        Recent operations
      </h2>
      <div className="min-w-0">
        <Table scrollLabel="Recent collaboration operations">
          <TableHeader>
            <TableRow>
              <TableHead>Intent</TableHead>
              <TableHead>State</TableHead>
              <TableHead>Changes</TableHead>
              <TableHead>Receipt</TableHead>
              <TableHead>Updated</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {operations.map(operation => (
              <TableRow id={`operation-${operation.id}`} key={operation.id}>
                <TableCell className="font-medium">{operation.intent}</TableCell>
                <TableCell>{operation.state}</TableCell>
                <TableCell>{operation.changeCount}</TableCell>
                <TableCell className="font-mono text-xs">{operation.receiptHash?.slice(0, 12) ?? '—'}</TableCell>
                <TableCell>{operation.updatedAt.toLocaleString()}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
    </section>
  )
}

function StatusSections({ status }: { status: Awaited<ReturnType<typeof getCollaborationStatus>> }) {
  if (!status) return null
  return (
    <>
      <ConnectionSummary status={status} />
      {status.operations.length ? <OperationHistory operations={status.operations} /> : null}
    </>
  )
}

export default async function CollaborationPage({ searchParams }: { searchParams?: Promise<{ project?: string }> }) {
  const project = await requireActiveProject((await searchParams)?.project)
  const status = await getCollaborationStatus(project.id)
  return (
    <div className="min-w-0 space-y-4">
      <CollaborationHeader displayName={project.displayName} connectionState={status?.connectionState} />
      <nav aria-label="Project integrations" className="flex flex-wrap gap-2">
        <Button nativeButton={false} render={<Link href={withProjectScope(playwrightExportPath, project.id)} />}>
          Export &amp; CI
        </Button>
        <Button
          variant="outline"
          nativeButton={false}
          render={<Link href={withProjectScope('/collaboration/github', project.id)} />}
        >
          GitHub setup
        </Button>
      </nav>
      <CollaborationControls projectId={project.id} status={status} />
      <StatusSections status={status} />
    </div>
  )
}
