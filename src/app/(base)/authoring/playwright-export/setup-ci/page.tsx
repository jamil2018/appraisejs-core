import { redirect } from 'next/navigation'

import { redirectLegacyPlaywrightSetup } from '@/lib/project-export/playwright-export-links'

export const metadata = { title: 'GitHub Actions setup' }

export default async function LegacySetupCiPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  redirect(redirectLegacyPlaywrightSetup(await searchParams))
}
