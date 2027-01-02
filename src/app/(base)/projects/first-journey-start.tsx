'use client'

import { CircleCheck } from 'lucide-react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useEffect, type ReactNode } from 'react'

import { EvidenceDisclosure } from '@/components/data-state/evidence-disclosure'
import FirstTestForm from '@/components/first-test/first-test-form'
import { Button } from '@/components/ui/button'
import { AI_PROVIDERS_PATH } from '@/lib/project-scope'

/** What AppraiseJS currently knows about provider connections on this computer. */
export type FirstJourneyProviders = { connected: string[]; checking: boolean }

function Step({
  number,
  done,
  title,
  description,
  action,
}: {
  number: number
  done?: boolean
  title: string
  description: string
  action?: ReactNode
}) {
  return (
    <li className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center">
      <div className="flex min-w-0 flex-1 gap-3">
        {done ? (
          <CircleCheck aria-hidden="true" className="size-6 shrink-0 text-success" />
        ) : (
          <span
            aria-hidden="true"
            className="grid size-6 shrink-0 place-items-center rounded-full border border-border text-xs font-medium"
          >
            {number}
          </span>
        )}
        <div className="min-w-0 space-y-1">
          <h3 className="text-sm font-medium leading-6">{title}</h3>
          <p className="text-sm text-muted-foreground">{description}</p>
        </div>
      </div>
      {action && <div className="shrink-0 pl-9 sm:pl-0">{action}</div>}
    </li>
  )
}

/** Shown at first launch until the first project exists. */
export function FirstJourneyStart({
  providers,
  registration,
  nativeReview,
}: {
  providers: FirstJourneyProviders
  registration: ReactNode
  nativeReview?: boolean
}) {
  const { refresh } = useRouter()
  const connected = providers.connected.length > 0

  // Each refresh passes a new snapshot, so this repeats only while a check is still running.
  useEffect(() => {
    if (connected || !providers.checking) return
    const timer = window.setTimeout(refresh, 2_000)
    return () => window.clearTimeout(timer)
  }, [providers, connected, refresh])

  return (
    <section aria-labelledby="first-journey" className="mx-auto min-w-0 max-w-3xl space-y-6">
      <div className="space-y-2">
        <h2 id="first-journey" className="text-xl font-semibold tracking-tight">
          Set up your first project
        </h2>
        <p className="max-w-prose text-sm text-muted-foreground">
          Connect an AI provider and register the app you want to test. Then describe what should work and AppraiseJS
          will help plan your first Journey.
        </p>
      </div>
      <ol className="app-surface divide-y divide-border rounded-xl">
        <Step
          number={1}
          done={connected}
          title={connected ? 'AI provider connected' : 'Connect an AI provider'}
          description={
            connected
              ? `You can use ${new Intl.ListFormat('en', { type: 'disjunction' }).format(providers.connected)} for your Journeys.`
              : 'Sign in with your own ChatGPT, Claude Code or Grok Build account.'
          }
          action={
            <Button
              nativeButton={false}
              variant={connected ? 'outline' : 'default'}
              render={<Link href={AI_PROVIDERS_PATH} />}
            >
              {connected ? 'Manage providers' : 'Connect a provider'}
            </Button>
          }
        />
        <Step
          number={2}
          title="Register the app you want to test"
          description="Give it a name and the web address where it runs."
          action={registration}
        />
        <Step
          number={3}
          title="Describe what to check"
          description="A new Journey opens once your project is registered. No test runs until you approve it."
        />
      </ol>
      <EvidenceDisclosure title="Or test one page without AI">
        <div className="space-y-3">
          <p className="max-w-prose text-sm text-muted-foreground">
            AppraiseJS opens the page and saves a test for its heading.{' '}
            {nativeReview ? 'Review the source before starting a run.' : 'The test runs automatically.'} You can start a
            Journey afterwards.
          </p>
          <FirstTestForm nativeReview={nativeReview} />
        </div>
      </EvidenceDisclosure>
    </section>
  )
}
