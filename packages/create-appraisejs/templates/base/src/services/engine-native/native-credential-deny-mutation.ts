// No mutation grant or request metadata may leave this DOM-only credential mode.
import { createServer, type Socket } from 'node:net'
import { randomBytes } from 'node:crypto'
import { chmod, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
export async function startNativeCredentialDenyMutationSocket() {
  const dir = await mkdtemp(join(tmpdir(), 'anc-deny-'))
  await chmod(dir, 0o700)
  const socketPath = join(dir, 'deny.sock')
  const token = randomBytes(32).toString('hex')
  const sockets = new Set<Socket>()
  const server = createServer(socket => {
    sockets.add(socket)
    socket.on('error', () => {})
    socket.once('close', () => sockets.delete(socket))
    socket.destroy()
  })
  server.on('error', () => {})
  try {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(socketPath, () => {
        server.off('error', reject)
        resolve()
      })
    })
    await chmod(socketPath, 0o600)
  } catch {
    server.close()
    await rm(dir, { recursive: true, force: true })
    throw Error('Native DOM-only credential denial boundary unavailable.')
  }
  return {
    socketPath,
    token,
    close: async () => {
      for (const socket of sockets) socket.destroy()
      await new Promise<void>(resolve => server.close(() => resolve()))
      await rm(dir, { recursive: true, force: true })
    },
  }
}
