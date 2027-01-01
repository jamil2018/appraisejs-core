import {
  CircleHelp,
  Palette,
  FolderCog,
  Link2,
  Server,
  Download,
  GitBranch,
  Cpu,
  Plug,
  Code,
  FileCheck,
  LayoutDashboard,
  LibraryBig,
  MessagesSquare,
  ListChecks,
  FolderKanban,
  GitPullRequestArrow,
  Puzzle,
  Tags,
  Group,
  MousePointerClick,
  PanelsTopLeft,
  Route,
  Settings2,
  TestTubeDiagonal,
  TestTubes,
  type LucideIcon,
} from 'lucide-react'

import { workspaceHistoryHref, workspaceHistoryLabel } from '@/lib/conversation/workspace-history'
import { AI_PROVIDERS_PATH } from '@/lib/project-scope'
import { playwrightExportPath } from '@/lib/project-export/playwright-export-links'

export type SearchCommandMode = 'search-test-suite' | 'search-test-case' | 'search-test-run'

export type CommandMode = SearchCommandMode | null

export type NavigationCommandItem = {
  href: string
  label: string
  icon: LucideIcon
  keywords?: string[]
}

export const gitCiNavigationItems: NavigationCommandItem[] = [
  {
    href: '/collaboration/repository',
    label: 'Repository',
    icon: GitBranch,
    keywords: ['github', 'setup', 'connection'],
  },
  {
    href: '/collaboration/changes',
    label: 'Changes',
    icon: GitPullRequestArrow,
    keywords: ['review', 'operations', 'history'],
  },
  {
    href: playwrightExportPath,
    label: 'Export & CI',
    icon: Download,
    keywords: ['playwright', 'zip', 'changes', 'continuous integration'],
  },
]

export const aiProvidersNavigationItem: NavigationCommandItem = {
  href: AI_PROVIDERS_PATH,
  label: 'AI providers',
  icon: Cpu,
  keywords: ['chatgpt', 'claude', 'cursor', 'accounts'],
}

export const integrationNavigationItems = [...gitCiNavigationItems, aiProvidersNavigationItem]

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
  'search-test-case': 'Search scenario titles…',
  'search-test-run': 'Search Test Run by Name...',
}

const commandModeLabels: Record<SearchCommandMode, string> = {
  'search-test-suite': 'Search Test Suite',
  'search-test-case': 'Search test scenarios',
  'search-test-run': 'Search Test Run',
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
      { href: '/conversations/new', label: 'New chat', icon: MessagesSquare },
      { href: '/quality-journeys/new', label: 'New journey', icon: Route },
      {
        href: '/collaboration',
        label: 'Integrations',
        icon: Plug,
        keywords: ['repository', 'git', 'sync', 'agent', 'collaboration'],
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
      { href: '/test-cases', label: 'Test scenarios', icon: TestTubeDiagonal },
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
      { href: '/environments', label: 'Environments', icon: Server },
      { href: '/locators', label: 'Locators', icon: Code },
      { href: '/modules', label: 'Modules', icon: Puzzle },
    ],
  }
}

export const settingsNavigationItems: NavigationCommandItem[] = [
  {
    href: '/settings',
    label: 'Personal defaults',
    icon: Settings2,
    keywords: ['settings', 'preferences', 'execution', 'agents'],
  },
  { href: '/settings/appearance', label: 'Appearance', icon: Palette, keywords: ['theme', 'dark', 'light'] },
  {
    href: '/settings/project',
    label: 'Project defaults',
    icon: FolderCog,
    keywords: ['automation engine', 'overrides'],
  },
  { href: '/settings/workspace', label: 'Workspace links', icon: Link2 },
  { href: '/help', label: 'Help', icon: CircleHelp, keywords: ['setup', 'glossary', 'approvals', 'recovery'] },
]

function getSystemSection(): NavigationSection {
  return {
    label: 'System',
    items: [{ href: '/projects', label: 'Projects', icon: FolderKanban }, ...settingsNavigationItems],
  }
}

export function getSidebarNavigationSections(): NavigationSection[] {
  return [getControlSection(), getExecutionSection(), getLibrarySection(), getSystemSection()]
}

export function getNavigationCommandGroups(query = ''): NavigationCommandGroup[] {
  const [control, execution, library, system] = getSidebarNavigationSections()

  const groups = [
    {
      heading: control.label,
      items: [...control.items, { href: workspaceHistoryHref(), label: workspaceHistoryLabel, icon: MessagesSquare }],
    },
    { heading: 'Integrations', items: integrationNavigationItems },
    {
      heading: execution.label,
      items: [
        ...execution.items,
        { href: '/test-runs/create', label: 'Create run', icon: ListChecks },
        { href: '/test-suites/create', label: 'Create Test Suite', icon: TestTubes },
        {
          href: '/test-cases/create',
          label: 'Create scenario',
          icon: TestTubeDiagonal,
          keywords: ['manual test scenario', 'manual test case'],
        },
      ],
    },
    {
      heading: library.label,
      items: [
        ...library.items,
        { href: '/tags', label: 'Tags', icon: Tags },
        { href: '/locator-groups', label: 'Locator groups', icon: Group },
        // People who learned “step definitions” can still find the page by that name.
        { href: '/actions', label: 'Actions', icon: MousePointerClick, keywords: ['steps', 'step definitions'] },
        { href: '/actions/create', label: 'Create action', icon: MousePointerClick, keywords: ['step definition'] },
        {
          href: '/template-test-cases',
          label: 'Scenario templates',
          icon: PanelsTopLeft,
          keywords: ['test scenario templates', 'test case templates'],
        },
      ],
    },
    { heading: system.label, items: system.items },
  ]

  // Keep direct destinations ahead of fuzzy keyword matches when pressing Enter.
  const term = query.trim().toLowerCase()
  if (!term) return groups
  const matches = groups.map(group => ({
    ...group,
    items: group.items.filter(item => item.label.toLowerCase().includes(term)),
  }))
  return matches.some(group => group.items.length) ? matches : groups
}

export const searchCommandItems: SearchCommandItem[] = [
  { mode: 'search-test-case', label: 'Search test scenarios', icon: TestTubeDiagonal },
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
