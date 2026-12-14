'use client'

import Link from 'next/link'
import type { ReactNode } from 'react'
import { Button, buttonVariants } from '@/components/ui/button'
import type { chatNextStep } from '@/lib/conversation/chat-next-step'
import { workspaceRecordHref } from '@/lib/conversation/workspace-records'
import { useChatLiveTurn } from './chat-live-turn'
import { ChatChoiceReceipt, DeclineChatOffer, useChatChoice } from './chat-choice'

export function ChatNextStep({
  step,
  projectId,
  messageId,
  active,
  children,
}: {
  step: NonNullable<ReturnType<typeof chatNextStep>>
  projectId: string
  messageId: string
  active: boolean
  children?: ReactNode
}) {
  const { selected, select } = useChatChoice(projectId, messageId)
  const live = useChatLiveTurn()
  const journey = step.kind === 'QUALITY_JOURNEY'
  const href = workspaceRecordHref(projectId, {
    kind: step.kind,
    id: projectId,
    title: step.question,
    destination: 'create',
  })
  if (selected === 'later' || (!journey && selected === 'editor'))
    return (
      <ChatChoiceReceipt
        question={step.question}
        primary={journey ? 'Start journey' : 'Open editor'}
        selected={selected === 'editor'}
        href={journey ? undefined : href}
      />
    )
  if (!active || (live?.turn && !live.turn.savedPromptId)) return null
  if (journey) return <DeclineChatOffer.Provider value={() => select('later')}>{children}</DeclineChatOffer.Provider>
  return (
    <div className="mt-4 max-w-prose space-y-2 border-t border-border pt-3 text-sm">
      <p className="font-medium [overflow-wrap:anywhere]">{step.question}</p>
      <div className="flex flex-wrap items-center gap-1.5">
        <Link className={buttonVariants({ size: 'sm' })} href={href} onNavigate={() => select('editor')}>
          Open editor
        </Link>
        <Button size="sm" variant="ghost" onClick={() => select('later')}>
          Not now
        </Button>
      </div>
    </div>
  )
}
