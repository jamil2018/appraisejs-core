import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'

import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import prisma from '@/config/db-config'
import { requireActiveProject } from '@/lib/active-project'
import {
  managedWorkerProviderLabels,
  managedWorkerProviderSchema,
  managedWorkerProviders,
} from '@/lib/quality-journey/managed-worker-preferences'
import { observeManagedJourneyProviderChoice } from '@/services/coordinator/app-managed-journey-provider-cache'
import { getManagedJourneyReadinessForProvider } from '@/services/coordinator/app-managed-journey-readiness'
import { managedJourneyProvider, type ManagedJourneyProvider } from '@/services/coordinator/app-managed-provider-sender'
import { getCursorConnection } from '@/services/provider-connection/cursor-connection-service'

import { CopyBriefWithAssistant } from '../../quality-journeys/[journeyId]/copy-brief-with-assistant'
import { ClaudeCodeSettings } from '../claude-code-settings'
import { CursorSettings } from '../cursor-settings'
import { AgentSetupRefresh } from './refresh'

export const metadata: Metadata = { title: 'Set up a Journey assistant' }

type Search = { project?: string; provider?: string; returnTo?: string }

function safeReturnTo(value: string | undefined, projectId: string) {
  if (!value?.startsWith('/') || value.startsWith('//') || value.includes('\\')) return null
  try {
    const url = new URL(value, 'http://appraise.local')
    if (url.origin !== 'http://appraise.local' || url.searchParams.get('project') !== projectId) return null
    const journeyPath = /^\/quality-journeys\/(?:new|[A-Za-z0-9._:-]+|drafts\/[A-Za-z0-9._:-]+)$/
    const chatPath = /^\/conversations\/[0-9a-f-]{36}$/i
    if (!journeyPath.test(url.pathname) && !chatPath.test(url.pathname)) return null
    return `${url.pathname}${url.search}${url.hash}`
  } catch {
    return null
  }
}

function alternateDraftHref(returnTo: string | null, provider: ManagedJourneyProvider) {
  if (!returnTo) return null
  const url = new URL(returnTo, 'http://appraise.local')
  if (!/^\/quality-journeys\/(?:new|drafts\/[A-Za-z0-9._:-]+)$/.test(url.pathname)) return null
  url.searchParams.set('assistant', provider)
  return `${url.pathname}${url.search}${url.hash}`
}

async function journeyForReturn(returnTo: string | null, projectId: string) {
  if (!returnTo) return undefined
  const journeyId = new URL(returnTo, 'http://appraise.local').pathname.match(
    /^\/quality-journeys\/([A-Za-z0-9._:-]+)$/,
  )?.[1]
  if (!journeyId || journeyId === 'new') return undefined
  const journey = await prisma.qualityJourney.findFirst({
    where: { id: journeyId, targetProjectId: projectId },
    select: { managedWorkerProvider: true },
  })
  return journey ? { journeyId, provider: managedJourneyProvider(journey) } : undefined
}

