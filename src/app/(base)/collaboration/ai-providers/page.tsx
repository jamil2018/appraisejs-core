import { redirect } from 'next/navigation'
import { AI_PROVIDERS_PATH } from '@/lib/project-scope'

export default async function LegacyProviders({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  const query = await searchParams
  const params = new URLSearchParams()
  for (const key of ['project', 'provider', 'returnTo']) {
    const value = query[key]
    if (typeof value === 'string') params.set(key, value)
  }
  redirect(AI_PROVIDERS_PATH + (params.size ? '?' + params : ''))
}
