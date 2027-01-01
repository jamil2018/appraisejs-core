import { readPersonalDefaults } from '@/services/workspace-defaults/workspace-defaults-service'
import { DefaultsSettings } from './defaults-settings'
import { SettingsHeader, type SettingsPageProps } from './settings-header'

export const metadata = { title: 'Personal defaults' }

export default async function PersonalDefaultsPage({ searchParams }: SettingsPageProps) {
  const [params, personal] = await Promise.all([searchParams, readPersonalDefaults()])
  return (
    <div className="min-w-0 space-y-4">
      <SettingsHeader title="Personal defaults" params={params} />
      <DefaultsSettings personal={personal} nativeReview={process.env.APPRAISE_ENGINE_NATIVE_REVIEW === '1'} />
    </div>
  )
}
