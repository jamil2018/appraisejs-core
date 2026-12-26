import { randomUUID } from 'node:crypto'
import type { Readable, Writable } from 'node:stream'
import type { PermissionAnswer, PermissionRequest } from './sensitive-actions.ts'

export const permissionWaitMs = 10 * 60_000

/**
 * Pause the test and ask the person watching the run. AppraiseJS reads the question from this process's output and
 * writes one answer to its input. A closed input, an unknown answer or silence never counts as permission.
 */
export async function askPermission(
  request: PermissionRequest & { caseId: string; control: string; hardToUndo: boolean },
  streams: { input: Readable & { ref?(): void; unref?(): void }; output: Writable } = {
    input: process.stdin,
    output: process.stdout,
  },
  waitMs = permissionWaitMs,
): Promise<PermissionAnswer> {
  const { input, output } = streams
  const requestId = randomUUID()
  const report = (data: object) =>
    output.write('\n' + JSON.stringify({ event: 'appraise.runtime.permission/v1', data }) + '\n')
  const answer = await new Promise<PermissionAnswer>(resolve => {
    let received = ''
    const read = (chunk: Buffer | string) => {
      received += chunk
      const lines = received.split('\n')
      received = lines.pop()!.slice(-1024)
      for (const line of lines) {
        if (line === `appraise.permission.v1 ${requestId} ALLOWED`) return finish('ALLOWED')
        if (line === `appraise.permission.v1 ${requestId} REFUSED`) return finish('REFUSED')
      }
    }
    const closed = () => finish('REFUSED')
    const timer = setTimeout(() => finish('EXPIRED'), waitMs)
    function finish(value: PermissionAnswer) {
      clearTimeout(timer)
      input.off('data', read)
      for (const event of ['end', 'close', 'error']) input.off(event, closed)
      // An open input would keep the finished runner alive.
      input.pause()
      input.unref?.()
      resolve(value)
    }
    if (input.readableEnded || input.destroyed) return finish('REFUSED')
    input.ref?.()
    for (const event of ['end', 'close', 'error']) input.on(event, closed)
    input.on('data', read)
    // An earlier answer paused the input.
    input.resume()
    report({ requestId, state: 'WAITING', expiresAt: new Date(Date.now() + waitMs).toISOString(), ...request })
  })
  report({ requestId, state: answer, caseId: request.caseId })
  return answer
}
