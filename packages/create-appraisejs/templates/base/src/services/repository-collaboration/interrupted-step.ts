import { ServiceError } from '@/services/shared/errors'

export const stepFailureBoundary = 'GIT_STEP_FAILED'

const reasons = {
  REMOTE_CHANGED: 'A teammate pushed first. Your commit is safe in your checkout.',
  AUTHENTICATION: 'Git could not sign in to the remote. Repair your Git credentials, then try again.',
  NOT_FOUND:
    'The remote repository was not found, or your Git sign-in has no access to it. Check the remote address and your Git credentials, then try again.',
  UNREACHABLE: 'Git could not reach the remote. Check your connection, then try again.',
  REJECTED:
    'The remote refused the push, for example because the branch is protected. Ask who manages it, then try again.',
  IDENTITY: 'Git does not know who you are. Set user.name and user.email in this checkout, then try again.',
  COMMIT_REFUSED: 'A Git hook or commit signing refused the commit. Run git commit yourself to see its message.',
  CHECKOUT_CHANGED: 'Your checkout has other work that this step cannot pass. Commit or stash it, then try again.',
  UNKNOWN: 'Git reported an error. Nothing is repeated until AppraiseJS has checked what finished.',
} as const

export type StepFailureReason = keyof typeof reasons

const patterns: Array<[StepFailureReason, RegExp]> = [
  ['REMOTE_CHANGED', /remote branch changed|non-fast-forward|fetch first/i],
  [
    'AUTHENTICATION',
    /authenticat|authori[sz]|credential|permission denied|permission to \S+ denied|access denied|could not read (?:username|password)|returned error: 40[13]/i,
  ],
  ['NOT_FOUND', /repository (?:\S+ )?not found/i],
  ['UNREACHABLE', /could not resolve|unable to access|unable to observe|timed out|could not read from remote/i],
  ['REJECTED', /rejected|declined|protected branch/i],
  ['IDENTITY', /tell me who you are|unable to auto-detect email|empty ident/i],
  ['CHECKOUT_CHANGED', /clean index|head changed|does not match the collaboration binding|merge, rebase/i],
]

export function gitFailureReason(step: string, message: string): StepFailureReason {
  // The echoed command holds branch and remote names, which say nothing about why it failed.
  const diagnostic = message.replace(/Command failed:.*/, '')
  const known = patterns.find(([, pattern]) => pattern.test(diagnostic))?.[0]
  return known ?? (step === 'CREATE_COMMIT' ? 'COMMIT_REFUSED' : 'UNKNOWN')
}

/** Contacts the remote outside a recorded step. A recognised failure reads as the sentence a stopped step shows. */
export async function contactRemote<T>(request: Promise<T>): Promise<T> {
  try {
    return await request
  } catch (error) {
    if (error instanceof ServiceError) throw error
    const reason = gitFailureReason('CONTACT_REMOTE', error instanceof Error ? error.message : '')
    if (reason === 'UNKNOWN') throw error
    throw new ServiceError(reasons[reason], 'CONFLICT', 409)
  }
}

const stepNames: Record<string, string> = {
  INSTALL_SNAPSHOT: 'writing the shared test files',
  CREATE_COMMIT: 'creating the commit',
  CREATE_MERGE_COMMIT: 'creating the merge commit',
  FAST_FORWARD_LOCAL: 'moving your branch forward',
  APPLY_DATABASE: 'updating your tests',
  PUSH_REMOTE: 'pushing to the tracked branch',
  CLEANUP_WORKTREE: 'removing the temporary checkout',
  FINALIZE: 'recording the result',
}

/** Which step stopped, and why when Git gave a reason AppraiseJS recognises. */
export function describeInterruptedStep(kind: string, reason: unknown): string {
  const stopped = `This stopped while ${stepNames[kind] ?? 'running a step'}.`
  const why = typeof reason === 'string' && reason in reasons ? reasons[reason as StepFailureReason] : null
  return why ? `${stopped} ${why}` : `${stopped} If nothing is running any more, check what it finished.`
}
