'use client'

import { ArrowUp } from 'lucide-react'

import { cn } from '@/lib/utils'

import { Button } from './button'

export function ComposerSendButton({
  label,
  accessibleLabel,
  hasDraft,
  disabled,
  className,
}: {
  label: string
  accessibleLabel?: string
  hasDraft: boolean
  disabled: boolean
  className?: string
}) {
  return (
    <Button
      aria-label={accessibleLabel ?? label}
      className={cn('journey-composer-send h-9 shrink-0 rounded-xl text-xs', className)}
      data-has-draft={hasDraft}
      disabled={disabled}
      size="sm"
      type="submit"
    >
      <ArrowUp aria-hidden="true" className="size-4" />
      <span className="journey-composer-send-label">{label}</span>
    </Button>
  )
}
