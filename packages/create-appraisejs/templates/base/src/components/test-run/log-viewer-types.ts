export interface LogMessage {
  type: 'stdout' | 'stderr' | 'status'
  message: string
  timestamp: Date
}

export type ConnectionStatus =
  'connecting' | 'reconnecting' | 'connected' | 'disconnected' | 'error' | 'completed' | 'loading'
