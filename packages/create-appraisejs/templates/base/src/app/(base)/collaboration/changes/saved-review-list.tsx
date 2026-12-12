import { ChevronRight } from 'lucide-react'
import Link from 'next/link'

import PageHeader from '@/components/typography/page-header'
import { withProjectScope } from '@/lib/project-scope'
import {
  savedProposalsPath,
  type SavedScenarioProposalPayload,
} from '@/lib/repository-collaboration/saved-scenario-proposal'

type SavedReview = { id: string; payload: SavedScenarioProposalPayload }

function SavedReviewRow({ entry }: { entry: SavedReview }) {
  const { payload } = entry
  const field = payload.field === 'title' ? 'Page title' : 'Route'
  const open = payload.notes.filter(note => note.id !== payload.addressed).length
  const href = withProjectScope(savedProposalsPath + '/' + entry.id + '?by=scenario', payload.scope.projectId)
  return (
    <li className="min-w-0">
      <Link
        href={href}
        prefetch={false}
        className="app-focus grid min-h-11 min-w-0 items-center gap-1 px-4 py-3 hover:bg-muted/60 focus-visible:[outline-offset:-2px] sm:grid-cols-[minmax(0,1fr)_auto] sm:gap-4"
      >
        <div className="min-w-0 space-y-0.5 [overflow-wrap:anywhere]">
          <p className="font-medium">{payload.title}</p>
          <p className="text-sm text-muted-foreground">
            {field} would be {payload.expected}
          </p>
          {open > 0 && (
            <p className="text-sm text-muted-foreground">
              {open} {open === 1 ? 'comment' : 'comments'} still open
            </p>
          )}
        </div>
        <span className="inline-flex items-center gap-1 text-sm text-primary">
          Open diff <ChevronRight size={16} aria-hidden="true" />
        </span>
      </Link>
    </li>
  )
}

export function SavedReviewList({ entries }: { entries: readonly [SavedReview, ...SavedReview[]] }) {
  const project = entries[0].payload.scope.projectId
  return (
    <div className="mx-auto min-w-0 max-w-3xl space-y-3">
      <Link
        className="app-focus inline-flex min-h-11 items-center rounded text-sm text-primary underline-offset-4 hover:underline"
        href={withProjectScope('/collaboration/changes', project)}
        prefetch={false}
      >
        Back to Changes
      </Link>
      <PageHeader>Return to review</PageHeader>
      <ul aria-label="Saved reviews" className="app-surface min-w-0 divide-y overflow-hidden rounded-lg border">
        {entries.map(entry => (
          <SavedReviewRow key={entry.id} entry={entry} />
        ))}
      </ul>
    </div>
  )
}
