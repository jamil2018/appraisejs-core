import { CheckCircle2 } from 'lucide-react'
import Link from 'next/link'

import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'

export function PublishedStepSuccess({
  published,
  heading: Heading = 'h2',
}: {
  published: { id: string; version: string; signature: string }
  heading?: 'h1' | 'h2'
}) {
  return (
    <Card className="border-success-border bg-card shadow-none">
      <CardContent className="space-y-4 p-4">
        <div className="flex items-start gap-3">
          <span className="flex size-10 shrink-0 items-center justify-center rounded-full border border-success-border bg-success-surface text-success">
            <CheckCircle2 className="size-5" />
          </span>
          <div>
            <Heading className="text-lg font-semibold text-foreground">Action published</Heading>
            <p className="mt-1 text-sm text-muted-foreground">
              Your tests can use it now. This version won’t change, so later edits become a new version.
            </p>
          </div>
        </div>
        <dl className="grid gap-3 rounded-lg border border-border bg-secondary p-4 text-sm sm:grid-cols-2">
          <div>
            <dt className="text-xs text-muted-foreground">Action</dt>
            <dd className="mt-1 break-all font-mono text-foreground">
              {published.id}@{published.version}
            </dd>
          </div>
          <div>
            <dt className="text-xs text-muted-foreground">Function signature</dt>
            <dd className="mt-1 break-words text-foreground">{published.signature}</dd>
          </div>
        </dl>
        <div className="flex flex-wrap gap-2">
          <Button nativeButton={false} render={<Link href="/actions">View all actions</Link>} />
          <Button
            variant="outline"
            nativeButton={false}
            render={<Link href="/actions/create">Create another action</Link>}
          />
          <Button
            variant="secondary"
            nativeButton={false}
            render={<Link href="/test-cases">Use in a test scenario</Link>}
          />
        </div>
      </CardContent>
    </Card>
  )
}
