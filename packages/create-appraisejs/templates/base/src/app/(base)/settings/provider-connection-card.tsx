'use client'

import { useState, type ReactNode } from 'react'

import { ProviderIcon } from '@/components/quality-journey/provider-icon'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from '@/components/ui/dialog'
import { cn } from '@/lib/utils'
import { providerIcons } from './provider-icons'

export function ProviderConnectionCard({
  provider,
  name,
  label,
  attention,
  description,
  account,
  actions,
  children,
}: {
  provider: keyof typeof providerIcons
  name: string
  label: string
  attention?: boolean
  description: string
  account?: string
  actions?: ReactNode
  children?: ReactNode
}) {
  return (
    <div className="grid min-w-0 items-start gap-5 p-4 sm:grid-cols-[minmax(0,1fr)_auto] sm:p-5">
      <div className="min-w-0 space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          <ProviderIcon provider={providerIcons[provider]} className="size-5" />
          <h2 className="font-medium">{name}</h2>
          <span
            className={cn(
              'rounded-full border border-border/70 bg-muted px-2 py-0.5 text-xs text-muted-foreground',
              attention && 'border-warning/30 bg-warning/10 text-warning',
            )}
          >
            {label}
          </span>
        </div>
        <p role="status" className="text-sm text-muted-foreground">
          {description}
        </p>
        {account && (
          <p className="break-words text-sm">
            <span className="text-muted-foreground">Active account · </span>
            {account}
          </p>
        )}
        {children}
      </div>
      {actions && <div className="min-w-0">{actions}</div>}
    </div>
  )
}

export function ClearProviderConnection({
  name,
  disabled,
  onClear,
}: {
  name: string
  disabled: boolean
  onClear: () => void
}) {
  const [open, setOpen] = useState(false)
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger render={<Button size="sm" variant="outline" disabled={disabled} />}>
        Clear local connection
      </DialogTrigger>
      <DialogContent>
        <DialogTitle>Clear the local {name} connection?</DialogTitle>
        <DialogDescription>AppraiseJS will need a connection again before it can use this provider.</DialogDescription>
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="outline" onClick={() => setOpen(false)}>
            Cancel
          </Button>
          <Button
            disabled={disabled}
            onClick={() => {
              setOpen(false)
              onClear()
            }}
          >
            Clear local connection
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}
