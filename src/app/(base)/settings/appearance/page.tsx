import { AppearanceSettings } from '../appearance-settings'
import { SettingsHeader, type SettingsPageProps } from '../settings-header'

export const metadata = { title: 'Appearance' }

export default async function AppearancePage({ searchParams }: SettingsPageProps) {
  return (
    <div className="min-w-0 space-y-4">
      <SettingsHeader title="Appearance" params={await searchParams} />
      <section className="app-surface flex max-w-4xl flex-wrap items-center justify-between gap-4 rounded-xl p-4">
        <div>
          <h2 className="text-sm font-semibold">Theme</h2>
          <p className="text-sm text-muted-foreground">Choose a theme or follow your device setting.</p>
        </div>
        <AppearanceSettings />
      </section>
    </div>
  )
}
