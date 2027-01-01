import { ArrowLeft } from 'lucide-react'
import Link from 'next/link'
import PageHeader from '@/components/typography/page-header'
import { resolveSavedWorkReturn } from './saved-work-return'

export type SettingsPageProps = { searchParams: Promise<{ project?: string; returnTo?: string }> }

export async function SettingsHeader({
  title,
  params,
}: {
  title: string
  params: Awaited<SettingsPageProps['searchParams']>
}) {
  const savedWork = await resolveSavedWorkReturn(
    params.returnTo,
    typeof params.project === 'string' ? params.project : undefined,
  )
  return (
    <div className="flex flex-wrap items-center justify-between gap-3">
      <PageHeader>{title}</PageHeader>
      {savedWork ? (
        <Link
          className="app-focus inline-flex items-center gap-2 rounded-lg px-3 py-2 text-sm text-primary hover:bg-muted"
          href={savedWork.href}
        >
          <ArrowLeft aria-hidden="true" className="size-4" />
          {savedWork.kind === 'chat' ? 'Return to chat' : 'Return to Journey'}
        </Link>
      ) : null}
    </div>
  )
}
