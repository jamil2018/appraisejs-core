import { playwrightExportPath } from '@/lib/project-export/playwright-export-links'
import Link from 'next/link'

import PageHeader from '@/components/typography/page-header'
import { requireActiveProject, requireActiveProjectForMutation } from '@/lib/active-project'
import { withProjectScope } from '@/lib/project-scope'
import { checkGithubSetup } from '@/services/github-setup/github-setup'
import { readGithubSetupPreference, saveGithubSetupPreference } from '@/services/github-setup/preferences'

import { GithubSetupForm } from './github-setup-form'

export default async function GithubSetupPage({ searchParams }: { searchParams: Promise<{ project?: string }> }) {
  const query = await searchParams
  const project = await requireActiveProject(typeof query.project === 'string' ? query.project : undefined)
  const preferences = await readGithubSetupPreference(project).then(
    value => ({ value }),
    () => null,
  )

  async function check(_previous: unknown, data: FormData) {
    'use server'
    try {
      const exact = await requireActiveProjectForMutation(project.id)
      if (exact.canonicalIdentity !== project.canonicalIdentity)
        return { ok: false as const, message: 'The registered checkout changed. Reload this screen and recheck.' }
      const saved = await readGithubSetupPreference(exact)
      const fields = ['repositoryUrl', 'account', 'branch']
      if (fields.some(field => data.getAll(field).length !== 1))
        return { ok: false as const, message: 'Submit one value per GitHub setup field.' }
      const result = await checkGithubSetup(
        exact,
        Object.fromEntries(fields.map(field => [field, data.get(field)])),
        saved,
      )
      if (result.ok) {
        const current = await requireActiveProjectForMutation(project.id)
        if (current.canonicalIdentity !== exact.canonicalIdentity || current.canonicalPath !== exact.canonicalPath)
          return { ok: false as const, message: 'The registered checkout changed. Reload this screen and recheck.' }
        await saveGithubSetupPreference(current, result.preference)
      }
      return result
    } catch {
      return { ok: false as const, message: 'AppraiseJS could not verify or save this setup for the active project.' }
    }
  }

  return (
    <section className="min-w-0 space-y-4">
      <Link className="app-focus text-sm text-info underline" href={withProjectScope('/collaboration', project.id)}>
        Back to Integrations
      </Link>
      <PageHeader>GitHub setup</PageHeader>
      <p className="break-words text-sm text-muted-foreground">{project.displayName}</p>
      <p>
        Use the GitHub CLI session on the computer running AppraiseJS. Checking setup reads the repository and branch,
        then saves the selected destination and account on this host.
      </p>
      {!preferences ? (
        <p role="alert">Host-local GitHub preferences could not be read. Check the local AppraiseJS data directory.</p>
      ) : (
        <GithubSetupForm
          key={project.id}
          initial={preferences.value}
          check={check}
          exportHref={withProjectScope(playwrightExportPath, project.id)}
        />
      )}
    </section>
  )
}
