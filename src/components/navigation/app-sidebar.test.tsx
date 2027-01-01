// @vitest-environment jsdom

import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, expect, it, vi } from 'vitest'

const route = vi.hoisted(() => ({ pathname: '/conversations/new' }))

vi.mock('next/navigation', () => ({
  usePathname: () => route.pathname,
  useSearchParams: () => new URLSearchParams('project=project-1'),
}))
vi.mock('next-themes', () => ({ useTheme: () => ({ resolvedTheme: 'dark', setTheme: vi.fn() }) }))
vi.mock('@/components/theme/theme-provider', () => ({ useThemeHydrated: () => true }))
vi.mock('./workspace-navigation', () => ({ default: () => null }))
vi.mock('./nav-command', () => ({ default: () => <button type="button" aria-label="Open Command Palette" /> }))
vi.mock('./sidebar-resize-handle', () => ({
  SidebarResizeHandle: ({
    onResize,
    onResizeCommit,
  }: {
    onResize: (value: number) => void
    onResizeCommit: (value: number) => void
  }) => (
    <>
      <button type="button" onClick={() => onResize(320)}>
        Resize sidebar
      </button>
      <button type="button" onClick={() => onResizeCommit(320)}>
        Commit sidebar width
      </button>
    </>
  ),
}))
vi.mock('./workspace-history-search', () => ({ WorkspaceHistorySearch: () => null }))
vi.mock('./project-selector', () => ({ default: () => <button type="button">Active project</button> }))
vi.mock('@/components/projects/edit-project-dialog', () => ({
  default: ({ trigger }: { trigger: React.ReactNode }) => trigger,
}))
vi.mock('@/components/projects/register-project-dialog', () => ({
  default: ({ open }: { open: boolean }) => open && <div role="dialog" aria-label="New project" />,
}))

import AppSidebar from './app-sidebar'
import { navigationSidebarWidth, saveSidebarPreferences } from './sidebar-preferences'

beforeEach(() => {
  route.pathname = '/conversations/new'
  saveSidebarPreferences({ navigationCollapsed: false, navigationWidth: navigationSidebarWidth.min })
})

const projects = [
  { id: 'project-1', displayName: 'Blogen', canonicalPath: '/blogen' },
  { id: 'project-2', displayName: 'Shop', canonicalPath: '/shop' },
]
const recentItems = {
  'project-1': [{ kind: 'chat' as const, id: 'chat-1', title: 'Login check', updatedAt: 2, status: 'CHAT' as const }],
  'project-2': [
    { kind: 'chat' as const, id: 'chat-2', title: 'Checkout check', updatedAt: 1, status: 'CHAT' as const },
  ],
}

it('shows project actions in the heading and collapses every project while allowing reopening', async () => {
  const user = userEvent.setup()
  render(<AppSidebar projects={projects} recentItems={recentItems} />)

  const navigation = screen.getByRole('navigation', { name: 'Recent chats and Journeys by project' })
  expect(within(navigation).getByRole('heading', { name: 'Projects' })).toBeVisible()
  expect(screen.queryByRole('button', { name: 'Active project' })).not.toBeInTheDocument()
  expect(within(navigation).getByRole('button', { name: 'Add project' })).toBeInTheDocument()
  const blogen = navigation.querySelector('[data-project-journeys="project-1"]') as HTMLDetailsElement
  const shop = navigation.querySelector('[data-project-journeys="project-2"]') as HTMLDetailsElement
  expect(blogen.open).toBe(true)
  expect(shop.open).toBe(false)
  await user.click(within(navigation).getByText('Shop'))
  expect(shop.open).toBe(true)
  await user.click(within(navigation).getByRole('button', { name: 'Collapse all project chats' }))
  expect(blogen.open).toBe(false)
  expect(shop.open).toBe(false)
  await user.click(within(navigation).getByText('Blogen'))
  expect(blogen.open).toBe(true)
  expect(within(blogen).getByRole('link', { name: /Login check/ })).toHaveAttribute(
    'href',
    '/conversations/chat-1?project=project-1',
  )
  await user.click(within(navigation).getByRole('button', { name: 'Add project' }))
  expect(screen.getByRole('dialog', { name: 'New project' })).toBeVisible()
})

