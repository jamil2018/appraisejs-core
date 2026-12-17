import {
  managedWorkerProviderLabels,
  type ManagedWorkerProvider,
} from '@/lib/quality-journey/managed-worker-preferences'

const providerIcons = { CHATGPT: 'openai', CODEX: 'openai', CLAUDE_CODE: 'claude', CURSOR: 'grok' }
export function ProviderIcon({ provider, label = false }: { provider: ManagedWorkerProvider; label?: boolean }) {
  const name = managedWorkerProviderLabels[provider]
  return (
    <span
      {...(label ? { role: 'img', 'aria-label': name, title: name } : { 'aria-hidden': true })}
      className="size-3.5 shrink-0 bg-current [mask-position:center] [mask-repeat:no-repeat] [mask-size:contain]"
      style={{ maskImage: 'url(/journey-provider-icons/' + providerIcons[provider] + '.svg)' }}
    />
  )
}
