import { requireActiveProjectForMutation } from '@/lib/active-project'
import { withProjectScope } from '@/lib/project-scope'
import {
  checkGithubSetup,
  githubCliExecutable,
  inspectLocalCheckout,
  type GithubSetupPreference,
} from '@/services/github-setup/github-setup'
import { readGithubSetupPreference, saveGithubSetupPreference } from '@/services/github-setup/preferences'
import type { ActiveProjectContext } from '@/services/target-project/target-project-service'

import { GithubSetupForm } from './github-setup-form'

type Checkout = Awaited<ReturnType<typeof inspectLocalCheckout>>
type RegisteredCheckout = Extract<Checkout, { ok: true }>
type Props = { project: ActiveProjectContext; checkout: Checkout; trackedBranch?: string; legacy?: boolean }

const changed = { ok: false as const, message: 'The registered checkout changed. Reload Repository and recheck.' }
const fields = ['repositoryUrl', 'account', 'branch']

function sameProject(first: ActiveProjectContext, second: ActiveProjectContext) {
  return first.canonicalPath === second.canonicalPath && first.canonicalIdentity === second.canonicalIdentity
}

function checkoutKey(checkout: RegisteredCheckout) {
  return JSON.stringify([checkout.stamp, checkout.repository, checkout.branch, checkout.tracked])
}

async function revalidateCheckout(project: ActiveProjectContext, expected: RegisteredCheckout) {
  if (!project.canonicalPath) return false
  const current = await inspectLocalCheckout(project.canonicalPath)
  return current.ok && checkoutKey(current) === checkoutKey(expected)
}

async function saveVerifiedSetup(
  project: ActiveProjectContext,
  expected: RegisteredCheckout,
  result: Awaited<ReturnType<typeof checkGithubSetup>>,
) {
  if (!result.ok) return result
  const current = await requireActiveProjectForMutation(project.id)
  if (!sameProject(project, current) || result.preference.checkout !== expected.stamp) return changed
  await saveGithubSetupPreference(current, result.preference)
  return result
}

async function verifyForm(project: ActiveProjectContext, checkout: RegisteredCheckout, data: FormData) {
  const exact = await requireActiveProjectForMutation(project.id)
  if (!sameProject(exact, project) || !(await revalidateCheckout(exact, checkout))) return changed
  if (fields.some(field => data.getAll(field).length !== 1))
    return { ok: false as const, message: 'Submit one value per GitHub setup field.' }
  const input = Object.fromEntries(fields.map(field => [field, data.get(field)]))
  const result = await checkGithubSetup(exact, input, await readGithubSetupPreference(exact))
  return saveVerifiedSetup(exact, checkout, result)
}

function checkoutBlock(checkout: RegisteredCheckout) {
  if (!checkout.originPresent) return 'Set a single origin remote in this checkout, then recheck.'
  if (!checkout.repository) return 'The checkout needs a GitHub.com origin to connect to GitHub.'
  if (!checkout.head) return 'Commit a base in the local checkout, then recheck.'
  return null
}

async function readSetup(project: ActiveProjectContext) {
  const enabled = process.env.APPRAISE_GITHUB_CLI_ENABLED === '1'
  const [stored, executable] = await Promise.all([
    readGithubSetupPreference(project).then(
      value => ({ value }),
      () => null,
    ),
    enabled ? githubCliExecutable() : null,
  ])
  return { saved: stored?.value ?? null, blocked: hostBlock(enabled, Boolean(executable), Boolean(stored)) }
}

function hostBlock(enabled: boolean, executable: boolean, readable: boolean) {
  if (!enabled)
    return 'GitHub CLI reads are off. Start AppraiseJS on this host with APPRAISE_GITHUB_CLI_ENABLED=1, then recheck.'
  if (!executable) return 'Install GitHub CLI on the AppraiseJS host, then recheck.'
  if (!readable) return 'GitHub preferences could not be read. Check the local AppraiseJS data directory.'
  return null
}

function SavedDestination({ saved, checkout }: { saved: GithubSetupPreference | null; checkout: Checkout }) {
  if (!saved) return null
  return (
    <>
      {checkout.ok && <ConnectionChange saved={saved} checkout={checkout} />}
      <p className="text-sm text-muted-foreground [overflow-wrap:anywhere]">
        Saved destination {saved.repository} · {saved.branch}, using {saved.account}.
      </p>
    </>
  )
}

function ConnectionChange({ saved, checkout }: { saved: GithubSetupPreference; checkout: RegisteredCheckout }) {
  const sameRepository = saved.repository.toLowerCase() === checkout.repository
  if (sameRepository && (saved.checkout ?? checkout.stamp) === checkout.stamp) return null
  return (
    <p role="status" className="text-sm">
      This checkout differs from the saved GitHub connection. Verify the current checkout to update it.
    </p>
  )
}

function SetupAvailable({
  project,
  checkout,
  saved,
  trackedBranch,
  legacy,
}: Omit<Props, 'checkout'> & {
  checkout: RegisteredCheckout
  saved: GithubSetupPreference | null
}) {
  async function check(_previous: unknown, data: FormData) {
    'use server'
    return verifyForm(project, checkout, data).catch(() => ({
      ok: false as const,
      message: 'AppraiseJS could not verify or save this setup for the active project.',
    }))
  }

  return (
    <GithubSetupForm
      key={JSON.stringify([
        project.id,
        project.canonicalIdentity,
        checkout.stamp,
        checkout.repository,
        saved?.accountId,
      ])}
      initial={saved}
      defaults={{
        repository: checkout.repository,
        branch: saved?.repository.toLowerCase() === checkout.repository ? saved?.branch : trackedBranch,
      }}
      showOptions={Boolean(legacy)}
      check={check}
      runsHref={withProjectScope('/test-runs/ci', project.id)}
      exportHref={withProjectScope('/collaboration/export-ci', project.id)}
    />
  )
}

function SetupRecovery({ reason, projectId, legacy }: { reason: string; projectId: string; legacy?: boolean }) {
  return (
    <>
      <p role="status" className="text-sm [overflow-wrap:anywhere]">
        {reason}
      </p>
      <a
        className="app-focus text-sm text-primary underline"
        href={withProjectScope(legacy ? '/collaboration/github' : '/collaboration/repository', projectId)}
      >
        Recheck local setup
      </a>
    </>
  )
}

type Setup = Awaited<ReturnType<typeof readSetup>>

function ConnectionControls({ props, setup }: { props: Props; setup: Setup }) {
  const { project, checkout, trackedBranch, legacy } = props
  if (!checkout.ok) return <SetupRecovery reason={checkout.message} projectId={project.id} legacy={legacy} />
  const blocked = checkoutBlock(checkout) ?? setup.blocked
  if (blocked) return <SetupRecovery reason={blocked} projectId={project.id} legacy={legacy} />
  return (
    <SetupAvailable
      project={project}
      checkout={checkout}
      saved={setup.saved}
      trackedBranch={trackedBranch}
      legacy={legacy}
    />
  )
}

export async function GithubConnection(props: Props) {
  const { project, checkout } = props
  const setup = await readSetup(project)
  return (
    <section className="app-surface min-w-0 space-y-3 rounded-xl p-4" aria-labelledby="github-access">
      <h2 id="github-access" className="font-semibold">
        GitHub read access
      </h2>
      <SavedDestination saved={setup.saved} checkout={checkout} />
      <ConnectionControls props={props} setup={setup} />
    </section>
  )
}
