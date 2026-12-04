'use client'

import { ArrowUp } from 'lucide-react'

import { Button } from './button'

export function ComposerSendButton({
  label,
  accessibleLabel,
  hasDraft,
  disabled,
}: {
  label: string
  accessibleLabel?: string
  hasDraft: boolean
  disabled: boolean
}) {
  return (
    <Button
      aria-label={accessibleLabel ?? label}
      className="journey-composer-send h-9 shrink-0 rounded-xl text-xs"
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
