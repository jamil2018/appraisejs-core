import {
  CircleHelp,
  Download,
  Github,
  Code,
  FileCheck,
  LayoutDashboard,
  LibraryBig,
  MessagesSquare,
  ListChecks,
  FolderKanban,
  GitPullRequestArrow,
  Puzzle,
  Route,
  Settings2,
  TestTubeDiagonal,
  TestTubes,
  type LucideIcon,
} from 'lucide-react'

import { workspaceHistoryHref, workspaceHistoryLabel } from '@/lib/conversation/workspace-history'
import { playwrightExportPath } from '@/lib/project-export/playwright-export-links'

export type SearchCommandMode = 'search-test-suite' | 'search-test-case' | 'search-test-run'

export type CommandMode = SearchCommandMode | null

export type NavigationCommandItem = {
  href: string
  label: string
  icon: LucideIcon
  keywords?: string[]
}

export const integrationNavigationItems: NavigationCommandItem[] = [
  {
    href: playwrightExportPath,
    label: 'Export & CI',
    icon: Download,
    keywords: ['playwright', 'zip', 'changes', 'continuous integration'],
  },
  { href: '/collaboration/github', label: 'GitHub setup', icon: Github, keywords: ['repository', 'connection'] },
]

export type NavigationCommandGroup = {
  heading: string
  items: NavigationCommandItem[]
}

export type SearchCommandItem = {
  mode: SearchCommandMode
  label: string
  icon: LucideIcon
}

export const defaultCommandPlaceholder = 'Type a command or search...'

export const commandModePlaceholders: Record<SearchCommandMode, string> = {
  'search-test-suite': 'Search Test Suite by Name...',
  'search-test-case': 'Search Test Case by Title...',
  'search-test-run': 'Search Test Run by Name...',
}

const commandModeLabels: Record<SearchCommandMode, string> = {
  'search-test-suite': 'Search Test Suite',
  'search-test-case': 'Search Test Case',
  'search-test-run': 'Search Test Run',
}

export type NavigationCommandGroupOptions = {
  /** Retained until the provider configuration prop is removed from the layout shell. */
  providerRunsEnabled?: boolean
}

export type NavigationSection = {
  label: string
  items: NavigationCommandItem[]
}

function getControlSection(): NavigationSection {
  return {
    label: 'Control',
    items: [
      { href: '/dashboard', label: 'Dashboard', icon: LayoutDashboard },
      { href: '/conversations', label: 'Chats', icon: MessagesSquare },
      { href: '/quality-journeys', label: 'Quality Journeys', icon: Route },
      {
        href: '/collaboration',
        label: 'Collaboration',
        icon: GitPullRequestArrow,
        keywords: ['repository', 'git', 'sync', 'agent'],
      },
    ],
  }
}

function getExecutionSection(): NavigationSection {
  return {
    label: 'Execution',
    items: [
      { href: '/test-runs', label: 'Test Runs', icon: ListChecks },
      { href: '/reports', label: 'Reports', icon: FileCheck },
      { href: '/test-suites', label: 'Test Suites', icon: TestTubes },
      { href: '/test-cases', label: 'Test Cases', icon: TestTubeDiagonal },
    ],
  }
}

function getLibrarySection(): NavigationSection {
  return {
    label: 'Library',
    items: [
      {
        href: '/knowledge',
        label: 'Project knowledge',
        icon: LibraryBig,
        keywords: ['requirements', 'documentation', 'intelligence'],
      },
      { href: '/locators', label: 'Locators', icon: Code },
      { href: '/modules', label: 'Modules', icon: Puzzle },
    ],
  }
}

function getSystemSection(): NavigationSection {
  return {
    label: 'System',
    items: [
      { href: '/projects', label: 'Projects', icon: FolderKanban },
      { href: '/settings', label: 'Settings', icon: Settings2 },
      { href: '/help', label: 'Help', icon: CircleHelp, keywords: ['setup', 'glossary', 'approvals', 'recovery'] },
    ],
  }
}

export function getSidebarNavigationSections(_options: NavigationCommandGroupOptions = {}): NavigationSection[] {
  void _options
  return [getControlSection(), getExecutionSection(), getLibrarySection(), getSystemSection()]
}

export function getNavigationCommandGroups(_options: NavigationCommandGroupOptions = {}): NavigationCommandGroup[] {
  void _options
  const [control, execution, library, system] = getSidebarNavigationSections()

  return [
    {
      heading: control.label,
      items: [...control.items, { href: workspaceHistoryHref(), label: workspaceHistoryLabel, icon: MessagesSquare }],
    },
    { heading: 'Integrations', items: integrationNavigationItems },
    {
      heading: execution.label,
      items: [
        ...execution.items,
        { href: '/test-runs/create', label: 'Create Test Run', icon: ListChecks },
        { href: '/test-suites/create', label: 'Create Test Suite', icon: TestTubes },
        { href: '/test-cases/create', label: 'Create Test Case', icon: TestTubeDiagonal },
      ],
    },
    {
      heading: library.label,
      items: library.items,
    },
    { heading: system.label, items: system.items },
  ]
}

export const searchCommandItems: SearchCommandItem[] = [
  { mode: 'search-test-case', label: 'Search Test Cases', icon: TestTubeDiagonal },
  { mode: 'search-test-suite', label: 'Search Test Suites', icon: TestTubes },
  { mode: 'search-test-run', label: 'Search Test Runs', icon: ListChecks },
]

export function getCommandBadge(commandMode: CommandMode, onClose: () => void) {
  if (!commandMode) {
    return undefined
  }

  return {
    label: commandModeLabels[commandMode],
    onClose,
  }
}
