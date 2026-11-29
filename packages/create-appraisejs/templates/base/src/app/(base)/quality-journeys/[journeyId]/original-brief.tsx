'use client'

import { Popover as Primitive } from '@base-ui/react/popover'

import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { userMessageClass } from '../../conversations/conversation-message-styles'

export function OriginalBrief({ brief }: { brief: string }) {
  return (
    <Popover>
      <PopoverTrigger render={<Button size="sm" type="button" variant="outline" />}>Original brief</PopoverTrigger>
      <PopoverContent align="end" sideOffset={9} className="w-[min(24rem,calc(100vw-2rem))] rounded-2xl bg-card p-4">
        <Primitive.Arrow className="flex size-3 items-start justify-center data-[side=bottom]:-top-1.5 data-[side=top]:-bottom-1.5">
          <span
            aria-hidden="true"
            className="size-2.5 rotate-45 border border-border bg-card [[data-side=bottom]_&]:border-b-0 [[data-side=bottom]_&]:border-r-0 [[data-side=top]_&]:border-l-0 [[data-side=top]_&]:border-t-0"
          />
        </Primitive.Arrow>
        <Primitive.Title className="mb-2 text-xs font-medium text-muted-foreground">Original brief</Primitive.Title>
        <div className="max-h-[min(24rem,55dvh)] overflow-y-auto">
          <p className={userMessageClass}>{brief}</p>
        </div>
      </PopoverContent>
    </Popover>
  )
}
