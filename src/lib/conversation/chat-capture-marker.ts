import type { ConversationRecord } from './workspace-records'

const prefix = 'chat-capture:'
export function chatCaptureMarker(sourceId: string): ConversationRecord {
  return { kind: 'KNOWLEDGE', id: prefix + sourceId, title: 'Review captured facts' }
}

export function capturedSource(record: ConversationRecord) {
  if (record.kind === 'KNOWLEDGE' && record.id.startsWith(prefix)) return record.id.slice(prefix.length)
}
