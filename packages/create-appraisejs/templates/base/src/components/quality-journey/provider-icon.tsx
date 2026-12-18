import {
  managedWorkerProviderLabels,
  type ManagedWorkerProvider,
} from '@/lib/quality-journey/managed-worker-preferences'

import { cn } from '@/lib/utils'

const providerIcons = { CHATGPT: 'openai', CODEX: 'openai', CLAUDE_CODE: 'claude', CURSOR: 'grok' }
export function ProviderIcon({
  provider,
  label = false,
  className,
}: {
  provider: ManagedWorkerProvider
  label?: boolean
  className?: string
}) {
  const name = managedWorkerProviderLabels[provider]
  return (
    <span
      {...(label ? { role: 'img', 'aria-label': name, title: name } : { 'aria-hidden': true })}
      className={cn(
        'inline-block size-3.5 shrink-0 bg-current [mask-position:center] [mask-repeat:no-repeat] [mask-size:contain]',
        className,
      )}
      style={{ maskImage: 'url(/journey-provider-icons/' + providerIcons[provider] + '.svg)' }}
    />
  )
}
