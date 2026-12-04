'use client'

import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import {
  Blocks,
  ChevronRight,
  FileCheck,
  LayoutTemplate,
  ListChecks,
  Route,
  TestTubeDiagonal,
  TestTubes,
} from 'lucide-react'
import { useRouter } from 'next/navigation'
import { presentationVocabulary } from '@/lib/presentation-vocabulary'
import { withProjectScope } from '@/lib/project-scope'

const quickActions = [
  {
    label: 'Start a Quality Journey',
    description: 'Plan and run tests from a requirement',
    href: '/quality-journeys/new',
    icon: Route,
  },
  {
    label: 'Create Suite',
    description: 'Bundle related tests together',
    href: '/test-suites/create',
    icon: TestTubes,
  },
  {
    label: 'Create Test',
    description: 'Define new scenarios & cases',
    href: '/test-cases/create',
    icon: TestTubeDiagonal,
  },
  {
    label: 'Create Step',
    description: 'Build a reusable Gherkin step',
    href: '/step-definitions/create',
    icon: LayoutTemplate,
  },
  {
    label: 'Create Run',
    description: 'Execute automated runs',
    href: '/test-runs/create',
    icon: ListChecks,
  },
  {
    label: presentationVocabulary.caseTemplate.create,
    description: 'Design dynamic step structures',
    href: '/template-test-cases/create',
    icon: Blocks,
  },
  {
    label: 'View Reports',
    description: 'Examine quality metrics & logs',
    href: '/reports',
    icon: FileCheck,
  },
]

export default function QuickActionsDrawer({
  projectId,
  showJourneyAction = true,
}: {
  projectId: string
  showJourneyAction?: boolean
}) {
  const { push } = useRouter()
  const actions = showJourneyAction
    ? quickActions
    : quickActions.filter(action => action.href !== '/quality-journeys/new')
  return (
    <Card className="border-border/60">
      <CardHeader className="px-4 pb-3 pt-4">
        <CardTitle className="text-base font-semibold text-foreground">Quick Actions</CardTitle>
      </CardHeader>
      <CardContent className="px-4 pb-4 pt-0">
        <div className="grid min-w-0 gap-2 [grid-template-columns:repeat(auto-fit,minmax(min(100%,12rem),1fr))]">
          {actions.map(({ label, description, href, icon: Icon }) => (
            <button
              key={href}
              type="button"
              onClick={() => push(withProjectScope(href, projectId))}
              className="app-focus flex min-h-14 items-start gap-2.5 rounded-xl border border-border/35 bg-muted/55 p-3 text-left transition-colors hover:bg-accent"
            >
              <div className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-card/70 text-muted-foreground">
                <Icon aria-hidden className="size-4" />
              </div>

              <div className="min-w-0 flex-1 space-y-1">
                <span className="block text-sm font-semibold text-foreground">{label}</span>
                <span className="line-clamp-2 block text-xs leading-4 text-muted-foreground">{description}</span>
              </div>
              <ChevronRight aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
            </button>
          ))}
        </div>
      </CardContent>
    </Card>
  )
}
