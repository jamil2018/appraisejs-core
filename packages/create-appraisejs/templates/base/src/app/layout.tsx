import { RegistrationEngine } from '@/components/projects/registration-engine'
import { readPersonalDefaults } from '@/services/workspace-defaults/workspace-defaults-service'
import { listStepDefinitionDraftsAction } from '@/actions/step-definition/step-definition-actions'
import { ComposerDraftProvider } from '@/components/navigation/composer-draft'
import type { Metadata, Viewport } from 'next'
import { headers } from 'next/headers'
import { redirect } from 'next/navigation'
import './globals.css'
import { ChatPresence } from './chat-presence'
import { ThemeProvider } from '@/components/theme/theme-provider'
import { Toaster } from '@/components/ui/toaster'
import AppSidebar, { type RecentWorkspaceItem } from '@/components/navigation/app-sidebar'
import MobileNavigation from '@/components/navigation/mobile-navigation'
import { listProjectNavigationOptions, readActiveProjectCookie } from '@/lib/active-project'
import { listRecentProjectConversations } from '@/services/conversation/conversation-service'
import { listRecentJourneyNavigation } from '@/services/coordinator/quality-journey-query-service'
import ProjectRequiredEmptyState from '@/components/data-state/project-required-empty-state'
import {
  APPRAISE_PATHNAME_HEADER,
  APPRAISE_REQUEST_TARGET_HEADER,
  shouldRequireProjectSelection,
  staleProjectScopeReturnTo,
} from '@/lib/project-scope'
import { currentNavigationArea } from '@/lib/navigation-area'
import type { StepDefinitionDraftSummary } from '@/types/step-definition-option'
import { listAuthoringModules } from '@/services/authoring/authoring-browser'
import { isJourneyArtifactViewerRequest } from '@/lib/quality-journey/artifact-viewer'

const appTitle = 'AppraiseJS'
const appDescription =
  'AppraiseJS helps teams organize automated tests, execute suites, and review results from one dashboard.'

export const viewport: Viewport = {
  colorScheme: 'dark light',
}

export const metadata: Metadata = {
  title: {
    default: appTitle,
    template: `%s | ${appTitle}`,
  },
  description: appDescription,
  applicationName: appTitle,
  keywords: ['AppraiseJS', 'test automation', 'QA', 'dashboard', 'test execution'],
  openGraph: {
    title: appTitle,
    description: appDescription,
    siteName: appTitle,
    type: 'website',
  },
  twitter: {
    card: 'summary',
    title: appTitle,
    description: appDescription,
  },
  appleWebApp: {
    capable: true,
    title: appTitle,
    statusBarStyle: 'black-translucent',
  },
  icons: {
    icon: [
      { url: '/favicon.svg', type: 'image/svg+xml' },
      { url: '/favicon.ico', sizes: 'any' },
    ],
    shortcut: ['/favicon.svg'],
  },
}

function redirectInvalidProjectScope(input: {
  requestTarget: string
  registeredProjectIds: ReadonlySet<string>
  cookieProjectId?: string | null
}) {
  const returnTo = staleProjectScopeReturnTo(input)
  if (returnTo) redirect(`/api/internal/project-scope/clear?returnTo=${encodeURIComponent(returnTo)}`)
}

function ProjectScopedContent({
  hasProjects,
  requiresProject,
  children,
}: {
  hasProjects: boolean
  requiresProject: boolean
  children: React.ReactNode
}) {
  return !hasProjects && requiresProject ? <ProjectRequiredEmptyState /> : children
}