export default async function AgentSetupPage({ searchParams }: { searchParams?: Promise<Search> }) {
  const params = (await searchParams) ?? {}
  const requested = managedWorkerProviderSchema.safeParse(params.provider)
  if (!requested.success) notFound()
  const project = await requireActiveProject(params.project)
  const returnTo = safeReturnTo(params.returnTo, project.id)
  const backHref = returnTo ?? `/quality-journeys/new?project=${encodeURIComponent(project.id)}`
  const savedJourney = await journeyForReturn(returnTo, project.id)
  const provider: ManagedJourneyProvider = savedJourney?.provider ?? requested.data
  const scope = { targetProjectId: project.id, returnTo: backHref }
  const selected = await getManagedJourneyReadinessForProvider(scope, provider)
  const { ready, state, reason, actionLabel } = selected
  observeManagedJourneyProviderChoice(provider, { ready, state, reason, actionLabel })
  const alternatives = selected.ready
    ? []
    : await Promise.all(
        managedWorkerProviders
          .filter(candidate => candidate !== provider)
          .map(async candidate => ({
            provider: candidate,
            readiness: await getManagedJourneyReadinessForProvider(scope, candidate),
          })),
      )
  const readyAlternatives = alternatives.filter(candidate => candidate.readiness.ready)
  const canCopyBrief =
    !selected.ready &&
    savedJourney &&
    (await prisma.qualityJourneyWorkAttempt.count({
      where: { workItem: { journeyId: savedJourney.journeyId, targetProjectId: project.id } },
    })) === 0
  const name = managedWorkerProviderLabels[provider]
  const showClaudeControls =
    provider === 'CLAUDE_CODE' && ['sign_in', 'install', 'check_connection'].includes(selected.state)
  const claudeStatus =
    showClaudeControls && selected.connectionStatus ? { ...selected.connectionStatus, message: undefined } : null
  const showCursorControls =
    provider === 'CURSOR' && ['sign_in', 'install', 'check_connection'].includes(selected.state)
  const cursorStatus = showCursorControls ? await getCursorConnection() : null

  return (
    <div className="mx-auto flex min-w-0 max-w-2xl flex-col gap-4">
      <Link className="app-focus w-fit text-sm text-muted-foreground underline" href={backHref}>
        Return to your brief
      </Link>
      <Card className="min-w-0">
        <CardHeader className="p-4 pb-3">
          <CardTitle>Set up {name}</CardTitle>
          <CardDescription>
            {selected.ready
              ? `${name} passed the setup check. Appraise checks again when work begins.`
              : (selected.reason ?? `${name} needs setup before it can work on your Journey.`)}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4 p-4 pt-0">
          {provider === 'CODEX' && selected.state === 'sign_in' ? (
            <div className="space-y-3 text-sm">
              <p>Open ChatGPT on this computer, choose Codex, and sign in. Then return here and check again.</p>
              <AgentSetupRefresh />
            </div>
          ) : null}
          {provider === 'CODEX' && selected.state === 'install' ? (
            <div className="space-y-3 text-sm">
              <p>
                Install or update ChatGPT on this computer, open Codex, and sign in. Then return here and check again.
              </p>
              <a
                className="app-focus inline-block text-primary underline"
                href="https://chatgpt.com/download/"
                target="_blank"
                rel="noopener noreferrer"
              >
                Get ChatGPT
              </a>
              <div>
                <AgentSetupRefresh />
              </div>
            </div>
          ) : null}
          {provider === 'CODEX' && selected.state === 'check_connection' ? (
            <div className="space-y-3 text-sm">
              <p>Open ChatGPT on this computer and check your Codex sign-in, then return here and check again.</p>
              <AgentSetupRefresh />
            </div>
          ) : null}
          {showClaudeControls && claudeStatus ? (
            <div className="space-y-3">
              <p className="text-sm">Use the connection control below, then check again.</p>
              <div className="app-surface min-w-0 rounded-lg">
                <ClaudeCodeSettings initialStatus={claudeStatus} />
              </div>
              <AgentSetupRefresh />
            </div>
          ) : null}
          {cursorStatus ? (
            <div className="space-y-3">
              <p className="text-sm">Use the connection control below, then check again.</p>
              <div className="app-surface min-w-0 rounded-lg">
                <CursorSettings initialStatus={cursorStatus} />
              </div>
              <AgentSetupRefresh />
            </div>
          ) : null}
          {selected.ready ? (
            <Button nativeButton={false} render={<Link href={backHref} />}>
              Continue your brief
            </Button>
          ) : selected.state === 'unavailable' ? (
            <p className="text-sm text-muted-foreground">
              This assistant cannot be enabled from this page. Your brief stays saved; return to it when this workspace
              is ready.
            </p>
          ) : null}
          {readyAlternatives.map(alternative => {
            const href = alternateDraftHref(returnTo, alternative.provider)
            return href ? (
              <Button key={alternative.provider} nativeButton={false} variant="outline" render={<Link href={href} />}>
                Use {managedWorkerProviderLabels[alternative.provider]} for this brief
              </Button>
            ) : null
          })}
          {canCopyBrief && savedJourney
            ? readyAlternatives.map(alternative => (
                <CopyBriefWithAssistant
                  key={alternative.provider}
                  journeyId={savedJourney.journeyId}
                  projectId={project.id}
                  provider={alternative.provider}
                />
              ))
            : null}
          {!selected.ready && readyAlternatives.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              No assistant is ready for Journeys in this workspace yet. Your saved brief is still available.
            </p>
          ) : null}
          {!selected.ready ? (
            <Button nativeButton={false} variant="outline" render={<Link href={backHref} />}>
              Return to your brief
            </Button>
          ) : null}
        </CardContent>
      </Card>
    </div>
  )
}
