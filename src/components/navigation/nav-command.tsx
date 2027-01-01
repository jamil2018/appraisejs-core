'use client'

import { Command, Plus, Search } from 'lucide-react'
import { useRouter } from 'next/navigation'
import type { ComponentProps } from 'react'

import { isProjectScopedPath, withProjectScope } from '@/lib/project-scope'
import { leavePage } from '@/lib/unsaved-changes'
import { cn } from '@/lib/utils'

import { Button } from '../ui/button'
import { CommandDialog, CommandEmpty, CommandGroup, CommandItem, CommandList } from '../ui/command'
import { CommandChainInput } from './command-chain-input'
import {
  commandModePlaceholders,
  defaultCommandPlaceholder,
  getCommandBadge,
  getNavigationCommandGroups,
  searchCommandItems,
} from './nav-command-helpers'
import { NavCommandSearch } from './nav-command-search'
import { useNavCommand } from './use-nav-command'

export type NavCommandProps = {
  className?: string
  label?: string
  projectId?: string
  onNavigate?: () => void
  variant?: 'default' | 'sidebar' | 'icon'
}

const triggerStyles = {
  icon: { variant: 'ghost', size: 'icon', className: 'size-7 shrink-0 rounded-xl' },
  sidebar: { variant: 'outline', className: 'flex items-center gap-2' },
  default: { variant: 'outline', className: 'flex w-1/5 justify-between px-4' },
} satisfies Record<NonNullable<NavCommandProps['variant']>, ComponentProps<typeof Button>>

function CommandShortcut({ isMac }: { isMac: boolean }) {
  return (
    <span className="inline-flex shrink-0 items-center gap-0.5 font-mono text-[10px] leading-none text-muted-foreground">
      {isMac ? (
        <>
          <Command className="size-2.5" aria-hidden="true" />
          <span>K</span>
        </>
      ) : (
        <span>Ctrl K</span>
      )}
    </span>
  )
}

export default function NavCommand({
  className,
  label = 'Open Command Palette',
  projectId,
  variant = 'default',
  onNavigate,
}: NavCommandProps) {
  const { push } = useRouter()
  const {
    open,
    setOpen,
    triggerRef,
    returnFocusRef,
    commandMode,
    searchQuery,
    setSearchQuery,
    isMac,
    clearSearchMode,
    selectSearchMode,
  } = useNavCommand()
  const navigationCommandGroups = getNavigationCommandGroups(searchQuery)

  const handleNavigate = (href: string) => {
    const destination = new URL(href, 'http://appraise.local')
    const target =
      projectId &&
      (isProjectScopedPath(destination.pathname) ||
        destination.pathname === '/settings' ||
        destination.pathname.startsWith('/settings/')) &&
      !destination.searchParams.has('project')
        ? withProjectScope(destination.pathname + destination.search, projectId) + destination.hash
        : href
    leavePage(() => push(target))
    setOpen(false)
    onNavigate?.()
  }

  const { className: triggerClassName, ...triggerStyle } = triggerStyles[variant]

  return (
    <>
      <Button
        {...triggerStyle}
        aria-label="Open Command Palette"
        className={cn('min-w-0 hover:text-foreground', triggerClassName, className)}
        ref={triggerRef}
        data-nav-command-trigger=""
        onClick={() => {
          returnFocusRef.current = triggerRef.current
          setOpen(true)
        }}
      >
        {variant === 'icon' ? (
          <Command aria-hidden="true" />
        ) : variant === 'sidebar' ? (
          <>
            <Search className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
            <span className="min-w-0 flex-1 truncate text-left">{label}</span>
            <CommandShortcut isMac={isMac} />
          </>
        ) : (
          <>
            <span>{label}</span>
            <div className="flex shrink-0 items-center gap-1 text-xs text-muted-foreground">
              <kbd className="rounded-md bg-muted px-1 text-xs text-muted-foreground">
                {isMac ? <Command className="size-2 text-muted-foreground" /> : 'Ctrl'}
              </kbd>
              <Plus className="size-2 text-muted-foreground" />
              <kbd className="rounded-md bg-muted px-1 text-xs text-muted-foreground">K</kbd>
            </div>
          </>
        )}
      </Button>
      <CommandDialog
        open={open}
        onOpenChange={setOpen}
        shouldFilter={!commandMode}
        finalFocus={() => returnFocusRef.current ?? triggerRef.current}
        title="Command Palette"
        description="Search for a command or navigate to a page."
      >
        <CommandChainInput
          placeholder={commandMode ? commandModePlaceholders[commandMode] : defaultCommandPlaceholder}
          badge={getCommandBadge(commandMode, clearSearchMode)}
          value={searchQuery}
          onValueChange={setSearchQuery}
        />
        <CommandList>
          <CommandEmpty>No results found.</CommandEmpty>
          {commandMode ? (
            <NavCommandSearch
              projectId={projectId}
              commandMode={commandMode}
              searchQuery={searchQuery}
              onSelectRoute={handleNavigate}
            />
          ) : (
            <>
              {navigationCommandGroups.map(group => (
                <CommandGroup key={group.heading} heading={group.heading}>
                  {group.items.map(item => {
                    const Icon = item.icon
                    return (
                      <CommandItem
                        key={item.href}
                        value={item.label}
                        keywords={item.keywords}
                        onSelect={() => handleNavigate(item.href)}
                      >
                        <Icon className="size-4" />
                        {item.label}
                      </CommandItem>
                    )
                  })}
                </CommandGroup>
              ))}
              <CommandGroup heading="Search">
                {searchCommandItems.map(item => {
                  const Icon = item.icon
                  return (
                    <CommandItem key={item.mode} value={item.label} onSelect={() => selectSearchMode(item.mode)}>
                      <Icon className="size-4" />
                      {item.label}
                    </CommandItem>
                  )
                })}
              </CommandGroup>
            </>
          )}
        </CommandList>
      </CommandDialog>
    </>
  )
}
