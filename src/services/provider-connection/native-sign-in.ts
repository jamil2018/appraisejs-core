import { randomUUID } from 'node:crypto'

export function nativeSessionBusy<T>(operation: unknown, activeReads: number, progress: () => T) {
  if (operation) return progress()
  if (activeReads > 0) return { state: 'connected' as const, message: 'Wait for the current lookup to finish.' }
}

// Only the attempt displayed by the requesting tab may be stopped.
export function createNativeSignIn() {
  const id = randomUUID()
  const controller = new AbortController()
  let preparing = true
  return {
    id,
    signal: controller.signal,
    launch() {
      preparing = false
    },
    cancel() {
      controller.abort()
    },
    progress() {
      return { state: 'authorizing' as const, attemptId: id, ...(preparing ? { preparing: true as const } : {}) }
    },
  }
}

export async function completeNativeSession<T>(
  command: 'login' | 'logout',
  finish: () => Promise<void>,
  progress: () => T,
  disconnected: () => T,
): Promise<T> {
  if (command === 'login') {
    void finish()
    return progress()
  }
  await finish()
  return disconnected()
}