export default async function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode
}>) {
  const requestHeaders = await headers()
  const requestTarget = requestHeaders.get(APPRAISE_REQUEST_TARGET_HEADER) ?? '/'

  if (isJourneyArtifactViewerRequest(requestTarget)) {
    return (
      <html lang="en" className="dark" suppressHydrationWarning>
        <body className="min-h-screen bg-card antialiased">
          <ThemeProvider>
            <ComposerDraftProvider>
              <main id="main-content" className="min-w-0 p-4">
                {children}
              </main>
              <Toaster />
            </ComposerDraftProvider>
          </ThemeProvider>
        </body>
      </html>
    )
  }

  const [{ newProjectEngine }, projectOptions, cookieProjectId] = await Promise.all([
    readPersonalDefaults(),
    listProjectNavigationOptions(),
    readActiveProjectCookie(),
  ])
  const pathname = requestHeaders.get(APPRAISE_PATHNAME_HEADER) ?? '/'
  const requiresProject = shouldRequireProjectSelection({ pathname })
  const registeredProjectIds = new Set(projectOptions.map(project => project.id))
  redirectInvalidProjectScope({
    requestTarget,
    registeredProjectIds,
    cookieProjectId,
  })
  const projectIds = projectOptions.map(project => project.id)
  const linkProjectId = new URL(requestTarget, 'http://appraise.local').searchParams.get('project')
  const currentProjectId = linkProjectId || cookieProjectId
  const [recentJourneys, chats, draftResponse, authoringNavigation] = await Promise.all([
    listRecentJourneyNavigation(projectIds),
    listRecentProjectConversations(projectIds),
    listStepDefinitionDraftsAction(),
    currentProjectId && registeredProjectIds.has(currentProjectId) && currentNavigationArea(pathname) === 'workspace'
      ? listAuthoringModules(currentProjectId)
          .then(modules => ({ projectId: currentProjectId, pathname, modules }))
          .catch(() => undefined)
      : undefined,
  ])
  // The library is shared, so drafts are the same in every project. A failed read only hides the shortcuts.
  const actionDrafts = ((draftResponse.data ?? []) as StepDefinitionDraftSummary[]).map(({ id, title }) => ({
    id,
    title,
  }))
  const recentItems = Object.fromEntries(
    projectIds.map(id => {
      const items: RecentWorkspaceItem[] = (chats[id] ?? []).map(chat => ({ ...chat, kind: 'chat', status: 'CHAT' }))
      items.push(...(recentJourneys[id] ?? []))
      return [id, items.sort((left, right) => right.updatedAt - left.updatedAt)]
    }),
  )

  return (
    <html lang="en" className="dark" suppressHydrationWarning>
      <body className="min-h-screen antialiased">
        <ChatPresence />
        <ThemeProvider>
          <RegistrationEngine value={newProjectEngine} nativeReview={process.env.APPRAISE_ENGINE_NATIVE_REVIEW === '1'}>
            <ComposerDraftProvider>
              <div className="isolate min-h-screen bg-background lg:flex">
                <a
                  href="#main-content"
                  className="app-focus sr-only z-50 rounded-lg bg-primary px-3 py-2 text-sm font-medium text-primary-foreground focus:not-sr-only focus:fixed focus:left-4 focus:top-4"
                >
                  Skip to main content
                </a>
                <AppSidebar
                  actionDrafts={actionDrafts}
                  authoringNavigation={authoringNavigation}
                  projects={projectOptions}
                  cookieProjectId={cookieProjectId}
                  recentItems={recentItems}
                />
                <div className="fixed inset-x-0 top-0 z-40 lg:hidden">
                  <MobileNavigation
                    actionDrafts={actionDrafts}
                    recentItems={recentItems}
                    authoringNavigation={authoringNavigation}
                    projects={projectOptions}
                    cookieProjectId={cookieProjectId}
                  />
                </div>
                <main
                  id="main-content"
                  tabIndex={-1}
                  className="min-w-0 flex-1 scroll-mt-4 bg-background px-4 pb-6 pt-16 focus:outline-none sm:px-6 lg:min-h-dvh lg:py-5"
                >
                  <div className="relative min-w-0">
                    <ProjectScopedContent hasProjects={projectOptions.length > 0} requiresProject={requiresProject}>
                      {children}
                    </ProjectScopedContent>
                  </div>
                </main>
                <Toaster />
              </div>
            </ComposerDraftProvider>
          </RegistrationEngine>
        </ThemeProvider>
      </body>
    </html>
  )
}