it('places workspace search immediately before collapse and animates width outside resizing', async () => {
  route.pathname = '/dashboard'
  const user = userEvent.setup()
  render(<AppSidebar projects={projects} />)
  const command = screen.getByRole('button', { name: 'Open Command Palette' })
  const collapse = screen.getByRole('button', { name: 'Collapse sidebar' })
  const project = screen.getByRole('button', { name: 'Active project' })
  expect(command.compareDocumentPosition(collapse) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  expect(collapse.compareDocumentPosition(project) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  const pane = document.getElementById('workspace-navigation-pane')!
  expect(pane.className).toContain('motion-reduce:transition-none')
  await user.click(screen.getByRole('button', { name: 'Resize sidebar' }))
  expect(pane).toHaveStyle({ width: '320px' })
  expect(pane.className).toContain('transition-none')
  await user.click(screen.getByRole('button', { name: 'Commit sidebar width' }))
  expect(pane.className).toContain('transition-[width]')
  await user.click(collapse)
  expect(pane).toHaveStyle({ width: '0px' })
  const expand = screen.getByRole('button', { name: 'Expand sidebar' })
  await user.click(expand)
  expect(pane).toHaveStyle({ width: '320px' })
})

it('archives and restores chats and Journeys independently, including after they leave recents', async () => {
  const user = userEvent.setup()
  const rows = {
    ...recentItems,
    'project-1': [
      ...recentItems['project-1'],
      { kind: 'journey' as const, id: 'chat-1', title: 'Checkout Journey', status: 'ANALYSIS', updatedAt: 1 },
    ],
  }
  const view = render(<AppSidebar projects={projects} recentItems={rows} />)
  const project = view.container.querySelector('[data-project-journeys="project-1"]') as HTMLElement
  await user.click(within(project).getByRole('button', { name: 'Archive chat Login check' }))
  expect(within(project).queryByRole('link', { name: /Login check/ })).toBeNull()
  const archiveJourney = within(project).getByRole('button', { name: 'Archive Journey Checkout Journey' })
  archiveJourney.focus()
  await user.keyboard('{Enter}')
  expect(within(project).queryAllByRole('link')).toHaveLength(0)
  view.unmount()
  const reopened = render(<AppSidebar projects={projects} recentItems={{}} />)
  await user.click(screen.getByText('Archive'))
  expect(screen.getByRole('link', { name: /Login check/ })).toHaveAttribute(
    'href',
    '/conversations/chat-1?project=project-1',
  )
  expect(screen.getByRole('link', { name: /Checkout Journey/ })).toHaveAttribute(
    'href',
    '/quality-journeys/chat-1?project=project-1',
  )
  reopened.rerender(<AppSidebar projects={projects} recentItems={rows} />)
  await user.click(screen.getByRole('button', { name: 'Restore chat Login check' }))
  await user.click(screen.getByRole('button', { name: 'Restore Journey Checkout Journey' }))
  expect(screen.getByText('No archived chats or Journeys')).toBeVisible()
  expect(screen.getByRole('button', { name: 'Archive chat Login check' })).toBeVisible()
})

it('distinguishes threads with the same title by their saved providers', () => {
  const title = 'Blogen search tests'
  const { container } = render(
    <AppSidebar
      projects={projects}
      recentItems={{
        'project-1': [
          { kind: 'chat', id: 'a', title, updatedAt: 3, status: 'CHAT', provider: 'CLAUDE_CODE' },
          { kind: 'journey', id: 'b', title, updatedAt: 2, status: 'ANALYSIS', provider: 'CHATGPT' },
          { kind: 'journey', id: 'c', title, updatedAt: 1, status: 'ANALYSIS', provider: 'CURSOR' },
        ],
      }}
    />,
  )
  const project = container.querySelector('[data-project-journeys="project-1"]')!
  for (const [name, icon] of [
    ['Claude Code', 'claude'],
    ['ChatGPT', 'openai'],
    ['Grok Build', 'grok'],
  ]) {
    const logo = within(project as HTMLElement).getByRole('img', { name })
    expect(logo.closest('a')).toHaveTextContent(title)
    expect(logo.style.maskImage).toContain('/' + icon + '.svg')
  }
})

it('opens settings sections directly and keeps environments out of preferences', () => {
  route.pathname = '/settings/project'
  render(<AppSidebar projects={projects} />)
  const links = within(screen.getByRole('navigation', { name: 'Section navigation' }))
  expect(links.getAllByRole('link').map(link => link.textContent)).toEqual([
    'Personal defaults',
    'Appearance',
    'Project defaults',
    'Workspace links',
    'Help',
  ])
  expect(links.getByRole('link', { name: 'Project defaults' })).toHaveAttribute(
    'href',
    '/settings/project?project=project-1',
  )
  expect(links.getAllByRole('link', { current: 'page' })).toEqual([
    links.getByRole('link', { name: 'Project defaults' }),
  ])
})
